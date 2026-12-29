// 舊版小王魂魄退役（_soul_retire／_soul_retire_undo）的伺服器測試（PGlite，正式的 schema.sql + loot.sql + loot-beta.sql）：node tools/test-soul-retire.mjs
// 只收服舊的 → 改成新的（保留收服時間）；新舊都有 → 舊的進新魂魄庫；魂魄庫整包搬；還沒結算的場次改記新魂魄；另一站不動；重跑不重複；
// 回復後回到轉換前（含已經融合掉一部分時，短少回報在 short）；Beta 的招魂池不再有退役魂魄、Beta 測試玩家招魂不會招到它們。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const call = async (u, fn, a = {}, ch = 'beta.193.1') => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const mkSave = () => ({ ep: 1, gold: 100, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者' })
const mk = async (email, role) => { const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]]); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); return u }
const q = async (sql, a = []) => (await db.query(sql, a)).rows
const state = async () => ({
    un: (await q(`select user_id, form, env, at from public.tf_unlocks order by 1, 2, 3`)).map((x) => [x.user_id, x.form, x.env, +new Date(x.at)].join('|')),
    bank: (await q(`select user_id, form, env, n from public.soul_bank where n > 0 order by 1, 2, 3`)).map((x) => [x.user_id, x.form, x.env, x.n].join('|'))
})
const unl = (u, f, env, at) => db.query(`insert into public.tf_unlocks (user_id, form, env, at) values ($1, $2, $3, $4)`, [u, f, env, at])
const bk = (u, f, env, k) => db.query(`insert into public.soul_bank (user_id, form, env, n) values ($1, $2, $3, $4)`, [u, f, env, k])
const unOf = async (u, env) => (await q(`select form from public.tf_unlocks where user_id = $1 and env = $2 order by form`, [u, env])).map((x) => x.form)
const bankOf = async (u, env) => Object.fromEntries((await q(`select form, n from public.soul_bank where user_id = $1 and env = $2 and n > 0`, [u, env])).map((x) => [x.form, x.n]))

// 設定：退役的不在 forms、old 對照表、收藏組合換成新小王
const LB = (await q(`select v from public.game_config where k = 'loot_beta'`))[0].v, LP = (await q(`select v from public.game_config where k = 'loot'`))[0].v
ok(!LB.tf.forms.gking && !LB.tf.forms.warden && LB.tf.forms.gmage && LB.tf.forms.knell, 'loot_beta：tf.forms 沒有 gking／warden，有 gmage／knell')
ok(LB.tf.old && LB.tf.old.gking === 'gmage' && LB.tf.old.warden === 'knell', 'loot_beta：tf.old 對照表')
ok(!JSON.stringify(LB.tf.sets).match(/gking|warden/), '收藏組合不再要求退役的魂魄', LB.tf.sets)
const qn = (c, k) => Object.keys(c.tf.forms).filter((f) => c.tf.forms[f].q === k).length
ok(JSON.stringify([LB.tf.sum.n.p, LB.tf.sum.h.p]) === JSON.stringify([LP.tf.sum.n.p, LP.tf.sum.h.p]) && Object.keys(LB.tf.forms).filter((f) => LB.tf.forms[f].q === 3).sort().join() === 'fhunt,gmage,kexec,knell', '各品質的招魂機率兩站相同；紫色池是 gmage、knell、kexec 與 v1.21.0 新增的 fhunt', { sum: LB.tf.sum, q3: qn(LB, 3) })
ok(!LP.tf.forms.gking && !LP.tf.forms.warden && JSON.stringify(LP.tf) === JSON.stringify(LB.tf), 'v1.16.0 起正式站的設定（loot）和測試版相同：舊魂魄已退出')

