// 活躍任務、村莊小瑪莉與 P0 經濟調整（掉寶、金幣、鐵匠費、鑽石擺攤、收款方 5% 手續費）的整合驗證（PGlite，schema.sql＋loot.sql）
//   node tools/test-p0-v-integ.mjs　　（SIM=每週模擬場次，預設 160）
// 一群玩家照真的伺服器函式過一週：出征 → 結算拿金幣與裝備 → 強化 → 轉小瑪莉 → 裝備上架賣鑽石 → 買賣 → 領活躍獎勵 → 週末補發。
// 最後核對：全服鑽石＝活躍＋小瑪莉－手續費；金幣進出與每日經濟統計一致；裝備識別碼不重複、都有來源；GM 的資產檢查沒有異常。
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 900)) } else console.log('✓ ' + m) }
const CL = 'prod.999.1', rows = async (q, a) => (await db.query(q, a)).rows, one = async (q, a) => (await rows(q, a))[0]
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a, CL); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => one('select data, rev from public.saves where user_id = $1', [u]), rev = async (u) => (await sv(u)).rev
const clock = (t) => db.exec(`create or replace function public._act_now() returns timestamptz language sql stable set search_path = '' as $$ select timestamptz '${t}' $$;`)
const L = (await one(`select v from public.game_config where k = 'loot'`)).v, gear = (k) => L.items[k] && L.items[k].sell != null
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k in ('act', 'vwheel', 'raid', 'hunt')`); await db.query(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"env":["prod","beta"]}' where k = 'stall'`)
await clock('2027-01-04 12:00+08')
const P = []; for (let i = 0; i < 6; i++) { const u = await user(`i${i}@x.test`); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, gold: 0, dia: 0, bag: Array(L.bag || 48).fill(null), eq: {}, box: [], uid: 1, gift: {}, meta: {}, cls: 'knight', name: 'i' + i }, p_rev: 0 }); await db.query('update public.profiles set name = $2 where id = $1', [u, 'i' + i]); for (const d of ['goblin', 'crypt', 'castle', 'forge']) for (const f of [0, 1, 2]) await db.query('insert into public.run_firsts values ($1, $2, $3)', [u, d, f]); P.push(u) }
const g0 = Object.fromEntries(await Promise.all(P.map(async (u) => [u, (await sv(u)).data.gold || 0]))), base = (await one(`select coalesce(sum(v) filter (where m like 'gold_in:%'), 0)::float - coalesce(sum(v) filter (where m like 'gold_out:%'), 0)::float s from public.econ_daily where env = 'prod'`)).s
// ── 1. 出征：真的掉落與結算（熔爐地獄，精英 2、王 2、終局王 1）
const DG = (i) => ['goblin', 'crypt', 'castle', 'forge'][(i + Math.floor(i / P.length)) % 4], why = {}
const RUNS = +process.env.SIM || 160, T0 = Date.now(); let coin = 0, bad = 0, drops = 0
for (let i = 0; i < RUNS; i++) {
    const u = P[i % P.length], day = 4 + Math.floor(i * 7 / RUNS); await clock(`2027-01-${String(day).padStart(2, '0')} 12:00+08`); if (i % P.length === 0 || i < 6) for (const x of P) await call(x, 'act_sync')
    const auto = i % P.length === 5, st = await call(u, auto ? 'hunt_run_start' : 'run_start', { p_dungeon: DG(i), p_diff: 2, p_cls: 'knight' }); if (!st.ok) { why[st.reason] = (why[st.reason] || 0) + 1; bad++; continue }
    await db.query(`update public.runs set started_at = now() - interval '330 seconds' where id = $1`, [st.run]); if (auto) await db.query(`update public.hunt_runs set at = now() - interval '330 seconds' where run = $1`, [st.run])
    for (const s of [['elite'], ['elite'], ['king'], ['lord']]) { const dg = L.dg[DG(i)], src = s[0] === 'elite' ? Object.keys(dg.mobs)[0] : s[0]; const r = await call(u, 'run_drop', { p_run: st.run, p_src: src, p_pr: { g: 3000, t: 300, k: 400, a: auto ? 0 : 25 } }); if (r.ok) drops += (r.items || []).length }
    const z = await call(u, 'run_settle', { p_run: st.run, p_rev: await rev(u), p_t: 320, p_gold: 4000, p_kills: 450, p_won: true, p_hp50: false, p_king: true, p_first: false, p_sg: { v: 1, a: auto ? 0 : 26 } }); if (!z.ok) { why['結算 ' + (z.reason || z.message)] = 1; bad++; continue } coin += z.sum.gold || 0
    await db.query(`update public.runs set started_at = started_at - make_interval(hours => $2), settled_at = public._act_now() where id = $1`, [st.run, 24]); if (auto) { await db.query('update public.hunt_day set used_s = 0'); await db.query('delete from public.hunt_runs') }
}
ok(bad === 0 && drops > 0, `${RUNS} 場地獄出征全部結算（掉落 ${drops} 件／份，每場金幣約 ${Math.round(coin / RUNS)}）`, [bad, why])
const wk = await rows(`select w.*, p.name from public.act_week w join public.profiles p on p.id = w.user_id where wk = '2027-01-04' order by p.name`); ok(wk.length === 6 && wk.slice(0, 5).every((w) => w.pt.sortie === 30 && w.pt.clear === 20 && w.pt.week === 25 && w.pts === 110) && !wk[5].pt.sortie && !wk[5].pt.clear && wk[5].pts === 35, '五位手動玩家 110 點（簽到 35＋出征 30＋通關 20＋指定 25）；只掛自動狩獵的 35 點', wk.map((w) => [w.name, w.pts, w.pt]))
// ── 2. 強化與小瑪莉：把金幣花掉
let spins = 0; for (const u of P) { let s = await sv(u); const it = s.data.bag.find((x) => x && gear(x.k)); if (it) for (let k = 0; k < 3; k++) { const z = await call(u, 'enhance_item', { p_uid: it.u, p_rev: await rev(u) }); if (!z.ok) break } 
    for (;;) { s = await sv(u); if (s.data.gold < (u === P[0] ? 60000 : 10000)) break; const nn = s.data.gold >= 100000 ? 10 : 1, r = await call(u, 'vw_spin', { p_n: nn, p_rev: s.rev, p_key: crypto.randomUUID() }); if (!r.ok) { ok(false, '小瑪莉轉動失敗', r); break } spins += nn } }
