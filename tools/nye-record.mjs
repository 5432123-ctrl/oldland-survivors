// 跨年活動（T-NYE）的演出錄影：本機 PGlite＋無頭 Chrome，從 60 秒倒數前錄到煙火結束、燈亮回來。只連本機。
//   node tools/nye-record.mjs <輸出.mp4> [寬 高] [touch] [開始（距離午夜秒數，預設 -64）] [結束（預設 134）]
import { evaluate, record } from './cdp.mjs'
import { boot } from './page-boot.mjs'
const [out = 'nye.mp4', w = '1280', h = '720', touch = '', from = '-64', to = '134'] = process.argv.slice(2), PO = +(process.env.NYE_PORT || 0)
const P = await boot({ ports: { db: 54671 + PO, web: 5671 + PO, cdp: 9671 + PO }, w: +w, h: +h, touch: touch === 'touch', limit: 900000, wait: 60000 })
try {
    await evaluate(P.c, `(() => { const g = window.__game; g.T.p.x = 950; g.T.p.y = 742; g.NYE.N.asked = 3; return 1 })()`)
    const r = await record(P.c, out, +to - +from, { audio: 'sfx', js: `(() => { const N = window.__game.NYE.N; N.test = Date.now() + N.skew + ${-from * 1000}; return 1 })()` })
    console.log(JSON.stringify({ out: r.out, frames: r.frames, seconds: r.seconds, fps: r.fps, audio: r.audio && { track: r.audio.track, synth: r.audio.synth } }))
} finally { P.kill() }
process.exit(0)
