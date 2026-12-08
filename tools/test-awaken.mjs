// 變身・絕境覺醒的伺服器測試（PGlite，正式的 schema.sql + loot.sql）：node tools/test-awaken.mjs
// 站別開關、機率只在伺服器、擲骰間隔（反覆進場不加機率）、個人冷卻、每日全服上限、新帳號門檻、廣播一場一則與站別分離、
// 偽造登記被拒並記異常、GM 測試只有 GM＋Beta、測試場次不擲掉落／不結算／不補領、存檔一個位元組都不變。
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.116.1', PROD = 'prod.116.1'
const call = async (u, fn, a = {}, ch = BETA) => (await rpc(u, fn, a, ch)).body
const cfg = (o) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'awaken'`, [JSON.stringify(o)])
const mk = async (email, role = 'tester', runs = 3) => {
    const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]])
    await call(u, 'save_put', { p_data: { gold: 50, cls: 'knight', bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
    for (let i = 0; i < runs; i++) await db.query(`insert into public.runs (user_id, dungeon, diff, cls, started_at, settled_at, play_s) values ($1, 'goblin', 0, 'knight', now() - interval '1 hour', now() - interval '50 minutes', 300)`, [u])
    return u
}
const start = async (u, ch = BETA) => (await call(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, ch)).run
const age = (run, s) => db.query(`update public.runs set started_at = now() - make_interval(secs => $2) where id = $1`, [run, s])
const unroll = (u) => db.query(`update public.awaken_state set rolled_at = null where user_id = $1`, [u])
const sv = async (u) => JSON.stringify((await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0])
const bcs = async (env) => (await db.query(`select * from public.world_bc where kind = 'aw' and env = $1 order by id`, [env])).rows

const T = await mk('t@x', 'tester'), P = await mk('p@x', 'player'), G = await mk('g@x', 'gm')
let run = await start(T), r = await call(T, 'awaken_roll', { p_run: run }, PROD)
ok(!r.ok && r.reason === 'off', '正式站關閉（on.prod = off）：測試玩家從正式站也沒有資格', r)
r = await call(P, 'awaken_roll', { p_run: await start(P) })
ok(!r.ok && r.reason === 'off', 'Beta 只開放測試玩家：一般玩家沒有資格', r)

// 機率只在伺服器：p = 0 永遠沒有；p = 1 才有
await cfg({ p: 0 }); r = await call(T, 'awaken_roll', { p_run: run })
ok(r.ok && r.aw === null, 'p = 0：沒有資格', r)
await cfg({ p: 1 }); run = await start(T); r = await call(T, 'awaken_roll', { p_run: run })
ok(r.ok && r.aw === null, '擲骰間隔內再進一場（反覆進場／撤退）：不再擲', r)
await unroll(T); const other = await mk('o@x', 'tester')
r = await call(other, 'awaken_roll', { p_run: run })
ok(!r.ok && r.reason === 'norun', '別人的場次不能擲', r)
const late = await start(T); await age(late, 200); r = await call(T, 'awaken_roll', { p_run: late })
ok(r.ok && r.aw === null && (await db.query(`select rolled_at from public.awaken_state where user_id = $1`, [T])).rows[0].rolled_at === null, '開場超過 2 分鐘才來問：不擲（也不消耗這次擲骰）', r)
r = await call(T, 'awaken_roll', { p_run: run })
ok(r.ok && r.aw && r.aw.f === 'dk' && r.aw.min === 40, 'p = 1：取得資格 { f: dk, min: 40 }', r)
r = await call(T, 'awaken_roll', { p_run: run })
ok(r.ok && r.aw && r.aw.f === 'dk', '同一場重問（網路重送）：回同樣的答案', r)

// 登記與廣播
r = await call(T, 'awaken_claim', { p_run: run, p_t: 50 })
ok(!r.ok && r.reason === 'early', '開場後真實時間還沒到 min 秒：拒絕（用戶端回報的戰鬥秒數不算數）', r)
const s0 = await sv(T)
await age(run, 120); r = await call(T, 'awaken_claim', { p_run: run, p_t: 9999 }, PROD)
ok(!r.ok && r.reason === 'off', '從正式站登記：關閉', r)
r = await call(T, 'awaken_claim', { p_run: run, p_t: 9999 })
let b = await bcs('beta')
ok(r.ok && r.bc && b.length === 1 && b[0].data.n === 't' && b[0].data.dg === 'goblin' && b[0].data.f === 'dk' && b[0].data.r === run && b[0].data.s === 90, '登記成功：寫入一則 Beta 廣播（名字、副本、變身、場次、秒數）', [r, b[0] && b[0].data])
ok((await db.query(`select t from public.awaken_log where run = $1`, [run])).rows[0].t <= 126, '紀錄的戰鬥秒數不超過開場到現在的真實秒數')
r = await call(T, 'awaken_claim', { p_run: run, p_t: 60 }); b = await bcs('beta')
ok(r.ok && r.bc === null && b.length === 1, '重送登記：不重複廣播', r)
ok((await bcs('prod')).length === 0, '正式站看不到 Beta 的覺醒廣播')
r = await call(P, 'bc_list', { p_after: 0 }, PROD)
ok(r.rows.every((x) => x.kind !== 'aw'), 'bc_list（正式站）沒有這一則')
r = await call(P, 'bc_list', { p_after: 0 }, BETA)
ok(r.rows.some((x) => x.kind === 'aw' && x.d.r === run), 'bc_list（Beta）有這一則')
r = await call(P, 'awaken_live', {}, BETA)
ok(r.rows.length === 1 && r.rows[0].r === run && r.rows[0].f === 'dk' && r.rows[0].left > 100 && r.rows[0].left <= 135, 'awaken_live（Beta）：這一場在變身時間內', r)
r = await call(P, 'awaken_live', {}, PROD)
ok(r.rows.length === 0, 'awaken_live（正式站）：沒有', r)
ok((await sv(T)) === s0, '覺醒的資格與登記完全不改存檔')

// 偽造：沒有資格的場次要求登記
const fake = await start(other); await age(fake, 300); r = await call(other, 'awaken_claim', { p_run: fake, p_t: 100 })
ok(!r.ok && r.reason === 'none' && (await bcs('beta')).length === 1, '沒有資格的場次登記：拒絕、沒有廣播', r)
ok((await db.query(`select count(*)::int c from public.asset_flags where user_id = $1 and kind = 'aw_forge'`, [other])).rows[0].c === 1, '並記一筆異常（aw_forge）')
r = await call(other, 'awaken_claim', { p_run: run, p_t: 100 })
ok(!r.ok && r.reason === 'none', '替別人的場次登記：拒絕', r)

// 個人冷卻：覺醒過的人在冷卻內不會再有資格
await unroll(T); let run2 = await start(T); r = await call(T, 'awaken_roll', { p_run: run2 })
ok(r.ok && r.aw === null, '個人冷卻（7 天）內：沒有資格', r)
// 每日全服上限
await cfg({ day: 1 }); await db.query(`insert into public.awaken_state (user_id) values ($1) on conflict do nothing`, [other]); await unroll(other)
let run3 = await start(other); r = await call(other, 'awaken_roll', { p_run: run3 })
ok(r.ok && r.aw === null, '每日全服上限已滿：今天不再發資格', r)
await cfg({ day: 5 }); await unroll(other); run3 = await start(other); r = await call(other, 'awaken_roll', { p_run: run3 })
ok(r.ok && r.aw, '上限以內：另一個帳號取得資格', r)
// 已結算的場次不能登記
await age(run3, 100); const so = JSON.parse(await sv(other))
await call(other, 'run_settle', { p_run: run3, p_rev: so.rev, p_t: 90, p_gold: 10, p_kills: 5, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'dead' })
r = await call(other, 'awaken_claim', { p_run: run3, p_t: 90 })
ok(!r.ok && r.reason === 'late' && (await bcs('beta')).length === 1, '場次已結算才登記：拒絕、沒有廣播', r)
// 新帳號門檻
const N = await mk('n@x', 'tester', 0); r = await call(N, 'awaken_roll', { p_run: await start(N) })
ok(r.ok && r.aw === null, '已結算場次不到 need 場的新帳號：沒有資格', r)
// 正式站開放後：一般玩家上廣播、測試帳號不上
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'awaken'`)
let pr = await start(P, PROD); r = await call(P, 'awaken_roll', { p_run: pr }, PROD); await age(pr, 100); r = await call(P, 'awaken_claim', { p_run: pr, p_t: 80 }, PROD)
ok(r.ok && r.bc && (await bcs('prod')).length === 1, '正式站開放後：一般玩家的覺醒寫入正式站廣播', r)
const T2 = await mk('t2@x', 'tester'); pr = await start(T2, PROD); r = await call(T2, 'awaken_roll', { p_run: pr }, PROD); await age(pr, 100); r = await call(T2, 'awaken_claim', { p_run: pr, p_t: 80 }, PROD)
ok(r.ok && r.bc === null && (await bcs('prod')).length === 1, '正式站：測試帳號可以覺醒但不上廣播', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"tester"}') where k = 'awaken'`)

