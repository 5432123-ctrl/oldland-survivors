// 封測獎勵自動發放（P0-18）與寵物箱在活動關閉後的行為。PGlite，只在記憶體，不連任何線上服務。node tools/test-p0-g-cbtrw.mjs
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'
const { db, rpc, user, anon, link } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fails++; console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 500)) }
const PROD = 'prod.378.1', BETA = 'beta.378.1'
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0], qa = async (s, a = []) => (await db.query(s, a)).rows
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (U, fn, a = {}, ch = PROD, d) => { const r = await rpc(U.u, fn, a, ch, (d || U.d).sid, (d || U.d).ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const cfg = (k, o) => db.query(`insert into public.game_config (k, v) values ($1, $2::jsonb) on conflict (k) do update set v = game_config.v || excluded.v`, [k, JSON.stringify(o)])
const epoch = (v) => db.query(`update public.game_config set v = $1::jsonb where k = 'epoch'`, [String(v)])
const pets = async (U, env = 'prod') => (await qa(`select k from public.pets where user_id = $1 and env = $2 order by k`, [U.u, env])).map((r) => r.k).join()
const box = async (U) => ((await q1(`select box from public.xmas_acct where user_id = $1 and env = 'prod'`, [U.u])) || { box: 0 }).box
const notes = async (U) => +(await q1(`select count(*)::int c from public.cbt_rw where user_id = $1`, [U.u])).c
const roster = (email) => q1(`select * from public.cbt_roster where email = $1`, [email])
let k = 0
const acct = async (email) => { const U = { u: email ? await user(email) : await anon(), d: dev(), nm: 'Hero' + (++k) }; await rpc(U.u, 'account_bootstrap', {}, PROD, U.d.sid, U.d.ctx); return U }
const create = (U) => call(U, 'claim_name', { p_name: U.nm })
// 封測名單：登入過＋寵物＋箱子
const enlist = (email, o = {}) => db.query(`insert into public.cbt_roster (user_id, email, google, role, skip, days, pets, boxes) values (gen_random_uuid(), $1, $2, 'player', $3, $4, $5, $6)`, [email, o.google !== false, o.skip || null, o.days ?? 3, o.pets || [], o.boxes || 0])

const pack = async (U, env = 'prod') => q1(`select src, k from public.cbt_packs where user_id = $1 and env = $2`, [U.u, env])
await db.query(`update public.game_config set v = v - 'pack' where k = 'cbt'`) // 先當作禮包內容還沒設定好；第六段再設定。禮包的發放與選擇本身在 test-cbtpack.mjs

// ── 一、預設關閉、重置之前：不發
ok((await q1(`select v -> 'on' ->> 'prod' o, v ->> 'ep' e from public.game_config where k = 'cbtrw'`)).o === 'off', '預設：正式站關閉')
await enlist('early@x.tw', { pets: ['xp_snow'], boxes: 1 })
{
    const A = await acct('early@x.tw'); let r = await create(A); ok(r.ok && await pets(A) === '' && !(await roster('early@x.tw')).xmas_at, '開關關閉：取名成功，什麼都不發、名單沒有標記', r)
    r = await call(A, 'cbtrw_sync'); ok(r.ok && r.on === false && r.list === undefined, '開關關閉：查詢回 on:false', r)
    await cfg('cbtrw', { on: { prod: 'all', beta: 'tester' } })
    r = await call(A, 'cbtrw_sync'); ok(r.on === false && await pets(A) === '', '打開了、但還沒重置（世代 1）：不發', r)
    await cfg('cbtrw', { on: { prod: 'tester', beta: 'tester' } }); await epoch(2)
    r = await call(A, 'cbtrw_sync'); ok(r.on === false, '設定不是 all：不發', r)
    await db.query(`update public.game_config set v = v - 'on' where k = 'cbtrw'`); r = await call(A, 'cbtrw_sync'); ok(r.on === false, '漏填開關＝不發', r)
    await db.query(`update public.game_config set v = '{"on":{"prod":"all","beta":"tester"}}' where k = 'cbtrw'`); r = await call(A, 'cbtrw_sync'); ok(r.on === false, '漏填世代門檻＝不發', r)
    await cfg('cbtrw', { ep: 2 }); r = await call(A, 'cbtrw_sync'); ok(r.on && r.list.length === 1 && r.list[0].boxes === 1 && await pets(A) === 'xp_snow', '重置之後、打開：開放前就取好名字的人，進城時補發', r)
}
// ── 二、建立角色就發；通知；重送
await enlist('a@x.tw', { pets: ['xp_deer', 'xp_ginger'], boxes: 2 })
const A = await acct('A@X.tw')
{
    let r = await call(A, 'cbtrw_sync'); ok(r.on && r.list.length === 0 && await pets(A) === '', '還沒有角色：不發', r)
    r = await create(A); ok(r.ok && Object.keys(r).join() === 'ok,name', '取名成功，回應格式不變', r)
    ok(await pets(A) === 'xp_deer,xp_ginger' && await box(A) === 2, '建立角色的同時就發了：聖誕寵物＋寵物箱（信箱不分大小寫）')
    const ro = await roster('a@x.tw'); ok(ro.xmas_at && ro.xmas_to === A.u && !ro.cbt_at, '名單：B 已標記、A（限定寵物）沒有標記')
    r = await call(A, 'cbtrw_sync'); ok(r.list.length === 1 && r.list[0].wait === true && r.list[0].pet === null && r.list[0].pets.join() === 'xp_deer,xp_ginger' && r.list[0].boxes === 2, '進城：一則通知（拿到什麼、限定寵物之後補發）', r)
    const id = r.list[0].id
    r = await create(A); r = await call(A, 'cbtrw_sync'); ok(r.list.length === 1 && await box(A) === 2 && await notes(A) === 1, '取名重送、再查詢：不會再發，通知還是同一則')
    r = await call(A, 'cbtrw_sync', {}, PROD, dev()); ok(r._err || r.list.length === 1, '另一個裝置查詢：不會再發'); ok(await box(A) === 2, '箱子數量不變')
    const B0 = await acct('nobody@x.tw'); await create(B0); await call(B0, 'cbtrw_seen', { p_ids: [id] }); ok((await call(A, 'cbtrw_sync')).list.length === 1, '別人不能替我按「知道了」')
    r = await call(A, 'cbtrw_seen', { p_ids: [id] }); ok(r.ok && (await call(A, 'cbtrw_sync')).list.length === 0, '按過「知道了」：不再出現', r)
    r = await call(B0, 'cbtrw_sync'); ok(r.on && r.list.length === 0 && await notes(B0) === 0, '沒參加封測的 Google 玩家：什麼都沒有', r)
}
// ── 三、不能重複領：同一信箱的另一個帳號、刪除角色再建、再次重置、刪除帳號重新註冊
{
    const u2 = (await q1(`insert into auth.users (email) values ('a@x.tw') returning id`)).id, A2 = { u: u2, d: dev(), nm: 'HeroDup' }; await rpc(u2, 'account_bootstrap', {}, PROD, A2.d.sid, A2.d.ctx)
    let r = await create(A2); r = await call(A2, 'cbtrw_sync'); ok(await pets(A2) === '' && await box(A2) === 0 && !(r.list || []).some((x) => x.pets.length || x.boxes), '同一個信箱的第二個帳號：寵物與箱子不會再發', r)
    await db.query(`update public.profiles set name = null where id = $1`, [A.u]); await db.query(`delete from public.pets where user_id = $1`, [A.u]); await db.query(`delete from public.xmas_acct where user_id = $1`, [A.u])
    await create(A); ok(await pets(A) === '' && await box(A) === 0, '刪掉角色資料再建立：不會再發')
    const s = (await q1(`select public._season_reset('RESET EPOCH 2') r`)).r; ok(s.ok && s.to === 3 && (await q1(`select count(*)::int c from public.cbt_rw`)).c === 0 && (await roster('a@x.tw')).xmas_at, '再次重置：通知清空、名單的發放標記保留', { to: s.to })
    await create(A); ok(await pets(A) === '' && await box(A) === 0, '再次重置後重新建立角色：不會再發')
}
// ── 四、訪客、之後才綁定
await enlist('late@x.tw', { pets: ['xp_star'], boxes: 0 })
{
    const G = await acct(null); let r = await create(G); r = await call(G, 'cbtrw_sync'); ok(r.on && r.list.length === 0 && await notes(G) === 0, '訪客：什麼都沒有、也不打擾', r)
    await link(G.u, 'late@x.tw'); await db.query(`update auth.users set email_confirmed_at = null where id = $1`, [G.u])
    r = await call(G, 'cbtrw_sync'); ok(r.list.length === 0 && await pets(G) === '', '信箱還沒驗證：不發', r)
    await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [G.u])
    r = await call(G, 'cbtrw_sync'); ok(r.list.length === 1 && await pets(G) === 'xp_star', '建立角色之後才綁定 Google：進城時補發', r)
}
// ── 五、不列入發放：名單標記、停權、封測時是訪客
await enlist('gm@x.tw', { skip: 'role', pets: ['xp_star'], boxes: 9 }); await enlist('ban@x.tw', { pets: ['xp_star'], boxes: 9 }); await enlist('g2@x.tw', { google: false, pets: ['xp_star'] }); await enlist('only-a@x.tw', {}); await enlist('nodays@x.tw', { days: 0, boxes: 1 })
{
    const X = await acct('gm@x.tw'); await create(X); let r = await call(X, 'cbtrw_sync'); ok(r.list.length === 0 && await pets(X) === '', '名單標記不發放的帳號：沒有', r)
    const Y = await acct('ban@x.tw'); await db.query(`update public.profiles set banned = true, name = 'HeroBan' where id = $1`, [Y.u]); r = await call(Y, 'cbtrw_sync'); ok(r.reason === 'banned' && await pets(Y) === '' && (await q1(`select public._cbtrw_try($1, 'prod') r`, [Y.u])).r === false, '停權帳號：不發', r)
    const Z = await acct('g2@x.tw'); await create(Z); r = await call(Z, 'cbtrw_sync'); ok(r.list.length === 0 && await pets(Z) === '', '封測結束時沒有綁定 Google 的紀錄：不發', r)
    const W = await acct('only-a@x.tw'); await create(W); r = await call(W, 'cbtrw_sync'); ok(r.list.length === 1 && r.list[0].wait && r.list[0].pets.length === 0 && r.list[0].boxes === 0, '只有限定寵物的資格：通知「準備中」', r)
    const V = await acct('nodays@x.tw'); await create(V); r = await call(V, 'cbtrw_sync'); ok(r.list.length === 1 && !r.list[0].wait && r.list[0].boxes === 1, '兩項分開計算：只符合 B 的只拿 B', r)
}
// ── 六、限定寵物禮包日後設定好：已經建立角色的人自動補發一次
{
    const W = { u: await user('only-a@x.tw'), d: dev() }; await call(W, 'cbtrw_seen', { p_ids: (await qa(`select id from public.cbt_rw where user_id = $1`, [W.u])).map((r) => +r.id) })
    let r = await call(W, 'cbtrw_sync'); ok(r.list.length === 0 && await notes(W) === 1, '還沒設定：看過「準備中」之後不再打擾、也不會每次進城多一則', r)
    await cfg('cbt', { pack: ['cp_dog', 'cp_nope'] }); r = await call(W, 'cbtrw_sync'); ok(r.list.length === 0 && !(await roster('only-a@x.tw')).cbt_at, '禮包裡有一隻的寵物資料還沒上：不發、不標記', r)
    await cfg('cbt', { pack: ['cp_dog', 'cp_cat'] }); r = await call(W, 'cbtrw_sync')
    ok(r.list.length === 1 && r.list[0].pet === null && r.list[0].pack === true && !r.list[0].wait && await pets(W) === '' && (await pack(W)).k === null && (await roster('only-a@x.tw')).cbt_at, '設定好了：進城自動補發禮包，並通知一次', r)
    r = await call(W, 'cbtrw_sync'); ok(r.list.length === 1 && await notes(W) === 2 && (await qa(`select 1 from public.cbt_packs where user_id = $1`, [W.u])).length === 1, '再查詢：不會再發')
    r = await call(A, 'cbtrw_sync'); ok(r.list.some((x) => x.pack) && !(await pets(A)).includes('xp_'), '重置前領過 B 的人：這時只補 A，B 不會重發', r)
    await enlist('new@x.tw', { pets: ['xp_snow'], boxes: 1 }); const N = await acct('new@x.tw'); await create(N); ok(await pets(N) === 'xp_snow' && !!(await pack(N)) && await notes(N) === 1, '之後才建立角色的人：兩項一次發完、一則通知')
}
// ── 七、發放出錯：取名照常成功，錯誤有紀錄，下次進城補上（沒有發一半）
await enlist('err@x.tw', { pets: ['xp_snow'], boxes: 3 })
{
    await db.exec(`create function public.tt_fail() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$; create trigger tt_fail before insert or update on public.xmas_acct for each row execute function public.tt_fail()`)
    const E = await acct('err@x.tw'); let r = await create(E); ok(r.ok && await pets(E) === '' && !(await roster('err@x.tw')).xmas_at && (await q1(`select count(*)::int c from public.audit_log where action = 'cbt_grant_err' and target = $1`, [E.u])).c === 1, '發放途中出錯：取名成功、整筆退回、留下紀錄', r)
    await db.exec(`drop trigger tt_fail on public.xmas_acct; drop function public.tt_fail()`)
    r = await call(E, 'cbtrw_sync'); ok(r.list.length === 1 && await pets(E) === 'xp_snow' && !!(await pack(E)) && await box(E) === 3, '下次進城：完整補發', r)
}
// ── 八、Beta 站只有 Beta 的禮包、不碰名單；緊急狀態；操作權
{
    await enlist('t@x.tw', { pets: ['xp_star'], boxes: 5 }); const T = await acct('t@x.tw'); await db.query(`update public.profiles set role = 'tester', name = 'HeroT' where id = $1`, [T.u])
    let r = await call(T, 'cbtrw_sync', {}, BETA); ok(r.ok && r.list.length === 1 && r.list[0].pack && !r.list[0].pets.length && !(await roster('t@x.tw')).xmas_at && !(await roster('t@x.tw')).cbt_at && await pets(T, 'beta') === '' && (await pack(T, 'beta')).src === 'beta' && !(await pack(T)), 'Beta 的測試帳號：得到一份 Beta 的禮包，不碰名單與正式站的資料', r)
    await cfg('cbtrw', { on: { prod: 'all', beta: 'off' } }); r = await call(T, 'cbtrw_sync', {}, BETA); ok(r.on === false, 'Beta 關閉：什麼都沒有', r)
    await enlist('ops@x.tw', { boxes: 1 }); const O = await acct('ops@x.tw'); await db.query(`update public.profiles set name = 'HeroOps' where id = $1`, [O.u])
    await cfg('seat', { on: { prod: 'all', beta: 'off' } }); await call(O, 'seat_claim', {}); r = await call(O, 'cbtrw_sync', {}, PROD, dev()); ok(r._err && r.message === 'moved' && await box(O) === 0, '不是目前的操作裝置：拒絕、不發', r)
    r = await call(O, 'xmas_box_open', {}, PROD, dev()); ok(r._err && r.message === 'moved', '開寵物箱：不是目前的操作裝置也拒絕', r)
    await cfg('ops', { prod: { mode: 'emergency', pause: [] } }); r = await call(O, 'cbtrw_sync'); ok(r.reason === 'ops' && await box(O) === 0, '緊急狀態：先不發', r)
    r = await call(O, 'xmas_box_open'); ok(r.reason === 'ops', '緊急狀態：不能開寵物箱', r)
    await cfg('ops', { prod: { mode: 'normal', pause: [] } }); r = await call(O, 'cbtrw_sync'); ok(r.list.length === 1 && await box(O) === 1, '恢復後補發', r)
    await cfg('seat', { on: { prod: 'off', beta: 'off' } })
}
// ── 九、聖誕活動關閉：已持有的箱子照常打開，寵物照常使用、顯示、加成
{
    ok((await q1(`select v -> 'on' ->> 'prod' o from public.game_config where k = 'xmas'`)).o === 'off', '（這一段聖誕活動是關閉的）')
    const E = { u: await user('err@x.tw'), d: dev() }; let r = await call(E, 'xmas_info'); ok(r.on === false && r.box === 3 && r.odup === 'pts' && r.pets.own.xp_snow === 1, '活動資訊：關閉時也帶箱子數量與寵物', r)
    r = await call(E, 'xmas_box_open'); ok(r.ok && r.box === 2 && r.pets.own[r.k] && (!r.dup || r.dpts === 100), '活動關閉後開箱：成功', r)
    r = await call(E, 'pet_set', { p_k: 'xp_snow' }); ok(r.ok && r.pets.use === 'xp_snow' && r.pets.def.xp_snow.mag === 35 && r.pets.tok.length > 0, '帶上寵物：加成與展示憑證照常', { use: r.pets && r.pets.use })
    r = await call(A, 'pet_show_ok', { p_q: [[(await q1(`select name from public.profiles where id = $1`, [E.u])).name, 'xp_snow', r.pets.tok]] }); ok(JSON.stringify(r) === '[true]', '別人看得到：核對照常', r)
    r = await call(E, 'cbtpet_pick', { p_k: 'cp_dog' }); ok(r.ok && r.pets.own.cp_dog === 1, '活動關閉也能打開限定寵物禮包', r); r = await call(E, 'pet_set', { p_k: 'cp_dog' }); ok(r.ok && r.pets.use === 'cp_dog', '限定寵物也能帶上')
    ok((await call(E, 'xmas_buy', { p_id: 'pot_r', p_pick: null, p_rev: 1 })).reason === 'off' && (await call(E, 'xmas_donate', { p_n: 1 })).reason === 'off', '兌換與捐贈：關閉就是不能用')
    // 抽到重複的規則（待裁定）：預設 pts；new＝只抽還沒有的
    await db.query(`update public.game_config set v = jsonb_set(v, '{pet,odup}', '"new"') where k = 'xmas'`); await db.query(`delete from public.pets where user_id = $1 and k like 'xp%'`, [E.u]); await db.query(`update public.xmas_acct set box = 6 where user_id = $1`, [E.u])
    const got = []; for (let i = 0; i < 5; i++) got.push(await call(E, 'xmas_box_open')); ok(new Set(got.slice(0, 4).map((x) => x.k)).size === 4 && got.slice(0, 4).every((x) => !x.dup) && got[4].dup && got[4].dpts === 100, '改成 new：前四個箱子一定是四隻不同的，都有了才換點數', got.map((x) => x.k + (x.dup ? '*' : '')))
    await cfg('xmas', { on: { prod: 'all', beta: 'off' }, t0: '2020-01-01T00:00:00+08:00', t1: '2099-01-01T00:00:00+08:00', t2: '2099-01-02T00:00:00+08:00' })
    await db.query(`delete from public.pets where user_id = $1 and k <> 'xp_ginger'`, [E.u]); await db.query(`update public.xmas_acct set box = 40 where user_id = $1`, [E.u]); let d = 0; for (let i = 0; i < 40; i++) if ((await call(E, 'xmas_box_open')).dup) d++
    ok(d >= 36, '活動進行中：不受這個設定影響（照原本的機率，會重複）', d)
    await cfg('xmas', { on: { prod: 'off', beta: 'off' } })
    r = await call(E, 'xmas_box_open'); ok(r.reason === 'none', '開完了：不能再開', r)
}
// ── 十、權限
{
    const r = await q1(`select has_table_privilege('authenticated', 'public.cbt_rw', 'select') a, has_table_privilege('anon', 'public.cbt_rw', 'insert') b, has_function_privilege('anon', 'public.cbtrw_sync()', 'execute') c,
        (select count(*)::int from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('_cbtrw_live', '_cbtrw_try', '_cbt_grant', '_arena_close') and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))) f,
        (select count(*)::int from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like '%cbtrw%' and p.prosecdef and not coalesce(p.proconfig::text like '%search_path=%', false)) sp`)
    ok(!r.a && !r.b && !r.c && r.f === 0 && r.sp === 0, '用戶端讀不到通知表、不能直接呼叫發放函式；沒登入不能查詢', r)
    ok((await rpc(null, 'cbtrw_sync', {})).status !== 200 && (await rpc(A.u, '_cbt_grant', { p_uid: A.u, p_env: 'prod' })).status === 404, '沒登入、直接呼叫內部函式：拒絕')
    const sc = (await q1(`select public._season_scope() r`)).r; ok(sc.unknown.length === 0 && sc.wipe.includes('cbt_rw') && sc.keep.includes('cbt_roster'), '重置範圍：通知清除、名單保留')
}
console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
