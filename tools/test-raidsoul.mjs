// 團本帶魂魄（PLAN-011，2026-12-24 Beta）的伺服器規則測試（PGlite，schema.sql＋loot.sql）
//   node tools/test-raidsoul.mjs
// 驗證：raid_soul 只在開戰後、對這一場的隊員生效；扣 1 張招魂幡（Beta 扣測試錢包、其他站扣背包）；同一場重送不再扣；
//   沒收服、沒招魂幡、不是隊員、還沒開戰、開關關閉都被拒絕而且不扣；未登入不能呼叫。
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.340.0', PROD = 'prod.340.0'
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const ep0 = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1, ep = typeof ep0 === 'number' ? ep0 : 1
const mk = async (name) => {
    const u = await user(name + '@example.com')
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave({ ep }), p_rev: 0 })
    await setSave(u, mkSave({ name, cls: 'knight', ep }))
    await db.query(`update public.profiles set name = $2, role = 'tester' where id = $1`, [u, name])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 1), ($1, 'goblin', 2) on conflict do nothing`, [u])
    return u
}
const cfg = (await one(`select public._cfg() c`)).c, forms = Object.keys(cfg.tf.forms), F = forms[0], F2 = forms[1], SC = cfg.tf.scroll
const unlock = (u, f, env) => db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, $2, $3) on conflict do nothing`, [u, f, env])
const tsc = (u, v) => db.query(`insert into public.soul_tdia (user_id, sc) values ($1, $2) on conflict (user_id) do update set sc = $2`, [u, v])
const tscOf = async (u) => +((await one(`select sc from public.soul_tdia where user_id = $1`, [u]))?.sc ?? 0)
const bagN = async (u) => { const d = (await getSave(u)).data; return (d.bag || []).reduce((a, x) => a + (x && x.k === SC ? (x.n | 0) || 1 : 0), 0) }
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"all"}') where k = 'tf'`)
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"all"}') where k = 'raid'`) // 測試用：兩站的團本都開
ok((await one(`select v -> 'raid' j from public.game_config where k = 'tf'`)).j.prod === 'off', '預設開關：正式站 off、Beta all', await one(`select v -> 'raid' j from public.game_config where k = 'tf'`))