await db.query(`update public.game_config set v = v || '{"pool":[{"k":"dia","n":40,"p":0.1},{"k":"gear","q":2,"n":1,"p":0.3},{"k":"gear","q":3,"n":1,"p":0.3},{"k":"gear","q":4,"n":1,"p":0.3}]}' where k = 'vwheel'`) // 換成裝備多的測試獎池：要走完「小瑪莉的裝備 → 上架 → 轉手」
const sel = P[0], buyer = P[1]; let own = null, tries = 0; while (!own && tries++ < 5) { const s = await sv(sel); if (s.data.gold < 10000) break; const r = await call(sel, 'vw_spin', { p_n: 1, p_rev: s.rev, p_key: crypto.randomUUID() }); spins++; const k = r.ok && r.res[0][1]; if (k && k !== 'dia') own = r.data.bag.find((x) => x && x.k === k && x.u === Math.max(...r.data.bag.filter((y) => y && gear(y.k)).map((y) => y.u))) }
ok(spins > 5 && !!own, `小瑪莉轉了 ${spins} 下，賣家抽到裝備`, [spins, tries, own])
// ── 3. 領活躍獎勵 → 用鑽石買小瑪莉的裝備 → 收款方 5%（無條件進位）
let act = 0; for (const u of P.slice(0, 4)) { const r = await call(u, 'act_claim', { p_rev: await rev(u) }); act += r.n } ok(act === 8000, '四位滿 100 點的玩家各領 2,000 鑽', act)
let r = await call(sel, 'stall_open', { p_rev: await rev(sel), p_name: '小瑪莉戰利品', p_x: 1104, p_y: 872, p_tint: 0, p_items: [{ u: own.u, price: 333 }], p_cur: 'dia' }); ok(r.ok, '小瑪莉抽到的裝備可以上架，用鑽石標價', r.reason || r)
{ const X = await call(P[2], 'stall_open', { p_rev: await rev(P[2]), p_name: '擋路', p_x: 1300, p_y: 700, p_tint: 0, p_items: [], p_cur: 'dia' }); ok(!X.ok, '機台前面不能擺攤', X.reason) }
const S = await one('select id from public.stalls order by id desc limit 1'), v = await call(buyer, 'stall_view', { p_id: S.id }), b0 = (await sv(buyer)).data.dia; r = await call(buyer, 'stall_buy', { p_item: v.items[0].id, p_price: 333, p_rev: await rev(buyer), p_cur: 'dia' }); const b1 = await sv(buyer); ok(r.ok && b1.data.dia === b0 - 333 && b1.data.bag.some((x) => x && x.k === own.k), '買家付 333 鑽，裝備轉手', r.reason)
const pay = (await one(`select items from public.mails where user_id = $1 and kind = 'stall' order by id desc limit 1`, [sel])).items[0]; ok(pay.k === 'dia' && pay.n === 333 - Math.ceil(333 * 0.05), '賣家收到 316 鑽（手續費 17，無條件進位）', pay)
// ── 4. 週末關帳：沒領的補發
await clock('2027-01-11 00:10+08'); await db.query('select public._act_tick()'); const ml = await rows(`select user_id, items from public.mails where title = '上週活躍獎勵補發'`); ok(ml.length === 2 && ml.map((m) => m.items[0].n).sort().join() === '200,2000', '沒領的兩位：手動玩家補 2,000、自動狩獵玩家（35 點）補 200', ml.map((m) => m.items))
for (const u of P) { const ids = (await rows(`select id from public.mails where user_id = $1 and claimed_at is null and items @> '[{"k":"dia"}]'`, [u])).map((x) => x.id); if (ids.length) { const z = await call(u, 'mail_claim', { p_ids: ids, p_rev: await rev(u) }); if (!z.ok) ok(false, '領信失敗', z) } }
// ── 5. 三本帳
const D = (await one(`select sum(coalesce((data ->> 'dia')::numeric, 0))::float s from public.saves`)).s, W = (await one(`select sum(dia)::float d, sum(gold)::float g, sum(cost)::float c, count(*)::int n from public.vw_ops`)), A = (await one(`select sum(dia)::float d from public.act_week`)).d
ok(A === 10200 && D === A + W.d - 17, `全服鑽石 ${D}＝活躍 ${A}＋小瑪莉 ${W.d}－手續費 17`, [D, A, W])
const dl = (await one(`select sum(d)::float s from public.dia_log`)).s; ok(dl === D - 0 || Math.abs(dl - D) < 1e-6, '鑽石流水合計＝玩家持有', [dl, D])
const ec = Object.fromEntries((await rows(`select m, sum(v)::float s from public.econ_daily where env = 'prod' group by 1`)).map((x) => [x.m, x.s])); ok(ec['dia_in:act'] === 8000 && ec['dia_in:vwheel'] === W.d && ec['gold_out:vwheel'] === W.c && ec['gold_in:vwheel'] === W.g && ec['dia_fee:stall'] === 17, '每日經濟統計：活躍、小瑪莉、手續費各自成項', Object.fromEntries(Object.entries(ec).filter(([k]) => /dia|vwheel/.test(k))))
const gold = (await one(`select sum((data ->> 'gold')::numeric)::float s from public.saves`)).s, flow = Object.entries(ec).reduce((a, [k, x]) => a + (k.startsWith('gold_in:') ? x : k.startsWith('gold_out:') ? -x : 0), 0) - base, start = Object.values(g0).reduce((a, b) => a + b, 0); ok(Math.abs(gold - start - flow) < 1, `金幣：持有變化 ${gold - start}＝產出－消耗 ${flow}`, Object.fromEntries(Object.entries(ec).filter(([k]) => k.startsWith('gold_'))))
const dup = await rows(`select s.user_id, x ->> 'u' u, count(*) c from public.saves s, jsonb_array_elements(s.data -> 'bag') x where jsonb_typeof(x) = 'object' and x ? 'u' group by 1, 2 having count(*) > 1`); ok(!dup.length, '裝備識別碼沒有重複', dup)
const as = await rows('select kind, count(*)::int c, min(detail::text) d from public._asset_check() group by 1'); ok(!as.some((x) => ['no_origin', 'dup_uid', 'dia_mismatch', 'uid_ahead', 'unknown_item', 'moved_dup', 'dia_src'].includes(x.kind)), 'GM 資產檢查：沒有來源不明的裝備、重複、鑽石不符', as)
ok(!(await one(`select 1 from public.asset_flags where kind in ('act_err', 'save_fix', 'drop_reject')`)), '沒有計點錯誤、存檔修正、掉落拒絕', await rows(`select kind, count(*)::int c, min(detail::text) d from public.asset_flags group by 1`))
const og = await one(`select ev, ref from public.asset_log where user_id = $1 and k = $2 and ref ? 'vwheel' limit 1`, [sel, own.k]); ok(og && og.ev === 'wheel', '小瑪莉的裝備記成「小瑪莉」，不混進怪物掉落的統計', og)
console.log(`  （模擬 ${((Date.now() - T0) / 1000).toFixed(0)} 秒）`)
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
