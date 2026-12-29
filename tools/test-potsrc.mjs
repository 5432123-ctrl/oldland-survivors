// 取消隨機藥水產出（T-POTSRC，2026-12-25）：精英、團本、世界 BOSS 不給藥水；指定管道、持有的藥水、其他獎勵不變。
//   node tools/test-potsrc.mjs　（PGlite＋schema.sql＋loot.sql，只在記憶體）
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, { db, rpc, user, anon } = await boot(), BETA = 'beta.360.1', PROD = 'prod.360.1'
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fails++; console.log(`${c ? '✓' : '✗'} ${m}`, c || x === undefined ? '' : JSON.stringify(x).slice(0, 600)) }
const q = async (s, a = []) => (await db.query(s, a)).rows, one = async (s, a) => (await q(s, a))[0]
const call = async (u, f, a = {}, ch = PROD) => { const r = await rpc(u, f, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = (u) => one(`select data, rev from public.saves where user_id = $1`, [u]), cnt = (d, k) => (d.bag || []).reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const put = (u, o) => db.query(`update public.saves set data = data || $2 where user_id = $1`, [u, JSON.stringify(o)])
const prodSw = (v) => db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', $1::jsonb) where k = 'potdrop'`, [JSON.stringify(v)])
const mk = async (role, guest) => { const u = guest ? await anon() : await user(`ps${n}${role}@example.test`); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2 where id = $1`, [u, role]); await call(u, 'save_put', { p_data: { ep: 1, gold: 100000, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {} }, p_rev: 0 }); await q(`insert into public.run_firsts (user_id, dungeon, diff) select $1, d, x from unnest(array['goblin','crypt','castle','forge']) d, generate_series(0, 2) x on conflict do nothing`, [u]); return u }
const T = await mk('tester'), P = await mk('player'), G = await mk('player', true)
ok(await one(`select v -> 'on' ->> 'prod' as p, v -> 'on' ->> 'beta' as b from public.game_config where k = 'potdrop'`).then((x) => x.p === 'off' && x.b === 'off'), '預設：兩站都停止隨機藥水（正式開服，2026-12-28）')
await prodSw('all') // 以下用正式站模擬「開關打開（舊規則）」，和 Beta（關）對照
const cfg = (await one(`select v from public.game_config where k = 'loot'`)).v
// 一個副本・難度：所有精英種類、一般王、終局王各擲幾次
const sweep = async (u, dg, df, ch) => {
    const o = { n: 0, pot: 0, stone: 0, bad: [] }
    for (let i = 0; i < 6; i++) {
        const r = await call(u, 'run_start', { p_dungeon: dg, p_diff: df, p_cls: 'knight' }, ch); if (!r.run) { o.bad.push(r); continue }
        await db.query(`update public.runs set started_at = now() - interval '900 seconds' where id = $1`, [r.run])
        for (const src of [...Object.keys(cfg.dg[dg].mobs), 'king', 'lord']) { const d = await call(u, 'run_drop', { p_run: r.run, p_src: src }, ch); if (!d.ok) { if (d.reason !== 'limit') o.bad.push([src, d]); continue } o.n++; if (d.pot) o.pot++; if (d.stones) o.stone++ }
        if ((await one(`select pdrop from public.runs where id = $1`, [r.run])).pdrop) o.pot++
    }
    return o
}
const all = { on: [0, 0], off: [0, 0] } // [判定次數, 掉強化石次數]：每一格只有幾十次、可能剛好 0 顆，所以合計後和開關打開時（舊規則）比機率
for (const dg of Object.keys(cfg.dg)) for (const df of [0, 1, 2]) { const o = await sweep(T, dg, df, BETA); all.off[0] += o.n; all.off[1] += o.stone; ok(o.n > 0 && !o.pot && !o.bad.length, `Beta ${dg}@${df}：${o.n} 次掉落判定，藥水 0`, o) }
for (const dg of Object.keys(cfg.dg)) for (const df of [0, 1, 2]) { const o = await sweep(P, dg, df, PROD); all.on[0] += o.n; all.on[1] += o.stone }
{ const [x, y] = [all.off, all.on].map(([n, k]) => k / n), p = (all.off[1] + all.on[1]) / (all.off[0] + all.on[0]), sd = Math.sqrt(p * (1 - p) * (1 / all.off[0] + 1 / all.on[0])); ok(all.off[1] > 0 && Math.abs(x - y) < 4 * sd, `強化石機率不受影響（停止藥水 ${(x * 100).toFixed(1)}%／舊規則 ${(y * 100).toFixed(1)}%）`, all) }
{ let o = { n: 0, pot: 0 }; for (let i = 0; i < 3; i++) { const x = await sweep(P, 'goblin', 2, PROD); o.n += x.n; o.pot += x.pot } ok(o.pot > 0, '開關打開（舊規則）：照舊會掉', o)
    await prodSw('off'); for (const [w, u] of [['一般玩家', P], ['訪客', G]]) { o = await sweep(u, 'goblin', 2, PROD); ok(o.n > 0 && !o.pot, `正式站關掉開關後：${w}也不掉`, o) } await prodSw('all') }
// 團本、世界 BOSS、狩獵寶箱共用的道具抽獎：線上設定原封不動，只有藥水不見
const bagRun = async (bag, ch) => { await db.query(`select set_config('request.headers', $1, false)`, [JSON.stringify({ 'x-ol-client': ch })]); const r = await q(`select public._raid_bag($1::jsonb) b from generate_series(1, 3000)`, [JSON.stringify(bag)]), c = {}; for (const x of r) for (const [k] of x.b) c[k] = (c[k] || 0) + 1; await db.query(`select set_config('request.headers', '', false)`); return c }
const raid = (await one(`select v from public.game_config where k = 'raid'`)).v
for (const b of Object.keys(raid.boss)) { const B = await bagRun(raid.boss[b].bag, BETA), O = await bagRun(raid.boss[b].bag, PROD); ok(!B.pot_w && O.pot_w > 700 && B.purse2 === 3000 && Math.abs(B.stone - O.stone) < 200 && Math.abs(B.jobbook - O.jobbook) < 200, `團本 ${b}：Beta 藥水 0；金幣袋、強化石、手記機率不變`, { B, O }) }
const wb = (await one(`select v from public.game_config where k = 'wb'`)).v; ok(!/pot_/.test(JSON.stringify([wb.rw, wb.chest])), '世界 BOSS 獎勵與狩獵寶箱的設定沒有藥水')
// 保留的管道與持有的藥水
await put(T, { gold: 5000, bag: [{ u: 1, k: 'pot_r', n: 40 }, { u: 2, k: 'pot_w', n: 9 }, ...Array(46).fill(null)] })
{ let s = await sv(T), r = await call(T, 'shop_buy', { p_k: 'pot_r', p_n: 10, p_rev: s.rev }, BETA); ok(r.ok && r.price === 200 && cnt(r.data, 'pot_r') === 50 && cnt(r.data, 'pot_w') === 9, '道具商店照常：紅水 10 瓶 ◉200，持有的藥水不變', r)
    const run = (await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, BETA)).run; await db.query(`update public.runs set started_at = now() - interval '320 seconds', pdrop = '{"pot_o":2}' where id = $1`, [run]); s = await sv(T)
    r = await call(T, 'run_settle', { p_run: run, p_rev: s.rev, p_t: 300, p_gold: 1, p_kills: 1, p_won: false, p_hp50: false, p_king: false, p_first: false, p_pots: { pot_r: 5 }, p_pgot: { pot_o: 2 } }, BETA)
    ok(r.ok && cnt(r.data, 'pot_r') === 45 && cnt(r.data, 'pot_w') === 9 && cnt(r.data, 'pot_o') === 2, '喝掉的照扣；更新前已經撿到的藥水仍然結算給玩家', r) }
const xm = (await one(`select v from public.game_config where k = 'xmas'`)).v, nb = (await one(`select v from public.game_config where k = 'nbpack'`)).v
ok(['pot_r', 'pot_o', 'pot_w'].every((k) => xm.shop.some((x) => x.k === k)) && JSON.stringify(nb).includes('pot_r'), '活動兌換與新手階段禮包的藥水保留')
// 用戶端：預覽與說明
{ const g = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8'), r = fs.readFileSync(new URL('../src/raid.js', import.meta.url), 'utf8')
    ok(!/feats: \[[^\]]*治癒藥水/.test(g) && !r.includes("'pot_w'") && !r.includes('白色治癒藥水'), '出征說明、團本戰利品預覽不再列出藥水')
    let p = 0; for (let i = 0; i < 500; i++) if (L.rollDrop('goblin', 2, 'warrior').pot) p++; ok(!p, '本機備援擲骰也不給藥水'); ok(JSON.stringify([L.CFG.pot.heal, L.CFG.pot.buy, L.CFG.pot.cd]) === '[{"pot_r":5,"pot_o":10,"pot_w":20},{"pot_r":20,"pot_o":50,"pot_w":150},1]', '售價、恢復量、冷卻不變') }
console.log(fails ? `✗ ${fails}/${n} 失敗` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
