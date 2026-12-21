import fs from 'node:fs'
// v1.0.3 掉落來源重新分配（菁英／王／終局王／討伐寶箱）的自動測試：在 PGlite 裡跑正式的 schema.sql＋loot.sql（一般玩家）＋loot-beta.sql（測試玩家／GM）。
//   node tools/test-pools.mjs
// 驗證：設定隔離（一般玩家仍用 loot、測試玩家／GM 用 loot_beta）、各來源的品質範圍、王專屬裝備不會從精英掉出（伺服器與用戶端）、
//       池裡沒有的品質不補抽（nofb）、討伐寶箱只放王的裝備、機率大致符合設定、伺服器端的副本／難度解鎖、死亡與撤退保留戰利品。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG
const { db, rpc, user } = await boot({ beta: true })
// 正式公開後（v1.0.3 起）沒有 loot-beta.sql：大家都用 loot（新設定）；測試期間才有 loot_beta 和隔離
const BETA = fs.existsSync(new URL('../supabase/loot-beta.sql', import.meta.url)), KEY = BETA ? 'loot_beta' : 'loot'
let OLDPUB = false
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const q = (k) => C.items[k].q
const cfgOf = async (uid) => db.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.sub', $1, true)`, [uid || '']); return (await tx.query(`select public._cfg() as c`)).rows[0].c })
const RANGE = { elite: [[0, 1], [1, 2], [2]], king: [[1, 2], [1, 2, 3], [2, 3]], lord: [[1, 2], [2, 3], [2, 3, 4]] } // 使用者定的品質範圍（2026-12-21：困難不掉白裝，CFG.qr）

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const P = await user('player@example.com'), T = await user('tester@example.com'), T2 = await user('tester2@example.com'), GM = await user('gm@example.com')
for (const u of [P, T, T2, GM]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id in ($1, $2)`, [T, T2])
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])

// ── 用戶端設定（src/loot.js）
ok(C.v >= 14 && C.nofb === true && C.lock === true && C.qmax === 4, '掉落表版本 12：nofb、lock 開啟，金裝繼續封鎖（qmax 4）')
{ // 使用者指定的機率（2026-12-06 第二版）：[白, 綠, 藍, 紫, 紅]；小瑪莉是每次轉動各品質所有格子的合計
  // v16（Beta，副本節奏加速）：王與終局王的紫、紅依每小時產量校準（王 困難紫 0.2→0.1、地獄紫 0.5→0.3；終局王 困難紫 0.5→0.3、地獄紫 1→0.6、紅 0.2→0.1），等使用者確認
    const SPEC = { pe: [[10, 1, 0, 0, 0], [0, 0.3, 0.05, 0, 0], [0, 0, 0.1, 0, 0]], pk: [[0, 3, 0.5, 0, 0], [0, 2, 1, 0.1, 0], [0, 0, 2, 0.3, 0]], pl: [[0, 5, 1, 0, 0], [0, 0, 3, 0.3, 0], [0, 0, 5, 0.6, 0.1]], wheel: [[0, 3, 0.5, 0, 0], [0, 0, 2, 0.3, 0], [0, 0, 3, 0.5, 0.1]] }
    const eq = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9)
    for (const t of ['pe', 'pk', 'pl']) ok(SPEC[t].every((row, d) => eq(row, C[t][d].slice(0, 5)) && !C[t][d][5]), `${t} 和指定的機率表完全相同`, C[t])
    for (const dg of ['goblin', 'crypt']) for (let d = 0; d < 3; d++) {
        const tot = [0, 0, 0, 0, 0]; for (const [q, a, b, p] of C.dg[dg].board[d].g) if (q <= C.qmax) { if (a !== b) tot[0] = NaN; tot[q] += a * p }
        let exact = 0; for (let i = 0; i < 300; i++) { const s = L.boardSum(L.makeBoard(dg, d, 'knight')).gear; if (eq(s.slice(0, 5), SPEC.wheel[d]) && !s[5]) exact++ }
        ok(eq(tot, SPEC.wheel[d]) && exact === 300, `${dg} 難度 ${d}：小瑪莉每次轉動的各品質合計固定為 ${SPEC.wheel[d].join('/')}%（300 個盤面都相同）`, { tot, exact })
    }
}
for (const src of ['elite', 'king', 'lord']) for (let d = 0; d < 3; d++) {
    const t = L.tblOf(src, d), got = t.map((p, i) => (p > 0 ? i : -1)).filter((i) => i >= 0)
    ok(JSON.stringify(got) === JSON.stringify(RANGE[src][d]), `${src} 難度 ${d} 的品質範圍 = ${RANGE[src][d].join('、')}`, got)
}
for (const dg of ['goblin', 'crypt']) {
    const D = { ...L.dgCfg(dg), all: C.dg[dg].all }, eliteKeys = new Set(Object.values(D.mobs).flatMap((p) => p.map((e) => e[0])))
    ok(Object.values(D.mobs).every((p) => p.some((e) => q(e[0]) === 1) && p.some((e) => q(e[0]) === 2)), `${dg}：每種精英的池都有綠裝與藍裝（困難、地獄抽得到，不會空掉）`)
    ok([...eliteKeys].every((k) => q(k) <= 2), `${dg}：精英池只有綠、藍`)
    ok(['king', 'lord'].every((b) => [1, 2, 3].every((Q) => D[b].some((e) => q(e[0]) === Q))) && [4].every((Q) => D.lord.some((e) => q(e[0]) === Q)), `${dg}：王有綠藍紫、終局王有綠藍紫紅`)
    ok(D.king.every((e) => q(e[0]) <= 3), `${dg}：王的池沒有紅裝（地獄的紅裝只從終局王與討伐寶箱來）`)
    const owned = new Set([...eliteKeys, ...D.king.map((e) => e[0]), ...D.lord.map((e) => e[0])])
    const miss = D.all.filter((k) => q(k) >= 1 && q(k) <= C.qmax && !owned.has(k))
    ok(!miss.length, `${dg}：每件開放中的有色裝備都有掉落來源`, miss)
    const excl = D.wheel.filter((k) => L.bossOnly(dg, k))
    ok(excl.length >= 14 && excl.every((k) => q(k) >= 2), `${dg}：王專屬裝備 ${excl.length} 件（藍色以上）`, excl)
}
{ // 用戶端擲骰：精英絕不掉王專屬
    let leak = 0, bad = 0
    for (const dg of ['goblin', 'crypt']) for (let d = 0; d < 3; d++) for (const m in C.dg[dg].mobs) for (let i = 0; i < 4000; i++) for (const k of L.rollDrop(dg, d, m, Math.random, 'knight').items) { if (L.bossOnly(dg, k)) leak++; if (!RANGE.elite[d].includes(q(k))) bad++ }
    ok(!leak && !bad, '用戶端（訪客）：精英 9.6 萬次擲骰沒有掉出王專屬或範圍外的品質', { leak, bad })
    let wb = 0; for (const dg of ['goblin', 'crypt']) for (let d = 0; d < 3; d++) for (let i = 0; i < 300; i++) for (const [k] of L.makeBoard(dg, d, 'knight')) if (L.GEAR[k] && (!L.dgCfg(dg).wheel.includes(k) || !RANGE.lord[d].includes(q(k)))) wb++
    ok(!wb, '用戶端：討伐寶箱的裝備格只有王的裝備、品質在終局王範圍內', wb)
}

// ── 設定隔離
{
    const cp = await cfgOf(P), ct = await cfgOf(T), cg = await cfgOf(GM), cn = await cfgOf(null)
    // OLDPUB：v1.0.3 測試期間（正式設定還是第 8 版的舊表）。之後的測試期間（例如治癒藥水）正式設定已經是新表，只有藥水設定在 loot_beta
    OLDPUB = BETA && cp.v < 9
    if (OLDPUB) {
        ok(cp.v === 8 && !cp.pk && !cp.lock, '一般玩家：伺服器仍用正式設定 loot（版本 8，沒有 pk／lock）', cp.v)
        ok(ct.v === C.v && cg.v === C.v, `測試玩家與 GM：用測試設定 loot_beta（版本 ${C.v}）`, [ct.v, cg.v])
        ok(cn.v === 8, '後台作業（沒有登入者）用正式設定 loot', cn.v)
    } else if (BETA) {
        ok(cp.v <= C.v && cp.pk && cp.lock && cn.v === cp.v, `一般玩家與後台作業用正式設定 loot（版本 ${cp.v}；公開後和測試設定同版）`, [cp.v, cn.v])
        ok(ct.v === C.v && cg.v === C.v, `測試玩家與 GM：用測試設定 loot_beta（版本 ${C.v}）`, [ct.v, cg.v])
    } else ok([cp, ct, cg, cn].every((c) => c.v === C.v && c.pk && c.lock), `已公開：一般玩家、測試玩家、GM、後台都用 loot（版本 ${C.v}）`, [cp.v, ct.v, cg.v, cn.v])
}

// ── 伺服器擲骰：品質範圍、王專屬不從精英掉出、機率
const newRun = async (uid, dg, d) => {
    const r = await call(uid, 'run_start', { p_dungeon: dg, p_diff: d, p_cls: 'knight' }); if (!r.ok) throw new Error('run_start ' + JSON.stringify(r))
    await db.query(`update public.runs set started_at = now() - interval '30 hours' where id = $1`, [r.run]); return r.run
}
await db.query(`insert into public.run_firsts (user_id, dungeon, diff) select $1, d, x from unnest(array['goblin', 'crypt']) d, generate_series(0, 1) x on conflict do nothing`, [T])
const SAMPLE = { elite: 1500, king: 900, lord: 900 }
for (const dg of ['goblin', 'crypt']) for (let d = 0; d < 3; d++) {
    const id = await newRun(T, dg, d), mobs = Object.keys(C.dg[dg].mobs), D = C.dg[dg]
    const cnt = { elite: [0, 0, 0, 0, 0, 0], king: [0, 0, 0, 0, 0, 0], lord: [0, 0, 0, 0, 0, 0] }; let leak = 0, err = 0, wheelBad = 0
    for (const src of ['elite', 'king', 'lord']) for (let i = 0; i < SAMPLE[src]; i++) {
        const x = await call(T, 'run_drop', { p_run: id, p_src: src === 'elite' ? mobs[i % mobs.length] : src })
        if (x._err || !x.ok) { err++; continue }
        for (const k of x.items) { cnt[src][q(k)]++; if (src === 'elite' && L.bossOnly(dg, k)) leak++ }
        if (src === 'lord') { for (const [k] of x.board) if (L.GEAR[k] && (!D.wheel.includes(k) || !RANGE.lord[d].includes(q(k)))) wheelBad++; await db.query(`update public.runs set lords = 0, wheel = null, board = null where id = $1`, [id]) }
        if (src === 'king') await db.query(`update public.runs set kings = 0 where id = $1`, [id])
        if (src === 'elite') await db.query(`update public.runs set elites = 0 where id = $1`, [id]) // 統計機率用：重設精英次數上限
    }
    const inRange = ['elite', 'king', 'lord'].every((s) => cnt[s].every((v, Q) => !v || RANGE[s][d].includes(Q)))
    ok(!err && !leak && inRange && !wheelBad, `伺服器 ${dg} 難度 ${d}：品質都在範圍內、精英沒有掉出王專屬、討伐寶箱只放王的裝備`, { err, leak, wheelBad, cnt })
    // 機率：每個來源的總掉率（容許 4 個標準差）
    for (const src of ['elite', 'king', 'lord']) {
        const p = L.tblOf(src, d).reduce((a, b) => a + b, 0) / 100, N = SAMPLE[src], got = cnt[src].reduce((a, b) => a + b, 0), sd = Math.sqrt(N * p * (1 - p))
        ok(Math.abs(got - N * p) <= 4 * sd + 2, `伺服器 ${dg} 難度 ${d} ${src}：掉率 ${(got / N * 100).toFixed(2)}%（設定 ${(p * 100).toFixed(2)}%）`)
    }
}
{ // 測試期間：一般玩家仍是舊表（王會掉白裝），證明正式設定沒被動到；公開後：一般玩家也是新表（王不掉白裝）
    const id = await newRun(P, 'goblin', 0); let white = 0, any = 0
    for (let i = 0; i < 300; i++) { const x = await call(P, 'run_drop', { p_run: id, p_src: 'king' }); if (x.ok) for (const k of x.items) { any++; if (q(k) === 0) white++ } await db.query(`update public.runs set kings = 0 where id = $1`, [id]) }
    if (OLDPUB) ok(white > 40, `一般玩家打王仍照舊表掉白裝（${white}／300，舊表 30%）`)
    else ok(white === 0 && any > 0, `已公開：一般玩家打王照新表（${any}／300 件，白裝 ${white}）`)
}
{ // nofb：把測試設定的精英藍裝機率調成 100%、拿掉史萊姆池裡的藍裝 → 不掉，而不是從整個副本補抽
    const save = (await db.query(`select v from public.game_config where k = '${KEY}'`)).rows[0].v
    const v = JSON.parse(JSON.stringify(save)); v.pe = [[0, 0, 100, 0, 0, 0], [0, 0, 100, 0, 0, 0], [0, 0, 100, 0, 0, 0]]; v.dg.goblin.mobs.slime = v.dg.goblin.mobs.slime.filter((e) => q(e[0]) !== 2)
    await db.query(`update public.game_config set v = $1 where k = '${KEY}'`, [JSON.stringify(v)])
    const id = await newRun(T, 'goblin', 2); let got = 0, slimeOK = 0
    for (let i = 0; i < 60; i++) { const x = await call(T, 'run_drop', { p_run: id, p_src: 'slime' }); if (x.ok) got += x.items.length }
    await db.query(`update public.runs set elites = 0 where id = $1`, [id]) // 精英判定次數上限（隨機精英只到 10:00）：前面 60 次已經用掉大半
    for (let i = 0; i < 20; i++) { const x = await call(T, 'run_drop', { p_run: id, p_src: 'archer' }); if (x.ok && x.items.length === 1 && q(x.items[0]) === 2 && !L.bossOnly('goblin', x.items[0])) slimeOK++ }
    ok(got === 0, '池裡沒有的品質不補抽：史萊姆池沒有藍裝時 100% 藍裝也掉不出東西', got)
    ok(slimeOK === 20, '對照：池裡有藍裝的精英照常掉（而且是精英的藍色飾品）', slimeOK)
    await db.query(`update public.game_config set v = $1 where k = '${KEY}'`, [JSON.stringify(save)])
}

// ── 判定次數上限：一般王（普通・困難 1 次、地獄 2 次且第二隻在終局）；精英依出怪規則
{
    // loot.js 的出怪模型必須和 game.js 一致
    const G = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8').replace(/\r/g, '')
    const fnSrc = (name) => { const a = G.indexOf(`function ${name}(t) {`), b = G.indexOf('\n}\n', a); return new Function(`${G.slice(a, b + 2)}; return ${name}`)() }
    const evElites = (name) => { const a = G.indexOf(`const ${name} = [`), b = G.indexOf('\n]\n', a), out = []; for (const line of G.slice(a, b).split('\n')) { const m = line.match(/\{ t: (\d+),/), n = (line.match(/elite: true/g) || []).length; if (m && n) out.push([+m[1], n]) } return out }
    const dfs = (name) => { const a = G.indexOf(`const ${name} = [`), b = G.indexOf('\n]\n', a); return [...G.slice(a, b).matchAll(/\n    \{ id: '\w+',[^\n]*? n: ([\d.]+),[^\n]*? elite: ([\d.]+),/g)].map((m) => [+m[1], +m[2]]) }
    const model = (D, t) => { let r = 0; for (let i = 0; i < D.ew.length; i++) if (t >= D.ew[i][0]) r = D.ew[i][1] + (i === D.ew.length - 1 ? (t - D.ew[i][0]) * D.ewg : 0); return r }
    for (const [dg, wf, ev, df] of [['goblin', 'waveAt', 'EVENTS', 'GOBLIN_DIFFS'], ['crypt', 'cryptWave', 'CRYPT_EVENTS', 'CRYPT_DIFFS']]) {
        const D = C.dg[dg], w = fnSrc(wf); let bad = 0
        for (let t = 0; t < 1500; t += 0.5) if (Math.abs(w(t).rate - model(D, t)) > 1e-9) bad++
        const E = evElites(ev), F = dfs(df)
        ok(!bad && JSON.stringify(E) === JSON.stringify(D.ef) && F.length === 3 && F.every(([n, e], i) => n === D.en[i] && e === D.ep[i]), `${dg}：loot.js 的出怪模型（ew／ef／en／ep）和 game.js 一致`, { bad, E, F })
    }
    for (const dgk of ['goblin', 'crypt']) { // v1.12.0 新節奏：loot.js 的 dg.<副本>.p2 必須等於「原規則的時間 ÷ PACE2.k、精英機率 × PACE2.elite」
        const P = new Function('return ' + G.match(/const PACE2 = (\{[^}]+\})/)[1])(), D = C.dg[dgk], p = D.p2, eq = (a, b) => Math.abs(a - b) < 1e-9
        ok(p && eq(p.kt, D.kt / P.k) && eq(p.lt, D.lt / P.k) && eq(p.es, D.es / P.k) && eq(p.ee, D.ee / P.k) && p.ef.length === D.ef.length && p.ef.every((e, i) => eq(e[0], D.ef[i][0] / P.k) && e[1] === D.ef[i][1])
            && p.ew.length === D.ew.length && p.ew.every((e, i) => eq(e[0], D.ew[i][0] / P.k) && e[1] === D.ew[i][1]) && p.ep.every((e, i) => eq(e, D.ep[i] * P.elite)) && p.cv > 0, dgk + '：新節奏規則 p2 和 game.js 的 PACE2 一致（時間 ÷ k、精英機率 × elite）', p)
        const cap2 = async (d, el) => +(await db.query(`select public._elite_cap($1::jsonb, $2, $3) c`, [JSON.stringify({ ...D, ...p }), d, el])).rows[0].c
        for (const d of [0, 1, 2]) ok(await cap2(d, D.lt / P.k) === +(await db.query(`select public._elite_cap($1::jsonb, $2, $3) c`, [JSON.stringify(D), d, D.lt])).rows[0].c, `${dgk} 難度 ${d}：新節奏整場的精英上限和舊制相同`)
    }
    const capOf = async (dg, d, el) => +(await db.query(`select public._elite_cap($1::jsonb, $2, $3) c`, [JSON.stringify(C.dg[dg]), d, el])).rows[0].c
    ok(await capOf('goblin', 0, 140) === 1 && await capOf('goblin', 0, 200) === 1 && await capOf('goblin', 0, 700) === 4 && await capOf('goblin', 0, 5000) === 4, '普通（沒有隨機精英）：精英判定上限 = 固定精英數（2:15 前 1 隻、7:15 前 1 隻、之後 4 隻）')
    // 正常遊玩模擬：每次生怪 ep 機率變精英（不計同場上限），2,000 場裡沒有一場超過伺服器上限
    for (const dg of ['goblin', 'crypt']) for (const d of [1, 2]) {
        const D = C.dg[dg]; let over = 0, mx = 0; const cap = {}
        for (const T of [300, 665, 900]) cap[T] = await capOf(dg, d, T)
        for (let k = 0; k < 2000; k++) for (const T of [300, 665, 900]) {
            let n = D.ef.filter(([t]) => t <= T).reduce((a, e) => a + e[1], 0), acc = 0
            for (let t = 0; t < T; t += 0.1) { acc += model(D, t) * D.en[d] * 0.1; while (acc >= 1) { acc -= 1; if (t > (D.es ?? 90) && t < (D.ee ?? 1e9) && Math.random() < D.ep[d]) n++ } }
            if (n > cap[T]) over++; if (T === 665) mx = Math.max(mx, n)
        }
        ok(!over, `${dg} 難度 ${d}：正常遊玩模擬 2,000 場（5:00／11:05／15:00）都在上限內（11:05 最多 ${mx} 隻，上限 ${cap[665]}）`, over)
    }
    ok(await capOf('goblin', 2, (C.dg.goblin.lt || 600) + 65) === await capOf('goblin', 2, 3600), '隨機精英只到終局王出現（dg.ee）：之後拖多久上限都不再增加')
    // 偽造：普通第 5 隻精英、普通／困難第 2 隻王、地獄第 2 隻王太早、地獄第 3 隻王
    const fresh = async (dg, d, secs) => { const r = await call(GM, 'run_start', { p_dungeon: dg, p_diff: d, p_cls: 'knight' }); await db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [r.run, String(secs)]); return r.run }
    let id = await fresh('goblin', 0, 700), res = []
    for (let i = 0; i < 6; i++) res.push((await call(GM, 'run_drop', { p_run: id, p_src: 'warrior' })).ok)
    ok(JSON.stringify(res) === '[true,true,true,true,false,false]', '普通：第 5 隻起的精英判定被拒（limit）', res)
    id = await fresh('goblin', 0, 160); res = []; for (let i = 0; i < 2; i++) res.push((await call(GM, 'run_drop', { p_run: id, p_src: 'warrior' })).ok)
    ok(JSON.stringify(res) === '[true,false]', '普通 2:40：只出現過 1 隻固定精英，第 2 次被拒', res)
    for (const d of [0, 1]) { id = await fresh('crypt', d, 700); const a = await call(GM, 'run_drop', { p_run: id, p_src: 'king' }), b = await call(GM, 'run_drop', { p_run: id, p_src: 'king' }); ok(a.ok && b.reason === 'limit', `${['普通', '困難'][d]}：一般王只判定 1 次，第 2 次被拒`, [a.ok, b.reason]) }
    const KT = C.dg.goblin.kt || 300, LT = C.dg.goblin.lt || 600 // 一般王／終局王出現的秒數（v16 起 3:00／6:00）
    id = await fresh('goblin', 2, (KT + LT) / 2); let a = await call(GM, 'run_drop', { p_run: id, p_src: 'king' }), b = await call(GM, 'run_drop', { p_run: id, p_src: 'king' })
    ok(a.ok && b.reason === 'early', '地獄：第 2 隻王要到終局（終局王出現）才能判定', [a.ok, b.reason])
    await db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [id, String(LT + 50)])
    b = await call(GM, 'run_drop', { p_run: id, p_src: 'king' }); const c = await call(GM, 'run_drop', { p_run: id, p_src: 'king' })
    ok(b.ok && c.reason === 'limit', '地獄終局：第 2 隻王可以判定，第 3 次被拒', [b.ok, c.reason])
}

// ── 伺服器端解鎖
{
    const st = async (u, dg, d) => (await call(u, 'run_start', { p_dungeon: dg, p_diff: d, p_cls: 'knight' }))
    if (OLDPUB) ok((await st(P, 'goblin', 2)).ok, '一般玩家（正式設定沒有 lock）：行為和現在一樣，不受影響')
    else ok((await st(P, 'goblin', 2)).reason === 'locked', '已公開：一般玩家也要先通關困難才能出征地獄')
    ok((await st(T2, 'goblin', 0)).ok, '沒有任何通關紀錄：可以出征哥布林之夜・普通')
    ok((await st(T2, 'goblin', 1)).reason === 'locked' && (await st(T2, 'goblin', 2)).reason === 'locked', '沒通關普通：不能直接出征困難或地獄（伺服器回 locked）')
    ok((await st(T2, 'crypt', 0)).reason === 'locked', '沒通關哥布林之夜：不能出征亡骨墓穴')
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0)`, [T2])
    ok((await st(T2, 'goblin', 1)).ok && (await st(T2, 'crypt', 0)).ok, '通關哥布林之夜・普通後：困難與墓穴解鎖')
    ok((await st(T2, 'goblin', 2)).reason === 'locked' && (await st(T2, 'crypt', 1)).reason === 'locked', '地獄、墓穴困難仍然鎖著（要各自通關前一個難度）')
    ok((await st(GM, 'crypt', 2)).ok, 'GM 不受解鎖限制')
    const b = await call(T2, 'account_bootstrap', {})
    ok(JSON.stringify(b.firsts) === '["goblin@0"]', 'account_bootstrap 回傳伺服器的通關紀錄（firsts）', b.firsts)
}

// ── 結算：通關的紀錄會解鎖下一個難度；倒下／撤退保留已掉落的戰利品
{
    const T3 = await user('tester3@example.com'); await call(T3, 'account_bootstrap', {}); await call(T3, 'save_put', { p_data: mkSave(), p_rev: 0 }); await db.query(`update public.profiles set role = 'tester' where id = $1`, [T3])
    // 撤退：打倒王之後就離開
    const id = await newRun(T3, 'goblin', 0); let items = []
    for (let i = 0; i < 80 && items.length === 0; i++) { const x = await call(T3, 'run_drop', { p_run: id, p_src: 'king' }); if (x.ok) items = items.concat(x.items); await db.query(`update public.runs set kings = 0 where id = $1`, [id]) }
    const rev = (await db.query(`select rev from public.saves where user_id = $1`, [T3])).rows[0].rev
    const s = await call(T3, 'run_settle', { p_run: id, p_rev: rev, p_t: 340, p_gold: 0, p_kills: 10, p_won: false, p_hp50: false, p_king: true, p_first: false })
    const bag = (await db.query(`select data from public.saves where user_id = $1`, [T3])).rows[0].data.bag.filter(Boolean).map((o) => o.k)
    ok(s.ok && items.length && items.every((k) => bag.includes(k)), '撤退（沒有通關）：已經掉落的裝備照樣進背包', { items, bag })
    ok((await call(T3, 'run_start', { p_dungeon: 'goblin', p_diff: 1, p_cls: 'knight' })).reason === 'locked', '沒有通關：困難仍然鎖著')
    // 通關
    const id2 = await newRun(T3, 'goblin', 0); await call(T3, 'run_drop', { p_run: id2, p_src: 'lord' })
    const rev2 = (await db.query(`select rev from public.saves where user_id = $1`, [T3])).rows[0].rev
    const s2 = await call(T3, 'run_settle', { p_run: id2, p_rev: rev2, p_t: 640, p_gold: 0, p_kills: 10, p_won: true, p_hp50: true, p_king: true, p_first: true })
    ok(s2.ok && s2.sum.won && (await call(T3, 'run_start', { p_dungeon: 'goblin', p_diff: 1, p_cls: 'knight' })).ok, '通關普通之後：伺服器記錄並解鎖困難')
}

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