const A = await mk('a@x', 'tester'), B = await mk('b@x', 'tester'), Cc = await mk('c@x', 'tester'), D = await mk('d@x', 'tester'), P = await mk('p@x', 'player')
const t0 = '2026-12-10T01:02:03Z', t1 = '2026-12-11T04:05:06Z'
// A：只收服舊的（兩種）＋魂魄庫有舊的　B：新舊都收服＋兩邊的魂魄庫都有　C：只有魂魄庫的舊魂魄（還沒收服任何小王）　D：正在出征（入體舊魂魄）
await unl(A, 'gking', 'beta', t0); await unl(A, 'warden', 'beta', t1); await bk(A, 'gking', 'beta', 3)
await unl(B, 'gking', 'beta', t0); await unl(B, 'gmage', 'beta', t1); await bk(B, 'gking', 'beta', 2); await bk(B, 'gmage', 'beta', 5)
await bk(Cc, 'warden', 'beta', 4)
await unl(D, 'warden', 'beta', t0)
await db.query(`insert into public.runs (user_id, dungeon, diff, env, tf) values ($1, 'crypt', 0, 'beta', 'warden'), ($1, 'crypt', 0, 'beta', 'warden')`, [D])
await db.query(`update public.runs set settled_at = now() where id = (select id from public.runs where user_id = $1 limit 1)`, [D])
// 正式站的同一批帳號（另一站）：不能被 Beta 的轉換動到
await unl(A, 'gking', 'prod', t0); await bk(A, 'warden', 'prod', 7); await unl(P, 'warden', 'prod', t1)
const before = await state(), prodBefore = before.un.filter((x) => x.includes('|prod|')).concat(before.bank.filter((x) => x.includes('|prod|')))

let r = (await q(`select public._soul_retire('beta') as r`))[0].r
ok(r.un === 2 + 1 && r.dup === 1 && r.bank === 3 + 2 + 4 && r.runs === 1 && r.users === 4, '轉換摘要：改名 3、重複 1、魂魄庫 9、場次 1、4 個帳號', r)
ok(JSON.stringify(await unOf(A, 'beta')) === '["gmage","knell"]', 'A：只收服舊的 → 收服紀錄改成新的', await unOf(A, 'beta'))
const atA = (await q(`select form, at from public.tf_unlocks where user_id = $1 and env = 'beta'`, [A])).map((x) => [x.form, new Date(x.at).toISOString()])
ok(JSON.stringify(atA.sort()) === JSON.stringify([['gmage', '2026-12-10T01:02:03.000Z'], ['knell', '2026-12-11T04:05:06.000Z']]), 'A：保留原本的收服時間', atA)
ok(JSON.stringify(await bankOf(A, 'beta')) === '{"gmage":3}', 'A：魂魄庫的舊魂魄搬到新魂魄', await bankOf(A, 'beta'))
ok(JSON.stringify(await unOf(B, 'beta')) === '["gmage"]' && (await bankOf(B, 'beta')).gmage === 5 + 1 + 2, 'B：新舊都有 → 舊的變成新魂魄的重複（5 + 1 + 2 = 8）', [await unOf(B, 'beta'), await bankOf(B, 'beta')])
ok(JSON.stringify(await unOf(Cc, 'beta')) === '[]' && JSON.stringify(await bankOf(Cc, 'beta')) === '{"knell":4}', 'C：只有魂魄庫 → 整包搬（不自動收服，和原本一樣只在魂魄庫）', await bankOf(Cc, 'beta'))
const runsD = (await q(`select tf, settled_at is null as open from public.runs where user_id = $1 order by open`, [D])).map((x) => x.tf + (x.open ? ':open' : ':done'))
ok(JSON.stringify(runsD) === '["warden:done","knell:open"]', 'D：還沒結算的場次改記新魂魄；已結算的紀錄不動', runsD)
const total = (s) => s.bank.filter((x) => x.includes('|beta|')).reduce((a, x) => a + +x.split('|')[3], 0) + s.un.filter((x) => x.includes('|beta|')).length
const after = await state()
ok(total(after) === total(before), 'Beta 的魂魄總數不變（收服＋魂魄庫）', [total(before), total(after)])
ok(!after.un.concat(after.bank).some((x) => /\|(gking|warden)\|beta/.test(x)), 'Beta 已經沒有任何退役的魂魄')
const prodAfter = after.un.filter((x) => x.includes('|prod|')).concat(after.bank.filter((x) => x.includes('|prod|')))
ok(JSON.stringify(prodAfter) === JSON.stringify(prodBefore), '正式站的魂魄完全沒動', prodAfter)
const aud = await q(`select target, detail from public.audit_log where action = 'soul_retire'`)
ok(aud.length === 4 && aud.every((x) => x.detail.env === 'beta' && x.detail.rows.length > 0), '每個帳號一筆 audit_log', aud.length)

