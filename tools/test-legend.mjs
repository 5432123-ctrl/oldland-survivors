// GM 傳奇事件的伺服器測試（PGlite，正式的 schema.sql + loot.sql）：node tools/test-legend.mjs
// 只有 GM 能指定、站別開關（正式站 off）、站別隔離、任何帳號都能被指定（一般玩家、訪客、測試玩家）、一場最多一次（重複指定、和自然覺醒互斥）、
// 取消、玩家端只認自己的場次、觸發只算一次、廣播一場一則、被指定的場次照常擲掉落與結算（和沒被指定的對照組結果相同、場次欄位不變）、操作履歷。
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.119.1', PROD = 'prod.119.1'
const raw = (u, fn, a = {}, ch = BETA) => rpc(u, fn, a, ch)
const call = async (u, fn, a = {}, ch = BETA) => (await rpc(u, fn, a, ch)).body
const cfg = (o) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'awaken'`, [JSON.stringify(o)])
const mk = async (email, role = 'player') => {
    const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]])
    await call(u, 'save_put', { p_data: { gold: 50, cls: 'knight', bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
    for (let i = 0; i < 3; i++) await db.query(`insert into public.runs (user_id, dungeon, diff, cls, started_at, settled_at, play_s) values ($1, 'goblin', 0, 'knight', now() - interval '1 hour', now() - interval '50 minutes', 300)`, [u])
    return u
}
const start = async (u, ch = BETA) => (await call(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, ch)).run
const age = (run, s) => db.query(`update public.runs set started_at = now() - make_interval(secs => $2) where id = $1`, [run, s])
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const row = async (run) => (await db.query(`select * from public.runs where id = $1`, [run])).rows[0]
const ev = async (run) => (await db.query(`select * from public.legend_events where run = $1 order by id`, [run])).rows
const bcs = async (env) => (await db.query(`select * from public.world_bc where kind = 'aw' and env = $1 order by id`, [env])).rows
const set = (u, run, o = {}, ch = BETA) => raw(u, 'gm_legend_set', { p_run: run, p_form: 'dk', p_secs: 90, p_mode: 'now', p_bc: true, ...o }, ch)

const G = await mk('gm@x', 'gm'), P = await mk('pp@x', 'player'), C = await mk('cc@x', 'player'), T = await mk('tt@x', 'tester'), Q = await mk('qq@x', 'player')
const c0 = (await db.query(`select v from public.game_config where k = 'awaken'`)).rows[0].v
ok(c0.gm && c0.gm.prod === 'off' && c0.gm.beta === 'on' && c0.on.prod === 'off', '預設：GM 指定事件正式站 off、Beta on；自然覺醒的開關沒動', c0)

// 權限
let run = await start(P), r = await set(P, run)
ok(r.status >= 400, '一般玩家呼叫 gm_legend_set：被拒', r)
r = await set(T, run); ok(r.status >= 400, '測試玩家呼叫 gm_legend_set：被拒', r)
r = await raw(P, 'gm_legend_list'); ok(r.status >= 400, '一般玩家呼叫 gm_legend_list：被拒', r)
r = await raw(P, 'gm_legend_cancel', { p_id: 1 }); ok(r.status >= 400, '一般玩家呼叫 gm_legend_cancel：被拒', r)
ok((await ev(run)).length === 0, '被拒的呼叫沒有留下任何事件')

// 站別
r = (await set(G, run, {}, PROD)).body
ok(r && !r.ok && r.reason === 'off', '正式站關閉：GM 從正式站指定 → off', r)
const prun = await start(Q, PROD)
ok((await row(prun)).env === 'prod' && (await row(run)).env === 'beta', 'run_start 記錄場次的站別')
r = (await set(G, prun)).body
ok(!r.ok && r.reason === 'norun', 'Beta 的 GM 不能指定正式站的場次', r)
await cfg({ gm: { prod: 'on', beta: 'on' } }); r = (await set(G, run, {}, PROD)).body
ok(!r.ok && r.reason === 'norun', '就算正式站開放，也不能從正式站指定 Beta 的場次', r)
await cfg({ gm: { prod: 'off', beta: 'on' } })

// 清單
r = await call(G, 'gm_legend_list')
let me = r.runs.find((x) => x.run === run)
ok(r.on === true && r.env === 'beta' && me && me.name === 'pp' && me.role === 'player' && me.cls === 'knight' && me.dg === 'goblin' && me.df === 0 && me.jl >= 1 && me.s >= 0 && me.ev === null && !r.runs.some((x) => x.run === prun), '清單：列出這一站正在出征的玩家（名稱、職業、JOB、副本、難度、時間），不含別站', r)
r = await call(G, 'gm_legend_list', {}, PROD)
ok(r.on === false && r.runs.some((x) => x.run === prun) && !r.runs.some((x) => x.run === run), '清單（正式站）：顯示關閉，只列正式站的場次', r)

// 參數
r = (await set(G, run, { p_form: 'dragon' })).body; ok(!r.ok && r.reason === 'form', '不存在的變身角色：拒絕', r)
r = (await set(G, run, { p_mode: 'x' })).body; ok(!r.ok && r.reason === 'mode', '不存在的觸發方式：拒絕', r)
r = (await set(G, '00000000-0000-0000-0000-000000000000')).body; ok(!r.ok && r.reason === 'norun', '不存在的場次：拒絕', r)

// 立刻觸發（一般玩家，不是測試帳號）
const row0 = await row(run), s0 = await sv(P)
r = (await set(G, run, { p_secs: 99999 })).body
let e = (await ev(run))[0]
ok(r.ok && e && e.secs === 180 && e.mode === 'now' && e.status === 'pending' && e.actor === G && e.user_id === P && e.env === 'beta', '指定成功：秒數由伺服器限制在 180 以內，記錄操作者、目標、場次、站別', [r, e])
r = (await set(G, run)).body; ok(!r.ok && r.reason === 'dup', '同一場再指定一次：dup（不能疊加）', r)
r = await call(G, 'gm_legend_list'); ok(r.runs.find((x) => x.run === run).ev === 'pending:now' && r.events[0].st === 'pending' && r.events[0].name === 'pp' && r.events[0].by === 'gm', '清單顯示這一場等待觸發', r.events[0])
r = await call(P, 'run_drop', { p_run: run, p_src: 'elite' })
ok(r.lg === true, 'run_drop 的回傳帶 lg 記號（沒收到中繼提示時的備援）', r)
r = await call(C, 'legend_take', { p_run: run }); ok(r.ok && r.ev === null, '別人讀不到這一場的事件', r)
r = await call(C, 'legend_fire', { p_run: run, p_t: 30 }); ok(!r.ok && r.reason === 'none', '別人不能替這一場觸發', r)
r = await call(P, 'legend_take', { p_run: run }, PROD); ok(r.ok && r.ev === null, '從正式站讀：沒有（關閉）', r)
r = await call(P, 'legend_take', { p_run: run })
ok(r.ok && r.ev && r.ev.f === 'dk' && r.ev.secs === 180 && r.ev.mode === 'now' && (await ev(run))[0].seen_at, '玩家讀到自己的事件 { f, secs, mode }，並記下送達時間', r)
await age(run, 60); r = await call(P, 'legend_fire', { p_run: run, p_t: 9999 })
e = (await ev(run))[0]; let b = await bcs('beta')
ok(r.ok && r.bc && e.status === 'fired' && e.t <= 66 && b.length === 1 && b[0].data.n === 'pp' && b[0].data.r === run && b[0].data.s === 180 && b[0].data.f === 'dk' && b[0].data.m === 'now', '觸發：登記一次並寫入一則廣播（名字、副本、變身、秒數、場次、觸發情境 now）', [r, b[0] && b[0].data])
r = await call(P, 'legend_fire', { p_run: run, p_t: 70 }); ok(!r.ok && r.reason === 'none' && (await bcs('beta')).length === 1, '再觸發一次：拒絕，不重複廣播', r)
r = await call(P, 'legend_take', { p_run: run }); ok(r.ok && r.ev === null, '觸發後讀不到待觸發事件（不會重複變身）', r)
r = (await set(G, run)).body; ok(!r.ok && r.reason === 'dup', '觸發過的場次不能再指定（不能延長）', r)
r = await call(P, 'run_drop', { p_run: run, p_src: 'elite' }); ok(r.lg === undefined, '觸發後 run_drop 不再帶 lg', r)
r = await call(C, 'awaken_live'); ok(r.rows.length === 1 && r.rows[0].r === run && r.rows[0].f === 'dk' && r.rows[0].left > 150, 'awaken_live（千里魔鏡核對）包含這一場', r)
r = await call(C, 'awaken_live', {}, PROD); ok(r.rows.length === 0, 'awaken_live（正式站）沒有', r)
r = await call(C, 'bc_list', { p_after: 0 }, PROD); ok(r.rows.every((x) => x.kind !== 'aw'), '正式站的廣播清單沒有這一則')

// 和自然覺醒互斥
await db.query(`insert into public.awaken_log (run, user_id, env, kind, form) values ($1, $2, 'beta', 'fate', 'dk') on conflict do nothing`, [run, P])
await cfg({ on: { beta: 'all', prod: 'off' } }); r = await call(P, 'awaken_claim', { p_run: run, p_t: 60 })
ok(!r.ok && r.reason === 'used', '指定事件觸發過的場次：自然覺醒不再登記', r)
await db.query(`delete from public.awaken_log where run = $1`, [run])

// 場次完全照常：欄位沒變、掉落照擲、結算和對照組相同
const row1 = await row(run)
ok(row1.is_test === row0.is_test && row1.is_test === false && row1.env === row0.env && row1.dungeon === row0.dungeon && row1.settled_at === null && row1.outcome === row0.outcome, '被指定的場次沒有變成測試場次，場次欄位不變')
const crun = await start(C); await age(crun, 60); await call(C, 'run_drop', { p_run: crun, p_src: 'elite' })
const A = { p_t: 280, p_gold: 40, p_kills: 60, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'dead' }
await age(run, 300); await age(crun, 300)
const sp = await sv(P), sc = await sv(C)
ok(sp.rev === s0.rev || sp.data.gold === s0.data.gold, '指定與觸發本身不改存檔的金幣')
const rp = await call(P, 'run_settle', { p_run: run, p_rev: sp.rev, ...A }), rc = await call(C, 'run_settle', { p_run: crun, p_rev: sc.rev, ...A })
const sp2 = await sv(P), sc2 = await sv(C), strip = (x) => JSON.stringify({ ...x, loot: undefined, rev: undefined, items: undefined, run: undefined, data: undefined, save: undefined })
ok(rp.ok && rc.ok && sp2.data.gold - sp.data.gold === sc2.data.gold - sc.data.gold && sp2.data.gold > sp.data.gold, '結算：金幣照常入帳，和沒被指定的對照組相同（+' + (sp2.data.gold - sp.data.gold) + '）', [rp, rc])
ok(Object.keys(rp).sort().join() === Object.keys(rc).sort().join() && (await row(run)).outcome === (await row(crun)).outcome && (await row(run)).outcome !== 'void', '結算結果的結構與場次結果和對照組相同（不是 void）', [strip(rp), strip(rc), (await row(run)).outcome])
{ const noAt = (j) => JSON.stringify(j || null, (k, v) => (k === 'at' ? undefined : v)) // v1.13.1：at = 拿到經驗的時間（勇者榜同分排序用），兩場不會同一毫秒
    ok(noAt(sp2.data.job) === noAt(sc2.data.job), 'JOB 經驗和對照組相同', [sp2.data.job, sc2.data.job]) }

// 下一次絕境（fate）＋取消＋場次結束失效＋測試玩家與訪客
const trun = await start(T)
r = (await set(G, trun, { p_mode: 'fate', p_bc: false, p_secs: 5 })).body; const id1 = r.id
e = (await ev(trun))[0]; ok(r.ok && e.mode === 'fate' && e.secs === 30 && e.bc === false, '測試玩家也能被指定；fate 模式、秒數下限 30、不廣播', e)
r = await call(T, 'legend_take', { p_run: trun }); ok(r.ev && r.ev.mode === 'fate', '玩家讀到 fate 事件', r)
r = await call(G, 'gm_legend_cancel', { p_id: id1 }); ok(r.ok && (await ev(trun))[0].status === 'cancelled', 'GM 取消還沒觸發的指定', r)
r = await call(G, 'gm_legend_cancel', { p_id: id1 }); ok(!r.ok && r.reason === 'none', '取消第二次：none', r)
r = await call(T, 'legend_fire', { p_run: trun, p_t: 10 }); ok(!r.ok && r.reason === 'none', '取消後玩家端無法觸發', r)
r = (await set(G, trun, { p_mode: 'fate', p_bc: false })).body; ok(r.ok, '取消後可以重新指定同一場', r)
b = await bcs('beta'); r = await call(T, 'legend_fire', { p_run: trun, p_t: 10 })
ok(r.ok && r.bc === null && (await bcs('beta')).length === b.length, '指定「不廣播」：觸發時沒有廣播', r)
r = await call(G, 'gm_legend_cancel', { p_id: (await ev(trun))[1].id }); ok(!r.ok && r.reason === 'none', '已觸發的事件不能取消', r)

const anon = await user('anon-guest@x'); await call(anon, 'account_bootstrap'); await call(anon, 'save_put', { p_data: { gold: 0, cls: 'knight', bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
const arun = await start(anon); r = (await set(G, arun, { p_mode: 'fate' })).body
ok(r.ok, '新帳號／訪客（沒有任何完成場次、不是測試帳號）也能被指定', r)
const as = await sv(anon); await age(arun, 200)
r = await call(anon, 'run_settle', { p_run: arun, p_rev: as.rev, p_t: 180, p_gold: 5, p_kills: 5, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'dead' })
r = await call(anon, 'legend_fire', { p_run: arun, p_t: 190 }); ok(!r.ok && r.reason === 'late', '場次結束後才觸發：late（指定只在那一場有效）', r)
r = await call(anon, 'legend_take', { p_run: arun }); ok(r.ev === null, '場次結束後讀不到事件', r)
r = await call(G, 'gm_legend_list'); ok(r.events.find((x) => x.dg && x.name !== 'pp' && x.st === 'expired'), '清單把場次已結束的待觸發事件顯示為已失效', r.events.map((x) => x.st))
r = (await set(G, arun)).body; ok(!r.ok && r.reason === 'norun', '已結算的場次不能指定', r)

// 自然覺醒過的場次不能再指定
const urun = await start(C); await db.query(`insert into public.awaken_log (run, user_id, env, kind, form, claimed_at) values ($1, $2, 'beta', 'fate', 'dk', now())`, [urun, C])
r = (await set(G, urun)).body; ok(!r.ok && r.reason === 'used', '這一場已經自然覺醒過：used', r)

// GM 自用的測試場次不受影響，也不能當成指定目標
await db.query(`update public.game_config set v = v || '{"on":{"beta":"tester","prod":"off"}}'::jsonb where k = 'awaken'`)
const grun = await start(G); r = await call(G, 'awaken_test', { p_run: grun })
ok(r.ok && (await row(grun)).is_test === true, 'GM 自用測試場次照舊（is_test）', r)
r = (await set(G, grun)).body; ok(!r.ok && r.reason === 'norun', '測試場次不能當成傳奇事件的目標', r)

// 舊版用戶端（還不認得傳奇事件）：清單標示 old、不能指定；v1.7.0 的用戶端可以
const O = await mk('old@x', 'player'), orun = (await call(O, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.115.1')).run
r = await call(G, 'gm_legend_list'); const ol = r.runs.find((x) => x.run === orun)
ok(ol && ol.old === true && r.runs.filter((x) => x.run !== orun).every((x) => x.old === false) && (await row(orun)).cv === 115, '清單：舊版用戶端的場次標示 old（場次記錄了用戶端版本）', ol)
r = (await set(G, orun)).body; ok(!r.ok && r.reason === 'old' && (await ev(orun)).length === 0, '舊版用戶端的場次不能被指定（不對它發事件）', r)
// fate 模式的廣播帶 m = fate
const frun = await start(C); r = (await set(G, frun, { p_mode: 'fate' })).body; await call(C, 'legend_fire', { p_run: frun, p_t: 3 })
b = await bcs('beta'); ok(r.ok && b[b.length - 1].data.r === frun && b[b.length - 1].data.m === 'fate', '下一次絕境觸發的廣播帶 m = fate', b[b.length - 1].data)

// 封鎖中的帳號
const brun = await start(Q); await db.query(`update public.profiles set banned = true where id = $1`, [Q])
r = (await set(G, brun)).body; ok(!r.ok && r.reason === 'banned', '封鎖中的帳號不能被指定', r)

// 履歷
r = (await db.query(`select action, count(*)::int c from public.audit_log where action like 'legend_%' group by 1 order by 1`)).rows
ok(r.length === 2 && r[0].action === 'legend_cancel' && r[0].c === 1 && r[1].action === 'legend_set' && r[1].c === 5, '操作履歷：5 次指定、1 次取消（被拒的不算）', r)
r = (await db.query(`select count(*)::int c from public.awaken_log where claimed_at is not null and run in (select run from public.legend_events)`)).rows[0]
ok(r.c === 0, '指定事件不寫進自然覺醒的紀錄（兩者分開統計）')

console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
