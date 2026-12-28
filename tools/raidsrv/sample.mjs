// 測試用的示範角色存檔（本機測試、負載測試、開發啟動器用；不是任何玩家的資料）
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
const w = {}; new Function('window', fs.readFileSync(fileURLToPath(new URL('../../src/loot.js', import.meta.url)), 'utf8'))(w)
const L = w.OL_LOOT, G = L.GEAR, SLOTS = ['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2']
const BASE = { paladin: 'knight', darkknight: 'knight' }
export function sampleSave(cls, q = 3, e = 7, job = 30) {
    const eq = {}, base = BASE[cls] || cls; let u = 1
    for (const s of SLOTS) {
        const slot = s.startsWith('ring') ? 'ring' : s, k = Object.keys(G).filter((k) => G[k].slot === slot && !G[k].adv && (!G[k].cls || L.wearOK(k, base)) && G[k].q <= q).sort((a, b) => G[b].q - G[a].q)[0]
        if (k) eq[s] = { k, u: u++, e }
    }
    return { cls, name: cls, eq, job: Object.fromEntries([...new Set([base, cls])].map((k) => [k, { lv: job, xp: 0, n: {}, load: null, rs: 0, xv: 9 }])), meta: {}, gold: 0 }
}
