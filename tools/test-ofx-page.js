// 多人戰鬥特效管理（其他玩家技能特效）的功能測試（開發工具，遊戲不會載入）：
//   node tools/perf-bench.mjs up
//   node tools/perf-bench.mjs eval "$(cat tools/test-ofx-page.js)" --fresh
// 錄下三位二轉隊友（聖騎士、聖靈使、咒術師）實戰的外送特效，用團本收封包的同一個入口（ofxTake）送進來，檢查：
//   ① 三種模式收下的數量與分類；② 必要的（聖域、治癒範圍）三種模式都在；③ 戰鬥中切換立刻清掉不收的；
//   ④ 簡化的全場預算與圖頁名額（16 位隊友時）；⑤ 自己的特效完全不受影響；⑥ 敵對（PVP 預留）在關閉時仍保留投射物與範圍。
(async () => {
    const g = window.__game, out = { pass: 0, fail: 0, log: [] }
    const ok = (c, m, x) => { if (c) out.pass++; else out.fail++; out.log.push((c ? '✓ ' : '✗ ') + m + (x === undefined ? '' : ' ' + JSON.stringify(x))) }
    const rec = async (cls) => {
        await pb.setup(cls); const G = g.Gx, AP = Array.prototype.push, buf = []
        const mk = (kind) => function () { for (const f of arguments) if (f && typeof f === 'object' && !f.mir && !f.nc && f.type !== 'puff') buf.push([kind, g.ofxPack(f)]); return AP.apply(this, arguments) }
        G.fx.push = mk(0); G.shots.push = mk(1); pb.step(240); delete G.fx.push; delete G.shots.push; pb.teardown(); return buf
    }
    const pal = await rec('paladin'), cle = await rec('cleric'), war = await rec('warlock')
    const feed = (n) => { for (let i = 0; i < n; i++) { g.ofxTake(1, pal.slice(i * 6, i * 6 + 6)); g.ofxTake(2, cle.slice(i * 6, i * 6 + 6)); g.ofxTake(3, war.slice(i * 10, i * 10 + 10)); pb.step(8) } }
    const mir = () => g.Gx.fx.filter((f) => f.mir)
    const R = {}
    for (const m of ['full', 'lite', 'off']) {
        await pb.setup('k1_300'); g.setPut('ofx', m === 'full' ? 'on' : m); g.Gx.fx.length = 0
        feed(32)
        const kinds = {}; for (const f of mir()) kinds[f.oc] = (kinds[f.oc] || 0) + 1
        R[m] = { n: mir().length, kinds, need: mir().filter((f) => f.oc === 'need').length }
        pb.teardown()
    }
    ok(R.full.n > R.lite.n && R.lite.n > R.off.n, '數量：完整 > 簡化 > 關閉', [R.full.n, R.lite.n, R.off.n])
    ok(R.off.need > 0 && R.off.n === R.off.need, '關閉只剩必要的（治療、保護範圍）', R.off)
    ok(R.lite.need === R.off.need && R.full.need >= R.off.need, '必要的三種模式都在（不被上限擠掉）', [R.full.need, R.lite.need, R.off.need])
    ok(!R.lite.kinds.spark, '簡化不收命中火花', R.lite.kinds)
    // ③ 戰鬥中切換
    await pb.setup('k1_300'); ok(mir().length === 0, '新的一場開始時沒有上一場別人的特效'); g.setPut('ofx', 'on'); g.Gx.fx.length = 0; pb.step(30)
    for (let i = 0; i < 8; i++) { g.ofxTake(3, war.slice(i * 10, i * 10 + 10)); g.ofxTake(1, pal.slice(i * 6, i * 6 + 6)); g.ofxTake(2, cle.slice(i * 6, i * 6 + 6)) }
    const own0 = g.Gx.fx.filter((f) => !f.mir).length, b = mir().length
    g.setPut('ofx', 'off'); const a = mir().length, own1 = g.Gx.fx.filter((f) => !f.mir).length
    ok(b > 20 && a === mir().filter((f) => f.oc === 'need').length, '完整 → 關閉：場上別人的非必要特效立刻拿掉', [b, a])
    ok(own0 > 0 && own0 === own1, '⑤ 切換不動自己的特效', [own0, own1])
    g.setPut('ofx', 'lite'); feed(16)
    ok(mir().filter((f) => f.tr).length === 0, '簡化不畫拖尾')
    pb.teardown()
    // ④ 簡化的全場預算與圖頁名額：16 位隊友（九種二轉輪流）
    const cls9 = ['paladin', 'cleric', 'warlock', 'archmage', 'sharpshooter', 'asura', 'darkknight', 'bloodarcher', 'kensei'], recs = { paladin: pal, cleric: cle, warlock: war }
    for (const c of cls9) if (!recs[c]) recs[c] = await rec(c)
    await pb.setup('k1_300'); g.setPut('ofx', 'lite'); g.Gx.fx.length = 0
    for (let i = 0; i < 40; i++) { for (let s = 1; s <= 16; s++) { const r = recs[cls9[s % 9]]; g.ofxTake(s, r.slice((i * 8) % r.length, (i * 8) % r.length + 8)) } pb.step(8) }
    const nonNeed = mir().filter((f) => f.oc !== 'need').length, pgs = new Set(mir().filter((f) => f.type === 'spr' && f.oc !== 'need').map((f) => g.ATL && g.ATL['fx_' + f.key] ? g.ATL['fx_' + f.key].g : f.key.split('_')[0]))
    ok(nonNeed <= g.OFX.BUD.fx, '簡化：別人的非必要特效不超過全場預算', [nonNeed, g.OFX.BUD.fx])
    ok(g.OFX.pgs.size <= g.OFX.PGMAX, '簡化：別人職業的特效圖頁名額', [...g.OFX.pgs])
    pb.teardown()
    // ⑥ 敵對：關閉時仍保留投射物與範圍（PVP 預留）
    await pb.setup('k1_300'); g.setPut('ofx', 'off'); g.Gx.fx.length = 0; g.Gx.shots.length = 0
    g.ofxTake(9, [[1, { type: 'arrow', x: 10, y: 10, vx: 300, vy: 0, life: 1, r: 8 }], [0, { type: 'spr', key: 'p_hit', x: 0, y: 0, life: 0.3, s: 1 }]], { foe: true })
    ok(g.Gx.shots.filter((s) => s.mir).length === 1, '敵對玩家：關閉模式仍保留投射物')
    g.setPut('ofx', 'on'); pb.teardown()
    return out
})()
