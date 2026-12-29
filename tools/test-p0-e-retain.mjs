// P0-09／P0-19（開發線 E，2026-12-28）的伺服器測試：
//   自動狩獵不限時（不扣額度、停止條件與通關限制照舊、背景補算與逾時照舊、每日彙總分得出自動與手動、cfg-e.sql 可重跑）、
//   場次封存與分級保存（至少 180 天、未結算的不清、封存後查得到、補領與額度不受影響）、長期保存的紀錄不清、
//   逐人每日收支（來源正確、金額對得上、合併不重複）、鑽石逐筆查詢（玩家、來源、日期）、容量警示、
//   高嚴重度資產異常推播（模擬通道：合併、每小時上限、正常營運不推播、測試帳號不推播）、權限。
//   node tools/test-p0-e-retain.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const PROD = 'prod.111.0'
const call = async (uid, fn, args = {}, cl = PROD) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q = async (s, p) => (await db.query(s, p)).rows, one = async (s, p) => (await q(s, p))[0], v = async (s, p) => (await one(`select ${s} v`, p)).v
const rev = async (u) => (await one(`select rev from public.saves where user_id = $1`, [u])).rev
const DG = Object.keys(C.dg)[0], DG2 = Object.keys(C.dg)[1], MOB = Object.keys(C.dg[DG].mobs)[0]
const P = await user('p@x'), Q = await user('q@x'), T = await user('t@x'), GM = await user('gm@x')
for (const u of [P, Q, T, GM]) { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者' }, p_rev: 0 }) }
await db.query(`update public.profiles set role = 'gm', name = '管理員' where id = $1`, [GM]); await db.query(`update public.profiles set role = 'tester', name = '測試員' where id = $1`, [T])
await db.query(`update public.profiles set name = case id when $1 then '甲' else '乙' end where id = any($2)`, [P, [P, Q]])
for (const u of [P, Q]) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, 0) on conflict do nothing`, [u, DG])
const start = (u) => call(u, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }), hunt = (u, dg = DG) => call(u, 'hunt_run_start', { p_dungeon: dg, p_diff: 0, p_cls: 'knight' })
const back = (id, s) => db.query(`update public.runs set started_at = started_at - make_interval(secs => $2) where id = $1`, [id, s])
const settle = async (u, id, g = 100, t = 200) => call(u, 'run_settle', { p_run: id, p_t: t, p_gold: g, p_kills: 50, p_won: false, p_hp50: false, p_king: false, p_first: false, p_rev: await rev(u), p_end: 'retreat' })
const older = () => db.query(`update public.runs set started_at = started_at - interval '1 hour' where settled_at is not null and started_at > now() - interval '1 hour'`)

// ── 1. 自動狩獵不限時（cfg-e.sql）
const CFG = fs.readFileSync(new URL('../supabase/launch/cfg-e.sql', import.meta.url), 'utf8')
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"off"'), '{unl,prod}', '"off"') where k = 'hunt'`)
const card0 = await v(`(select v -> 'card' from public.game_config where k = 'hunt')`)
await db.exec(CFG); const c1 = await q(`select k, v from public.game_config order by k`); await db.exec(CFG)
ok(JSON.stringify(c1) === JSON.stringify(await q(`select k, v from public.game_config order by k`)), 'cfg-e.sql 可以重複執行')
const HC = await v(`(select v from public.game_config where k = 'hunt')`); ok(HC.on.prod === 'all' && HC.unl.prod === 'all' && JSON.stringify(HC.card) === JSON.stringify(card0), 'cfg-e.sql：全員開放、全員不限時，月卡數值不動', HC)
let r = await call(P, 'hunt_state'); ok(r.on && r.unl && !r.card.on, '一般玩家（沒有月卡）：不限時', r)
await db.query(`insert into public.hunt_day (user_id, env, day, used_s) values ($1, 'prod', (now() at time zone 'Asia/Taipei')::date, 99999)`, [P])
r = await hunt(P); ok(r.ok, '免費時間早就用完也能開場', r); const h1 = r.run
ok((await one(`select kd, free from public.hunt_runs where run = $1`, [h1])).kd === 'unl', '場次記為不限時、不扣免費時間')
await back(h1, 400); r = await settle(P, h1); ok(r.ok, '自動狩獵的場次照常結算'); r = await call(P, 'hunt_report', { p_run: h1, p_secs: 180 })
ok(r.hunt.unl && (await one(`select used_s from public.hunt_day where user_id = $1`, [P])).used_s === 99999, '回報時間：不扣免費額度，時間照記')
ok((await hunt(P, DG2)).reason === 'hunt_clear', '沒通關過的副本照舊不能自動狩獵')
await older(); r = await hunt(P); const h2 = r.run; await back(h2, 500); r = await hunt(P); ok(r.ok && (await one(`select closed_at from public.hunt_runs where run = $1`, [h2])).closed_at, '沒回報的場次在下一次開場時照舊由伺服器結清')
r = await call(P, 'run_claim', { p_rev: await rev(P) }); await older()
// 自動與手動分得出來
r = await start(P); await back(r.run, 400); r = await settle(P, r.run, 70); const mg = r.sum.gold; await older()
const ec = Object.fromEntries((await q(`select m || '|' || dim k, sum(v)::float n from public.econ_daily where role = 'player' group by 1`)).map((x) => [x.k, x.n])), D = '|' + DG + '@0'
ok(ec['runs' + D] - ec['auto_runs' + D] >= 1 && ec['auto_runs' + D] >= 1 && ec['auto_secs' + D] > 0 && Math.abs(ec['gold_in:pickup' + D] - ec['auto_gold' + D] - mg) < 0.01, '每日彙總分得出自動與手動（場次、時間、金幣）', ec)
ok((await q(`select 1 from public.econ_daily where m like 'hunt_run' and dim = 'unl'`)).length === 1, '自動狩獵時數依類別記錄（不限時）')

