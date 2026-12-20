// release-wb21.sql（v1.20.1 世界 BOSS v2.1 正式發布）的預演：PGlite＋schema.sql，只在記憶體。
//   node tools/test-release-wb21.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db } = await boot()
let fail = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 260)); if (!c) fail++ }
const run = (f) => db.exec(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8'))
const q1 = async (s) => (await db.query(s)).rows[0]
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'wb'`)
const before = (await q1(`select v from public.game_config where k = 'wb'`)).v
await run('release-wb21.sql'); await run('release-wb21.sql')
let v = (await q1(`select v from public.game_config where k = 'wb'`)).v
ok(v.sim.limit === 3275 && v.sim.late === 3200 && v.sim.perHp === before.sim.perHp && v.sim.hpN === 20 && v.sim.gather === before.sim.gather, '每週場：活動時段 3275／3200，生命基準不變', v.sim)
ok(v.sim.v2 && v.sim.v2.perHp === 1200000, 'v2 古龍生命基準 120 萬', v.sim.v2)
ok(v.cv.prod === 295 && v.cv.beta === 295, '最低版本 295（兩站）', v.cv)
ok(JSON.stringify(v.on) === JSON.stringify(before.on) && JSON.stringify(v.rw) === JSON.stringify(before.rw), '開關與獎勵不動')
const sp = (await q1(`select public._wb_sim('prod') s`)).s, sb = (await q1(`select public._wb_sim('beta') s`)).s
ok(sp.limit === 3275 && sb.limit === 3275 && sp.late === 3200, '兩站的每週場設定都是一小時', { sp: sp.limit, sb: sb.limit })
await run('release-wb21-rollback.sql'); await run('release-wb21-rollback.sql')
v = (await q1(`select v from public.game_config where k = 'wb'`)).v
ok(v.sim.limit === 900 && v.sim.late === 600 && !('cv' in v) && !('v2' in v.sim), '還原：回到第一版時段、拿掉最低版本', v.sim)
await run('release-wb21.sql')
v = (await q1(`select v from public.game_config where k = 'wb'`)).v
ok(v.sim.limit === 3275 && v.cv.prod === 295, '還原後再套用＝新版')
console.log(fail ? `✗ ${fail} 項失敗` : '全部通過'); process.exit(fail ? 1 : 0)
