// 每週活躍任務（創辦人 2026-12-29 定案：135 點）：正式清單、有效參與、每週指定挑戰、領獎門檻（PGlite，schema.sql＋loot.sql）
//   node tools/test-p0-v-act.mjs
// 計點引擎本身（重送、換週、補發…）在 test-p0-f-act.mjs
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) } else console.log('✓ ' + m) }
const PROD = 'prod.377.1', rows = async (q, a) => (await db.query(q, a)).rows, one = async (q, a) => (await rows(q, a))[0]
const SID = crypto.randomUUID(), CTX = 'devvtest01.tabv01.ld01'
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a, PROD, SID, CTX); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => one('select data, rev from public.saves where user_id = $1', [u])
let un = 0
const mk = async (role = 'player') => { const u = await user('v' + ++un + '@example.com'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, gold: 1e6, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {}, cls: 'knight', name: 'v' + un }, p_rev: 0 }); await db.query('update public.profiles set name = $2, role = $3 where id = $1', [u, 'v' + un, role]); return u }
const clock = (t) => db.exec(`create or replace function public._act_now() returns timestamptz language sql stable set search_path = '' as $$ select timestamptz '${t}' $$;`)
const cfg = (p) => db.query(`update public.game_config set v = v || $1 where k = 'act'`, [JSON.stringify(p)])
const W0 = '2027-01-04', wk = async (u, w = W0) => (await one('select * from public.act_week where user_id = $1 and env = $3 and wk = $2::date', [u, w, 'prod'])) || { pts: 0, pt: {}, cnt: {} }
// 打一場：真的走 run_start／hunt_run_start → run_drop → run_settle／run_claim。o：dg、df、win、auto、end、sec、el 精英、king、a 操作格數、how
const seat = (on) => db.query(`insert into public.game_config (k, v) values ('seat', $1) on conflict (k) do update set v = public.game_config.v || excluded.v`, [JSON.stringify({ on: { prod: on ? 'all' : 'off' } })])
const run = async (u, o = {}) => {
    if (o.auto) await first(u, o.dg || 'goblin', o.df || 0) // 自動狩獵只能打通關過的
    const st = await call(u, o.auto ? 'hunt_run_start' : 'run_start', { p_dungeon: o.dg || 'goblin', p_diff: o.df || 0, p_cls: 'knight' }); if (!st.ok) return { st }
    const sec = o.sec ?? 390, won = o.win !== false
    await db.query(`update public.runs set started_at = now() - make_interval(secs => $2 + 10), elites = $3, kings = $4, lords = $5, prog = $6 where id = $1`, [st.run, sec, o.el ?? 2, o.king ?? (won ? 1 : 0), won ? 1 : 0, o.prog ? JSON.stringify(o.prog) : null])
    if (o.auto) await db.query(`update public.hunt_runs set at = now() - make_interval(secs => $2 + 10) where run = $1`, [st.run, sec])
    const a = { p_run: st.run, p_rev: (await sv(u)).rev, p_t: sec, p_gold: 10, p_kills: 50, p_won: won, p_hp50: false, p_king: false, p_first: false, p_end: won ? null : o.end || 'dead', p_sg: o.a === null ? null : { v: 1, a: o.a ?? 30 } }
    if (o.how === 'claim') { await seat(true); await call(u, 'seat_claim', { p_take: true }); await db.query('update public.runs set sg = 0, cx = null where id = $1', [st.run]); const z = await call(u, 'run_claim', { p_rev: a.p_rev }); await seat(false); return { st, z, a } } // 補領時採用戰鬥中回報的進度：單一操作權開著的站（正式站）
    return { st, z: await call(u, 'run_settle', a), a }
}
const first = (u, dg, df = 0) => db.query(`insert into public.run_firsts values ($1, $2, $3) on conflict do nothing`, [u, dg, df])
const F = (v) => [v.pt.sortie || 0, v.pt.clear || 0, v.pt.week || 0].join()