// ── 2. 逐人每日收支
const sums = async (u) => { const o = {}; for (const [, , , rr, src, i, x] of (await call(GM, 'gm_res', { p_user: u, p_days: 7 })).rows) { const k = rr + ':' + src; o[k] = (o[k] || 0) + +i - +x } return o }
let a = await sums(P); ok(a['gold:run_settle:auto'] > 0 && a['gold:run_settle:manual'] === mg, '收支來源：自動狩獵與手動結算分開', a)
await db.query(`insert into public.mails (user_id, sender, title, items) values ($1, 'gm', 't', '[{"k":"gold","n":5000},{"k":"dia","n":300},{"k":"stone","n":7}]')`, [P])
const mid = (await one(`select max(id)::int i from public.mails`)).i; r = await call(P, 'mail_claim', { p_ids: [mid], p_rev: await rev(P) }); ok(r.ok, '領信', r)
a = await sums(P); ok(a['gold:mail_claim'] === 5000 && a['dia:mail_claim'] === 300 && a['stone:mail_claim'] === 7, '收支：信件的金幣、鑽石、強化石', a)
{ const d = (await one(`select data from public.saves where user_id = $1`, [P])).data, i = d.bag.findIndex((x) => x && x.k === 'stone'); d.wh = [d.bag[i]]; d.bag[i] = null; await db.query(`update public.saves set data = $2 where user_id = $1`, [P, JSON.stringify(d)]); ok(!Object.keys(await sums(P)).some((k) => k === 'stone:sql'), '強化石在背包與倉庫之間搬動不算收支') }
const g0 = (await one(`select sum(g)::float g, count(*)::int n from public.res_log`)), b4 = JSON.stringify(await sums(P))
ok(await v(`public._res_roll()`) === g0.n && (await v(`(select count(*)::int from public.res_log)`)) === 0 && JSON.stringify(await sums(P)) === b4, '合併進每日收支：查詢結果不變、不重複')
ok(await v(`public._res_roll()`) === 0 && JSON.stringify(await sums(P)) === b4, '重複執行合併：不會重複計算')
{ const w = await v(`(select sum(vin - vout)::float from public.res_day where r = 'gold')`), s = await v(`(select sum(vin - vout)::float from public.res_sum where r = 'gold')`), real = await v(`(select sum((data ->> 'gold')::numeric)::float from public.saves)`); ok(w === s && w === real, '全服合計＝逐人合計＝存檔裡的金幣總和', [w, s, real]) }
r = await call(GM, 'gm_res', { p_days: 7, p_r: 'dia' }); ok(r.rows.every((x) => x[3] === 'dia') && r.names.mail_claim === '信件領取', '全服依來源彙總（只看鑽石）', r.rows)

