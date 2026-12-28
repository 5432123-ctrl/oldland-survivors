// 正式開服 P0-01／P0-02：掉寶率、取消討伐寶箱小瑪莉、地獄撿取金幣（PGlite 跑正式的 schema.sql＋loot.sql＋loot-beta.sql）。
//   node tools/test-p0-a-loot.mjs            → 每種來源 8,000 次（約 2 分鐘）
//   node tools/test-p0-a-loot.mjs --n 60000  → 大量模擬，印出每場期望值給報告用
// 模擬用的是伺服器真正發獎的 _run_drop（玩家每打倒一隻精英／王呼叫的同一支），每場隻數用機器人實測的平均值。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG
const ai = process.argv.indexOf('--n'), N = ai > 0 ? +process.argv[ai + 1] : 8000
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const call = async (u, fn, a = {}, ch = 'prod.378.1') => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const cfgOf = async (k) => ((await db.query(`select v from public.game_config where k = $1`, [k])).rows[0] || {}).v
const near = (a, b, tol) => Math.abs(a - b) <= tol
const NM = { goblin: '哥布林之夜', crypt: '亡骨墓穴', castle: '失落的王城', forge: '凜冬熔爐' }, DN = ['普通', '困難', '地獄'], QN = ['白', '綠', '藍', '紫', '紅']

// ── 1. 兩份設定一致、沒有轉盤設定
const cfg = await cfgOf('loot'), beta = await cfgOf('loot_beta'), enh = await cfgOf('enh')
ok(JSON.stringify(cfg) === JSON.stringify(beta), 'loot.sql 與 loot-beta.sql 的掉落設定完全相同')
ok(['w', 'a', 'st', 'g'].every((k) => JSON.stringify(enh[k]) === JSON.stringify(C.enh[k])), '強化表和 src/loot.js 相同', enh)
ok(['respin', 'dia', 'reroll'].every((k) => !(k in cfg)) && Object.values(cfg.dg).every((d) => ['spin', 'spind', 'board', 'wheel'].every((k) => !(k in d) && !(d.g2 && k in d.g2))), '設定裡沒有任何轉盤價格、盤面、鑽石轉動')
ok(L.qrBad().length === 0, '品質都在章節範圍內（普通 白～藍、困難 綠～紫、地獄 藍～紅）', L.qrBad())
ok(!L.makeBoard && !L.rollBoard && Object.keys(C.dg).every((dg) => [0, 1, 2].every((d) => C.dg[dg].all.every((k) => L.gearOdds(dg, d, k).every(([s]) => s !== 'wheel')))), '用戶端沒有盤面程式，圖鑑來源沒有討伐寶箱')
// 紫、紅裝在取消小瑪莉後都還有來源（王或終局王）
{ const miss = []; for (const dg in C.dg) for (const k of C.dg[dg].all) if ([3, 4].includes(L.GEAR[k].q) && ![0, 1, 2].some((d) => L.gearOdds(dg, d, k).length)) miss.push(k); ok(!miss.length, '每一件紫裝、紅裝都還有掉落來源', miss) }

