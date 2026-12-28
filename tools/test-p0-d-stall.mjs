// 擺攤改用鑽石後的相容與及時寄回（P0-13）：舊的金幣攤位不會被當成鑽石、到期商品在各種時機都會寄回、強化石類可以上架、攤主出征／自動狩獵／登出時照常販售、手續費負擔方與進位。
//   node tools/test-p0-d-stall.mjs      （PGlite，資料只在記憶體）
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, CL = 'v999 prod'
const { db, rpc, user, anon } = await boot({ beta: false })
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 500)) } }
const q = async (s, a) => (await db.query(s, a)).rows, q1 = async (s, a) => (await q(s, a))[0]
const call = async (u, fn, a = {}, cl = CL) => (await rpc(u, fn, a, cl)).body
const [G2, G3] = [2, 3].map((x) => Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === x && /^g_/.test(k)))
const bagOf = (a) => { const b = Array(C.bag).fill(null); a.forEach((o, i) => { b[i] = o }); return b }
const mk = async (name, o, guest) => {
    const id = guest ? await anon() : await user(name + '@x.test'); await call(id, 'account_bootstrap'); await call(id, 'save_put', { p_data: { ep: 1, gold: 0, dia: 0, bag: bagOf([]), eq: {}, box: [], wh: [], uid: 1, name }, p_rev: 0 })
    await q(`update public.profiles set name = $2 where id = $1`, [id, name]); await q(`update public.saves set data = $2::jsonb, rev = rev + 1 where user_id = $1`, [id, JSON.stringify({ ep: 1, gold: 100000, dia: 5000, bag: bagOf([]), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name, ...o })]); return id
}
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])
const cnt = (d, k) => d.bag.reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const cfg = (o) => q(`update public.game_config set v = v || $1::jsonb where k = 'stall'`, [JSON.stringify(o)])
const spots = [[1104, 872], [216, 1128]]
const open = async (u, items, cur = 'dia', i = 0) => call(u, 'stall_open', { p_rev: (await sv(u)).rev, p_name: '測試攤位', p_x: spots[i][0], p_y: spots[i][1], p_tint: 0, p_items: items, ...(cur ? { p_cur: cur } : {}) })
const mails = (u) => q(`select id, items, kind, body, expires_at from public.mails where user_id = $1 and kind = 'stall' and deleted_at is null order by id`, [u])
await q(`insert into public.game_config (k, v) values ('bless', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v`)
await cfg({ on: { prod: 'all', beta: 'tester' }, env: ['prod', 'beta'] })

// ── 1. 改幣別前開的金幣攤位：照金幣成交，不會被當成鑽石
await cfg({ cur: 'gold', hours: 24, pmin: 1, pmax: 99999999 })
const A = await mk('甲', { bag: bagOf([{ u: 1, k: G3, e: 7 }, { u: 2, k: G2 }]) }), B = await mk('乙', {}, true)
let r = await open(A, [{ u: 1, price: 3000 }, { u: 2, price: 500 }], '')
ok(r.ok, '舊設定（金幣）：不帶幣別的舊版頁面可以開攤', r); const s1 = (await q1(`select id, cur, expires_at - opened_at as h from public.stalls order by id desc limit 1`))
await db.exec(fs.readFileSync(new URL('../supabase/launch/cfg-d.sql', import.meta.url), 'utf8')); await db.exec(fs.readFileSync(new URL('../supabase/launch/cfg-d.sql', import.meta.url), 'utf8'))
const c1 = (await q1(`select v from public.game_config where k = 'stall'`)).v, t1 = (await q1(`select v from public.game_config where k = 'trade'`)).v
ok(c1.cur === 'dia' && c1.hours === 48 && c1.fee === 5 && c1.rent === 500 && c1.on.prod === 'all' && Array.isArray(c1.no), 'cfg-d.sql 執行兩次：改成鑽石、48 小時，開放對象與位置規則不變', [c1.cur, c1.hours, c1.on]); ok(t1.on.prod === 'off' && t1.fee === 5, 'cfg-d.sql 不會順便開放即時交易', t1.on)
let v = await call(B, 'stall_view', { p_id: s1.id }); const [i1, i2] = v.items.map((x) => x.id)
ok(s1.cur === 'gold' && v.cur === 'gold', '改設定後，原本的攤位仍標示金幣', v.cur)
r = await call(B, 'stall_buy', { p_item: i1, p_price: 3000, p_rev: (await sv(B)).rev, p_cur: 'dia' }); ok(!r.ok && r.reason === 'cur', '用鑽石買金幣攤位：不成交', r)
r = await call(B, 'stall_buy', { p_item: i1, p_price: 3000, p_rev: (await sv(B)).rev, p_cur: 'gold' }); let b = await sv(B)
ok(r.ok && b.data.gold === 97000 && b.data.dia === 5000, '用金幣買：扣金幣、鑽石不動', [b.data.gold, b.data.dia]); let m = await mails(A)
ok(m.length === 1 && m[0].items[0].k === 'gold', '所得信件是金幣，不是鑽石', m)
// ── 2. 金幣攤位到期：攤主只要上線（讀帳號）就寄回，不需要有人進村莊
await q(`update public.stalls set expires_at = now() - interval '1 minute' where id = $1`, [s1.id]); await call(A, 'account_bootstrap')
m = await mails(A); ok(m.length === 2 && m[1].items[0].k === G2 && !m[1].expires_at && (await q1(`select close_why w from public.stalls where id = $1`, [s1.id])).w === 'expire', '到期後攤主上線：未售出的寄回、沒有領取期限', m.map((x) => x.items))