// ── 3. 鑽石逐筆查詢
await db.query(`insert into public.mails (user_id, sender, title, items) values ($1, 'gm', 't', '[{"k":"dia","n":50}]')`, [Q]); await call(Q, 'mail_claim', { p_ids: [mid + 1], p_rev: await rev(Q) })
await db.query(`insert into public.dia_log (user_id, env, src, fns, d, b, a, at) select $1, 'prod', 'xmas_buy', '{}', -1, 100, 99, now() - interval '10 days' from generate_series(1, 60)`, [P]).catch(async (e) => ok(false, '測試資料', String(e)))
r = await call(GM, 'gm_dia_log'); ok(r.rows.length === 2 && r.sum.length === 1 && +r.sum[0].vin === 350, '預設最近 7 天', [r.rows.length, r.sum])
r = await call(GM, 'gm_dia_log', { p_user: Q }); ok(r.rows.length === 1 && r.rows[0].d == 50 && r.rows[0].name === '乙', '依玩家')
const dt = (d) => new Date(Date.now() + 288e5 - d * 864e5).toISOString().slice(0, 10)
r = await call(GM, 'gm_dia_log', { p_src: 'xmas_buy', p_from: dt(12), p_to: dt(8) }); const r2 = await call(GM, 'gm_dia_log', { p_src: 'xmas_buy', p_from: dt(12), p_to: dt(8), p_before: r.rows[49].id }); ok(r.rows.length === 50 && r2.rows.length === 10 && +r.sum[0].vout === 60 && r2.sum === null, '依來源與日期、分頁', [r.rows.length, r2.rows.length])
ok((await call(GM, 'gm_dia_log', { p_from: dt(12), p_to: dt(11) })).rows.length === 0, '日期範圍外沒有資料')

