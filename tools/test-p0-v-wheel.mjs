// 村莊小瑪莉：創辦人 2026-12-29 定案的正式獎池（PGlite，schema.sql＋loot.sql）
//   node tools/test-p0-v-wheel.mjs　　（SIM=次數，預設 4 萬下）
// 引擎本身（扣款、重送、背包滿、Beta、警示…）在 test-p0-f-vwheel.mjs
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) } else console.log('✓ ' + m) }
const PROD = 'prod.378.1', rows = async (q, a) => (await db.query(q, a)).rows, one = async (q, a) => (await rows(q, a))[0]
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a, PROD); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => one('select data, rev from public.saves where user_id = $1', [u]), save = (o = {}) => ({ ep: 1, gold: 1e6, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {}, cls: 'knight', ...o })
let un = 0
const put = (u, o) => db.query('update public.saves set data = $2, rev = rev + 1 where user_id = $1', [u, JSON.stringify(save(o))])
const mk = async (role = 'player') => { const u = await user('x' + ++un + '@example.com'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: save(), p_rev: 0 }); await put(u); await db.query('update public.profiles set name = $2, role = $3 where id = $1', [u, 'x' + un, role]); return u }
const cfg = (p) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'vwheel'`, [JSON.stringify(p)])
const spin = async (u, nn = 1) => call(u, 'vw_spin', { p_n: nn, p_rev: (await sv(u)).rev, p_key: crypto.randomUUID() })
const L = (await one(`select v from public.game_config where k = 'loot'`)).v, C0 = (await one(`select v from public.game_config where k = 'vwheel'`)).v

// ── 1. 獎池與定案一致
const want = [['dia', 1000, 0.0005], ['dia', 200, 0.004], ['dia', 50, 0.02], ['dia', 20, 0.05], ['dia', 10, 0.07], ['gear4', 1, 0.0001], ['gear3', 1, 0.001], ['gear2', 1, 0.005], ['stone', 10, 0.01], ['gear1', 1, 0.18], ['bstone', 1, 0.03], ['gold', 100000, 0.001], ['gold', 20000, 0.009], ['gold', 10000, 0.02], ['gold', 2000, 0.22], ['gold', 1000, 0.3794]] // P0-11O（2026-12-30）＋T-VWPOOL2（2027-01-01：祝福強化石、綠色裝備）
ok(JSON.stringify(C0.pool.map((e) => [e.k + (e.q || ''), e.n, e.p])) === JSON.stringify(want) && C0.cost === 10000, '十六種獎項的數量與機率、每次 10,000 金幣：和定案逐項相同', C0.pool)
ok((await one(`select sum((e ->> 'p')::numeric)::text s, sum(case when e ->> 'k' = 'dia' then (e ->> 'p')::numeric * (e ->> 'n')::numeric end)::numeric d from public.game_config g, jsonb_array_elements(g.v -> 'pool') e where g.k = 'vwheel'`)).s === '1.0000', '機率合計剛好 100%'); ok(+(await one(`select public._vw_theory(v -> 'pool') t from public.game_config where k = 'vwheel'`)).t.dia === 4 && (await one(`select public._vw_bad(v) b from public.game_config where k = 'vwheel'`)).b === null, '單次鑽石期望值剛好 4，設定檢查通過')
ok(C0.on.prod === 'off', '正式站預設關閉（開放由創辦人決定）', C0.on); const A = await mk(); ok((await spin(A)).reason === 'off', '關閉時不能轉'); await cfg({ on: { prod: 'all', beta: 'tester' } })
// ── 2. 裝備名單：獨立從掉落設定重算一次
const set = (q) => { const s = new Set(); for (const d of ['goblin', 'crypt', 'castle', 'forge']) for (const g of [L.dg[d], L.dg[d].g2 || {}]) for (const l of [g.king, g.lord, ...Object.values(g.mobs || {})]) for (const [k] of l || []) if (L.items[k] && L.items[k].sell != null && L.items[k].q === q) s.add(k); return [...s].sort() }
const G = {}; for (const q of [2, 3, 4]) { G[q] = set(q); const s = (await one(`select public._vw_gear((select v from public.game_config where k = 'vwheel'), $1, (select v from public.game_config where k = 'loot')) g`, [q])).g; ok(JSON.stringify([...s].sort()) === JSON.stringify(G[q]) && s.length >= 40 && !s.some((k) => /^t_/.test(k)), `${['', '', '藍', '紫', '紅'][q]}裝名單 ${s.length} 件＝四個一般副本會掉的全部`, s.length) }
await cfg({ x: [G[4][0]] }); ok((await one(`select public._vw_gear((select v from public.game_config where k = 'vwheel'), 4, (select v from public.game_config where k = 'loot')) g`)).g.length === G[4].length - 1, '排除清單有效（之後的特殊挑戰專屬裝備用）'); await cfg({ x: [] })
{ let e = ''; try { await cfg({ dg: ['zzz'] }) } catch (x) { e = x.message } ok(/沒有品質/.test(e), '設定檢查擋下：抽不到裝備的副本名單', e); e = ''; try { await cfg({ pool: C0.pool.map((x) => (x.k === 'gear' && x.q === 4 ? { ...x, q: 9 } : x)) }) } catch (x) { e = x.message } ok(/品質/.test(e), '設定檢查擋下：不存在的品質', e) }
// ── 3. 大量模擬：正式獎池
{
    const U = await mk(), N = +process.env.SIM || 40000, LN = Math.ceil(N / 50); await cfg({ ns: [1, 10, 50] }); await put(U, { gold: 1e12 }); await db.query('delete from public.vw_ops')
    for (let f = 1; f <= LN; f += 100) await db.exec(`do $$ declare i integer; r jsonb; rv integer; begin
        perform set_config('request.jwt.sub', '${U}', true), set_config('request.headers', '{"x-ol-client":"prod.378.1"}', true);
        for i in ${f} .. ${Math.min(LN, f + 99)} loop select s.rev into rv from public.saves s where s.user_id = '${U}'; r := public.vw_spin(50, rv, 'sim-' || lpad(i::text, 10, '0')); if not (r ->> 'ok')::boolean then raise exception '%', r; end if; end loop;
        update public.saves s set data = s.data || '{"bag":[${Array(48).fill('null').join()}]}' where s.user_id = '${U}'; delete from public.mails where user_id = '${U}'; end $$;`)
    const S = LN * 50, hit = Object.fromEntries((await rows(`select (x ->> 0)::int g, count(*)::int c from public.vw_ops o, jsonb_array_elements(o.res) x group by 1`)).map((r) => [r.g, r.c])), cells = C0.pool.map((e, i) => ({ p: e.p, c: hit[i] || 0 })), small = cells.filter((c) => c.p * S < 25), bigC = cells.filter((c) => c.p * S >= 25); if (small.length) bigC.push({ p: small.reduce((a, c) => a + c.p, 0), c: small.reduce((a, c) => a + c.c, 0) })
    const chi = bigC.reduce((a, c) => a + (c.c - c.p * S) ** 2 / (c.p * S), 0); ok(chi < 40, `${S.toLocaleString()} 下：十六種獎項的次數符合機率（卡方 ${chi.toFixed(1)}，自由度 ${bigC.length - 1}）`, cells)
    const st = (await one(`select public._vw_stat('prod', now() - interval '1 day', now() + interval '1 day') s`)).s; ok(Math.abs(st.z) < 4, `平均每下 ${(st.dia / st.n).toFixed(3)} 鑽（理論 4），相差 ${st.z} 個標準差`, st)
    const ec = Object.fromEntries((await rows(`select m, sum(v)::float s from public.econ_daily where m like '%vwheel%' and env = 'prod' group by 1`)).map((x) => [x.m, x.s])), gq = Object.keys(ec).filter((k) => k.startsWith('vwheel_gear')); ok(gq.reduce((a, k) => a + ec[k], 0) === C0.pool.reduce((a, e, i) => a + (e.k === 'gear' ? hit[i] || 0 : 0), 0) && ['stone', 'bstone'].every((m) => ec['vwheel_out:' + m] === C0.pool.reduce((a, e, i) => a + (e.k === m ? (hit[i] || 0) * e.n : 0), 0)) && Object.keys(ec).filter((k) => k.startsWith('vwheel_out:')).length === 2 && ec['gold_in:vwheel'] === [11, 12, 13, 14, 15].reduce((a, i) => a + (hit[i] || 0) * C0.pool[i].n, 0) && ec['gold_out:vwheel'] === S * 10000, '每日經濟統計：裝備按品質合計、強化石與祝福強化石顆數、金幣投入與退回都正確', ec)
    ok((await one(`select count(*)::int c from public.asset_log where user_id = $1 and ref ? 'vwheel'`, [U])).c === C0.pool.reduce((a, e, i) => a + (e.k === 'gear' ? hit[i] || 0 : 0), 0), '每一件裝備都有取得紀錄'); await cfg({ ns: [1, 10] })
}
// ── 4. 裝備獎項：全職業平均抽、可以交易、廣播、信件
{
    await cfg({ pool: [{ k: 'dia', n: 40, p: 0.1 }, { k: 'gear', q: 2, n: 1, p: 0.3 }, { k: 'gear', q: 3, n: 1, p: 0.3 }, { k: 'gear', q: 4, n: 1, p: 0.3 }] }) // 只為了多抽裝備的測試獎池（期望值一樣是 4）
    const U = await mk(), cnt = {}, cls = new Set(); let bcN = 0, okBag = true, last
    for (let i = 0; i < 150; i++) { await put(U); const r = await spin(U, 10); if (!r.ok) { ok(false, '轉動失敗', r); break } last = r; for (const x of r.res) if (x[1] !== 'dia') { cnt[x[1]] = (cnt[x[1]] || 0) + 1; for (const c of L.items[x[1]].cls || ['*']) cls.add(c) } if (r.bc) bcN++; if (r.data.bag.filter(Boolean).length !== r.res.filter((x) => x[1] !== 'dia').length) okBag = false }
    const all = [...G[2], ...G[3], ...G[4]], tot = Object.values(cnt).reduce((a, b) => a + b, 0); ok(Object.keys(cnt).every((k) => all.includes(k)) && okBag, `${tot} 件裝備全部在名單內、數量與背包一致`)
    for (const q of [2, 3, 4]) { const T = G[q].reduce((a, k) => a + (cnt[k] || 0), 0), e = T / G[q].length, chi = G[q].reduce((a, k) => a + ((cnt[k] || 0) - e) ** 2 / e, 0), df = G[q].length - 1; ok(chi < df + 5 * Math.sqrt(2 * df), `品質 ${q}：${G[q].length} 件平均分布（卡方 ${chi.toFixed(0)}，自由度 ${df}）`) }
    ok(bcN > 100, '紫裝以上有世界廣播'); const b = (await one(`select data from public.world_bc where user_id = $1 order by id desc limit 1`, [U])).data; ok(b.src === 'vwheel' && L.items[b.k].q >= 3 && b.q === L.items[b.k].q, '廣播內容：來源小瑪莉、紫裝以上', b); ok(!(await rows(`select data from public.world_bc where user_id = $1`, [U])).some((x) => x.data.q < 3), '藍裝不廣播')
    const it = last.data.bag.find((x) => x && L.items[x.k].sell); ok(it && !it.bd && !it.b && it.u > 50 && !it.e, '裝備沒有綁定標記、有自己的識別碼', it); ok(await (async () => { for (const k of all) if (L.items[k].bind || L.items[k].nt) return false; return true })(), '名單內沒有不可交易的裝備')
    // 真的拿去擺攤上架
    const st = (await one(`select v from public.game_config where k = 'stall'`)).v; ok(st.box.some((z) => z.join() === '1242,612,1358,744'), '機台的位置不能擺攤（避免擋住）', st.box); const { gm } = { gm: await mk('gm') }; const v = await call(gm, 'gm_vwheel', { p_env: 'prod', p_days: 7 }); ok(v.gears && +v.gears[4] === G[4].length && v.cells.some((c) => c.k === 'gear' && c.q === 4), 'GM 統計看得到裝備獎項與名單件數', v.gears)
    const s = (await one(`select pg_get_functiondef('public._stall_ok(jsonb,jsonb)'::regprocedure) f`).catch(() => ({ f: '' }))).f; if (s) console.log('  _stall_ok 存在')
}
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