const A = await mk('sa'), B = await mk('sb'), C = await mk('sc')
await unlock(A, F, 'beta'); await tsc(A, 2); await tsc(B, 2); await unlock(C, F, 'beta'); await tsc(C, 0)
let r = await call(A, 'raid_create', { p_boss: 'gobking', p_pub: false }); ok(r.ok, 'A 建立隊伍', r)
const room = r.room.id, code = r.room.code
r = await call(B, 'raid_join', { p_room: null, p_code: code }); ok(r.ok, 'B 加入', r)
r = await call(C, 'raid_join', { p_room: null, p_code: code }); ok(r.ok, 'C 加入', r)
let rev = (await getSave(A)).rev
r = await call(A, 'raid_soul', { p_room: room, p_form: F, p_rev: rev }); ok(r.ok === false && r.reason === 'room' && await tscOf(A) === 2, '還沒開戰：拒絕、不扣', r)
await call(B, 'raid_set', { p_op: 'ready' }); await call(C, 'raid_set', { p_op: 'ready' })
r = await call(A, 'raid_start'); ok(r.ok && r.room.state === 'run', '開戰', r)
r = await rpc(null, 'raid_soul', { p_room: room, p_form: F, p_rev: 0 }, BETA); ok(r.status !== 200, '未登入不能呼叫', r.status)
r = await call(A, 'raid_soul', { p_room: room, p_form: F, p_rev: rev + 99 }); ok(r.reason === 'stale' && await tscOf(A) === 2, '存檔版本不對：拒絕、不扣', r)
r = await call(A, 'raid_soul', { p_room: room, p_form: 'nope', p_rev: rev }); ok(r.reason === 'bad', '不存在的魂魄：拒絕', r)
r = await call(A, 'raid_soul', { p_room: room, p_form: F, p_rev: rev }); ok(r.ok && r.tf === F && !r.dup && r.tw && r.tw.sc === 1 && await tscOf(A) === 1, 'A 入體：扣 1 張測試招魂幡', r)
ok((await getSave(A)).rev === rev, 'Beta：存檔沒有被改動')
r = await call(A, 'raid_soul', { p_room: room, p_form: F, p_rev: rev }); ok(r.ok && r.tf === F && r.dup === true && await tscOf(A) === 1, '重送：拿回同一隻，不再扣', r)
r = await call(A, 'raid_soul', { p_room: room, p_form: F2, p_rev: rev }); ok(r.ok && r.tf === F && r.dup === true && await tscOf(A) === 1, '同一場想換另一隻：維持原本那隻，不再扣', r)
r = await call(A, 'raid_soul', { p_room: room, p_form: null, p_rev: rev }); ok(r.ok && r.tf === F && r.dup, '重返戰場（不帶選擇）：拿回這一場的魂魄', r)
r = await call(B, 'raid_soul', { p_room: room, p_form: F, p_rev: (await getSave(B)).rev }); ok(r.reason === 'tflock' && await tscOf(B) === 2, 'B 沒收服：拒絕、不扣', r)
r = await call(B, 'raid_soul', { p_room: room, p_form: null, p_rev: 0 }); ok(r.ok && r.tf === null, 'B 不帶魂魄：ok、沒有魂魄', r)
r = await call(C, 'raid_soul', { p_room: room, p_form: F, p_rev: (await getSave(C)).rev }); ok(r.reason === 'noscroll', 'C 沒有招魂幡：拒絕', r)
const D = await mk('sd'); await unlock(D, F, 'beta'); await tsc(D, 3)
r = await call(D, 'raid_soul', { p_room: room, p_form: F, p_rev: (await getSave(D)).rev }); ok(r.reason === 'room' && await tscOf(D) === 3, '不是這一場的隊員：拒絕、不扣', r)
r = await db.query(`select name, soul from public.raid_members where room = $1 order by slot`, [room]); ok(JSON.stringify(r.rows.map((x) => x.soul)) === JSON.stringify([F, null, null]), '隊員紀錄：只有 A 記了魂魄', r.rows)
r = await one(`select count(*)::int n from public.tf_log where user_id = $1 and ev = 'raid'`, [A]); ok(r.n === 1, '紀錄：tf_log 一筆 raid', r)
// 同時送兩次：只扣一張
await tsc(C, 5); const cr = (await getSave(C)).rev
const rs = await Promise.all([call(C, 'raid_soul', { p_room: room, p_form: F, p_rev: cr }), call(C, 'raid_soul', { p_room: room, p_form: F, p_rev: cr })])
ok(rs.every((x) => x.ok && x.tf === F) && await tscOf(C) === 4, '同時送兩次：只扣一張', rs)
// 關閉開關
await db.query(`update public.game_config set v = jsonb_set(v, '{raid,beta}', '"off"') where k = 'tf'`)
r = await call(B, 'raid_soul', { p_room: room, p_form: null, p_rev: 0 }); ok(r.reason === 'off', '開關關閉：off', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{raid,beta}', '"all"') where k = 'tf'`)
// 正式站：預設 off；打開後扣背包裡的招魂幡
const P = await mk('sp'), Q = await mk('sq')
await unlock(P, F, 'prod'); { const d = (await getSave(P)).data; d.bag[0] = { k: SC, n: 2 }; await setSave(P, d) }
r = await call(P, 'raid_create', { p_boss: 'gobking', p_pub: false }, PROD); const room2 = r.room && r.room.id; ok(r.ok, '正式站：P 建立隊伍', r)
r = await call(Q, 'raid_join', { p_room: null, p_code: r.room.code }, PROD); await call(Q, 'raid_set', { p_op: 'ready' }, PROD)
r = await call(P, 'raid_start', {}, PROD); ok(r.ok, '正式站：開戰', r)
rev = (await getSave(P)).rev
r = await call(P, 'raid_soul', { p_room: room2, p_form: F, p_rev: rev }, PROD); ok(r.reason === 'off' && await bagN(P) === 2, '正式站預設 off：拒絕、不扣', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{raid,prod}', '"all"') where k = 'tf'`)
r = await call(P, 'raid_soul', { p_room: room2, p_form: F, p_rev: rev }, PROD); ok(r.ok && r.tf === F && r.rev === rev + 1 && r.data && await bagN(P) === 1 && r.tw == null, '正式站開啟後：扣背包 1 張、存檔版本 +1', { ok: r.ok, rev: r.rev, tw: r.tw, bag: await bagN(P) })
r = await call(P, 'raid_soul', { p_room: room2, p_form: F, p_rev: rev + 1 }, PROD); ok(r.ok && r.dup && await bagN(P) === 1, '正式站重送：不再扣', r)
r = await call(P, 'raid_soul', { p_room: room, p_form: F, p_rev: rev + 1 }, PROD); ok(r.reason === 'room', '別站的房間：拒絕', r)
r = await db.query(`select has_function_privilege('anon', 'public.raid_soul(uuid, text, integer)', 'execute') a, has_function_privilege('authenticated', 'public.raid_soul(uuid, text, integer)', 'execute') b`)
ok(!r.rows[0].a && r.rows[0].b, '權限：只有登入的玩家可以呼叫', r.rows[0])
console.log(`\n${n - fails} / ${n} 通過`); process.exit(fails ? 1 : 0)
