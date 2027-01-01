// patch-vwpool2.sql（村莊小瑪莉獎池改版 T-VWPOOL2）的預演：PGlite＋schema.sql＋loot.sql，只在記憶體。
//   node tools/test-vwpool2.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db } = await boot()
let fail = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 300)); if (!c) fail++ }
const run = (f) => db.exec(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8'))
const q1 = async (s) => (await db.query(s)).rows[0]
await run('loot.sql')
const sig = (v) => v.pool.map((e) => e.k + (e.q || '') + '×' + e.n + '@' + e.p).join(' ')
const fresh = (await q1(`select v from public.game_config where k = 'vwheel'`)).v
await run('patch-vwpool2-rollback.sql'); await run('patch-vwpool2-rollback.sql')
let v = (await q1(`select v from public.game_config where k = 'vwheel'`)).v
ok(sig(v).includes('stone×3@0.06') && sig(v).includes('stone×1@0.15') && !sig(v).includes('bstone'), '還原＝舊獎池（強化石 ×3、×1）')
const before = v
await run('patch-vwpool2.sql'); await run('patch-vwpool2.sql')
v = (await q1(`select v from public.game_config where k = 'vwheel'`)).v
ok(sig(v) === sig(fresh), '更新檔套完＝schema.sql 的新獎池', sig(v))
ok(sig(v).includes('gear1×1@0.18') && sig(v).includes('bstone×1@0.03') && sig(v).includes('stone×10@0.01') && !v.pool.some((e) => e.k === 'stone' && e.n !== 10), '祝福強化石 3%、綠色裝備 18%、強化石 ×10 保留')
ok(JSON.stringify({ ...v, pool: 0 }) === JSON.stringify({ ...before, pool: 0 }), '開關、價格與其他設定都不動')
const r = await q1(`select public._vw_theory(v -> 'pool') t, public._vw_bad(v) b, public._vw_gear(v, 1, (select v from public.game_config where k = 'loot')) g from public.game_config g where g.k = 'vwheel'`)
ok(+r.t.sum === 1 && +r.t.dia === 4 && r.b === null, '機率合計 100%、鑽石期望值 4、設定檢查通過', r.t)
ok(Array.isArray(r.g) && r.g.length > 0, '綠色裝備的抽選名單不是空的', { 件數: r.g && r.g.length })
const a = fresh.pool.filter((e) => e.k === 'gold' || e.k === 'dia'), b2 = before.pool.filter((e) => e.k === 'gold' || e.k === 'dia')
ok(JSON.stringify(a) === JSON.stringify(b2), '鑽石與金幣的獎項、機率完全沒變')
console.log(fail ? `✗ ${fail} 項失敗` : '全部通過'); process.exit(fail ? 1 : 0)
