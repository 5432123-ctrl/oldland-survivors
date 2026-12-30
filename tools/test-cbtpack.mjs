// 封測限定寵物禮包（旺財、黑喵二選一）的完整測試。
//   node tools/test-cbtpack.mjs [--db]（只跑伺服器）[--ui]（只跑頁面）[--shots 資料夾]      埠 54660／5660／9660～9663，只連本機
// 伺服器（PGlite＋schema.sql）：資格、每份名單只發一次、只能選一次、重送、設定不對時不發、和聖誕寵物互相獨立、寵物箱抽不到、重置、Beta 與內測服的驗收方式、設定可以重複套用、存檔不變。
// 頁面（真正的遊戲頁＋同一份資料庫）：領取畫面 → 打開 → 選擇 → 再確認 → 斷線查回真正結果 → 演出 → 出戰；之後再選；別人看得到；舊版頁面不出錯；Beta 站的驗收流程；村莊與戰場的畫法；四種畫面大小不超出。
// 沒涵蓋：真正的多連線並發（tools/test-p0-g-concurrency.mjs）、實體手機。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
const argv = process.argv.slice(2), SHOTS = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : ''
let bad = 0, n = 0; const ok = (v, t, x) => { n++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))); if (!v) bad++ }
const file = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PROD = 'prod.382.1', BETA = 'beta.382.1', OLD = '9a9b8a3' // OLD：這個功能之前的版本（舊頁面測試用）

