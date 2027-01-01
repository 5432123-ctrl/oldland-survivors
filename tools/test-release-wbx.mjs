// release-wbx.sql（v2.2.0 血月古龍全面重整正式發布）的預演：PGlite＋schema.sql，只在記憶體。
//   node tools/test-release-wbx.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db } = await boot()
let fail = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 260)); if (!c) fail++ }
const run = (f) => db.exec(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8'))
const q1 = async (s) => (await db.query(s)).rows[0]
const cfg = async () => (await q1(`select v from public.game_config where k = 'wb'`)).v
for (const [name, on, cv] of [['公開服（每週場關著、舊最低版本）', '{"prod":"off","beta":"off"}', '{"prod":365,"beta":365}'], ['共用庫（Beta 驗收設定）', '{"prod":"all","beta":"tester"}', '{"prod":365,"beta":403}']]) {
    await db.query(`update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(v, '{on}', '${on}'), '{cv}', '${cv}'), '{ex,on}', '{"prod":"off","beta":"off"}') where k = 'wb'`)
    if (name.startsWith('共用')) await run('release-wbx-beta.sql')
    const before = await cfg()
    await run('release-wbx.sql'); await run('release-wbx.sql')
    let v = await cfg()
    ok(v.ex.on.prod === 'all' && v.ex.on.beta === 'all' && !('bp' in v.ex), name + '：專屬掉落開放、沒有驗收機率', v.ex.on)
    ok(JSON.stringify(v.ex.p) === JSON.stringify(before.ex.p) && v.ex.p.w === 0.005 && v.ex.p.a === 0.01 && v.ex.p.p === 0.01, '正式機率 0.5%／1%／1% 不變', v.ex.p)
    ok(v.cv.prod === 404 && v.cv.beta === 404, '最低版本 404（兩站）', v.cv)
    ok(v.on.prod === 'all' && v.on.beta === before.on.beta, '每週場 on.prod = all、on.beta 不動', v.on)
    ok(['rw', 'chest', 'sim', 'dow', 'hh', 'mm', 'need', 'cap', 'pre'].every((k) => JSON.stringify(v[k]) === JSON.stringify(before[k])), '獎勵、狩獵寶箱、生命、排程都不動')
    const r = await q1(`select public._wbx_mode('prod') m, public._wbx_p('prod') p, public._wbx_p('beta') pb, public._wb_next(now(), 'prod') n, extract(dow from public._wb_next(now(), 'prod') at time zone 'Asia/Taipei')::int d, extract(hour from public._wb_next(now(), 'prod') at time zone 'Asia/Taipei')::int h`)
    ok(r.m === 'all' && r.p.w === 0.005 && r.pb.w === 0.005, '兩站實際使用的機率都是正式機率', { p: r.p, pb: r.pb })
    ok(r.d === 0 && r.h === 20, '下一場是週日 20:00（台灣時間）', r.n)
    await run('release-wbx-rollback.sql'); await run('release-wbx-rollback.sql')
    v = await cfg()
    ok(v.ex.on.prod === 'off' && v.ex.on.beta === 'off' && v.cv.prod === 404 && v.on.prod === 'all', '還原：專屬掉落關閉，其他不動', v.ex.on)
    ok((await q1(`select public._wb_ex_roll('prod') r`)).r === null, '還原後不再抽專屬掉落')
    await run('release-wbx.sql'); v = await cfg()
    ok(v.ex.on.prod === 'all', '還原後再套用＝開放')
}
console.log(fail ? `✗ ${fail} 項失敗` : '全部通過'); process.exit(fail ? 1 : 0)
