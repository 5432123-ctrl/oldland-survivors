// 世界 BOSS 帶魂魄（PLAN-011，2026-12-24 Beta）的伺服器規則測試（PGlite，schema.sql＋loot.sql）
//   node tools/test-wbsoul.mjs
// 驗證：wb_join_soul＝原本的 wb_join＋同一個交易登記魂魄並扣 1 張招魂幡；同一場活動只扣一次；魂魄接在名單的 skin 後面（服務原樣轉給其他玩家）；
//   魂魄這一段失敗不影響進場；開關關閉＝原本的 wb_join；進不了場（沒有場次）不扣。
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.341.0'
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const call = async (u, fn, a = {}, ch = BETA) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async () => { const u = await user(`ws${++nU}@example.test`); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = 'tester', name = $2 where id = $1`, [u, 'ws' + nU]); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u]); return u }
const svc = async (key, what, arg = {}) => { const r = await rpc(null, 'wb_svc', { p_what: what, p_arg: arg }, null, null, null, { 'x-ol-wb-key': key }); return { st: r.status, ...r.body } }
const rev = async (u) => (await q1(`select rev from public.saves where user_id = $1`, [u])).rev
const tsc = (u, v) => db.query(`insert into public.soul_tdia (user_id, sc) values ($1, $2) on conflict (user_id) do update set sc = $2`, [u, v])
const tscOf = async (u) => +((await q1(`select sc from public.soul_tdia where user_id = $1`, [u]))?.sc ?? 0)
const cfg = (await q1(`select public._cfg() c`)).c, F = Object.keys(cfg.tf.forms)[0], F2 = Object.keys(cfg.tf.forms)[1]
const unlock = (u, f) => db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, $2, 'beta') on conflict do nothing`, [u, f])
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"all"}') where k = 'tf'`)
ok((await q1(`select v -> 'wb' j from public.game_config where k = 'tf'`)).j.prod === 'off', '預設開關：正式站 off、Beta all')
const A = await mk(), B = await mk(), C = await mk(), D = await mk()
await unlock(A, F); await tsc(A, 2); await tsc(B, 2); await unlock(C, F); await tsc(C, 0); await unlock(D, F); await tsc(D, 2)
let r = await call(A, 'wb_join_soul', { p_form: F, p_rev: await rev(A) }); ok(r.ok === false && r.reason === 'none' && await tscOf(A) === 2, '沒有場次：進不了場、不扣', r)
// 開一場測試場
await db.query(`update public.game_config set v = v || jsonb_build_object('dow', (extract(dow from now() at time zone 'Asia/Taipei')::int + 3) % 7) where k = 'wb'`)
const KB = 'olw_' + crypto.randomBytes(32).toString('base64url'); await db.query(`insert into public.wb_keys (label, hash, env) values ('t', sha256(convert_to($1, 'UTF8')), 'beta')`, [KB])
r = await call(A, 'wb_test', { p_in: 20, p_gather: 10 }); const EV = r.id; ok(r.ok && EV, '排測試場', r)
await db.query(`update public.wb_events set t0 = now() - interval '1 second' where id = $1`, [EV])
r = await svc(KB, 'open', { id: EV, secret: crypto.randomBytes(24).toString('hex'), anchor: crypto.randomBytes(16).toString('hex'), hz: 8 }); ok(r.ok, '服務開場', r)
const plain = await call(B, 'wb_join'); ok(plain.ok && plain.slot === 0, 'B 用原本的 wb_join 進場', plain)
r = await call(A, 'wb_join_soul', { p_form: F, p_rev: await rev(A) }); ok(r.ok && r.slot === 1 && r.key && r.tf === F && r.tfw == null && r.tw.sc === 1 && await tscOf(A) === 1, 'A 帶魂魄進場：照常拿到位置與金鑰、扣 1 張', { slot: r.slot, tf: r.tf, tfw: r.tfw, tw: r.tw })
const a1 = r
r = await call(A, 'wb_join_soul', { p_form: F2, p_rev: await rev(A) }); ok(r.ok && r.slot === 1 && r.key === a1.key && r.tf === F && await tscOf(A) === 1, 'A 重新進場（想換一隻）：同一個位置、同一隻魂魄、不再扣', { tf: r.tf })
r = await call(A, 'wb_join_soul', { p_form: null, p_rev: 0 }); ok(r.ok && r.tf === F && await tscOf(A) === 1, 'A 重新進場（不帶選擇）：拿回同一隻', { tf: r.tf })
r = await call(A, 'wb_join'); ok(r.ok && r.slot === 1, 'A 用舊的 wb_join 重新進場也可以')
ok((await q1(`select skin from public.wb_joins where ev = $1 and user_id = $2`, [EV, A])).skin === '##' + F, '名單的 skin：skin#配色#魂魄（舊 wb_join 重進之後還在）', await q1(`select skin from public.wb_joins where ev = $1 and user_id = $2`, [EV, A]))
r = await call(B, 'wb_join_soul', { p_form: F, p_rev: await rev(B) }); ok(r.ok && r.tf == null && r.tfw === 'tflock' && await tscOf(B) === 2, 'B 沒收服：照常進場、不扣、回報原因', { tf: r.tf, tfw: r.tfw })
r = await call(C, 'wb_join_soul', { p_form: F, p_rev: await rev(C) }); ok(r.ok && r.slot === 2 && r.tf == null && r.tfw === 'noscroll', 'C 沒有招魂幡：照常進場、沒有魂魄', { tf: r.tf, tfw: r.tfw })
r = await call(D, 'wb_join_soul', { p_form: F, p_rev: 999 }); ok(r.ok && r.tf == null && r.tfw === 'stale' && await tscOf(D) === 2, 'D 存檔版本不對：照常進場、不扣、回報 stale', { tf: r.tf, tfw: r.tfw })
r = await call(D, 'wb_join_soul', { p_form: F, p_rev: await rev(D) }); ok(r.ok && r.tf === F && await tscOf(D) === 1, 'D 再試一次（版本正確）：補上魂魄、扣 1 張', { tf: r.tf })
r = await call(D, 'wb_join_soul', { p_form: 'bad#x', p_rev: await rev(D) }); ok(r.ok && r.tf === F, '已經有魂魄：不看新的參數', { tf: r.tf })
r = await svc(KB, 'roster', { id: EV, st: 1, hp: 1000, n: 4, t: -5 }); const sk = Object.fromEntries((r.rows || []).map((x) => [x.uid, x.skin]))
ok(r.ok && sk[A] === '##' + F && sk[D] === '##' + F && !String(sk[B] || '').includes(F) && !String(sk[C] || '').includes(F), '戰場服務拿到的名單：帶魂魄的人 skin 後面有魂魄', sk)
ok((await q1(`select count(*)::int n from public.tf_log where ev = 'wb'`)).n === 2, '紀錄：tf_log 兩筆 wb')
await db.query(`update public.game_config set v = jsonb_set(v, '{wb,beta}', '"off"') where k = 'tf'`)
const E2 = await mk(); await unlock(E2, F); await tsc(E2, 2)
r = await call(E2, 'wb_join_soul', { p_form: F, p_rev: await rev(E2) }); ok(r.ok && !('tf' in r) && await tscOf(E2) === 2, '開關關閉：等於原本的 wb_join（不扣、沒有魂魄欄位）', { slot: r.slot, tf: r.tf })
r = await rpc(null, 'wb_join_soul', { p_form: F, p_rev: 0 }, BETA); ok(r.status !== 200, '未登入不能呼叫', r.status)
console.log(`\n${n - fails} / ${n} 通過`); process.exit(fails ? 1 : 0)