// ── 2. 每場期望值（由資料庫裡的設定直接算）
// 每場隻數：機器人完整通關的平均（2026-12-28 規劃時量的；地獄的王含終局同場的另一隻）
const EL = { goblin: [4, 9.2, 13.8], crypt: [4, 9.2, 13.8], castle: [4, 9.2, 13.8], forge: [4, 9.2, 13.7] }
const KG = { goblin: [1, 1, 1.72], crypt: [1, 1, 1.99], castle: [1, 1, 1.93], forge: [1, 1, 1] }
const tb = (dg, t, d) => { const T = cfg.dg[dg][t] || cfg[t]; return T[Math.min(d, T.length - 1)] }
const per = (dg, d, e, k, l) => [0, 1, 2, 3, 4].map((q) => +(EL[dg][d] * e[q] + KG[dg][d] * k[q] + l[q]).toFixed(4))
// 精英的掉落池裡沒有那個品質時，擲中也不會給（王城的步兵、弩兵與熔爐的掠奪者沒有紫裝）：精英的有效機率＝表 × 有該品質的精英比例（各種精英平均出現）
const share = (dg, d, q) => { const ms = Object.keys(C.dg[dg].mobs); return ms.filter((m) => C.dg[dg].all.some((k) => L.GEAR[k].q === q && L.gearOdds(dg, d, k).some(([s]) => s === 'elite:' + m))).length / ms.length }
const peOf = (dg, d, t = tb(dg, 'pe', d)) => t.map((x, q) => x ? x * share(dg, d, q) : 0)
const now = (dg, d) => per(dg, d, peOf(dg, d), tb(dg, 'pk', d), tb(dg, 'pl', d))
// 取消前（掉落表 v20）的終局王與王，加上免費轉動 1 次各品質的合計機率：普通、困難必須和它完全一樣
const OLD = {
    a: { pk: [[0, 3, .5, 0, 0], [0, 2, 1, .1, 0]], pl: [[0, 5, 1, 0, 0], [0, 0, 3, .3, 0]], wheel: [[0, 3, .5, 0, 0], [0, 0, 2, .3, 0]] },
    b: { pk: [[0, 2, 1, 0, 0], [0, 0, 2, .3, 0]], pl: [[0, 2, 3, 0, 0], [0, 0, 5, .6, 0]], wheel: [[0, 3, 1, 0, 0], [0, 0, 3, .5, 0]] },
}
const OLDPE = { a: [[10, 1, 0, 0, 0], [0, .3, .05, 0, 0]], b: [[2, .3, .05, 0, 0], [0, .2, .1, .01, 0]] }
for (const dg in NM) for (const d of [0, 1]) {
    const o = OLD[dg === 'goblin' || dg === 'crypt' ? 'a' : 'b'], op = OLDPE[dg === 'goblin' || dg === 'crypt' ? 'a' : 'b'], want = per(dg, d, peOf(dg, d, op[d]), o.pk[d], o.pl[d].map((x, q) => x + o.wheel[d][q])), got = now(dg, d)
    ok(want.every((x, q) => near(x, got[q], 1e-6)), `${NM[dg]}・${DN[d]}：每場期望值和取消前（含免費轉動 1 次）相同 ${got.map((x, q) => QN[q] + x).join(' ')}`, { want, got })
}
const GOAL = { goblin: [12.8, 1.75, .20], crypt: [13.4, 1.70, .18], castle: [16.9, 1.65, .16], forge: [14.1, 1.50, .15] } // 藍、紫、紅（%）
for (const dg in NM) {
    const g = now(dg, 2), w = GOAL[dg]
    ok(near(g[2], w[0], .1) && near(g[3], w[1], .02) && near(g[4], w[2], .006) && !g[0] && !g[1], `${NM[dg]}・地獄：每場 藍 ${g[2].toFixed(2)}／紫 ${g[3].toFixed(3)}／紅 ${g[4].toFixed(3)}%（目標 ${w.join('／')}）`, g)
}