// ── 4. 分級保存
await db.query(`delete from public.runs`); await db.query(`delete from public.hunt_runs`); await db.query(`delete from public.run_obs`)
const mk = (id, st, se, o = {}) => db.query(`insert into public.runs (id, user_id, dungeon, diff, cls, started_at, settled_at, loot, stones, outcome, env) values ($1, $2, $3, 0, 'knight', now() - make_interval(days => $4), case when $5::int is null then null else now() - make_interval(days => $5) end, $6, 3, $7, 'prod')`, [id, o.u || P, DG, st, se, JSON.stringify(o.loot || []), se == null ? null : 'win'])
const id = (i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`
await mk(id(1), 1, 1); await mk(id(2), 5, 5, { loot: [['g_sword1', 1, 0]] }); await mk(id(3), 100, null, { loot: [['g_sword1', 1, 0]] }); await mk(id(4), 179, 179); await mk(id(5), 181, 181); await mk(id(6), 181, null, { loot: [['g_sword1', 1, 0]], u: Q }); await mk(id(7), 10, 1)
await db.query(`insert into public.hunt_runs (run, user_id, env, day, free, at, closed_at) values ($1, $2, 'prod', current_date - 5, false, now() - interval '5 days', null), ($3, $2, 'prod', current_date - 179, false, now() - interval '179 days', now()), ($4, $2, 'prod', current_date - 181, false, now() - interval '181 days', now())`, [id(2), P, id(4), id(5)])
await db.query(`insert into public.run_obs (run, user_id, at) values ($1, $3, now() - interval '179 days'), ($2, $3, now() - interval '181 days')`, [id(4), id(5), P]).catch(async (e) => ok(false, 'run_obs 測試資料', String(e)))
for (const [d, w] of [[179, 1], [181, 2]]) await db.query(`insert into public.raid_rooms (id, code, key, env, boss, leader, state, created_at) values ($1::uuid, right($1::uuid::text, 6), 'k', 'prod', 'gobking', $2, 'done', now() - make_interval(days => $3))`, [id(100 + w), P, d]).catch(async (e) => ok(false, 'raid 測試資料', String(e)))
await start(P); ok((await v(`(select count(*)::int from public.runs where id = any($1))`, [[1, 2, 3, 4, 5, 7].map(id)])) === 6, '玩家開場不再順手刪除舊場次')
r = await v(`public._retain_sweep()`); const runs = (await q(`select id from public.runs where id = any($1) order by id`, [[1, 2, 3, 4, 5, 6, 7].map(id)])).map((x) => +x.id.slice(-3)), arc = await q(`select * from public.run_arc order by id`)
ok(JSON.stringify(runs) === '[1,3,7]', '留在近期表：3 天內結算的，以及還沒結算的（100 天前的也在）', runs)
ok(JSON.stringify(arc.map((x) => +x.id.slice(-3))) === '[2,4]', '封存 180 天內結算完的場次；超過 180 天的清掉', [arc.map((x) => x.id), r])
ok(arc[0].hunt === true && arc[0].loot[0][0] === 'g_sword1' && arc[0].stones === 3 && arc[0].outcome === 'win' && (await one(`select closed_at from public.hunt_runs where run = $1`, [id(2)])).closed_at, '封存保留查詢需要的欄位，沒結清的狩獵時間先結清', arc[0])
ok((await v(`(select count(*)::int from public.run_obs)`)) === 1 && (await q(`select 1 from public.hunt_runs where run = any($1)`, [[id(4), id(5)]])).length === 1 && (await v(`(select count(*)::int from public.raid_rooms)`)) === 1, '逐場摘要、自動狩獵、團本：179 天前的保留、181 天前的清掉')
r = await v(`public._retain_sweep()`); ok(r.arc === 0 && r.arc_del === 0, '再跑一次沒有變化', r)
await db.query(`update public.game_config set v = v || '{"run_days":7,"pvp_days":1}'::jsonb where k = 'retain'`); ok((await v(`public._ret_days('run_days')`)) === 180 && (await v(`public._ret_days('pvp_days')`)) === 180, '設定填得比 180 天短也一律保留 180 天')
r = await call(GM, 'gm_player', { p_user: P }); ok(r.runs.some((x) => x.dg === DG && x.hunt) && r.runs.length >= 4, '玩家檔案：近期與封存的場次一起看得到', r.runs && r.runs.length)
{ const s = await rev(P); r = await call(P, 'run_claim', { p_rev: s }); ok(r.ok && r.data.bag.concat(r.data.box).some((x) => x && x.k === 'g_sword1'), '100 天前沒回來結算的場次還可以補領', r.n) }
await db.query(`insert into public.asset_log (user_id, ev, k, u, q, at) values ($1, 'drop', 'g_sword1', 1, 0, now() - interval '900 days')`, [P]); await db.query(`insert into public.play_day (user_id, day, env) values ($1, current_date - 900, 'prod')`, [P]); await db.query(`insert into public.seen_day values ($1, current_date - 900, 'prod')`, [P])
r = await call(GM, 'gm_upkeep', { p_prune: true }); ok(r.ok && (await v(`(select count(*)::int from public.asset_log where at < now() - interval '800 days')`)) === 1 && (await v(`(select count(*)::int from public.play_day where day < current_date - 800)`)) === 1 && (await v(`(select count(*)::int from public.seen_day where day < current_date - 800)`)) === 1, '長期保存：白裝履歷、每日玩家統計清理時都不刪', r)
r = await call(GM, 'gm_overview'); ok(r.runs && 'live' in r.runs && 'start_24h' in r.runs && r.opsnm.hunt, '營運總覽照常', r.runs)
{ const L = await v(`public._season_scope()`).catch(() => null); ok(!L || ['run_arc', 'res_log', 'res_day', 'res_sum'].every((t) => JSON.stringify(L).includes(t)), '新資料表都登記在重置範圍') }

// ── 5. 容量警示
ok((await v(`public._db_watch()`)).lv === 0 && !(await q(`select 1 from public.ops_events where kind = 'capacity'`)).length, '容量正常：沒有事件')
await db.query(`update public.game_config set v = v || '{"db_mb":[1,2,999999]}'::jsonb where k = 'retain'`); r = await v(`public._db_watch()`); await db.query(`select public._db_watch()`)
{ const e = await q(`select * from public.ops_events where kind = 'capacity'`); ok(r.lv === 2 && e.length === 1 && e[0].n === 1 && e[0].notify === 'digest' && e[0].detail.tables, '達到門檻：進事件中心一筆、不重複', e.map((x) => [x.title, x.n])) }
r = await call(GM, 'gm_retain'); ok(r.mb > 0 && r.days.length === 1 && r.tables.length === 12, 'GM 看得到容量、各資料表最舊日期與保留天數', r.tables && r.tables.length)
r = await v(`public._retain_tick()`); ok(!r.err, '每小時排程各步驟都成功', r)

// ── 6. 資產異常推播（模擬通道，不會真的送出）
await db.query(`update public.asset_flags set state = 'ok' where sev >= 3`); await db.query(`delete from public.ops_events`)
await db.exec(`create schema net; create table net.sent (id bigserial primary key, url text, body jsonb); create table net._http_response (id bigint primary key, status_code integer, content text, error_msg text, timed_out boolean);
create function net.http_post(url text, body jsonb, params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000) returns bigint language sql as $$ insert into net.sent (url, body) values (url, body) returning id $$;
create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text, created_at timestamptz default now());`)
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('ops_notify_telegram', $1)`, ['123456789:' + 'T'.repeat(35) + '|987654321']) // 假的權杖：只寫進上面的模擬表
const sent = async () => (await q(`select body ->> 'text' t from net.sent order by id`)).map((x) => x.t)
await start(Q).catch(() => 0); await db.query(`select public._retain_tick()`); ok((await sent()).length === 0, '正常營運：沒有任何推播', await sent())
await db.query(`select public._flag($1, 'gold_high', 2, 'x', '{}')`, [P]); ok((await sent()).length === 0, '中、低嚴重度：不推播')
await db.query(`select public._flag($1, 'dup_uid', 3, 'a', '{"u":1}')`, [P]); let s = await sent(); ok(s.length === 1 && s[0].includes('裝備識別碼重複') && s[0].includes('甲'), '高嚴重度：立刻推播一則', s)
await db.query(`select public._flag($1, 'dup_uid', 3, 'a', '{"u":1}')`, [P]); ok((await sent()).length === 1, '同一筆重複發生：不再推播')
await db.query(`select public._flag($1, 'dup_uid', 3, 'b', '{"u":2}')`, [P]); ok((await sent()).length === 1 && (await one(`select n from public.ops_events where kind = 'asset'`)).n === 2, '同一人同一天同一種：合併在同一個事件、不再推播')
await db.query(`select public._flag($1, 'dup_uid', 3, 'a', '{}')`, [T]); ok((await sent()).length === 1 && (await q(`select 1 from public.ops_events where kind = 'asset' and notify = 'digest'`)).length === 1, '測試帳號：只進事件中心')
await db.query(`update public.game_config set v = v || '{"push_h":2}'::jsonb where k = 'assets'`); await db.query(`select public._flag($1, 'enh_bad', 3, 'a', '{}')`, [P]); ok((await sent()).length === 2, '第二種異常：第二則')
for (const [u, k] of [[Q, 'enh_bad'], [Q, 'dup_uid'], [Q, 'locked_q']]) await db.query(`select public._flag($1, $2, 3, 'a', '{}')`, [u, k])
ok((await sent()).length === 2 && (await v(`(select count(*)::int from public.ops_events where kind = 'asset' and nstate = 'pending')`)) === 3, '達到每小時上限：先保留、不送出')
await db.query(`update public.ops_events set nsent_at = nsent_at - interval '61 minutes' where nsent_at is not null`); await db.query(`select public._retain_tick()`); s = await sent(); ok(s.length === 3 && s[2].includes('3 筆') && !(await q(`select 1 from public.ops_events where kind = 'asset' and nstate = 'pending'`)).length, '下一輪：累積的合併成一則送出', s[2])
// 鑽石對帳：其他伺服器函式發的鑽石不算異常；存檔帶入的算
await db.query(`delete from public.dia_log`); await db.query(`update public.saves set data = data || '{"dia":900}'::jsonb where user_id = $1`, [Q]); ok((await q(`select 1 from public._asset_check() where user_id = $1 and kind = 'dia_mismatch'`, [Q])).length === 1, '來源不明的鑽石：找得到')
await db.query(`insert into public.dia_log (user_id, env, src, fns, d, b, a) values ($1, 'prod', 'vwheel_spin', '{}', 850, 50, 900)`, [Q]); ok(!(await q(`select 1 from public._asset_check() where user_id = $1 and kind = 'dia_mismatch'`, [Q])).length, '新功能發的鑽石有逐筆紀錄：不誤報')
await db.query(`insert into public.dia_log (user_id, env, src, fns, d, b, a) values ($1, 'prod', 'save_put', '{}', 10, 0, 10)`, [Q]); ok((await q(`select 1 from public._asset_check() where user_id = $1 and kind = 'dia_src'`, [Q])).length === 1, '用戶端存檔帶入鑽石：高嚴重度異常')