// ── 1. 清單、配點、階段
await clock('2027-01-04 09:00+08'); await cfg({ on: { prod: 'all', beta: 'tester' } }); await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k in ('raid', 'hunt')`)
const A = await mk(); let r = await call(A, 'act_sync')
ok(r.on && r.tasks.map((t) => t.k + t.cap).join() === 'sign35,raid425,sortie30,clear20,week25' && r.tasks.reduce((a, t) => a + t.cap, 0) === 135, '正式清單：簽到 35、團本 25、有效出征 30、通關 20、指定挑戰 25，合計 135', r.tasks)
ok(r.tiers.map((t) => t.slice(0, 2)).join('|') === '25,200|50,400|75,600|100,800', '階段：25／50／75／100 → 200／400／600／800 鑽')
ok(r.tasks[0].pt === 5 && r.sg === 5 && r.tasks.every((t) => t.s || t.tgt), '簽到一天 5 點；每個任務都有一行說明', r.tasks.map((t) => t.s))
// ── 2. 有效參與
{
    const U = await mk(); await run(U); ok(F(await wk(U)) === '3,2,25', '新玩家手動通關第一章普通（本週指定）：出征 3＋通關 2＋指定挑戰 25', (await wk(U)).pt)
    const no = async (o, m) => { const N = await mk(), z = await run(N, o); ok(z.z && z.z.ok && F(await wk(N)) === '0,0,0' , '不計點：' + m, [z.z && z.z.reason, (await wk(N)).pt]) }
    await no({ win: false, sec: 179 }, '不到 3 分鐘就倒下'); await no({ win: false, end: 'retreat' }, '中途撤退'); await no({ win: false, el: 0, king: 0 }, '沒有擊倒任何精英或王'); await no({ a: 11 }, '操作時間不到三成（通關也不算）'); await no({ a: 0 }, '整場沒有操作'); await no({ a: null }, '沒有回報操作（舊版用戶端）'); await no({ auto: true }, '自動狩獵通關'); await no({ auto: true, a: 40 }, '自動狩獵時回報操作')
    const y = async (o, m, w) => { const N = await mk(), z = await run(N, o); ok(z.z && z.z.ok && F(await wk(N)) === w, m, [z.z || z.st, (await wk(N)).pt]) }
    await y({ win: false }, '認真打到倒下（3 分鐘以上、擊倒精英）：出征照算', '3,0,0'); await y({ win: false, sec: 180, a: 6 }, '剛好 3 分鐘：算', '3,0,0'); await y({ sec: 150, a: 5 }, 'P0-11L 不到 3 分鐘就通關：豁免時間，出征、通關、指定挑戰都算', '3,2,25'); await no({ sec: 150, a: 4 }, 'P0-11L 快速通關但操作不到三成'); await no({ sec: 150, auto: true, a: 15 }, 'P0-11L 自動狩獵快速通關'); await no({ sec: 170, win: false, a: 17 }, 'P0-11L 沒通關、不到 3 分鐘：不豁免'); await y({ a: 12 }, '操作時間剛好三成以上：算', '3,2,25')
    await y({ how: 'claim', prog: { g: 1, t: 390, k: 9, a: 30 } }, '通關後斷線、之後補領：照戰鬥中回報的進度計點', '3,2,25'); await y({ how: 'claim', prog: { g: 1, t: 390, k: 9 } }, '斷線補領但沒有操作紀錄：不算', '0,0,0')
    const V = await mk(), z = await run(V, { sec: 390 }); await db.query(`update public.runs set started_at = now() - interval '60 seconds', settled_at = null where id = $1`, [z.st.run]); ok((await wk(V)).pts === 30, '（基準）'); const c0 = (await wk(V)).pts; await call(V, 'run_settle', { ...z.a, p_rev: (await sv(V)).rev, p_t: 390 }); ok((await wk(V)).pts === c0, '同一場重複結算：不重複計點，灌水的時間也沒用')
    const X = await mk(), s = await call(X, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); await db.query(`update public.runs set started_at = now() - interval '100 seconds', elites = 1 where id = $1`, [s.run]); await call(X, 'run_settle', { p_run: s.run, p_rev: (await sv(X)).rev, p_t: 400, p_gold: 1, p_kills: 5, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'dead', p_sg: { v: 1, a: 40 } }); ok((await wk(X)).pts === 0, '虛報戰鬥時間：以伺服器經過的時間為準', await wk(X))
    // 真的走 run_drop：操作格數跟著既有的掉落請求進伺服器
    const D = await mk(), t = await call(D, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); await db.query(`update public.runs set started_at = now() - interval '300 seconds' where id = $1`, [t.run]); await call(D, 'run_drop', { p_run: t.run, p_src: 'warrior', p_pr: { g: 5, t: 280, k: 30, a: 25 } }); let q = await one('select prog, elites from public.runs where id = $1', [t.run]); ok(q.prog.a === 25 && q.elites === 1, '掉落請求帶操作格數：伺服器記下', q)
    await call(D, 'run_drop', { p_run: t.run, p_src: 'warrior', p_pr: { g: 5, t: 280, k: 30, a: 3 } }); q = await one('select prog from public.runs where id = $1', [t.run]); ok(q.prog.a === 25, '回報變小不會蓋掉（重送、亂序）', q); await call(D, 'run_drop', { p_run: t.run, p_src: 'warrior', p_pr: { g: 5, t: 280, k: 30, a: 1e9 } }); ok((await one('select prog from public.runs where id = $1', [t.run])).prog.a === 720, '亂報的大數字：截在上限')
}
// ── 3. 上限與「不必全做」
{
    const U = await mk(); for (let i = 0; i < 12; i++) await run(U); const v = await wk(U); ok(F(v) === '30,20,25' && v.pts === 75 && v.cnt.sortie >= 10, '手動打 12 場：出征 30、通關 20 封頂，指定挑戰只算一次；75 點', v.pt)
    for (const d of ['04', '05', '06', '07', '08']) { await clock(`2027-01-${d} 12:00+08`); await call(U, 'act_sync') } ok((await wk(U)).pts === 100, '加上 5 天簽到就到 100 點，不必打團本', (await wk(U)).pts); r = await call(U, 'act_claim', { p_rev: (await sv(U)).rev }); ok(r.ok && r.n === 2000 && (await sv(U)).data.dia === 2000, '一次領完四個階段：2,000 鑽', r.n); await clock('2027-01-04 12:00+08')
}
// ── 4. 每週指定挑戰
{
    const tgt = async (u) => { const t = (await call(u, 'act_sync')).tasks.find((x) => x.k === 'week').tgt; return t.dg + '@' + t.df }, U = await mk(), got = []
    for (const [d, w] of [['2027-01-04', 0], ['2027-01-11', 1], ['2027-01-18', 2], ['2027-01-25', 3], ['2027-02-01', 4]]) { await clock(d + ' 12:00+08'); got.push(await tgt(U)) }
    ok(got.every((x) => x === 'goblin@0'), '只解鎖第一章的新玩家：每週都指定打得到的第一章', got)
    for (const d of ['goblin', 'crypt', 'castle']) await first(U, d); got.length = 0; for (const d of ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25', '2027-02-01']) { await clock(d + ' 12:00+08'); got.push(await tgt(U)) }
    ok(got.join() === 'goblin@1,crypt@1,castle@1,forge@0,goblin@1', '四章每週輪替；普通已經通關過的要打困難以上，還沒通關的打普通', got)
    { const U = await mk(); for (const d of ['goblin', 'crypt']) await first(U, d); await clock('2027-01-11 12:00+08'); await run(U, { dg: 'crypt' }); ok(!(await wk(U, '2027-01-11')).pt.week, '打了指定的副本但難度不夠：不算'); await run(U, { dg: 'goblin', df: 1 }); ok(!(await wk(U, '2027-01-11')).pt.week, '難度夠但不是指定的副本：不算')
    await first(U, 'crypt', 1); const zz = await run(U, { dg: 'crypt', df: 2 }); ok((await wk(U, '2027-01-11')).pt.week === 25, '指定副本打更高的難度：算', [zz.st, zz.z && zz.z.reason]); await run(U, { dg: 'crypt', df: 1 }); ok((await wk(U, '2027-01-11')).pt.week === 25, '再打一次：不重複') }
    const V = await mk(); await first(V, 'goblin'); ok(await tgt(V) === 'crypt@0', '剛解鎖第二章'); await run(V, { dg: 'crypt' }); ok((await wk(V, '2027-01-11')).pt.week === 25 && await tgt(V) === 'crypt@1', '第一次通關指定副本的普通：用打之前的目標判斷，算完成（不會因為剛通關就改要求困難）', (await wk(V, '2027-01-11')).pt)
    const N = await mk(); await run(N); ok((await wk(N, '2027-01-11')).pt.week === 25, '還沒解鎖指定副本的新玩家：第一章也算')
    await cfg({ wkc: { rot: ['zzz'] } }); const E = await mk(); r = await call(E, 'act_sync'); await run(E); ok(r.on && (await wk(E, '2027-01-11')).pt.clear === 2 && !(await wk(E, '2027-01-11')).pt.week, '設定寫錯副本代號：其他任務照常，不影響結算', r.tasks && r.tasks.find((t) => t.k === 'week')); await cfg({ wkc: { rot: ['goblin', 'crypt', 'castle', 'forge'], hard: true } })
}
// ── 5. 領獎門檻：只登入不玩的帳號領不到
{
    const S = await mk(), P = await mk(), H = await mk(), Q = await mk(), days = ['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12']
    for (const d of days) { await clock(d + ' 12:00+08'); for (const u of [S, P, H, Q]) await call(u, 'act_sync') }
    await run(Q, { win: false })
    r = await call(S, 'act_sync'); ok(r.pts === 25 && r.gate === false && r.tiers[0][2] === 0 | r.gate === false, '只簽到 5 天：25 點，但門檻沒過', [r.pts, r.gate, r.tiers]); let z = await call(S, 'act_claim', { p_rev: (await sv(S)).rev }); ok(z.ok && z.n === 0 && !(await sv(S)).data.dia, '門檻沒過：領不到（直接呼叫也一樣）', [z.ok, z.n, z.reason, (await sv(S)).data.dia])
    await run(P, { win: false }); z = await call(P, 'act_claim', { p_rev: (await sv(P)).rev }); ok(z.n === 200 && (await call(P, 'act_sync')).gate === true, '打過一場有效出征（沒通關也行）：可以領', z.n)
    await run(H, { auto: true }); await db.query(`update public.runs set settled_at = timestamptz '2027-02-10 12:00+08' where user_id = $1`, [H]); z = await call(H, 'act_claim', { p_rev: (await sv(H)).rev }); ok((await call(H, 'act_sync')).gate === false && !z.n && (await wk(H, '2027-02-08')).pts === 25, 'P0-11N 簽到 5 天＋自動狩獵通關：25 點，但不能領', [z.n, await wk(H, '2027-02-08')])
    { // 門檻看的是「主動參與的任務有沒有拿到點數」：沒得分的事件、沒有限定手動的副本任務都不算
        const G = async (pt, m, w) => { const q = await one(`select public._act_gate(jsonb_populate_record(null::public.act_week, $1)) g`, [JSON.stringify({ user_id: H, env: 'prod', wk: '2027-02-08', pts: 25, pt, cnt: { sortie: 1, sign: 5 } })]); ok(q.g === w, 'P0-11N 門檻：' + m, q) }
        await G({ sign: 25 }, '只有簽到得分（其他任務有次數但沒得分）', false); await G({ sign: 25, raid4: 25 }, '四人團本', true); await G({ week: 25 }, '指定挑戰', true); await G({ clear: 2 }, '手動通關', true); await G({ sortie: 0 }, '0 點', false)
        const T = (await one(`select v -> 'tasks' t from public.game_config where k = 'act'`)).t; await cfg({ tasks: [...T, { k: 'auto', t: '任何通關', i: 'chest', on: true, ev: 'run', pt: 5, cap: 5, if: { win: true } }] }); await G({ sign: 25, auto: 5 }, '日後若開了自動狩獵也能得分的副本任務：不當門檻', false); await cfg({ tasks: T })
    }
    await clock('2027-02-15 00:10+08'); await db.query('select public._act_tick()'); const c = async (u) => (await one(`select count(*)::int c from public.mails where user_id = $1 and title = '上週活躍獎勵補發'`, [u])).c; ok(await c(S) === 0 && await c(P) === 0 && await c(H) === 0 && await c(Q) === 1, '週末補發：沒過門檻的（只簽到、只自動狩獵）不發、領過的不重複、有參與沒領的補發', [await c(S), await c(P), await c(H)])
    ok((await one(`select count(*)::int c from public.act_week where closed_at is null and wk < '2027-02-15'`)).c === 0, '沒過門檻的那一週一樣關帳，不會一直重算')
}
// ── 6. 設定檢查、GM、權限、沒有計點錯誤
const bad = async (p, m) => { let e = ''; try { await cfg(p) } catch (x) { e = x.message } ok(/活躍度設定不正確/.test(e), '設定檢查擋下：' + m, e) }
await bad({ eff: { t: 180 } }, 'eff 少欄位'); await bad({ eff: { t: 180, el: 1, a: 3 } }, '操作比例大於 1'); await bad({ wkc: { rot: [] } }, '沒有輪替副本'); await bad({ gate: 'yes' }, 'gate 不是布林')
{ const G = await mk('gm'); r = await call(G, 'gm_act', { p_env: 'prod', p_weeks: 10 }); ok(r.eff && r.eff.t === 180 && r.gate === true && r.tgt === 'castle' && !r.bad, 'GM 看得到有效參與的規則、門檻與本週指定副本', [r.eff, r.gate, r.tgt, r.bad]) }
for (const f of ['_act_eff(public.runs,numeric,jsonb,boolean)', '_act_run(public.runs,numeric,boolean,boolean)', '_act_tgt(uuid,date,jsonb,text,integer)', '_act_gate(public.act_week)']) ok(!(await one(`select has_function_privilege('authenticated', 'public.${f}', 'execute') h`)).h, '玩家不能直接呼叫 ' + f.split('(')[0])
ok((await one(`select count(*)::int c from public.asset_flags where kind = 'act_err'`)).c === 0, '整個過程沒有計點錯誤', await rows(`select detail from public.asset_flags where kind = 'act_err' limit 3`))
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