// GM 測試
let gr = await start(T); r = await call(T, 'awaken_test', { p_run: gr })
ok(!r.ok && r.reason === 'role', 'awaken_test：測試玩家被拒', r)
r = await call(P, 'awaken_test', { p_run: await start(P) })
ok(!r.ok && r.reason === 'role', 'awaken_test：一般玩家被拒', r)
gr = await start(G, PROD); r = await call(G, 'awaken_test', { p_run: gr }, PROD)
ok(!r.ok && r.reason === 'env', 'awaken_test：GM 從正式站呼叫被拒', r)
ok((await db.query(`select is_test from public.runs where id = $1`, [gr])).rows[0].is_test === false, '被拒的場次沒有被標成測試場次')
gr = await start(G); await age(gr, 400)
await db.query(`update public.runs set loot = '[["stone",2,false]]'::jsonb, stones = 4, elites = 3, kings = 1 where id = $1`, [gr])
const g0 = await sv(G), nb = (await bcs('beta')).length
r = await call(G, 'awaken_test', { p_run: gr })
let row = (await db.query(`select * from public.runs where id = $1`, [gr])).rows[0]
ok(r.ok && r.f === 'dk' && row.is_test && row.loot.length === 0 && row.stones === 0 && row.elites === 0 && row.kings === 0, 'awaken_test（GM＋Beta）：場次標成測試、已記錄的戰利品清空', [r, row.loot])
ok((await bcs('beta')).length === nb + 1 && (await bcs('prod')).length === 1, 'GM 測試的廣播只在 Beta')
ok((await db.query(`select count(*)::int c from public.audit_log where action = 'awaken_test' and actor = $1`, [G])).rows[0].c === 1, '寫入稽核紀錄')
r = await call(G, 'awaken_test', { p_run: gr })
ok(r.ok && (await bcs('beta')).length === nb + 1 && (await db.query(`select count(*)::int c from public.audit_log where action = 'awaken_test'`)).rows[0].c === 1, '同一場再測一次：可以，不重複廣播與稽核', r)
r = await call(G, 'run_drop', { p_run: gr, p_src: 'elite' })
ok(!r.ok && r.reason === 'void', '測試場次：run_drop 不擲掉落', r)
r = await call(G, 'run_drop', { p_run: gr, p_src: 'king', p_pots: { pot1: 5 }, p_pgot: { pot1: 5 } })
row = (await db.query(`select * from public.runs where id = $1`, [gr])).rows[0]
ok(!r.ok && row.pots === null && row.pgot === null && row.loot.length === 0, '測試場次：藥水回報也不記')
r = await call(G, 'awaken_roll', { p_run: gr })
ok(!r.ok && r.reason === 'norun', '測試場次不能再擲覺醒資格', r)
r = await call(G, 'run_settle', { p_run: gr, p_rev: JSON.parse(g0).rev, p_t: 400, p_gold: 9999, p_kills: 999, p_won: true, p_hp50: true, p_king: true, p_first: true })
row = (await db.query(`select * from public.runs where id = $1`, [gr])).rows[0]
ok(!r.ok && r.reason === 'void' && row.settled_at && row.outcome === 'void' && (await sv(G)) === g0, '測試場次：run_settle 直接結案，金幣／戰利品／經驗都不發，存檔沒變', r)
gr = await start(G); await call(G, 'awaken_test', { p_run: gr }); await db.query(`update public.runs set loot = '[["stone",9,false]]'::jsonb, stones = 9, lords = 1 where id = $1`, [gr]) // 就算之後被塞了紀錄
r = await call(G, 'run_claim', { p_rev: JSON.parse(g0).rev })
ok(r.ok && r.n === 0 && (await sv(G)) === g0 && (await db.query(`select outcome from public.runs where id = $1`, [gr])).rows[0].outcome === 'void', '測試場次：run_claim 不補領', r)
r = (await rpc(null, 'awaken_live', {}, BETA))
ok(r.status !== 200 || (r.body.rows || []).length === 0, '未登入：讀不到 awaken_live', r.status)
console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