if (!argv.includes('--ui')) {
    const { db, rpc, user, anon } = await (await import('./pg-mock.mjs')).boot(), q1 = async (s, a) => (await db.query(s, a)).rows[0], qa = async (s, a) => (await db.query(s, a)).rows
    const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
    const call = async (U, fn, a = {}, ch = PROD, d = U.d) => { const r = await rpc(U.u, fn, a, ch, d.sid, d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
    const cfg = (k, o) => db.query(`insert into public.game_config (k, v) values ($1, $2::jsonb) on conflict (k) do update set v = game_config.v || excluded.v`, [k, JSON.stringify(o)])
    const val = async (k) => (await q1(`select v from public.game_config where k = $1`, [k])).v
    const own = async (U, env = 'prod') => (await qa(`select k from public.pets where user_id = $1 and env = $2 order by k`, [U.u, env])).map((r) => r.k).join()
    const pk = (U, env = 'prod') => q1(`select src, k, roster, picked_at from public.cbt_packs where user_id = $1 and env = $2`, [U.u, env])
    const roster = (m) => q1(`select * from public.cbt_roster where email = $1 order by frozen_at, user_id limit 1`, [m])
    const enlist = (m, o = {}) => db.query(`insert into public.cbt_roster (user_id, email, google, role, skip, days, pets, boxes) values (gen_random_uuid(), $1, $2, 'player', $3, $4, $5, $6)`, [m, o.google !== false, o.skip || null, o.days ?? 3, o.pets || [], o.boxes || 0])
    let k = 0; const acct = async (m) => { const U = { u: m ? await user(m) : await anon(), d: dev(), nm: 'Pack' + (++k) }; await rpc(U.u, 'account_bootstrap', {}, PROD, U.d.sid, U.d.ctx); return U }
    const create = (U) => call(U, 'claim_name', { p_name: U.nm })
    const fails = async (s) => { try { await db.exec(s); return '' } catch (e) { try { await db.exec('rollback') } catch (_) { } return String(e.message) } }

    // ── 設定：能力和既有的藍色寵物相同；重複套用不覆蓋
    let p = await val('pets'); ok(['cp_dog', 'cp_cat'].every((x) => JSON.stringify(p[x]) === JSON.stringify(p.xp_snow)) && p.xp_snow.q === 2 && p.xp_snow.mag === 35, '旺財、黑喵：藍色、拾取範圍 +35%，和雪糰完全相同', p)
    ok((await val('cbt')).pack.join() === 'cp_dog,cp_cat' && !Object.keys((await val('xmas')).pet.odds).some((x) => x.startsWith('cp_')), '禮包是這兩隻；聖誕寵物箱的抽獎名單裡沒有')
    await db.query(`update public.game_config set v = (v - 'cp_dog' - 'cp_cat') || '{"xp_star":{"q":4,"mag":77}}' where k = 'pets'`); await db.query(`update public.game_config set v = '{"note":"舊的設定"}' where k = 'cbt'`)
    await db.exec(file('schema.sql')); p = await val('pets'); let c = await val('cbt'); ok(p.cp_dog.mag === 35 && p.cp_cat.mag === 35 && p.xp_star.mag === 77 && c.pack.length === 2 && c.note === '舊的設定', '既有的資料庫：只補缺的，不覆蓋其他值', { p, c })
    await db.query(`update public.game_config set v = jsonb_set(v, '{cp_dog,mag}', '36') where k = 'pets'`); await db.exec(file('schema.sql')); ok((await val('pets')).cp_dog.mag === 36, '再套一次：後台改過的數值不會被改回來'); await cfg('pets', { cp_dog: { q: 2, mag: 35 } })
    for (const x of ['xmas', 'seat']) await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}') where k = $1`, [x])

    // ── 發放：重置前不發；重置後建立角色就發
    await enlist('a@x.tw', { pets: ['xp_deer'], boxes: 2 }); const A = await acct('A@x.tw'); await cfg('cbtrw', { on: { prod: 'all', beta: 'tester' }, ep: 2 }); await create(A)
    let r = await call(A, 'cbtrw_sync'); ok(r.on === false && !(await pk(A)), '還沒重置：不發禮包', r)
    await db.query(`update public.game_config set v = '2' where k = 'epoch'`)
    r = await call(A, 'cbtrw_sync'); ok(r.on && r.list.length === 1 && r.list[0].pack === true && r.list[0].pet === null && r.list[0].pets.join() === 'xp_deer' && r.list[0].boxes === 2 && r.pack.k === null && r.pack.ks.join() === 'cp_dog,cp_cat', '重置後：禮包和聖誕寵物一次到，一則通知', r)
    let ro = await roster('a@x.tw'); ok(ro.cbt_at && ro.cbt_to === A.u && ro.cbt_pet === null && (await pk(A)).src === 'roster' && await own(A) === 'xp_deer', '名單標記已發、還沒選；沒選之前不會先給任何一隻')
    await call(A, 'cbtrw_sync'); r = await call(A, 'cbtrw_sync'); ok(r.list.length === 1 && (await qa(`select 1 from public.cbt_packs where user_id = $1`, [A.u])).length === 1, '再查詢：不會多發')
    r = await call(A, 'xmas_info'); ok(r.on === false && r.pets.pack.ks.length === 2 && r.pets.pack.k === null, '聖誕活動關閉時，寵物資料照樣帶著沒開的禮包', r.pets)

    // ── 選擇
    await db.query(`insert into public.saves (user_id, data, rev) values ($1, '{"gold":123}', 7) on conflict (user_id) do nothing`, [A.u]); const sv = async () => JSON.stringify(await qa(`select * from public.saves where user_id = $1`, [A.u])), dia = async () => JSON.stringify(await qa(`select * from public.dia_log where user_id = $1`, [A.u])), s0 = await sv(), d0 = await dia()
    for (const x of ['xp_snow', 'cp_nope', '', null, 'CP_DOG']) { r = await call(A, 'cbtpet_pick', { p_k: x }); if (r.ok || r.reason !== 'bad') ok(false, '不在禮包裡的一律拒絕', { x, r }) } ok(!(await pk(A)).k && await own(A) === 'xp_deer', '不在禮包裡的（含聖誕寵物、空值）：拒絕，禮包還在')
    r = await call(A, 'cbtpet_pick', { p_k: 'cp_cat' }); ok(r.ok && r.k === 'cp_cat' && !r.again && r.pets.own.cp_cat === 1 && !r.pets.own.cp_dog && r.pets.pack.k === 'cp_cat' && r.pets.use == null, '選黑喵：成立，馬上看得到', r)
    r = await call(A, 'cbtpet_pick', { p_k: 'cp_cat' }); ok(r.ok && r.again && r.k === 'cp_cat', '重送同一隻：回傳原本的結果', r)
    r = await call(A, 'cbtpet_pick', { p_k: 'cp_dog' }); ok(!r.ok && r.reason === 'picked' && r.k === 'cp_cat' && await own(A) === 'cp_cat,xp_deer', '再選另一隻：拒絕，並說明已經選了哪一隻', r)
    ro = await roster('a@x.tw'); const log = await qa(`select detail from public.audit_log where action = 'cbt_pick' and target = $1`, [A.u]); ok(ro.cbt_pet === 'cp_cat' && log.length === 1 && log[0].detail.k === 'cp_cat' && +(await q1(`select n from public.pets where user_id = $1 and k = 'cp_cat'`, [A.u])).n === 1, '名單記下選擇、稽核一筆、寵物一隻', { ro, log })
    ok(await sv() === s0 && await dia() === d0 && (await q1(`select box from public.xmas_acct where user_id = $1 and env = 'prod'`, [A.u])).box === 2, '存檔與版次、鑽石、寵物箱都沒有變')
    r = await call(A, 'pet_set', { p_k: 'cp_cat' }); const tok = r.pets.tok; ok(r.ok && r.pets.use === 'cp_cat' && /^[0-9a-f]{16}$/.test(tok) && r.pets.def.cp_cat.mag === 35, '出戰：成立，有給別人核對用的憑證', r)
    const B = await acct('b@x.tw'); await create(B); r = await call(B, 'pet_show_ok', { p_q: [[A.nm, 'cp_cat', tok], [A.nm, 'cp_dog', tok], [A.nm, 'cp_cat', 'a'.repeat(16)]] }); ok(JSON.stringify(r) === '[true,false,false]', '別人核對：真的才看得到，換一隻或亂填都不行', r)

    // ── 沒有資格的人
    r = await call(B, 'cbtrw_sync'); ok(r.on && r.list.length === 0 && r.pack === null && (await call(B, 'cbtpet_pick', { p_k: 'cp_dog' })).reason === 'none' && (await call(B, 'xmas_info')).pets.pack === null, '沒參加封測：沒有禮包，也不能選', r)
    const G = await acct(null); await create(G); r = await call(G, 'cbtrw_sync'); ok(r.list.length === 0 && !(await pk(G)) && (await call(G, 'cbtpet_pick', { p_k: 'cp_dog' })).reason === 'none', '訪客：沒有禮包')
    for (const [m, o, t] of [['skip@x.tw', { skip: 'role' }, '測試帳號（名單標記不發放）'], ['g2@x.tw', { google: false }, '封測時沒有綁定 Google'], ['nd@x.tw', { days: 0, boxes: 1 }, '沒有登入紀錄']]) { await enlist(m, o); const U = await acct(m); await create(U); await call(U, 'cbtrw_sync'); ok(!(await pk(U)) && (await call(U, 'cbtpet_pick', { p_k: 'cp_dog' })).reason === 'none', t + '：沒有禮包') }
    await enlist('ban@x.tw'); const N = await acct('ban@x.tw'); await create(N); await db.query(`update public.profiles set banned = true where id = $1`, [N.u]); r = await call(N, 'cbtpet_pick', { p_k: 'cp_dog' }); ok(r.reason === 'banned' && !(await pk(N)).k, '停權：不能選，禮包保留', r)
    ok((await rpc(null, 'cbtpet_pick', { p_k: 'cp_dog' })).status !== 200, '沒登入：不能呼叫')

    // ── 不能多領：重複的信箱、同信箱第二個帳號、換信箱、刪角色、刪帳號、再次重置
    await enlist('dup@x.tw'); await enlist('dup@x.tw'); const D = await acct('dup@x.tw'); await create(D); await call(D, 'cbtpet_pick', { p_k: 'cp_dog' }); r = await call(D, 'cbtrw_sync'); const dr = await qa(`select cbt_at, cbt_to, cbt_pet from public.cbt_roster where email = 'dup@x.tw'`)
    ok(dr.length === 2 && dr.every((x) => x.cbt_at) && dr.filter((x) => x.cbt_to).length === 1 && await own(D) === 'cp_dog', '同一個信箱在名單上有兩列：只發一份', dr)
    const d2 = { u: (await q1(`insert into auth.users (email) values ('dup@x.tw') returning id`)).id, d: dev(), nm: 'PackD2' }; await rpc(d2.u, 'account_bootstrap', {}, PROD, d2.d.sid, d2.d.ctx); await create(d2); await call(d2, 'cbtrw_sync'); ok(!(await pk(d2)), '同一個信箱的第二個帳號：沒有')
    await enlist('c1@x.tw'); await enlist('c2@x.tw'); const C = await acct('c1@x.tw'); await create(C); await call(C, 'cbtpet_pick', { p_k: 'cp_dog' }); await db.query(`update auth.users set email = 'c2@x.tw' where id = $1`, [C.u]); await call(C, 'cbtrw_sync')
    ok((await qa(`select 1 from public.cbt_packs where user_id = $1`, [C.u])).length === 1 && (await call(C, 'cbtpet_pick', { p_k: 'cp_cat' })).reason === 'picked' && !(await roster('c2@x.tw')).cbt_at, '換成另一個也有資格的信箱：同一個帳號不會有第二份，那個信箱的資格保留')
    await db.query(`update public.profiles set name = null where id = $1`, [A.u]); await create(A); await call(A, 'cbtrw_sync'); ok((await call(A, 'cbtpet_pick', { p_k: 'cp_dog' })).reason === 'picked', '刪除角色再建立：不會有新的禮包')
    r = (await q1(`select public._season_reset('RESET EPOCH 2') r`)).r; ok(r.ok && Object.keys(r.left).length === 0 && (await q1(`select count(*)::int c from public.cbt_packs`)).c === 0 && (await roster('a@x.tw')).cbt_pet === 'cp_cat' && (await roster('a@x.tw')).cbt_at, '再次重置：禮包清空，名單與選擇紀錄保留')
    await create(A); r = await call(A, 'cbtrw_sync'); ok(r.on && r.list.length === 0 && !(await pk(A)) && (await call(A, 'cbtpet_pick', { p_k: 'cp_dog' })).reason === 'none', '再次重置之後：已經發過的不會再發', r)
    await enlist('del@x.tw'); const X = await acct('del@x.tw'); await create(X); await db.query(`delete from auth.users where id = $1`, [X.u]).catch(() => { }); const X2 = await acct('del@x.tw'); await create(X2); await call(X2, 'cbtrw_sync'); ok(!(await pk(X2)) || X2.u === X.u, '刪除帳號重新註冊：不會再發')

    // ── 兩項獨立；設定不對時不發
    await db.query(`update public.game_config set v = '{"pack":["cp_dog"]}' where k = 'cbt'`); await enlist('w@x.tw', { pets: ['xp_star'], boxes: 1 }); const W = await acct('w@x.tw'); await create(W); r = await call(W, 'cbtrw_sync')
    ok(r.list[0].wait && !r.list[0].pack && await own(W) === 'xp_star' && !(await roster('w@x.tw')).cbt_at, '禮包內容不是剛好兩隻：聖誕寵物照發，禮包不發也不標記', r)
    for (const v of ['{"pack":["cp_dog","cp_dog"]}', '{"pack":"cp_dog"}', '{}', '{"pack":["cp_dog","cp_cat","xp_snow"]}']) { await db.query(`update public.game_config set v = $1::jsonb where k = 'cbt'`, [v]); await call(W, 'cbtrw_sync'); if (await pk(W)) ok(false, '設定錯誤時不發', v) }
    await db.query(`update public.game_config set v = '{"pack":["cp_dog","cp_cat"]}' where k = 'cbt'`); r = await call(W, 'cbtrw_sync'); ok(r.list.some((x) => x.pack) && (await pk(W)).k === null && await own(W) === 'xp_star', '設定改好：自動補發，聖誕寵物不會重發', r)
    ok((await call(W, 'xmas_box_open')).ok && (await pk(W)).k === null, '禮包沒開：寵物箱照常開')
    await enlist('only@x.tw', { days: 3 }); const O = await acct('only@x.tw'); await create(O); r = await call(O, 'cbtrw_sync'); ok(r.list[0].pack && r.list[0].pets.length === 0 && r.list[0].boxes === 0, '只有限定寵物資格的人：只有禮包', r)

    // ── 聖誕寵物箱不受影響：抽不到、也不會因為有限定寵物就當成「四隻都有」
    await call(W, 'cbtpet_pick', { p_k: 'cp_dog' }); await db.query(`update public.game_config set v = jsonb_set(v, '{pet,odup}', '"new"') where k = 'xmas'`); await db.query(`delete from public.pets where user_id = $1 and k like 'xp%'`, [W.u]); await db.query(`update public.xmas_acct set box = 5 where user_id = $1`, [W.u])
    const got = []; for (let i = 0; i < 5; i++) got.push(await call(W, 'xmas_box_open')); ok(new Set(got.slice(0, 4).map((x) => x.k)).size === 4 && got.every((x) => /^xp_/.test(x.k)) && !got[3].dup && got[4].dup, '寵物箱：四隻聖誕寵物照原本的規則，抽不到限定寵物', got.map((x) => x.k))

    // ── 維護、緊急狀態、操作權
    await cfg('ops', { prod: { mode: 'emergency', pause: [] } }); r = await call(O, 'cbtpet_pick', { p_k: 'cp_dog' }); ok(r.reason === 'ops' && !(await pk(O)).k, '緊急狀態：先不能選，禮包保留', r); await cfg('ops', { prod: { mode: 'normal', pause: [] } })
    await cfg('seat', { on: { prod: 'all', beta: 'off' } }); await call(O, 'seat_claim', {}); r = await call(O, 'cbtpet_pick', { p_k: 'cp_dog' }, PROD, dev()); ok(r._err && r.message === 'moved' && !(await pk(O)).k, '不是目前的操作裝置：拒絕', r); await cfg('seat', { on: { prod: 'off', beta: 'off' } })
    r = await call(O, 'cbtpet_pick', { p_k: 'cp_dog' }, PROD, dev()); ok(r.ok, '沒有期限：之後在另一台裝置照樣可以選', r)

    // ── Beta 驗收
    const T = await acct('t@x.tw'); await db.query(`update public.profiles set role = 'tester', name = 'PkT' where id = $1`, [T.u]); await enlist('t@x.tw')
    r = await call(T, 'cbtrw_sync', {}, BETA); ok(r.on && r.list.length === 1 && r.list[0].pack && r.pack.k === null && (await pk(T, 'beta')).src === 'beta' && !(await pk(T)) && !(await roster('t@x.tw')).cbt_at, 'Beta：測試帳號進城得到 Beta 的禮包，名單與正式站不動', r)
    r = await call(T, 'cbtpet_pick', { p_k: 'cp_dog' }, BETA); ok(r.ok && await own(T, 'beta') === 'cp_dog' && await own(T) === '', 'Beta：真的可以選，只寫 Beta 的資料', r)
    r = await call(T, 'cbtrw_sync', {}, BETA); ok(r.list.length === 1 && r.pack.k === 'cp_dog', 'Beta：不會再發第二份')
    await call(T, 'pet_set', { p_k: 'cp_dog' }, BETA); await db.query(`insert into public.pets (user_id, env, k, src) values ($1, 'beta', 'xp_snow', 'xmas')`, [T.u]); r = await call(T, 'cbtpet_test', {}, BETA); ok(r.ok && await own(T, 'beta') === 'xp_snow' && !(await pk(T, 'beta')), 'Beta 重來工具：只清限定寵物與禮包，聖誕寵物留著', r)
    r = await call(T, 'cbtrw_sync', {}, BETA); ok(r.list.length === 1 && r.pack.k === null, 'Beta：重新得到一份')
    ok((await call(T, 'cbtpet_test', {})).reason === 'off' && (await call(B, 'cbtpet_test', {}, BETA)).reason === 'off', '重來工具：正式站與一般玩家都不能用')
    r = await call(B, 'cbtrw_sync', {}, BETA); ok(!(await pk(B, 'beta')), '一般玩家用 Beta 標頭：沒有 Beta 的禮包', r)
    await db.query(`update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"') where k = 'xmas'`); await call(T, 'cbtpet_pick', { p_k: 'cp_cat' }, BETA); r = await call(T, 'xmas_test', { p_what: 'reset' }, BETA); ok(!(await pk(T, 'beta')) && await own(T, 'beta') === '', '既有的 Beta 重置工具也一併清掉禮包', r); await db.query(`update public.game_config set v = jsonb_set(v, '{on,beta}', '"off"') where k = 'xmas'`)

    // ── 內測服：沒有自動發放，用 SQL 檔指定角色
    await cfg('cbtrw', { on: { prod: 'off', beta: 'tester' } }); const F = file('launch/internal/11-cbtpack.sql'), J = await acct('j@x.tw'); await create(J)
    ok((await call(J, 'cbtrw_sync')).on === false && /還沒有填角色名稱/.test(await fails(F)), '內測服：沒發的人什麼都沒有；範本沒填名稱就停下來')
    ok(/找不到這些角色/.test(await fails(F.replace("'在這裡填角色名稱'", `'${J.nm}', '不存在的人'`))) && !(await pk(J)), '有一個名稱找不到：全部不發')
    const go = F.replace("'在這裡填角色名稱'", `'${J.nm}'`); let er = await fails(go) || await fails(go); r = await call(J, 'cbtrw_sync'); ok(!er && r.on && r.list.length === 1 && r.list[0].pack && r.pack.k === null && (await pk(J)).src === 'gm', '發給指定角色；執行兩次也只有一份，進城看得到通知', er || r)
    r = await call(J, 'cbtpet_pick', { p_k: 'cp_dog' }); ok(r.ok, '內測服：可以選', r); await fails(go); ok((await call(J, 'cbtpet_pick', { p_k: 'cp_cat' })).reason === 'picked', '選完再執行一次：不會重來'); await call(J, 'cbtrw_seen', { p_ids: (await call(J, 'cbtrw_sync')).list.map((x) => x.id) }); ok((await call(J, 'cbtrw_sync')).on === false, '看過之後回到原本的樣子')
    await db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`); const c0 = (await q1(`select count(*)::int c from public.cbt_packs`)).c; er = await fails(F.replace("'在這裡填角色名稱'", `'${B.nm}'`)); ok(/公開測試服/.test(er) && (await q1(`select count(*)::int c from public.cbt_packs`)).c === c0, '公開測試服的資料庫：停下來，什麼都不改', er)

    // ── 開服設定
    await db.query(`update public.game_config set v = '{}' where k = 'cbt'`); await db.query(`update public.game_config set v = v - 'cp_cat' where k = 'pets'`); er = await fails(file('launch/cfg-g.sql')); ok(!er && (await val('cbt')).pack.length === 2 && (await val('pets')).cp_cat.mag === 35 && (await val('cbtrw')).on.prod === 'all', 'cfg-g：缺的補上', er)
    const chk = async (f, i) => (await db.exec(file('launch/' + f))).find((x) => x.rows && x.rows.length && 'item' in x.rows[0]).rows.find((x) => +x.n === i); ok((await chk('cfg-g-check.sql', 14)).ok === true && (await chk('cfg-z-check.sql', 53)).ok === true, 'cfg-g-check 14、cfg-z-check 53：通過')
    await cfg('cbt', { pack: ['cp_dog', 'xp_snow'] }); ok(/禮包的內容不對/.test(await fails(file('launch/cfg-g.sql'))) && (await chk('cfg-g-check.sql', 14)).ok === false && (await chk('cfg-z-check.sql', 53)).ok === false, '禮包內容不對：cfg-g 停下來，兩份核對都抓得到'); await cfg('cbt', { pack: ['cp_dog', 'cp_cat'] })
    await cfg('pets', { cp_dog: { q: 2, mag: 60 } }); ok((await chk('cfg-z-check.sql', 53)).ok === false, '能力被改大：核對抓得到')

    // ── 權限
    r = await q1(`select has_table_privilege('authenticated', 'public.cbt_packs', 'select') a, has_table_privilege('anon', 'public.cbt_packs', 'insert') b, (select relrowsecurity from pg_class where oid = 'public.cbt_packs'::regclass) c, has_function_privilege('anon', 'public.cbtpet_pick(text)', 'execute') d,
        (select count(*)::int from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('_cbt_pack_ks', '_cbt_pack_view', '_cbt_pack_reset') and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))) f`)
    ok(!r.a && !r.b && r.c && !r.d && r.f === 0, '用戶端讀不到禮包表、不能呼叫內部函式', r)
    await db.close()
}
if (argv.includes('--db')) { console.log(`\n${n - bad}/${n} 通過`); process.exit(bad ? 1 : 0) }

// ── 頁面
const { evaluate } = await import('./cdp.mjs'), { boot, sleep } = await import('./page-boot.mjs')
let P, Q2, Q3; const b2err = []
try {
    const db = 54660, SQL = async (q) => { const r = await fetch(`http://localhost:${db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }), j = await r.json(); if (!r.ok) throw new Error(j.message + '\n' + q.slice(0, 160)); return j }
    const PREP = [`insert into public.game_config (k, v) values ('spec', '{"key":"k-test"}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v`, `update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}') where k in ('pvp', 'xmas')`,
        `update public.game_config set v = '2' where k = 'epoch'`, `update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"ep":2}' where k = 'cbtrw'`, `insert into public.cbt_roster (user_id, email, google, role, days, pets, boxes) values (gen_random_uuid(), 'vet@example.com', true, 'player', 4, '{xp_snow}', 0)`]
    P = await boot({ ports: { db, web: 5660, cdp: 9660 }, limit: 420000, wait: 60000, touch: true, w: 1280, h: 720, name: '封測老兵', signIn: `(window.OLAccount.signIn(), 1)`, before: async () => { for (const s of PREP) await SQL(s); await fetch(`http://localhost:${db}/__email?email=vet@example.com`) } })
    const e = (x) => evaluate(P.c, x), { until } = P, vp = async (w, h) => { await P.c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 900 }); await sleep(500) }
    const shot = async (nm, c = P.c) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, nm + '.png'), Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')) }
    const vis = (s) => `(() => { const a = document.querySelector('${s}'); return !!a && a.getClientRects().length > 0 })()`, txt = (s) => e(`(document.querySelector('${s}') || {}).innerText || ''`), click = (s) => e(`(document.querySelector('${s}').click(), 1)`)
    // 視窗在畫面內；裡面每個看得到的按鈕都在畫面內、真的點得到、高度夠；文字沒有被切掉
    const fit = (s) => e(`(() => { const a = document.querySelector('${s}'); if (!a) return '沒有這個元素'; const r = a.getBoundingClientRect(), z = []; if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) z.push('視窗超出 ' + [r.left, r.top, r.right, r.bottom].map(Math.round))
        const ov = a.querySelector('.ov'); for (const b of (ov || a).querySelectorAll('button')) { const q = b.getBoundingClientRect(); if (!q.width) continue; if (q.bottom > innerHeight + 1 || q.top < -1) z.push('按鈕超出 ' + b.innerText); if (!b.disabled) { const t = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); if (!t || !b.contains(t)) z.push('點不到 ' + b.innerText) } if (q.height < 34 && !b.classList.contains('wx')) z.push('太小 ' + b.innerText + ' ' + q.height) }
        for (const t of (ov || a).querySelectorAll('b,p,span')) if (t.innerText.trim() && t.scrollWidth > t.clientWidth + 2 && getComputedStyle(t).display !== 'inline') z.push('文字超出 ' + t.innerText.slice(0, 20)); return z.join('；') })()`)
    const SIZES = [['pc', 1280, 720], ['pcfhd', 1920, 1080], ['m', 390, 844], ['ml', 844, 390]], each = async (sel, nm, extra) => { for (const [t, w, h] of SIZES) { await vp(w, h); const f = await fit(sel); ok(f === '' && (!extra || await e(extra)), `${nm}：${w}×${h} 完整顯示`, f); await sleep(250); await shot(`${nm}-${t}`) } await vp(1280, 720) }
    const quiet = `(() => { window.__err = []; addEventListener('error', (x) => __err.push(x.message)); addEventListener('unhandledrejection', (x) => __err.push(String(x.reason && x.reason.message || x.reason))); const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard,#gtt,#fdlg').forEach((x) => x.remove())
        window.__rpc = []; window.__cut = {}; const f = window.fetch; window.fetch = function (u) { const m = /rpc\\/(\\w+)/.exec(String(u && u.url || u)), c = m && __cut[m[1]]; if (m) __rpc.push(m[1]); if (c === 'pre') return Promise.reject(new TypeError('Failed to fetch')); const r = f.apply(this, arguments); return c === 'post' ? r.then(() => { throw new TypeError('Failed to fetch') }) : c > 0 ? r.then((x) => new Promise((y) => setTimeout(() => y(x), c))) : r }; return 1 })()`
    const cnt = (f) => e(`window.__rpc.filter((x) => x === '${f}').length`), me = (await SQL(`select id from public.profiles where name = '封測老兵'`))[0].id, mine = async () => (await SQL(`select (select k from public.cbt_packs) k, (select string_agg(k, ',' order by k) from public.pets where user_id = '${me}') p`))[0]
    await e(quiet); await vp(1280, 720); await until(vis('#cbtrw'))
    let t = await txt('#cbtrw'); ok(/封測限定寵物禮包/.test(t) && /打開禮包/.test(t) && /聖誕寵物/.test(t) && !/準備中/.test(t) && (await mine()).k === null, '進城：封測獎勵畫面有禮包與「打開禮包」', t); await each('#cbtrw .cw', '1-reward')
    // 第一次發放時的順序問題：同時送出的寵物查詢是發放之前的內容，而且比較晚回來
    await click('#cbtrw .bt [data-a="x"]'); await sleep(800); await SQL(`update public.cbt_rw set seen_at = null where user_id = '${me}'`); await e(`(() => { const g = window.__game, f = window.fetch; let n = 0; window.fetch = function (u) { const r = f.apply(this, arguments); return /rpc\\/xmas_info/.test(String(u && u.url || u)) && !n++ ? r.then((x) => x.json()).then((j) => new Promise((y) => { delete j.pets.pack; setTimeout(() => y(new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } })), 1500) })) : r }
        delete g.XMAS.X.pets.pack; g.XMAS.poll(true); g.CBTRW.R.done = false; g.CBTRW.town(); return 1 })()`); await sleep(4000); ok(await e(`window.__game.XMAS.packOpen()`), '禮包剛發放、寵物資料晚一步回來是舊的：幾秒內自動補讀，禮包入口還在'); await until(vis('#cbtrw'))
    // 先關掉，之後從裝備視窗打開
    await click('#cbtrw .bt [data-a="x"]'); ok(!await e(vis('#cbtrw')), '可以之後再打開'); await click('#btnEquip'); await sleep(500); t = await txt('#eqPet'); ok(/禮包/.test(t) && /寵物/.test(t), '裝備視窗：「寵物」有禮包未開的標記', t); await shot('2-equip-pc'); await vp(390, 844); await shot('2-equip-m'); await vp(1280, 720)
    await click('#eqPet'); await until(vis('#xms .xpack')); t = await txt('#xms'); ok(/封測限定寵物禮包/.test(t) && !/旺財\n|未獲得[^]*旺財/.test(t.replace(/旺財、黑喵，選一隻帶走/, '')) && await e(`document.querySelectorAll('#xms .xpets > *').length`) === 4, '寵物視窗：禮包在最上面；還沒有的限定寵物不列出來', t); await each('#xms .win', '3-pets')
    // 選擇
    await click('#xms [data-a="pack"]'); await until(vis('#cbtpk')); t = await txt('#cbtpk'); ok(/旺財/.test(t) && /黑喵/.test(t) && (t.match(/藍色寵物/g) || []).length === 2 && (t.match(/拾取範圍 \+35%/g) || []).length === 2 && /只能選一次/.test(t), '選擇畫面：兩隻的名稱、品質、能力', t)
    ok(await e(`document.querySelector('#cbtpk [data-a="ask"]').disabled`), '還沒點寵物：不能按領取'); await sleep(600); await each('#cbtpk .pw', '4-choose', `(() => { const c = [...document.querySelectorAll('#cbtpk .c')].map((x) => x.getBoundingClientRect()); return c.length === 2 && Math.abs(c[0].top - c[1].top) < 2 && c.every((r) => r.top >= 0 && r.bottom <= innerHeight) })()`)
    const anim = `getComputedStyle(document.querySelector('#cbtpk .c .sp')).backgroundPositionX`, a0 = await e(anim); await sleep(400); ok(await e(anim) !== a0, '預覽會動')
    await click('#cbtpk .c[data-k="cp_cat"]'); await sleep(200); ok(/選擇黑喵/.test(await txt('#cbtpk .bt')), '點黑喵：選中'); await click('#cbtpk .c[data-k="cp_dog"]'); await sleep(300); ok(await e(`document.querySelectorAll('#cbtpk .c.on').length === 1`) && /選擇旺財/.test(await txt('#cbtpk .bt')), '改點旺財：換過來'); await each('#cbtpk .pw', '5-picked')
    await click('#cbtpk [data-a="ask"]'); await sleep(200); t = await txt('#cbtpk .ov'); ok(/帶旺財走嗎/.test(t) && /只能選一次/.test(t) && /不能更換/.test(t) && await cnt('cbtpet_pick') === 0, '再確認一次，這時還沒送出', t); await each('#cbtpk .pw', '6-confirm')
    await click('#cbtpk [data-a="back"]'); ok(!await e(vis('#cbtpk .ov')), '再想想：回到選擇'); await click('#cbtpk [data-a="ask"]')
    // 送出前斷線：查到還沒領到 → 再按一次；送出後斷線＋查詢也斷線 → 不確定 → 重新確認
    await e(`(__cut = { cbtpet_pick: 'pre' }, 1)`); await click('#cbtpk [data-a="sure"]'); await until(`/剛才沒有領到/.test(document.querySelector('#cbtpk .er').innerText)`); ok((await mine()).k === null && !/成為你的夥伴/.test(await txt('#cbtpk')), '沒送到伺服器：查過之後說沒有領到，可以再按')
    await e(`(__cut = { cbtpet_pick: 'post', xmas_info: 'pre' }, 1)`); await click('#cbtpk [data-a="sure"]'); await until(`window.__game.CBTRW.P.st === 'unsure'`); t = await txt('#cbtpk .ov'); ok((await mine()).k === 'cp_dog' && /還不確定/.test(t) && !/成為你的夥伴/.test(t), '伺服器收到了但回應斷掉、又查不到：說還不確定，不顯示成功', t); await each('#cbtpk .pw', '7-unsure')
    await click('#cbtpk [data-a="chk"]'); await sleep(500); ok(await e(`window.__game.CBTRW.P.st`) === 'unsure' && /還是連不上/.test(await txt('#cbtpk .ov')), '還沒恢復：仍然不確定')
    await e(`(__cut = {}, 1)`); await click('#cbtpk [data-a="chk"]'); await until(`window.__game.CBTRW.P.st === 'done'`); t = await txt('#cbtpk .ov'); ok(/旺財成為你的夥伴/.test(t) && /讓牠出戰/.test(t) && (await mine()).p === 'cp_dog,xp_snow', '恢復連線：查到真正的結果才演出', t); await sleep(1000); await each('#cbtpk .pw', '8-done')
    await e(`(__cut = { pet_set: 'pre' }, 1)`); await click('#cbtpk [data-a="use"]'); await sleep(600); ok(/沒有成功出戰/.test(await txt('#cbtpk .ov')), '出戰失敗：照實說'); await e(`(__cut = {}, 1)`); await click('#cbtpk [data-a="use"]'); await until(`!document.querySelector('#cbtpk')`); ok(await e(`window.__game.XMAS.X.pets.use`) === 'cp_dog' && await e(`window.__game.XMAS.mag()`) === 0.35, '讓牠出戰：成立，拾取範圍 +35%')
    await e(`(window.__game.XMAS.openPets(), 1)`); await until(vis('#xms .xpets')); await sleep(500); t = await txt('#xms'); ok(!await e(vis('#xms .xpack')) && /旺財/.test(t) && !/黑喵/.test(t) && /已擁有 2／5/.test(t), '寵物視窗：旺財出戰中，禮包消失，沒選的那隻不出現', t); await each('#xms .win', '9-owned'); await e(`(window.__game.XMAS.close(), 1)`)
    // 連點、別的裝置先選了
    await SQL(`update public.cbt_packs set k = null, picked_at = null`); await SQL(`delete from public.pet_use`); await SQL(`delete from public.pets where k like 'cp%'`); await e(`window.__game.XMAS.poll(true).then(() => 1)`); const c0 = await cnt('cbtpet_pick')
    await e(`(__cut = { cbtpet_pick: 4000 }, window.__game.CBTRW.openPack(), 1)`); await click('#cbtpk .c[data-k="cp_cat"]'); await click('#cbtpk [data-a="ask"]'); await e(`(() => { const w = document.querySelector('#cbtpk'); for (let i = 0; i < 5; i++) { const b = w.querySelector('[data-a="sure"]'); if (b) b.click() } dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return 1 })()`); await until(`window.__rpc.filter((x) => x === 'cbtpet_pick').length > ${c0}`); await sleep(400); ok(/領取中/.test(await txt('#cbtpk .ov')) && await cnt('cbtpet_pick') - c0 === 1, '連點與 Esc：只送一次，送出中不會關掉', [await cnt('cbtpet_pick') - c0, await txt('#cbtpk .ov')]); await until(`window.__game.CBTRW.P.st === 'done'`); ok((await mine()).k === 'cp_cat' && await cnt('cbtpet_pick') - c0 === 1, '黑喵領到，前後只送了一次'); await sleep(900); await shot('8-done-cat'); await click('#cbtpk [data-a="x"]')
    await SQL(`update public.cbt_packs set k = null, picked_at = null`); await SQL(`delete from public.pets where k like 'cp%'`); await e(`window.__game.XMAS.poll(true).then(() => 1)`); await e(`(__cut = {}, window.__game.CBTRW.openPack(), 1)`); await SQL(`update public.cbt_packs set k = 'cp_dog', picked_at = now()`); await SQL(`insert into public.pets (user_id, env, k, src) values ('${me}', 'prod', 'cp_dog', 'cbt')`)
    await click('#cbtpk .c[data-k="cp_cat"]'); await click('#cbtpk [data-a="ask"]'); await click('#cbtpk [data-a="sure"]'); await until(`!document.querySelector('#cbtpk')`); ok(/已經選了旺財/.test(await txt('#gtoast')) && await e(`!!window.__game.XMAS.X.pets.own.cp_dog && !window.__game.XMAS.X.pets.own.cp_cat`), '另一台裝置先選了旺財：說明真正的結果', await txt('#gtoast'))
    // 維護
    await SQL(`update public.cbt_packs set k = null, picked_at = null`); await SQL(`delete from public.pets where k like 'cp%'`); await e(`window.__game.XMAS.poll(true).then(() => 1)`); await SQL(`insert into public.game_config (k, v) values ('ops', '{"prod":{"mode":"normal","pause":["claim"]}}') on conflict (k) do update set v = public.game_config.v || excluded.v`)
    await e(`(window.__game.CBTRW.openPack(), 1)`); await click('#cbtpk .c[data-k="cp_dog"]'); await click('#cbtpk [data-a="ask"]'); await click('#cbtpk [data-a="sure"]'); await sleep(900); ok(/禮包會留著/.test(await txt('#cbtpk .er')), '暫停中：說明禮包會留著', await txt('#cbtpk')); await SQL(`update public.game_config set v = v || '{"prod":{"mode":"normal","pause":[]}}' where k = 'ops'`); await e(`(dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), 1)`); ok(!await e(vis('#cbtpk')), 'Esc：先退回選擇，再關閉')

    // ── 村莊與戰場的畫法
    await SQL(`insert into public.pets (user_id, env, k, src) values ('${me}', 'prod', 'cp_dog', 'cbt'), ('${me}', 'prod', 'cp_cat', 'cbt')`); await e(`(() => { document.querySelector('#equip') && window.__game.closeAll && window.__game.closeAll(); return 1 })()`)
    const setPet = (x) => e(`(async () => { const X = window.__game.XMAS; await X.poll(true); return X.petUseNow('${x}') })()`)
    const rec = `(() => { const X = window.__game.XMAS, P = CanvasRenderingContext2D.prototype; if (!window.__d) { window.__d = []; const o = P.drawImage; P.drawImage = function (...z) { if (z.length === 9 && z[3] === 64 && z[4] === 48 && z[0].width === 512) window.__d.push([z[1] / 64, z[2] / 48, Math.round(z[5]), Math.round(z[6]), Math.round(z[7] * 10) / 10]); return o.apply(this, z) } } return 1 })()`
    await setPet('cp_dog'); await e(rec); await e(`(() => { const p = window.__game.T.p; p.x = 900; p.y = 820; return 1 })()`); await sleep(2500); await e(`(window.__d.length = 0, 1)`); await sleep(1500)
    let d = await e(`window.__d`), fr = new Set(d.map((x) => x[0])); ok(d.length > 10 && d.every((x) => x[1] < 8 && Number.isInteger(x[0]) && Math.abs(x[4] - 58.7) < 0.1) && fr.size === 8, '村莊站著：待機動畫 8 幀都有', { n: d.length, fr: [...fr], d: d[0] }); await shot('10-town-idle-dog')
    const walk = (dx, dy, dir) => e(`new Promise((r) => { const p = window.__game.T.p; window.__d.length = 0; let n = 0, l = performance.now(); const go = () => { const t = performance.now(), dt = Math.min(0.05, (t - l) / 1000); l = t; p.x += ${dx} * 178 * dt; p.y += ${dy} * 178 * dt; p.dir = ${dir}; p.moving = true; if ((n += dt) < 1.6) requestAnimationFrame(go); else { p.moving = false; r(window.__d.slice()) } }; go() })`)
    d = await walk(1, 0, 6); let run = d.filter((x) => x[1] >= 8); ok(run.length > d.length * 0.6 && new Set(run.map((x) => x[0])).size === 8 && run[run.length - 1][1] === 14, '村莊走路：奔跑動畫、面向右邊', { n: d.length, run: run.length, last: run.at(-1) }); { let sw = 0; for (let i = 1; i < d.length; i++) if ((d[i][1] >= 8) !== (d[i - 1][1] >= 8)) sw++; ok(sw <= 2, '等速走路時動作不會來回切換', sw) }
    await sleep(120); await shot('10-town-run-dog'); await sleep(1500); await e(`(window.__d.length = 0, 1)`); await sleep(300); ok((await e(`window.__d`)).every((x) => x[1] < 8), '停下來：回到待機')
    await setPet('cp_cat'); await e(`(() => { const p = window.__game.T.p; p.x = 900; p.y = 820; return 1 })()`); await sleep(1500); await walk(-1, 0.4, 1); await shot('10-town-run-cat'); await vp(390, 844); await sleep(1200); await shot('10-town-idle-cat-m'); await vp(1280, 720)

    // ── 別人看得到（第二個真正的頁面，封包原樣轉送）
    Q2 = await boot({ ports: { db, web: 5660, cdp: 9661 }, share: 0, limit: 240000, wait: 60000, name: '旁觀的人', cls: 'mage' }); const b = (x) => evaluate(Q2.c, x); await b(quiet)
    const wire = `(() => { const g = window.__game; window.__out = []; try { g.NET.c && g.NET.c.close() } catch (_) { } g.NET.c = { online: true, conn: 1000 + Math.floor(Math.random() * 9e5), pub: (s, m) => __out.push([s, String(m)]), close() { }, sub() { }, unsub() { }, wake() { } }; return 1 })()`; await e(wire); await b(wire)
    await b(`(() => { const p = window.__game.T.p; p.x = 990; p.y = 860; return window.__game.XMAS.poll(true).then(() => 1) })()`); await e(`(() => { const p = window.__game.T.p; p.x = 900; p.y = 820; return 1 })()`)
    let on = true; const relay = (async () => { while (on) { try { for (const [f, g] of [[e, b], [b, e]]) { const l = await f('__out.splice(0)'); if (f === e && l.length) await e(`(window.__log = (window.__log || []).concat(${JSON.stringify(l)}).slice(-60), 1)`); if (l.length) await g(`(() => { const e = new TextEncoder(); for (const [s, m] of ${JSON.stringify(l)}) window.__game.netMsg(s, e.encode(m)); return 1 })()`) } } catch (_) { } await sleep(60) } })()
    const see = (k) => `(() => { const o = [...window.__game.NET.others.values()][0]; return !!o && !!o.ptG && o.ptC === '${k}' && window.__game.XMAS.PV.draws === 1 })()`
    await Q2.until(see('cp_cat')); ok(true, '別人的畫面：看得到黑喵'); await b(rec); await sleep(1500); d = await b(`window.__d`); ok(d.length > 5 && d.every((x) => x[1] < 8), '別人的畫面：待機動畫', d[0]); await shot('11-other-cat', Q2.c)
    await setPet('cp_dog'); await Q2.until(see('cp_dog')); ok(true, '換成旺財：別人跟著看到'); await sleep(800); await shot('11-other-dog', Q2.c)
    await e(`(() => { const g = window.__game; g.NET.c.pub('p/' + g.NET.id, 'A' + g.NET.c.conn); return 1 })()`); await Q2.until(`(() => { const o = [...window.__game.NET.others.values()][0]; return !!o && !!o.afk && !!o.ptG && o.ptG.O.t.al === 0.5 && o.ptG.O.t.src === 'cp_dog' })()`); ok(true, '別人暫離：寵物跟著半透明'); await shot('11-other-afk', Q2.c); await e(`(window.__game.T.p.x += 30, 1)`); await Q2.until(`![...window.__game.NET.others.values()][0].afk`); await Q2.until(see('cp_dog')); ok(true, '回來：恢復')
    await b(`(window.__game.setPut('q', 'fast'), 1)`); await sleep(400); ok(await b(`window.__game.XMAS.PV.draws`) === 0, '流暢：不畫別人的寵物'); await b(`(window.__game.setPut('q', 'high'), 1)`); await Q2.until(see('cp_dog')); ok(true, '關掉流暢：恢復')
    // 舊版頁面（這個功能之前的 xmas.js、cbtrw.js）：不認得新寵物與禮包，但不會出錯
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbtpk-')), old = {}; for (const f of ['xmas.js', 'cbtrw.js']) { old[f] = path.join(dir, f); fs.writeFileSync(old[f], execFileSync('git', ['show', OLD + ':src/' + f], { cwd: new URL('../', import.meta.url), maxBuffer: 32 << 20 })) }
        Q3 = await boot({ ports: { db, web: 5660, cdp: 9662 }, share: 0, limit: 200000, wait: 60000, name: '舊頁面', files: old }); const o = (x) => evaluate(Q3.c, x); await o(quiet); await o(wire); ok(await o(`!window.__game.CBTRW.openPack`), '（這一頁確實是舊的程式）')
        const oid = (await SQL(`select id from public.profiles where name = '舊頁面'`))[0].id; await SQL(`insert into public.cbt_packs (user_id, env, src) values ('${oid}', 'prod', 'gm')`); await SQL(`insert into public.cbt_rw (user_id, env, pack) values ('${oid}', 'prod', true)`); await SQL(`insert into public.pets (user_id, env, k, src) values ('${oid}', 'prod', 'cp_cat', 'cbt'), ('${oid}', 'prod', 'xp_snow', 'xmas')`); await SQL(`insert into public.pet_use (user_id, env, k) values ('${oid}', 'prod', 'cp_cat')`)
        await o(`window.__game.XMAS.poll(true).then(() => 1)`); await o(`(() => { const C = window.__game.CBTRW; C.R.done = false; C.town(); return 1 })()`); await sleep(5000); ok(!await o(vis('#cbtrw')) && await o(`window.__game.XMAS.X.pets.use === 'cp_cat' && window.__game.XMAS.mag() === 0`), '舊頁面：禮包通知不顯示，帶著新寵物當成沒帶'); await o(`(window.__game.XMAS.openPets(), 1)`); await sleep(400); ok(/雪糰/.test(await o(`document.querySelector('#xms').innerText`)), '舊頁面：寵物視窗照常'); await o(`(window.__game.XMAS.close(), 1)`)
        const l = await e(`(() => { const z = []; for (const [s, m] of window.__log || []) z.push([s, m]); return z })()`); ok(l.some(([s, m]) => s.startsWith('p/') && /"5[0-9a-f]{16}"/.test(m)), '（旺財的位置封包：編號 5）', l.length); await o(`(() => { const t = new TextEncoder(); for (const [s, m] of ${JSON.stringify(l)}) window.__game.netMsg(s, t.encode(m)); return 1 })()`); await sleep(1500)
        ok(await o(`[...window.__game.NET.others.values()].length > 0 && window.__game.XMAS.PV.draws === 0`), '舊頁面：收到帶新寵物的人，照常顯示人、不畫寵物'); const er = (await o('window.__err')).filter((x) => !/Failed to fetch|WebSocket|play\(\)|NotAllowed/.test(x)); ok(!er.length, '舊頁面沒有程式錯誤', er); Q3.kill(); Q3 = null; fs.rmSync(dir, { recursive: true, force: true })
        ok((await SQL(`select count(*)::int c from public.cbt_rw where user_id = '${oid}' and seen_at is null`))[0].c === 1, '舊頁面沒看到的通知留著，更新頁面後還會出現')
    }
    // 戰場：自己、隊友
    await b(`(window.__game.start(0, 0), 1)`); await Q2.until(`window.__game.gstate === 'play'`); d = await b(`(() => { const g = window.__game, X = g.XMAS, G = g.G; window.__d.length = 0; const m = { cls: 'knight', name: '封測老兵', x: G.p.x + 60, y: G.p.y, dir: 4 }; try { X.mate(m, performance.now() / 1000) } catch (e) { return String(e) } return window.__d.slice() })()`); ok(Array.isArray(d) && d.length === 1 && Math.abs(d[0][4] - 57.6) < 0.1, '團本、觀戰的隊友：看得到旺財（不發請求）', d)
    on = false; await relay; await e(`(window.__game.start(0, 0), 1)`); await until(`window.__game.gstate === 'play'`); await sleep(1800); await e(`(window.__d.length = 0, 1)`); await sleep(700); d = await e(`window.__d`); ok(d.length > 3 && d.every((x) => Math.abs(x[4] - 57.6) < 0.1), '戰場：自己的旺財', d[0]); await shot('12-battle'); await vp(390, 844); await sleep(400); await shot('12-battle-m'); await vp(1280, 720)
    ok(await e(`(window.__game.CBTRW.openPack(), !document.querySelector('#cbtpk'))`), '戰場裡不能打開禮包')
    // Beta 站（把同一份 game.js 當成 /beta/ 的頁面）：測試玩家進城就有禮包，選完可以用工具重來；正式站的資料不動
    if (Q2) { await b('window.__err').then((x) => b2err.push(...x)); Q2.kill(); Q2 = null }
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbtpk-')), f = path.join(dir, 'game.js'), g = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8'), g2 = g.replace(/const BETA = [^\n]*location\.pathname\)/, 'const BETA = true'); if (g === g2) throw new Error('找不到 BETA'); fs.writeFileSync(f, g2)
        await SQL(`create function public.tt_role() returns trigger language plpgsql as $$ begin if exists (select 1 from auth.users u where u.id = new.id and u.email = 'bt@example.com') then new.role := 'tester'; end if; return new; end $$`); await SQL(`create trigger a_tt_role before insert on public.profiles for each row execute function public.tt_role()`); await fetch(`http://localhost:${db}/__email?email=bt@example.com`)
        Q3 = await boot({ ports: { db, web: 5660, cdp: 9663 }, share: 0, limit: 200000, wait: 60000, touch: true, w: 1280, h: 720, name: '驗收的人', signIn: `(window.OLAccount.signIn(), 1)`, files: { 'game.js': f } }); const o = (x) => evaluate(Q3.c, x), row = async () => (await SQL(`select (select string_agg(q.env || ':' || coalesce(q.k, '-'), ',') from public.cbt_packs q where q.user_id = p.id) q, (select string_agg(t.env || ':' || t.k, ',') from public.pets t where t.user_id = p.id) t from public.profiles p where p.name = '驗收的人' or p.role = 'tester' limit 1`))[0], c = (x) => o(`(document.querySelector('${x}').click(), 1)`)
        await o(quiet); await Q3.until(vis('#cbtrw')); let z = await row(); ok(z.q === 'beta:-' && !z.t, 'Beta：進城就有禮包', z); await c('#cbtrw [data-a="pack"]'); await c('#cbtpk .c[data-k="cp_cat"]'); await c('#cbtpk [data-a="ask"]'); await c('#cbtpk [data-a="sure"]'); await Q3.until(`window.__game.CBTRW.P.st === 'done'`); z = await row(); ok(z.q === 'beta:cp_cat' && z.t === 'beta:cp_cat', 'Beta：真的領到，只寫 Beta 的資料', z)
        await c('#cbtpk [data-a="x"]'); await o(`(window.__game.XMAS.openPets(), 1)`); await Q3.until(vis('#xms [data-a="packtest"]')); await shot('13-beta-tool', Q3.c); await c('#xms [data-a="packtest"]'); await Q3.until(vis('#cbtrw')); z = await row(); ok(z.q === 'beta:-' && !z.t, 'Beta：「重新領一份禮包」可以重來', z); await c('#cbtrw [data-a="pack"]'); ok(await o(vis('#cbtpk')), 'Beta：重來之後可以再打開')
        const er = (await o('window.__err')).filter((x) => !/Failed to fetch|WebSocket|play\(\)|NotAllowed/.test(x)); ok(!er.length, 'Beta 頁面沒有程式錯誤', er); fs.rmSync(dir, { recursive: true, force: true })
    }
    const er = [...await e('window.__err'), ...b2err].filter((x) => !/Failed to fetch|WebSocket|play\(\)|NotAllowed/.test(x)); ok(!er.length, '兩個頁面都沒有程式錯誤', er)
} catch (x) { bad++; console.log('✗', x.stack); if (P) try { fs.mkdirSync(SHOTS || '.', { recursive: true }); if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'fail.png'), Buffer.from((await P.c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')) } catch (_) { } } finally { if (Q3) Q3.kill(); if (Q2) Q2.kill(); if (P) P.kill() }
console.log(`\n${n - bad}/${n} 通過`); process.exit(bad ? 1 : 0)
