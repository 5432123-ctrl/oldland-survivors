// 小瑪莉獎池比較（2026-12-30 裁定採用「工程」，P0-11O；「候選」留作對照）：伺服器設定檢查、真的轉動入帳、盤面 16 格。 node tools/test-vwheel-pools.mjs
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
const { db, rpc, user } = await boot(); let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, x === undefined ? '' : JSON.stringify(x).slice(0, 300)) }
const D = [['dia', 1000, 5], ['dia', 200, 40], ['dia', 50, 200], ['dia', 20, 500], ['dia', 10, 700], ['q4', 1, 1], ['q3', 1, 10], ['q2', 1, 50]]
const P = { 候選: [...D, ['stone', 10, 200], ['stone', 3, 700], ['gold', 20000, 94], ['gold', 10000, 200], ['gold', 5000, 800], ['gold', 2000, 2500], ['gold', 1000, 4000]], 工程: [...D, ['stone', 10, 100], ['stone', 3, 600], ['stone', 1, 1500], ['gold', 100000, 10], ['gold', 20000, 90], ['gold', 10000, 200], ['gold', 2000, 2200], ['gold', 1000, 3794]] }
const one = async (q, a) => (await db.query(q, a)).rows[0], src = fs.readFileSync(new URL('../src/vwheel.js', import.meta.url), 'utf8'), a = src.indexOf('function ringOf('), ringOf = new Function('N', src.slice(a, src.indexOf('const DIA', a)) + '; return ringOf')(16)
for (const [nm, p] of Object.entries(P)) {
    const pool = p.map(([k, n, w]) => (k[0] === 'q' ? { k: 'gear', q: +k[1], n: 1, p: w / 1e4 } : { k, n, p: w / 1e4 }))
    let e = ''; try { await db.query(`update public.game_config set v = v || $1::jsonb where k = 'vwheel'`, [JSON.stringify({ pool, on: { prod: 'all', beta: 'tester' } })]) } catch (x) { e = x.message } ok(!e, nm + '：伺服器接受這個獎池', e || undefined)
    const ring = ringOf(pool); ok(ring.length === 16 && ring.every((x) => x >= 0) && pool.every((_, i) => ring.includes(i)), nm + '：盤面 16 格放得下每一種獎')
    const u = await user('p' + nm.length + Math.random() + '@example.com'); await rpc(u, 'account_bootstrap', {}, 'prod.380.1'); await rpc(u, 'save_put', { p_data: { ep: 1, gold: 1e6, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {}, cls: 'knight' }, p_rev: 0 }, 'prod.380.1')
    await db.query(`update public.saves set data = data || '{"gold":100000000,"dia":0}'::jsonb where user_id = $1`, [u]); let g = 1e8, d = 0, st = 0, gear = 0; const c = {}
    for (let i = 0; i < 400; i++) { const rv = (await one('select rev from public.saves where user_id = $1', [u])).rev, r = (await rpc(u, 'vw_spin', { p_n: 10, p_rev: rv, p_key: crypto.randomUUID() }, 'prod.380.1')).body; if (!r.ok) { ok(false, nm + ' 轉動失敗', r); break } for (const [j, k, n] of r.res) { c[j] = (c[j] || 0) + 1; if (k === 'gold') g += +n; else if (k === 'dia') d += +n; else if (k === 'stone') st += +n; else gear++ } g -= 1e5 }
    const s = await one(`select (data ->> 'gold')::numeric g, (data ->> 'dia')::numeric d, public._stone_n(data) st, coalesce(data -> 'mb', '{}') mb from public.saves where user_id = $1`, [u])
    const ml = await one(`select coalesce(sum((x ->> 'n')::integer), 0)::integer n from public.mails m, jsonb_array_elements(m.items) x where m.user_id = $1 and x ->> 'k' = 'stone'`, [u])
    ok(+s.g === g && +s.d === d && +s.st + ml.n === st, nm + '：4,000 轉後金幣、鑽石、強化石全部對帳', { 石頭: st, 背包: +s.st, 信箱: ml.n, 裝備: gear }); ok(!(s.mb.stone > 0), nm + '：強化石不是綁定的', s.mb)
    const chi = p.reduce((q, [, , w], i) => { const x = w / 1e4 * 4000; return x < 4 ? q : q + ((c[i] || 0) - x) ** 2 / x }, 0); ok(chi < 40, nm + '：出現次數符合機率（卡方 ' + chi.toFixed(1) + '）')
}
console.log(bad ? '失敗 ' + bad : '全部通過'); process.exit(bad ? 1 : 0)
