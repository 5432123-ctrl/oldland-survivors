// 鑽石逐筆紀錄（dia_log）：每一種鑽石變動都會自動記帳，合計等於存檔餘額；玩家讀不到。
//   node tools/test-dialog.mjs
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 500)) } else console.log('✓ ' + m) }
const rows = async (q, a) => (await db.query(q, a)).rows
const P = await user('p@example.com'), S = crypto.randomUUID(), C = 'prod.377.1', X = 'devaaaaa.tabaaaaa.ldaaaaaa'
const call = async (fn, a = {}) => { const r = await rpc(P, fn, a, C, S, X); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
await call('account_bootstrap'); let r = await call('seat_claim', { p_take: true })
r = await call('save_put', { p_data: { gold: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ep: 1 }, p_rev: 0 })
ok(r.ok, '建立存檔', r)
ok((await rows('select * from public.dia_log')).length === 0, '沒有鑽石變動就不記')
await db.query(`insert into public.mails (user_id, sender, title, items) values ($1, 'GM', 't', '[{"k":"dia","n":2000}]')`, [P])
const ml = (await rows('select id from public.mails where user_id = $1', [P]))[0]
let rev = (await rows('select rev from public.saves where user_id = $1', [P]))[0].rev
r = await call('mail_claim', { p_ids: [ml.id], p_rev: rev }); ok(r.ok, '領取信件的鑽石', r)
let l = await rows('select * from public.dia_log order by id'); ok(l.length === 1 && +l[0].d === 2000 && l[0].src === 'mail_claim', '信件：來源自動記成 mail_claim', l)
rev = (await rows('select rev from public.saves where user_id = $1', [P]))[0].rev
const Ks = Object.keys((await rows(`select v -> 'shop' -> 'dia' d from public.game_config where k = 'loot'`))[0].d)
for (const k of Ks) { r = await call('shop_buy', { p_k: k, p_n: 1, p_rev: rev }); if (r.ok) break }; ok(r.ok, '花鑽石買東西', r)
l = await rows('select * from public.dia_log order by id'); ok(l.length === 2 && +l[1].d < 0 && l[1].src === 'shop_buy', '商店：記成 shop_buy', l)
await db.query(`begin`); await db.query(`select public._dia_ref('{"note":"x"}')`); await db.query(`update public.saves set data = jsonb_set(data, '{dia}', '77') where user_id = $1`, [P]); await db.query('commit')
l = await rows('select * from public.dia_log order by id desc limit 1'); ok(l[0].src === 'sql' && l[0].ref?.note === 'x' && +l[0].a === 77, '直接用 SQL 改也會記，附註有帶到', l)
const sum = (await rows('select sum(d)::int s from public.dia_log where user_id = $1', [P]))[0].s; ok(sum === 77, '逐筆合計＝餘額', sum)
const c0 = (await rows('select count(*)::int c from public.dia_log'))[0].c; await db.query(`update public.saves set data = jsonb_set(data, '{gold}', '5') where user_id = $1`, [P]); ok((await rows('select count(*)::int c from public.dia_log'))[0].c === c0, '只改金幣不會記')
let no = false; try { await db.transaction(async (t) => { await t.exec('set local role authenticated'); await t.query('select * from public.dia_log') }) } catch (_) { no = true } ok(no, '玩家讀不到 dia_log')
const u = (await rows('select public._season_scope() v'))[0].v; ok(u.unknown.length === 0 && u.both.length === 0, '重置範圍已登記', u.unknown)
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