// ── 3. 用伺服器的 _run_drop 實際擲骰：每種來源的品質分布要符合上面的表
const U = await user('p0a@example.com'); await call(U, 'account_bootstrap'); await call(U, 'save_put', { p_data: { ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} }, p_rev: 0 })
await db.exec(`create or replace function public.zz_sim(p_u uuid, p_dg text, p_df int, p_src text, p_n int) returns jsonb language plpgsql as $$
declare rid uuid; q int[] := array[0,0,0,0,0,0]; r jsonb; k text; st int := 0; bad int := 0; its jsonb := (select v -> 'items' from public.game_config where game_config.k = 'loot'); ru public.runs;
begin
    insert into public.runs (user_id, dungeon, diff, cls, started_at, pv) values (p_u, p_dg, p_df, 'knight', now() - interval '700 seconds', 2) returning runs.id into rid;
    for i in 1 .. p_n loop
        r := public._run_drop(p_u, rid, p_src);
        if not (r ->> 'ok')::boolean then raise exception '%', r; end if;
        if r ? 'board' or r ? 'wheel' or (r ->> 'pot') is not null then bad := bad + 1; end if;
        for k in select jsonb_array_elements_text(r -> 'items') loop q[(its -> k ->> 'q')::int + 1] := q[(its -> k ->> 'q')::int + 1] + 1; end loop;
        st := st + (r ->> 'stones')::int;
        select * into ru from public.runs where runs.id = rid;
        if ru.board is not null or ru.wheel is not null or exists (select 1 from jsonb_array_elements(ru.loot) t(x) where (t.x ->> 2)::int > 0) or jsonb_array_length(ru.loot) <> jsonb_array_length(r -> 'items') then bad := bad + 1; end if;
        update public.runs set elites = 0, kings = 0, lords = 0, loot = '[]', stones = 0 where runs.id = rid;
    end loop;
    delete from public.runs where runs.id = rid; delete from public.world_bc where user_id = p_u;
    return jsonb_build_object('q', to_jsonb(q), 'st', st, 'bad', bad);
end $$`).catch(async (e) => { console.log(e.message); process.exit(1) })
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = 'potdrop'`)
const fmt = (x) => x.map((v) => v.toFixed(3)).join('／')
for (const dg in NM) for (const d of [0, 1, 2]) {
    const mobs = Object.keys(C.dg[dg].mobs), f = {}, m = d === 2 ? N : Math.max(1000, Math.round(N / 4))
    let bad = 0, worst = 0
    for (const [t, srcs] of [['pe', mobs], ['pk', ['king']], ['pl', ['lord']]]) {
        const q = [0, 0, 0, 0, 0, 0]; let tot = 0, st = 0
        for (const s of srcs) { const k = Math.round(m / srcs.length); for (let left = k; left > 0; left -= 250) { const r = (await db.query(`select public.zz_sim($1, $2, $3, $4, $5) r`, [U, dg, d, s, Math.min(250, left)])).rows[0].r; r.q.forEach((x, i) => { q[i] += x }); st += r.st; bad += r.bad } tot += k } // 每 250 次換一個場次：同一列在同一筆交易裡一直更新會越來越慢
        f[t] = q.map((x) => x / tot * 100)
        const w = t === 'pe' ? peOf(dg, d) : tb(dg, t, d); q.forEach((x, i) => { const p = (w[i] || 0) / 100; if (p === 0) { if (x) worst = 99; return } const sd = Math.sqrt(tot * p * (1 - p)), z = (Math.abs(x - tot * p) - .5) / sd; if (sd > 1.5) worst = Math.max(worst, z); else if (x > tot * p + 6) worst = 99 })
        if (t !== 'pe' && st) bad++ // 王與終局王不掉強化石（小瑪莉的石頭不補回）
    }
    const g = [0, 1, 2, 3, 4].map((q) => EL[dg][d] * f.pe[q] + KG[dg][d] * f.pk[q] + f.pl[q])
    ok(worst < 4.5, `${NM[dg]}・${DN[d]}：伺服器擲骰 ${m.toLocaleString()} 次／來源，每場 白綠藍紫紅 ${fmt(g)}%（設定 ${fmt(now(dg, d))}）`, { worst, f })
    ok(bad === 0, `${NM[dg]}・${DN[d]}：沒有盤面、沒有轉盤獎勵、沒有藥水，王不掉強化石`, bad)
}

// ── 4. 用戶端（訪客本機擲骰）和伺服器同一份表
{
    let worst = 0; const M = 200000
    for (const dg in NM) for (const s of ['king', 'lord']) { const q = [0, 0, 0, 0, 0, 0]; for (let i = 0; i < M; i++) for (const k of L.rollDrop(dg, 2, s, Math.random, 'knight').items) q[L.GEAR[k].q]++; const w = tb(dg, s === 'king' ? 'pk' : 'pl', 2); q.forEach((x, i) => { const p = (w[i] || 0) / 100; if (p) worst = Math.max(worst, Math.abs(x - M * p) / Math.sqrt(M * p)); else if (x) worst = 99 }) }
    ok(worst < 4.5, '用戶端的擲骰和伺服器的表一致', worst)
}

// ── 5. 舊用戶端呼叫 run_respin：不給東西、不扣錢、不動場次
{
    const st = await call(U, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
    await db.query(`update public.runs set started_at = now() - interval '650 seconds' where id = $1`, [st.run])
    const l = await call(U, 'run_drop', { p_run: st.run, p_src: 'lord' }); ok(l.ok && !('board' in l) && !('wheel' in l), '打倒終局王：回傳沒有盤面', l)
    const l2 = await call(U, 'run_drop', { p_run: st.run, p_src: 'lord' }); ok(l2.ok && !l2.items.length && !('board' in l2), '重複回報終局王：不再給', l2)
    await db.query(`update public.runs set board = '[["g_sword4",1,100]]', wheel = 0 where id = $1`, [st.run]) // 更新前留下盤面的場次
    await db.query(`update public.saves set data = data || '{"gold":50000,"dia":5000}' where user_id = $1`, [U])
    const s0 = (await db.query(`select data, rev from public.saves where user_id = $1`, [U])).rows[0], r0 = (await db.query(`select * from public.runs where id = $1`, [st.run])).rows[0]
    for (const a of [{ p_pay: 'gold' }, { p_pay: 'dia' }, {}, { p_pay: null }]) { const r = await call(U, 'run_respin', { p_run: st.run, p_rev: s0.rev, ...a }); ok(r.ok === false && r.reason === 'off' && !r.data, `run_respin（${JSON.stringify(a)}）：拒絕`, r) }
    const s1 = (await db.query(`select data, rev from public.saves where user_id = $1`, [U])).rows[0], r1 = (await db.query(`select * from public.runs where id = $1`, [st.run])).rows[0]
    ok(JSON.stringify(s0) === JSON.stringify(s1) && JSON.stringify(r0) === JSON.stringify(r1), '存檔（金幣、鑽石、版本）與場次完全沒有變')
    ok((await call(null, 'run_respin', { p_run: st.run, p_rev: s0.rev }))._err >= 400, '沒有登入：拒絕')
    await db.query(`update public.runs set board = null, wheel = null where id = $1`, [st.run])
    const f = await call(U, 'run_settle', { p_run: st.run, p_rev: s1.rev, p_t: 640, p_gold: 500, p_kills: 300, p_won: true, p_hp50: true, p_king: true, p_first: true })
    ok(f.ok && f.sum.won && f.sum.items.every((x) => !x[2]) && f.sum.items.length === l.items.length, '結算：沒有轉盤戰利品，只有掉落的裝備', f.sum || f)
    ok(f.sum.clear === C.dg.goblin.clear[0] && f.sum.first === C.dg.goblin.first[0] && f.sum.stones === C.dg.goblin.sc[0] + C.dg.goblin.sf, '通關獎勵與首次通關獎勵不變', f.sum)
}

// ── 6. 金幣：地獄 70／65／55／50%，上限同一個倍率；通關獎勵不變
{
    const GR = { goblin: .7, crypt: .65, castle: .55, forge: .5 }, CO = { goblin: [8, 16, 32], crypt: [8, 16, 32], castle: [13, 26, 54], forge: [16, 32, 66] }
    const CL = { goblin: [[100, 200, 400], [300, 600, 1200]], crypt: [[150, 300, 600], [450, 900, 1800]], castle: [[250, 800, 1600], [600, 1200, 2400]], forge: [[300, 1000, 2000], [900, 1800, 3600]] }
    for (const dg in NM) {
        const D = cfg.dg[dg]
        ok(JSON.stringify(D.gr) === JSON.stringify([1, 1, GR[dg]]) && CO[dg].every((x, i) => near(D.coin[i], x * D.gr[i], 1e-6)), `${NM[dg]}：地獄撿取金幣 ${Math.round(GR[dg] * 100)}%，伺服器上限同倍率 ${D.coin.join('／')}`, D.coin)
        ok(JSON.stringify([D.clear, D.first]) === JSON.stringify(CL[dg]), `${NM[dg]}：通關與首次通關獎勵不變`)
    }
    const src = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8')
    ok((src.match(/type: 'coin'/g) || []).length === 2 && /function dropCoin/.test(src), '戰場金幣只有 dropCoin 一個產生點')
    // 用真的 dropCoin 量平均值：倍率剛好、每一枚都是整數
    const body = src.slice(src.indexOf('function dropCoin('), src.indexOf('\n}\n', src.indexOf('function dropCoin(')) + 2)
    const G = { dg: { id: '' }, dfi: 0, stat: { cD: 0 } }, out = [], dropCoin = new Function('G', 'LCFG', 'LOOT', 'dropAdd', body + '; return dropCoin')(G, C, L, (o) => out.push(o))
    let bad = 0
    for (const dg in NM) for (const d of [0, 1, 2]) for (const v of [8, 15, 21, 53]) {
        G.dg.id = dg; G.dfi = d; out.length = 0; G.stat.cD = 0; const M = 40000; for (let i = 0; i < M; i++) dropCoin(0, 0, v, 1)
        const s = out.reduce((a, o) => a + o.v, 0), k = d === 2 ? GR[dg] : 1
        if (!out.every((o) => Number.isInteger(o.v) && o.v > 0) || Math.abs(s / M - v * k) > .02 || s !== G.stat.cD) bad++
        if (k === 1 && s !== v * M) bad++
    }
    ok(!bad, '每一枚金幣是整數、平均值等於倍率；普通與困難完全不變', bad)
    G.raid = {}; G.dg.id = 'goblin'; G.dfi = 2; out.length = 0; dropCoin(0, 0, 20); ok(out[0].v === 20, '團本不套用')
}
ok((await cfgOf('potdrop')).on.beta === 'off', '藥水掉落：Beta 預設停用')
console.log(`\n${n - fails}／${n} 項通過`); process.exit(fails ? 1 : 0)