// ── 3. 鑽石攤位：強化石類整包上架、舊版頁面（不帶幣別）開不了也買不了
const D = await mk('丙', { bag: bagOf([{ u: 5, k: 'stone', n: 80 }, { u: 6, k: 'shard', n: 30 }, { u: 7, k: 'bstone', n: 4 }, { u: 8, k: G3 }]) })
const st = (k, n, price) => ({ k, n, price }), it = (u, price) => ({ u, price })
r = await open(D, [st('stone', 50, 100)], ''); ok(!r.ok && r.reason === 'cur', '舊版頁面（沒帶幣別）：不能開攤、什麼都沒扣', r)
r = await open(D, [st('stone', 50, 100), st('shard', 30, 60), st('bstone', 4, 400), it(8, 1500)])
let d = await sv(D); ok(r.ok && d.data.gold === 99500 && cnt(d.data, 'stone') === 30 && !cnt(d.data, 'shard') && !cnt(d.data, 'bstone'), '強化石、破碎精華、祝福強化石與裝備一起上架；租金 500 金幣', r.reason || [d.data.gold, cnt(d.data, 'stone')])
const s2 = await q1(`select id, cur, extract(epoch from expires_at - opened_at) / 3600 as h from public.stalls order by id desc limit 1`); ok(s2.cur === 'dia' && Math.round(+s2.h) === 48, '營業 48 小時、以鑽石計價', s2)
r = await open(await mk('丁', { bag: bagOf([{ u: 5, k: 'stone', n: 80 }]) }), [st('stone', 5, 19)], 'dia', 1); ok(!r.ok && r.reason === 'price', '低於最低售價（20 鑽，待裁定）不能上架', r)
v = await call(B, 'stall_view', { p_id: s2.id }); const byK = Object.fromEntries(v.items.map((x) => [x.k, x]))
r = await call(B, 'stall_buy', { p_item: byK.stone.id, p_price: 100, p_rev: (await sv(B)).rev }); ok(!r.ok && r.reason === 'cur', '舊版頁面（沒帶幣別）：不能買鑽石攤位', r)