// P2-03A：系統標成緊急的其他事件也推播；GM 自己的操作、Beta、過期的不推播；金幣與鑽石產出監看
{
    await db.query(`delete from public.ops_events`); const n0 = (await sent()).length, push = async () => { await db.query(`select public._ops_notify_push()`); return (await sent()).slice(n0) }
    await db.query(`select public._event('vwheel', 3, '小瑪莉偏差', '{}', 'p2:a', 'urgent', 'prod', 'system')`); let m = await push(); ok(m.length === 1 && m[0].includes('小瑪莉偏差') && m[0].includes('營運異常'), '小瑪莉偏差這類系統緊急事件：會推播', m)
    await push(); ok((await sent()).length === n0 + 1, '同一件事不重送')
    await db.query(`select public._event('emergency', 4, 'GM 自己按的', '{}', 'p2:b', 'urgent', 'prod', 'gm'), public._event('vwheel', 3, 'Beta', '{}', 'p2:c', 'urgent', 'beta', 'system'), public._event('act', 3, '很久以前的', '{}', 'p2:d', 'urgent', 'prod', 'system')`)
    await db.query(`update public.ops_events set last_at = now() - interval '3 days' where dkey = 'p2:d'`); ok((await push()).length === 1, 'GM 自己的操作、Beta、兩天前的舊事件：不推播')
    const day = (i) => `((now() at time zone 'Asia/Taipei')::date - ${i})`, put = async (i, g, d, users) => { await db.query(`delete from public.play_day where day = ${day(i)}`); await db.query(`delete from public.econ_daily where day = ${day(i)}`)
        await db.query(`insert into public.play_day (day, user_id, env, role, runs) select ${day(i)}, gen_random_uuid(), 'prod', 'player', 1 from generate_series(1, $1)`, [users])
        await db.query(`insert into public.econ_daily (day, env, role, m, dim, v) values (${day(i)}, 'prod', 'player', 'gold_in:run', 'x', $1), (${day(i)}, 'prod', 'player', 'dia_in:act', '', $2)`, [g * users, d * users]) }
    const w = async () => (await v(`public._econ_watch()`)), eq = async () => (await q(`select title from public.ops_events where kind = 'econ'`)).map((x) => x.title)
    await put(1, 1000, 50, 30); await put(2, 900, 40, 30); await put(0, 5000, 50, 30); ok((await w()) === 0, '產出監看：前面不到 3 天的資料，不判斷')
    await put(3, 800, 45, 30); await put(0, 1900, 90, 30); ok((await w()) === 0, '產出監看：平日上限的兩倍以內不通報')
    await put(0, 5000, 50, 10); ok((await w()) === 0, '產出監看：今天不到 20 人不判斷')
    await put(0, 2100, 90, 30); ok((await w()) === 1 && (await eq())[0] === '金幣產出超過平日上限' && (await w()) === 0, '產出監看：金幣超過兩倍通報一次，同一天不重複', await eq())
    await put(0, 2100, 150, 60); ok((await w()) === 1 && (await eq()).length === 2, '產出監看：鑽石分開判斷；看平均每人，不是總量', await eq())
    m = await push(); ok(m.length === 3 && m.some((x) => x.includes('金幣產出超過平日上限') && x.includes('平均每人')), '產出異常：推播到營運警報', m)
    r = await v(`public._retain_tick()`); ok(!r.err && r.econ === 0, '每小時排程包含產出監看', r)
}

// ── 7. 權限
for (const f of ['gm_dia_log', 'gm_res', 'gm_retain']) ok((await call(P, f))._err === 403 && (await call(null, f))._err, '一般玩家與未登入不能呼叫 ' + f)
{ const x = await q(`select p.proname from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname = any($1) and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))`, [['_ret_days', '_stone_n', '_res_log_trg', '_res_roll', '_runs_of', '_retain_sweep', '_db_watch', '_asset_alert', '_asset_watch', '_econ_watch', '_retain_tick', '_src_names']]); ok(!x.length, '內部函式不開放', x)
  const t = await q(`select t from unnest(array['run_arc', 'res_log', 'res_day', 'res_sum', 'retain_log']) t where has_table_privilege('authenticated', 'public.' || t, 'select') or has_table_privilege('anon', 'public.' || t, 'select') or not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass)`); ok(!t.length, '新資料表玩家讀不到、開啟 RLS', t) }
console.log(`\n${n - fails} / ${n} 通過`)
process.exit(fails ? 1 : 0)
