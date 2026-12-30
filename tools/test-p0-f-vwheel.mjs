// 村莊小瑪莉（P0-20C 技術準備）的伺服器規則（PGlite，schema.sql＋loot.sql）
//   node tools/test-p0-f-vwheel.mjs　　（SIM=次數 可以加大模擬量，預設 4 萬下）
// 這裡用測試獎池檢查引擎的規則；創辦人定案的正式獎池（裝備獎項、機率、廣播）在 test-p0-v-wheel.mjs
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) } else console.log('✓ ' + m) }
const PROD = 'prod.377.1', BETA = 'beta.377.1'
const rows = async (q, a) => (await db.query(q, a)).rows, one = async (q, a) => (await rows(q, a))[0]
const call = async (u, fn, a = {}, cl = PROD) => { const r = await rpc(u, fn, a, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => one('select data, rev from public.saves where user_id = $1', [u])
const mkSave = (o = {}) => ({ ep: 1, gold: 1e6, dia: 7, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {}, cls: 'knight', ...o })
let un = 0
const put = (u, o) => db.query('update public.saves set data = $2, rev = rev + 1 where user_id = $1', [u, JSON.stringify(mkSave(o))])
const mk = async (role = 'player') => { const u = await user('w' + ++un + '@example.com'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); await put(u); await db.query('update public.profiles set name = $2, role = $3 where id = $1', [u, 'w' + un, role]); return u }
const cfg = (patch) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'vwheel'`, [typeof patch === 'string' ? patch : JSON.stringify(patch)])
const key = () => crypto.randomUUID()
const spin = async (u, nn = 1, o = {}) => call(u, 'vw_spin', { p_n: nn, p_rev: o.rev ?? (await sv(u)).rev, p_key: o.key || key() }, o.cl || PROD)
const items = (await one(`select v -> 'items' i, v -> 'stack' s from public.game_config where k = 'loot'`)), GEAR = Object.keys(items.i).find((k) => items.i[k].q === 1 && items.i[k].sell && !items.s[k])
const TEST = `[{"k":"none","p":0.5},{"k":"dia","n":5,"p":0.2},{"k":"dia","n":20,"p":0.05},{"k":"dia","n":200,"p":0.01},{"k":"gold","n":5000,"p":0.14},{"k":"stone","n":3,"p":0.05},{"k":"${GEAR}","n":1,"p":0.05}]` // 1 + 1 + 2 = 4

const A = await mk(), T = await mk('tester'), G = await mk('gm')
// ── 1. 沒有獎池就不開放
await cfg({ pool: null })
let r = await call(A, 'vw_state'); ok(r.ok && r.on === false, '預設：不開放', r)
await cfg({ on: { prod: 'all', beta: 'tester' } }); r = await call(A, 'vw_state'); ok(r.on === false, '開關打開但沒有獎池：仍然不開放', r); r = await spin(A); ok(r.reason === 'off' && (await sv(A)).data.gold === 1e6, '沒有獎池：不能轉、不扣金幣', r)
// ── 2. 設定檢查
const bad = async (pool, m, w) => { let e = ''; try { await cfg(`{"pool":${pool}}`) } catch (x) { e = x.message } ok(e.includes('村莊小瑪莉設定不正確') && (!w || e.includes(w)), '設定檢查擋下：' + m, e) }
await bad('[{"k":"none","p":0.5},{"k":"dia","n":8,"p":0.49}]', '機率合計不是 1', '機率合計'); await bad('[{"k":"none","p":0.5},{"k":"dia","n":7,"p":0.5}]', '期望值 3.5', '期望值'); await bad('[{"k":"none","p":0.5},{"k":"dia","n":9,"p":0.5}]', '期望值 4.5', '期望值')
await bad('[{"k":"none","p":0.5000001},{"k":"dia","n":8,"p":0.5}]', '機率合計差一點點也不行', '機率合計'); await bad('[{"k":"none","p":0.4},{"k":"dia","n":8,"p":0.5},{"k":"zzz","n":1,"p":0.1}]', '沒有的道具', '沒有這個道具'); await bad('[{"k":"none","p":1.5},{"k":"dia","n":8,"p":-0.5}]', '負的機率')
await bad('[{"k":"none","p":0.5},{"k":"dia","n":-8,"p":0.5}]', '負的數量'); await bad('[{"k":"none","n":5,"p":0.5},{"k":"dia","n":8,"p":0.5}]', '沒中獎的格子寫了數量'); await bad('[{"k":"dia","n":4,"p":1}]', '只有一格'); await bad('"x"', '不是清單')
{ let e = ''; try { await cfg({ cost: 0 }) } catch (x) { e = x.message } ok(e.includes('cost'), '設定檢查擋下：價格 0', e); e = ''; try { await cfg({ ns: [1, 1000] }) } catch (x) { e = x.message } ok(e.includes('ns'), '設定檢查擋下：一次 1000 下', e) }
await cfg(`{"pool":${TEST}}`); r = await call(A, 'vw_state'); ok(r.on && r.cost === 10000 && r.pool.length === 7 && r.ns.join() === '1,10', '正確的測試獎池：開放，機率公開給用戶端', r)
await cfg({ on: { beta: 'tester' } }); ok((await call(A, 'vw_state')).on === false, '開放對象漏填＝不開放'); await cfg({ on: { prod: 'all', beta: 'tester' } })
// ── 3. 一次轉動：同一個交易、重送、版本、金幣不夠
{
    const s0 = await sv(A), k = key(); r = await spin(A, 1, { key: k }); const s1 = await sv(A); ok(r.ok && r.res.length === 1 && r.cost === 10000 && s1.rev === s0.rev + 1 && s1.data.gold === 1e6 - 10000 + r.gold && s1.data.dia === 7 + r.dia && r.data.gold === s1.data.gold, '轉一下：扣 10,000、發獎、版本 +1', r.res)
    const d = await call(A, 'vw_spin', { p_n: 1, p_rev: s0.rev, p_key: k }); ok(d.ok && d.dup && JSON.stringify(d.res) === JSON.stringify(r.res) && (await sv(A)).rev === s1.rev && (await sv(A)).data.gold === s1.data.gold, '重送：同樣的結果，不再扣款也不再給獎', d.res)
    r = await call(A, 'vw_spin', { p_n: 1, p_rev: s0.rev, p_key: key() }); ok(r.reason === 'stale', '存檔版本不符：不轉', r.reason)
    const rv = (await sv(A)).rev, z = await Promise.all([1, 2, 3].map(() => call(A, 'vw_spin', { p_n: 1, p_rev: rv, p_key: key() }))); ok(z.filter((x) => x.ok).length === 1, '三個請求同時送出（同一個版本）：只轉一次', z.map((x) => x.reason || 'ok'))
    for (const [a, m] of [[{ p_n: 2 }, '沒開放的次數'], [{ p_n: 0 }, '0 次'], [{ p_n: -1 }, '負的次數'], [{ p_key: 'x' }, '代號太短'], [{ p_n: null }, '沒有次數']]) { r = await call(A, 'vw_spin', { p_n: 1, p_rev: (await sv(A)).rev, p_key: key(), ...a }); ok(r.reason === 'bad', '不接受：' + m, r) }
    await put(A, { gold: 99999 }); r = await spin(A, 10); ok(r.reason === 'gold' && (await sv(A)).data.gold === 99999 && !(await one('select 1 from public.vw_ops where user_id = $1 and n = 10', [A])), '金幣不夠轉 10 下：整筆不做（不會轉到一半）', r)
    await put(A, { gold: 100000 }); r = await spin(A, 10); const s = await sv(A); ok(r.ok && r.res.length === 10 && s.data.gold === r.gold && r.dia === r.res.filter((x) => x[1] === 'dia').reduce((a, x) => a + x[2], 0), '剛好夠轉 10 下：同一個交易完成', r.res.map((x) => x[1] + x[2]).join())
}
// ── 4. 道具、背包滿寄信、裝備履歷
{
    const U = await mk(); let got = null; for (let i = 0; i < 200 && !got; i++) { await put(U); const q = await spin(U, 10); if (q.items.stone && q.items[GEAR]) got = q }
    const b = got.data.bag.filter(Boolean); ok(b.filter((x) => x.k === 'stone').reduce((a, x) => a + x.n, 0) === got.items.stone && b.filter((x) => x.k === GEAR).length === got.items[GEAR] && got.data.bagNew && !got.mail, '道具直接進背包', got.items)
    ok((await one(`select count(*)::int c from public.asset_log where user_id = $1 and k = $2 and ref ? 'vwheel'`, [U, GEAR])).c >= got.items[GEAR], '裝備留下履歷')
    const full = { bag: Array.from({ length: 48 }, (_, i) => ({ u: i + 1, k: GEAR, e: 0 })) }; got = null; for (let i = 0; i < 60 && !got; i++) { await put(U, full); const q = await spin(U, 10); if (Object.keys(q.items).length) got = q }
    const m = await one('select * from public.mails where id = $1', [got.mail]), sum = (l) => l.reduce((a, x) => ({ ...a, [x.k]: (a[x.k] || 0) + (x.n || 1) }), {}); ok(m && m.kind === 'loot' && m.expires_at && JSON.stringify(Object.entries(sum(m.items)).sort()) === JSON.stringify(Object.entries(got.items).sort()), '背包滿：全部寄信（48 小時寄存），數量一致', [m && m.items, got.items])
}
// ── 5. Beta：只動測試錢包
{
    const s0 = await sv(T); r = await spin(T, 1, { cl: BETA }); ok(r.reason === 'gold', 'Beta 沒有測試金幣：不能轉（不會動到正式金幣）', r); await db.query('update public.soul_tdia set g = 500000, n = 0 where user_id = $1', [T])
    let dia = 0, gold = 0; for (let i = 0; i < 4; i++) { r = await spin(T, 10, { cl: BETA }); dia += r.dia; gold += r.gold } const w = await one('select * from public.soul_tdia where user_id = $1', [T]), s1 = await sv(T)
    ok(+w.g === 500000 - 400000 + gold && +w.n === dia && s1.rev === s0.rev && JSON.stringify(s1.data) === JSON.stringify(s0.data) && !r.data && +r.tg === +w.g, 'Beta：測試金幣與測試鑽石增減正確，存檔完全不變', [w.g, w.n, dia]); r = await call(A, 'vw_state', {}, BETA); ok(r.env === 'prod', '一般玩家帶 Beta 標頭：仍然是正式站的規則')
}
// ── 6. 大量模擬：期望值、每一格的機率（卡方）、帳面平衡
{
    const N = Math.ceil((+process.env.SIM || 40000) / 10), U = await mk(); await cfg({ ns: [1, 10, 50] }); await db.query(`delete from public.vw_ops`)
    const t0 = Date.now()
    await put(U, { gold: 1e12, dia: 0 }); await db.query(`delete from public.dia_log where user_id = $1`, [U]); const L = Math.ceil(N / 5)
    for (let f = 1; f <= L; f += 100) await db.exec(`do $$ declare i integer; r jsonb; rv integer; begin -- 分段提交：同一個交易裡更新同一列太多次會愈來愈慢
        perform set_config('request.jwt.sub', '${U}', true), set_config('request.headers', '{"x-ol-client":"prod.377.1"}', true);
        for i in ${f} .. ${Math.min(L, f + 99)} loop
            select s.rev into rv from public.saves s where s.user_id = '${U}';
            r := public.vw_spin(50, rv, 'sim-' || lpad(i::text, 10, '0'));
            if not (r ->> 'ok')::boolean then raise exception '%', r; end if;
        end loop;
        update public.saves s set data = s.data || '{"bag":[${Array(48).fill('null').join()}]}' where s.user_id = '${U}'; delete from public.mails where user_id = '${U}';
    end $$;`)
    const st = (await one(`select public._vw_stat('prod', now() - interval '1 day', now() + interval '1 day') s`)).s, s = await sv(U), dl = +(await one(`select sum(d) s from public.dia_log where user_id = $1 and src <> 'x'`, [U])).s
    ok(+st.n === L * 50 && Math.abs(st.z) < 4, `${(+st.n).toLocaleString()} 下：平均每下 ${(st.dia / st.n).toFixed(3)} 鑽（理論 4），相差 ${st.z} 個標準差`, st)
    ok(s.data.dia === +st.dia && s.data.gold === 1e12 - +st.cost + +st.gold && +st.cost === L * 50 * 10000 && dl === +st.dia, '帳面平衡：存檔、逐次紀錄、鑽石紀錄三邊一致', [s.data.dia, st.dia, dl])
    r = await call(G, 'gm_vwheel', { p_env: 'prod', p_days: 7 }); const chi = r.cells.reduce((a, c) => a + (c.hit - c.p * st.n) ** 2 / (c.p * st.n), 0); ok(r.cells.reduce((a, c) => a + c.hit, 0) === +st.n && chi < 27, `每一格的實際次數符合機率（卡方 ${chi.toFixed(1)}，自由度 6）`, r.cells.map((c) => [c.k, c.n, c.p, c.hit]))
    ok(r.days.length === 7 && +r.days[0].n === +st.n && +r.theory.dia === 4 && r.top[0].user_id === U && !r.bad, 'GM 統計：每日、理論值、排行', r.sum); r = await call(A, 'gm_vwheel'); ok(r._err === 403, '一般玩家不能看 GM 統計')
    console.log(`  （模擬 ${((Date.now() - t0) / 1000).toFixed(0)} 秒）`)
    // 偏差警示
    ok((await one('select public._vw_watch() w')).w === 0, '正常波動：不警示'); await db.query(`update public.vw_ops set dia = dia * 3`); ok((await one('select public._vw_watch() w')).w === 2 && (await one(`select 1 from public.ops_events where kind = 'vwheel' and notify = 'urgent'`)), '發出量異常（三倍）：1 天與 7 天都警示')
    await db.query('delete from public.vw_ops where n > 0'); await cfg({ ns: [1, 10] }); await put(A); await spin(A); await db.query(`update public.vw_ops set dia = 200`); ok((await one('select public._vw_watch() w')).w === 0, '次數太少不判斷（剛開放時不會亂叫）')
}
// ── 7. 暫停、重置範圍、權限、經濟口徑
await db.query(`insert into public.game_config (k, v) values ('ops', '{"prod":{"mode":"normal","pause":["vwheel"]}}') on conflict (k) do update set v = excluded.v`); r = await spin(A); ok(r.reason === 'ops', '暫停中：不能轉', r); await db.query(`update public.game_config set v = '{}' where k = 'ops'`)
{ const its = (await one(`select v from public.game_config where k = 'loot'`)).v, x = structuredClone(its); delete x.items[GEAR]; await db.query(`update public.game_config set v = $1 where k = 'loot'`, [JSON.stringify(x)]); r = await spin(A); ok(r.reason === 'off', '獎池裡的道具後來被移除：自動關閉，不會少發', r); await db.query(`update public.game_config set v = $1 where k = 'loot'`, [JSON.stringify(its)]) }
ok((await one(`select public._econ_kind('gold_out:vwheel') a, public._econ_kind('gold_in:vwheel') b`)).a === 'sink' && (await one(`select sum(v)::numeric s from public.econ_daily where m = 'gold_out:vwheel' and env = 'prod'`)).s > 0, '經濟口徑：金幣投入算回收、獎金算產出')
{ let no = false; try { await db.transaction(async (q) => { await q.exec('set local role authenticated'); await q.query('select * from public.vw_ops') }) } catch (_) { no = true } ok(no, '玩家讀不到逐次紀錄') }
const sc = (await one('select public._season_scope() v')).v; ok(!sc.unknown.length && !sc.both.length && !sc.gone.length, '重置範圍已登記', sc)
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