// ── 4. 攤主出征、自動狩獵、登出時照常販售
const buy = async (k) => call(B, 'stall_buy', { p_item: byK[k].id, p_price: +byK[k].price, p_rev: (await sv(B)).rev, p_cur: 'dia' })
await q(`insert into public.runs (user_id, dungeon, diff) values ($1, 'moon', 0)`, [D]).catch(() => q(`insert into public.runs (user_id) values ($1)`, [D])).catch((e) => ok(false, '建立進行中的場次', String(e)))
r = await buy('stone'); ok(r.ok, '攤主出征中：照常成交', r.reason)
await q(`update public.runs set outcome = null where user_id = $1`, [D]); await q(`update public.profiles set last_seen = now() - interval '20 hours' where id = $1`, [D]); await q(`delete from auth.refresh_tokens where true`)
r = await buy('shard'); ok(r.ok, '攤主離線：照常成交', r.reason); b = await sv(B); ok(b.data.dia === 5000 - 160 && cnt(b.data, 'stone') === 50 && cnt(b.data, 'shard') === 30, '買家扣鑽石、道具進背包', [b.data.dia, cnt(b.data, 'stone')])
m = await mails(D); ok(m.length === 2 && m[0].items[0].k === 'dia' && m[0].items[0].n === 95 && m[1].items[0].n === 57, '攤主所得：100 → 95、60 → 57（收款方負擔 5%，無條件進位）', m.map((x) => x.items))

// ── 5. 沒有人進村莊也會寄回：排程、收信、GM 掃描各一次
const left = async (u) => (await mails(u)).flatMap((x) => x.items).filter((x) => x.k !== 'dia' && x.k !== 'gold')
await q(`update public.stalls set expires_at = now() - interval '1 minute' where id = $1`, [s2.id]); await q(`select public._stall_tick()`); let l = await left(D)
ok(l.some((x) => x.k === 'bstone' && x.n === 4) && l.some((x) => x.k === G3), '排程：到期攤位自動收攤、寄回祝福石與裝備', l); await q(`select public._stall_tick()`); ok((await left(D)).length === l.length, '排程重跑不會寄第二次')
const E1 = await mk('戊', { bag: bagOf([{ u: 5, k: G2 }]) }); await open(E1, [it(5, 50)], 'dia', 1); await q(`update public.stalls set expires_at = now() - interval '1 minute' where user_id = $1`, [E1]); await call(E1, 'mail_list', {}); ok((await left(E1)).length === 1, '攤主打開信箱：寄回')
const G = await user('gm@x.test'); await call(G, 'account_bootstrap'); await q(`update public.profiles set role = 'gm' where id = $1`, [G])
const H = await mk('己', { bag: bagOf([{ u: 5, k: G2 }]) }); await open(H, [it(5, 50)], 'dia', 1); await q(`update public.stalls set expires_at = now() - interval '1 minute' where user_id = $1`, [H]); await call(G, 'gm_scan', {}); ok((await left(H)).length === 1, 'GM 掃描：寄回')
// ── 6. 手續費改由買家負擔、捨去：只影響之後開的攤位
const I = await mk('庚', { bag: bagOf([{ u: 5, k: G2 }, { u: 6, k: G2 }]) }); await open(I, [it(5, 110)], 'dia', 1); const s3 = await q1(`select id from public.stalls order by id desc limit 1`)
await cfg({ fee_by: 'buyer', fee_round: 'floor' }); v = await call(B, 'stall_view', { p_id: s3.id }); let d0 = (await sv(B)).data.dia; r = await call(B, 'stall_buy', { p_item: v.items[0].id, p_price: 110, p_rev: (await sv(B)).rev, p_cur: 'dia' })
ok(r.ok && d0 - (await sv(B)).data.dia === 110 && (await mails(I))[0].items[0].n === 104, '開張後才改設定：照開張時的條件（賣家負擔、進位）', [(await mails(I))[0].items])
const J = await mk('辛', { bag: bagOf([{ u: 5, k: G2 }]) }); await open(J, [it(5, 110)], 'dia', 1); const s4 = await q1(`select id from public.stalls order by id desc limit 1`); v = await call(B, 'stall_view', { p_id: s4.id }); d0 = (await sv(B)).data.dia; r = await call(B, 'stall_buy', { p_item: v.items[0].id, p_price: 110, p_rev: (await sv(B)).rev, p_cur: 'dia' })
ok(r.ok && d0 - (await sv(B)).data.dia === 115 && (await mails(J))[0].items[0].n === 110, '買家負擔、捨去：買家付 115、賣家全拿 110', [d0 - (await sv(B)).data.dia, r.reason])
console.log(`\n${pass}/${pass + fail} 通過${fail ? `，${fail} 失敗` : ''}`); process.exit(fail ? 1 : 0)
