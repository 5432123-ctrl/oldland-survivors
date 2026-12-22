// 自動狩獵回歸測試：終局王的獨立戰場沒有小怪，玩家和王拉開到 500 以外時，AI 要走回去打，不能照原方向一直走（打不完）。
//   node tools/test-hunt-far.mjs [--port 位移] [--hunt 舊 hunt.js] [--cls 職業] [--sim 每種策略幾場]
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
let bad = 0, kill = () => {}; const ok = (v, t) => { console.log((v ? '  ✓ ' : '  ✗ ') + t); if (!v) bad++ }
try {
    const files = opt('hunt', '') ? { 'hunt.js': opt('hunt', '') } : {}
    const { c, until, kill: k0 } = await boot({ port: +opt('port', 0), files, cls: opt('cls', 'knight') }); kill = k0
    await evaluate(c, `(() => { const g = window.__game; for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) { const k = j ? d.id + '@' + j : d.id; (g.save.dg[k] = g.save.dg[k] || { m: [0, 0, 0], best: 0, clear: 0 }).clear = 1; if (g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) } g.start(g.DUNGEONS.findIndex((d) => d.id === 'castle'), 2); return 1 })()`)
    await until(`window.__game.Gx && window.__game.Gx.dg.id === 'castle' && ['play', 'levelup'].includes(window.__game.gstate)`); await sleep(1000)
    for (const st of ['atk', 'bal', 'eva']) for (const dir of [0, 4, 8, 12]) {
        const r = await evaluate(c, `(() => { const g = window.__game, G = g.Gx, H = g.HUNT, p = G.p
            G.enemies.length = G.pending.length = G.telegraphs.length = G.gems.length = G.items.length = 0; G.bodies = []; G.k3s = G.k3t = G.k3b = null; G.evIdx = 1e9; G.t = 400; G.arena = true; g.setState('play'); g.spawnBoss(2); const b = G.boss
            b.x = b.hx = p.x - 620; b.y = b.hy = p.y; const d0 = 620; G.run.hunt = 1; H._drive('${st}'); Object.assign(H.HN, { on: true, ai: true, run: null }); H.AI.li = ${dir}
            let best = 1e9, i = 0, far = 0
            for (; i < 60 * 12; i++) { p.hp = p.maxHp = 1e6; G.lvlQueue = 0; g.setState('play'); for (let k = G.enemies.length - 1; k >= 0; k--) if (G.enemies[k] !== b) G.enemies.splice(k, 1); g.update(1 / 60); const d = Math.hypot(b.x - p.x, b.y - p.y); best = Math.min(best, d); far = Math.max(far, d); if (d < 250) break }
            Object.assign(H.HN, { on: false, ai: false }); g.setState('hold'); return { best: Math.round(best), far: Math.round(far), s: +(i / 60).toFixed(1), end: Math.round(Math.hypot(b.x - p.x, b.y - p.y)) } })()`)
        ok(r.best <= 250, `${st}、原本往${{ 0: '右', 4: '下', 8: '左', 12: '上' }[dir]}走：620 → ${r.end}（${r.s} 秒；最遠 ${r.far}）`)
    }
    // 完整的地獄雙王戰（處刑人＋墮落之王，玩家不會死、王不扣血）：每場 60 秒，量「離最近的王 500 以上」的時間。只看走位，不看輸贏
    const N = +opt('sim', 6); let far = 0, tot = 0, long = 0, mx = 0
    for (const st of ['atk', 'bal', 'eva']) for (let k = 0; k < N; k++) {
        const r = await evaluate(c, `(() => { const g = window.__game, G = g.Gx, H = g.HUNT, p = G.p, real = Math.random; let a = ${1000 + k * 77}; Math.random = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
            try { G.enemies.length = G.pending.length = G.telegraphs.length = G.gems.length = G.items.length = G.eshots.length = 0; G.bodies = []; G.k3s = G.k3t = G.k3b = G.duel = null; G.evIdx = 1e9; G.t = 400; G.arena = true; G.gear = { spd: 11, magnet: 20 }; g.calcStats(); g.setState('play'); g.spawnBoss(1); g.spawnBoss(2); G.run.hunt = 1; H._drive('${st}'); Object.assign(H.HN, { on: true, ai: true, run: null })
                let far = 0, run = 0, long = 0, mx = 0; const hp = new Map()
                for (let i = 0; i < 1800; i++) { p.hp = p.maxHp = 1e6; G.lvlQueue = 0; g.setState('play'); g.update(1 / 30); let d = 1e9; for (const e of G.enemies) if (e.d.boss) { if (!hp.has(e)) hp.set(e, e.maxHp); e.hp = Math.max(e.hp, e.maxHp * 0.7); d = Math.min(d, Math.hypot(e.x - p.x, e.y - p.y)) } mx = Math.max(mx, d); if (d > 500) { far++; run++; long = Math.max(long, run) } else run = 0 }
                return { far: far / 30, long: long / 30, mx } } finally { Math.random = real; Object.assign(H.HN, { on: false, ai: false }); g.setState('hold') } })()`)
        far += r.far; tot += 60; long = Math.max(long, r.long); mx = Math.max(mx, r.mx)
    }
    ok(long < 8, `地獄雙王戰 ${3 * N} 場 × 60 秒（${opt('cls', 'knight')}）：離王 500 以上共 ${far.toFixed(1)}／${tot} 秒，最長連續 ${long.toFixed(1)} 秒，最遠 ${Math.round(mx)}`)
    console.log(bad ? `失敗 ${bad} 項` : '全部通過')
} catch (e) { console.error(e); bad++ } finally { kill() }
process.exit(bad ? 1 : 0)