r = (await q(`select public._soul_retire('beta') as r`))[0].r
ok(r.un === 0 && r.dup === 0 && r.bank === 0 && r.runs === 0 && r.users === 0, '重跑：沒有可轉換的，什麼都不變', r)
ok(JSON.stringify(await state()) === JSON.stringify(after), '重跑後資料相同')

// Beta 招魂：一般測試玩家連抽高級招魂 50 次，紫色只會是 gmage／knell／kexec
await db.query(`insert into public.soul_tdia (user_id, n, g, sc) values ($1, 1000000, 0, 0)`, [A])
const got = new Set(); let rev = (await q(`select rev from public.saves where user_id = $1`, [A]))[0].rev
for (let i = 0; i < 5; i++) { const s = await call(A, 'soul_summon', { p_kind: 'h', p_n: 10, p_rev: rev, p_key: 'retire-' + String(i).padStart(4, '0') }); if (s.ok) { rev = s.rev; for (const x of s.res) got.add(x.f) } else ok(false, '招魂失敗', s) }
ok(![...got].some((f) => f === 'gking' || f === 'warden'), 'Beta 招魂 50 次沒有出現退役的魂魄', [...got])
r = await call(A, 'soul_fuse', { p_souls: { gking: 4 }, p_rev: rev, p_key: 'retire-fuse-0001' })
ok(r.ok === false && r.reason === 'bad', '退役的魂魄不能當融合材料', r)
r = await call(A, 'tf_run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight', p_form: 'gking', p_rev: rev, p_key: 'retire-run-00001' })
ok(r.ok === false, '退役的魂魄不能入體出征', r)

// 回復：先把 A 的新魂魄庫融合掉一部分（3 → 1），回復時短少 2 回報在 short
await db.query(`delete from public.audit_log where action = 'soul_retire_undo'`)
await db.query(`update public.soul_bank set n = 1 where user_id = $1 and form = 'gmage' and env = 'beta'`, [A])
await db.query(`delete from public.tf_log where true`)
r = (await q(`select public._soul_retire_undo('beta') as r`))[0].r
ok(r.rows === 7 && r.short.length === 1 && r.short[0].n === 2 && r.short[0].form === 'gmage', '回復：7 筆、A 的 gmage 魂魄庫短少 2（已經用掉）', r)
const undo = await state()
const fix = (s) => ({ un: s.un.filter((x) => !x.startsWith(A)), bank: s.bank.filter((x) => !x.startsWith(A)) })
ok(JSON.stringify(fix(undo)) === JSON.stringify(fix(before)), '回復後（A 以外）和轉換前完全相同', { undo: fix(undo), before: fix(before) })
const pick = (o, ks) => JSON.stringify(Array.isArray(o) ? o.filter((f) => ks.includes(f)) : ks.map((k) => o[k] || 0))
ok(pick(await unOf(A, 'beta'), ['gking', 'gmage', 'knell', 'warden']) === '["gking","warden"]' && pick(await bankOf(A, 'beta'), ['gking', 'gmage', 'knell', 'warden']) === '[3,0,0,0]', 'A：收服紀錄與魂魄庫的舊魂魄都回來了（招魂另外得到的魂魄不受影響）', [await unOf(A, 'beta'), await bankOf(A, 'beta')])
ok((await q(`select count(*)::int as c from public.soul_retire_log`))[0].c === 0, '回復後轉換紀錄清空（可以再轉一次）')
r = (await q(`select public._soul_retire('beta') as r`))[0].r
ok(r.users === 4, '回復後可以再轉換一次', r)
let bad = null; try { await q(`select public._soul_retire('x')`) } catch (e) { bad = e.message }
ok(bad && /env/.test(bad), '站別只能是 beta／prod', bad)
const rl = await rpc(A, '_soul_retire', { p_env: 'beta' }, 'beta.193.1')
ok(rl.status === 404, '玩家不能呼叫轉換函式', rl.status)

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
