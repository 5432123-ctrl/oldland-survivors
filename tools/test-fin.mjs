// 奧蘭德・冒險的起點（schema.sql 的 @fin）個人封測冒險紀錄的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-fin.mjs
// 驗證：開關（off／tester／all、站別）；每一項數字都對得上資料表；沒有的資料不出現；一個帳號 ttl 內只重算一次；
//       凍結（確認字串、final、之後不再重算、凍結後才出現的帳號沒有紀錄）；資料重置（_season_reset）之後紀錄還在；
//       Beta 與正式站分開；只讀得到自己的；權限（內部函式玩家不能呼叫）；不改存檔。
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'
const { db, rpc, user, anon } = await boot()
let fails = 0
const ok = (c, msg, extra) => { if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const BETA = 'beta.372.1', PROD = 'prod.372.1'
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (U, fn, a = {}, ch = PROD) => { const r = await rpc(U && U.u, fn, a, ch, U && U.d.sid, U && U.d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const gear = Object.keys(CFG.items).filter((k) => CFG.items[k].sell && !(CFG.stack || {})[k])
const gq = (q) => gear.find((k) => CFG.items[k].q === q)
const cls1 = Object.keys(CFG.job.nodes).find((k) => !(CFG.job.adv || {})[k]), cls2 = Object.keys(CFG.job.adv || {})[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async (role = 'player', save = {}, guest = false) => {
    const U = { u: guest ? await anon() : await user(`fin${++nU}@example.test`), d: dev(), name: 'fin' + (++nU) }
    await call(U, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [U.u, role, U.name])
    if (save) await call(U, 'save_put', { p_data: mkSave(save), p_rev: 0 })
    return U
}
const setFin = (patch) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'fin'`, [JSON.stringify(patch)])
const F0 = (await q1(`select v from public.game_config where k = 'fin'`)).v
ok(F0 && F0.on.prod === 'off' && F0.on.beta === 'tester' && !F0.frz, '預設設定：正式站 off、Beta 只給測試玩家、沒有凍結', F0)

const A = await mk('player'), T = await mk('tester'), G = await mk('player', {}, true)
let r = await call(A, 'cbt_record'); ok(!r.ok && r.reason === 'off', '正式站預設關閉', r)
r = await call(A, 'cbt_record', {}, BETA); ok(!r.ok && r.reason === 'off', 'Beta：一般玩家讀不到', r)
r = await call(T, 'cbt_record', {}, BETA); ok(r.ok && r.rec && r.final === false, 'Beta：測試玩家讀得到', r)
r = await call(null, 'cbt_record'); ok(r._err === 401 || r._err === 403 || r._err === 400, '未登入不能呼叫', r)
r = await call(A, 'fin_info'); ok(r.ok && r.on === false && r.sch === undefined, 'fin_info：關閉時只回 on:false', r)
r = await call(T, 'fin_info', {}, BETA); ok(r.ok && r.on === true && r.frz === false && r.sch === null && Math.abs(r.now - Date.now()) < 600000, 'fin_info：開放時帶伺服器時間、未凍結、沒有時程', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{sch}', '{"beta":{"end":123}}') where k = 'fin'`)
r = await call(T, 'fin_info', {}, BETA); ok(r.sch && r.sch.end === 123, 'fin_info：時程原樣帶出（只帶這一站的）', r)
r = await call(null, 'fin_info'); ok(r._err, 'fin_info：未登入不能呼叫', r)
ok(r !== null && (await call(T, 'fin_info', {}, BETA)).demo === true && (await call(A, 'fin_info', {}, BETA)).demo === undefined, 'fin_info：只有 Beta 的測試玩家能預覽演出')
{ const z = (await q1(`select public._fin_sch('beta', now() + interval '10 minutes') r`)).r, i = await call(T, 'fin_info', {}, BETA)
  ok(z.ok && i.sch && i.sch.end - i.sch.photo === 300000 && Math.abs(i.sch.end - Date.now() - 600000) < 30000, '_fin_sch：設定時程（結束前 5 分鐘集合）', i.sch)
  ok(!(await q1(`select v from public.game_config where k = 'fin'`)).v.sch.prod, '_fin_sch：只設定這一站')
  await db.query(`select public._fin_sch('beta', null)`); ok((await call(T, 'fin_info', {}, BETA)).sch === null, '_fin_sch：取消')
  let e2 = null; try { await db.query(`select public._fin_sch('prod', now() - interval '1 hour')`) } catch (x) { e2 = x }; ok(!!e2, '_fin_sch：過去的時間拒絕')
  r = await call(A, '_fin_sch', { p_env: 'prod', p_end: new Date().toISOString() }); ok(r._err, '玩家不能呼叫 _fin_sch', r) }
await db.query(`update public.game_config set v = v - 'sch' where k = 'fin'`)
for (const f of ['_cbt_rec_build', '_cbt_rec_freeze']) { r = await call(A, f, {}); ok(r._err, '玩家不能呼叫 ' + f, r) }
await setFin({ on: { prod: 'all', beta: 'tester' }, ttl: 60 })

// ── 把各張表填成已知的數字（直接寫表：這裡驗證的是「彙總對不對」，各系統自己的寫入另有測試）
const u = A.u
await db.query(`update public.saves set data = data || $2::jsonb where user_id = $1`, [u, JSON.stringify({
    cls: cls2 || cls1, job: { [cls1]: { lv: 50, xp: 0, xv: 2 }, ...(cls2 ? { [cls2]: { lv: 23, xp: 5, xv: 2 } } : {}), nope: { lv: 99 } },
    bag: [{ k: gq(3), u: 101, e: 7 }, { k: gq(0), u: 102, e: 9 }, null], eq: { weapon: { k: gq(4), u: 103, e: 11 } }, wh: [{ k: gq(1), u: 104, e: 12 }], box: [{ k: gq(2), u: 105, e: 3 }] })])
await db.query(`insert into public.play_day (day, user_id, env, role, runs, wins, play_s, gold, kills) values
    ('2026-12-19', $1, 'prod', 'player', 10, 6, 3000, 500, 4000), ('2026-12-20', $1, 'prod', 'player', 5, 5, 1500, 100, 2222), ('2026-12-20', $1, 'beta', 'player', 99, 99, 99999, 1, 99999)`, [u])
await db.query(`insert into public.seen_day (user_id, day, env) values ($1, '2026-12-18', 'prod'), ($1, '2026-12-19', 'prod'), ($1, '2026-12-20', 'prod'), ($1, '2026-12-20', 'beta')`, [u])
await db.query(`insert into public.hunt_day (user_id, env, day, used_s, card_s, runs) values ($1, 'prod', '2026-12-19', 3600, 0, 4), ($1, 'prod', '2026-12-20', 1800, 600, 3), ($1, 'beta', '2026-12-20', 50000, 0, 9)`, [u])
await db.query(`insert into public.asset_log (user_id, ev, k, u, q, e, env) values
    ($1, 'drop', $2, 201, 3, 0, 'prod'), ($1, 'drop', $2, 202, 3, 0, 'prod'), ($1, 'drop', $3, 203, 4, 0, 'prod'), ($1, 'drop', $4, 204, 2, 0, 'prod'),
    ($1, 'drop', $3, 205, 4, 0, 'beta'), ($1, 'mail', $3, 206, 4, 0, 'prod'), ($1, 'drop', 'wbchest', null, null, 0, 'prod'),
    ($1, 'enh_ok', $2, 201, 3, 13, 'prod'), ($1, 'enh_fail', $2, 201, 3, 14, 'prod'), ($1, 'enh_ok', $2, 201, 3, 15, 'beta')`, [u, gq(3), gq(4), gq(2)])
const room = async (boss, result, env, res) => { const id = (await q1(`insert into public.raid_rooms (env, boss, code, leader, state, key, result) values ($1, $2, $3, $4, 'done', 'k', $5) returning id`, [env, boss, crypto.randomUUID().slice(0, 6), u, result])).id
    await db.query(`insert into public.raid_members (room, user_id, env, name, slot, live, res) values ($1, $2, $3, 'x', 0, false, $4)`, [id, u, env, res == null ? null : JSON.stringify(res)]) }
await room('gking', 'win', 'prod', { win: true }); await room('gking', 'win', 'prod', { win: true, norw: true }); await room('gking', 'fail', 'prod', { win: false })
await room('lichlord', 'win', 'prod', { win: true }); await room('lichlord', null, 'prod', null); await room('gking', 'win', 'beta', { win: true })
const wbev = async (env, kind, res, h) => (await q1(`insert into public.wb_events (env, kind, t0, state, res) values ($1, $2, now() - make_interval(hours => $4), 'done', $3) returning id`, [env, kind, res, h])).id
const w1 = await wbev('prod', 'weekly', 'win', 200), w2 = await wbev('prod', 'weekly', 'fail', 30), w3 = await wbev('beta', 'weekly', 'win', 20), w4 = await wbev('prod', 'test', 'win', 10)
await db.query(`insert into public.wb_rewards (ev, user_id, tier, score, stat, top) values ($2, $1, 2, 5, '{"dmg": 1000000}', false), ($3, $1, 3, 9, '{"dmg": 2500000}', true), ($4, $1, 3, 9, '{"dmg": 7}', true), ($5, $1, 3, 9, '{"dmg": 7}', true)`, [u, w1, w2, w3, w4])
const x1 = await wbev('prod', 'xmas', 'win', 50), x2 = await wbev('prod', 'xmas', 'win', 26), x3 = await wbev('beta', 'xmas', 'win', 5)
await db.query(`insert into public.xmas_boss_log (ev, user_id, tier, score, stat) values ($2, $1, 2, 3, '{"dmg": 300}'), ($3, $1, 2, 4, '{"dmg": 500}'), ($4, $1, 2, 4, '{"dmg": 9}')`, [u, x1, x2, x3])
await db.query(`insert into public.xmas_rank_final (env, rk, user_id, name, n, total) values ('prod', 7, $1, 'x', 2, 7)`, [u])
await db.query(`insert into public.tf_unlocks (user_id, form, env, at) values ($1, 'slime', 'prod', now() - interval '2 day'), ($1, 'lich', 'prod', now()), ($1, 'gking', 'beta', now())`, [u])
await db.query(`insert into public.pets (user_id, env, k, src) values ($1, 'prod', 'xp_ginger', 'xmas'), ($1, 'beta', 'xp_deer', 'xmas')`, [u])
await db.query(`insert into public.title_owned (user_id, env, code, exp_at) values ($1, 'prod', 'a', null), ($1, 'prod', 'b', now() - interval '1 hour'), ($1, 'prod', 'c', now() + interval '1 day'), ($1, 'beta', 'd', null)`, [u])
await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 2), ($1, 'crypt', 1)`, [u])
await db.query(`insert into public.pvp_ladder (env, user_id, rk, best, w, dw) values ('prod', $1, 9, 4, 12, 3)`, [u])

const rev0 = (await q1(`select rev, data from public.saves where user_id = $1`, [u]))
r = await call(A, 'cbt_record'); const R = r.rec
ok(r.ok && r.final === false && R.name === A.name && R.cls === (cls2 || cls1), '讀得到自己的紀錄（名字、目前職業）', r)
ok(R.play.runs === 15 && R.play.wins === 11 && R.play.secs === 4500 && R.play.kills === 6222 && R.play.days === 2, '戰鬥：場次、通關、秒數、擊殺、出征天數（只算這一站）', R.play)
ok(R.hunt.secs === 6000 && R.hunt.runs === 7, '自動狩獵：秒數（免費＋月卡）與場次', R.hunt)
ok(R.days === 4, '登入天數（只算這一站：寫入的 3 天＋建立帳號的今天）', R.days)
ok(R.job[cls1][0] === 50 && R.job[cls1][1] === 1 && R.job[cls1][2] === 1 && !R.job.nope, 'JOB：一轉滿級；不存在的職業不列入', R.job)
if (cls2) ok(R.job[cls2][0] === 23 && R.job[cls2][2] === 2 && R.top[0] === cls2 && R.top[1] === 23 && R.top[2] === 2, 'JOB：二轉 23 級；最高＝階段優先', [R.job, R.top])
ok(R.enh[0] === 13 && R.enh[1] === gq(3), '最高強化：履歷 +13 高於目前持有的 +12（失敗、別站的不算）', R.enh)
ok(R.gear['3'] === 2 && R.gear['4'] === 1 && Object.keys(R.gear).length === 2, '稀有裝備：紫 2、紅 1（藍色、信件、別站、非裝備不算）', R.gear)
ok(R.raid.n === 4 && R.raid.wins === 3 && R.raid.boss.gking === 2 && R.raid.boss.lichlord === 1, '團本：結算 4 場、通關 3 場、各首領次數（沒結算的、別站的不算）', R.raid)
ok(R.wb.n === 2 && R.wb.dmg === 3500000 && R.wb.best === 2500000 && R.wb.top === 1 && R.wb.win === 1, '血月古龍：2 場、總輸出、單場最高、最高貢獻 1 次、討伐成功 1 場（測試場、別站不算）', R.wb)
ok(R.xb.n === 2 && R.xb.dmg === 800 && R.xb.rk === 7, '黑化聖誕老人：2 場、總輸出、排行榜名次', R.xb)
ok(JSON.stringify(R.souls) === '["slime","lich"]' && JSON.stringify(R.pets) === '["xp_ginger"]' && R.titles === 2, '魂魄、寵物、稱號（過期的、別站的不算）', [R.souls, R.pets, R.titles])
ok(R.clr.goblin === 2 && R.clr.crypt === 1 && R.pvp.best === 4 && R.pvp.w === 15, '副本首通最高難度、競技場最高名次與勝場', [R.clr, R.pvp])
ok(R.no >= 1 && R.since > 0 && R.gm === 0, '第幾位冒險者、建立時間', [R.no, R.since])
const rev1 = (await q1(`select rev, data from public.saves where user_id = $1`, [u]))
ok(rev1.rev === rev0.rev && JSON.stringify(rev1.data) === JSON.stringify(rev0.data), '讀紀錄不改存檔')
// 沒有的資料：全新帳號
r = await call(G, 'cbt_record'); ok(r.ok && r.rec.play.runs === 0 && r.rec.enh === null && r.rec.top === null && r.rec.raid.n === 0 && r.rec.wb.n === 0 && r.rec.xb.rk === null && r.rec.pvp === null && r.rec.souls.length === 0, '訪客新帳號：全部是 0／空（不捏造）', r.rec)
const N = await mk('player', null); r = await call(N, 'cbt_record'); ok(!r.ok && r.reason === 'none', '沒有存檔也沒有戰鬥：沒有紀錄', r)
// 只讀得到自己的
r = await call(T, 'cbt_record'); ok(r.ok && r.rec.name === T.name && r.rec.play.runs === 0, '別人讀到的是他自己的', r.rec && r.rec.play)
// ttl：一分鐘內不重算
await db.query(`update public.play_day set runs = runs + 100 where user_id = $1 and env = 'prod' and day = '2026-12-19'`, [u])
r = await call(A, 'cbt_record'); ok(r.rec.play.runs === 15, 'ttl 內再讀：回傳存好的那一份（不重算）', r.rec.play)
await db.query(`update public.cbt_rec set at = now() - interval '2 minutes' where user_id = $1`, [u])
r = await call(A, 'cbt_record'); ok(r.rec.play.runs === 115, 'ttl 過了：重算', r.rec.play)
// Beta 站分開
await db.query(`update public.profiles set role = 'tester' where id = $1`, [u])
r = await call(A, 'cbt_record', {}, BETA); ok(r.ok && r.rec.play.runs === 99 && r.rec.souls[0] === 'gking' && r.rec.pets[0] === 'xp_deer' && r.rec.raid.wins === 1, 'Beta 站：只算 Beta 的紀錄', r.rec)
await db.query(`update public.profiles set role = 'player' where id = $1`, [u])
// ── 凍結
let e = null; try { await db.query(`select public._cbt_rec_freeze('yes')`) } catch (x) { e = x }; ok(e && /FREEZE RECORD/.test(e.message), '凍結：確認字串不符就拒絕')
const fz = { ok: true, env: 'prod', n: 0, skip: 0, total: 0, calls: 0 }
for (;;) { const b = (await q1(`select public._cbt_rec_freeze('FREEZE RECORD', 'prod', 2) r`)).r; fz.calls++; fz.n += b.n; fz.skip += b.skip; fz.total = b.total
    if (!b.done) { const c = (await q1(`select v from public.game_config where k = 'fin'`)).v; if (c.frz && c.frz.prod) { ok(false, '分批還沒做完就寫了凍結時間', c); break } }
    if (b.done || fz.calls > 9) { const c = (await q1(`select v from public.game_config where k = 'fin'`)).v; ok(b.done && c.frz && c.frz.prod && !(c.frzc && c.frzc.prod), '分批凍結：做完才寫凍結時間、清掉進度', c); break } }
ok(fz.calls === 3, '分批凍結：每次 2 個帳號，4 個帳號共 3 次', fz)
ok(fz.ok && fz.env === 'prod' && fz.n === 3 && fz.skip === 1 && fz.total === 3, '凍結：有紀錄的 3 個帳號標成最終、沒有紀錄的 1 個略過', fz)
const fz2 = (await q1(`select public._cbt_rec_freeze('FREEZE RECORD') r`)).r; ok(fz2.n === 0 && fz2.total === 3, '再凍結一次：不重算', fz2)
const frz = (await q1(`select v from public.game_config where k = 'fin'`)).v.frz; ok(frz && /^\d{4}-\d\d-\d\dT/.test(frz.prod) && !frz.beta, '記下凍結時間（只有這一站）', frz)
await db.query(`update public.play_day set runs = 0 where user_id = $1`, [u])
r = await call(A, 'cbt_record'); ok(r.ok && r.final === true && r.rec.play.runs === 115, '凍結後：回傳最終紀錄、不再重算', r)
r = await call(N, 'cbt_record'); ok(!r.ok && r.reason === 'none', '凍結時沒有紀錄的帳號：之後也不產生', r)
// ── 資料重置之後紀錄還在
{ let e3 = null; try { await db.query(`select public._season_reset('RESET EPOCH 1')`) } catch (z) { e3 = z }; ok(e3 && /_cbt_roster_freeze/.test(e3.message), '資格名單還沒凍結：重置被擋下') }
const rf = (await q1(`select public._cbt_roster_freeze('2026-12-16', 'FREEZE CBT') r`)).r; ok(rf && rf.ok !== false, '凍結封測獎勵資格名單', rf)
const rs = (await q1(`select public._season_reset('RESET EPOCH 1') r`)).r; ok(rs.ok, '資料重置成功', rs)
ok((await q1(`select count(*)::int n from public.saves`)).n === 0 && (await q1(`select count(*)::int n from public.cbt_rec where final`)).n === 3, '重置後：存檔清空、最終紀錄 3 筆都在')
r = await call(A, 'cbt_record'); ok(r.ok && r.final && r.rec.name === A.name && r.rec.play.runs === 115 && r.rec.enh[0] === 13, '重置後：玩家仍然讀得到封測紀錄（名字也在）', r)
const Z = await mk('player'); r = await call(Z, 'cbt_record'); ok(!r.ok && r.reason === 'none', '重置後才建立的角色：沒有封測紀錄', r)
r = await call(T, 'cbt_record', {}, BETA); ok(r.ok && r.final === false, 'Beta 站沒有被凍結', r)
// ── 補丁檔：還原 → 套用兩次（可以重複執行）；還原不刪已經保存的紀錄；套用不動凍結狀態與開關
{
    const fs = await import('node:fs'), rdp = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const before = (await q1(`select v from public.game_config where k = 'fin'`)).v
    await db.exec(rdp('patch-fin-rollback.sql'))
    r = await call(A, 'cbt_record'); ok(r._err, '還原後：函式不存在', r)
    ok((await q1(`select count(*)::int n from public.cbt_rec where final`)).n === 3, '還原後：已經保存的紀錄還在')
    await db.exec(rdp('patch-fin.sql')); await db.exec(rdp('patch-fin.sql'))
    const v = (await q1(`select v from public.game_config where k = 'fin'`)).v
    ok(v.on.prod === 'off' && v.on.beta === 'tester' && !v.frz, '重新套用：設定回到預設（正式站 off）', v)
    await db.exec(rdp('release-fin.sql')); r = await call(A, 'cbt_record'); ok(r.ok && r.final && r.rec.play.runs === 115, '開放後：玩家讀到保存的最終紀錄', r)
    await db.exec(rdp('release-fin-rollback.sql')); r = await call(A, 'cbt_record'); ok(!r.ok && r.reason === 'off', '關閉後：讀不到', r)
    void before
}
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
