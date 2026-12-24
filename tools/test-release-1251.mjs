// v1.25.1 發布檔與觀察查詢（PGlite）：node tools/test-release-1251.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, user } = await boot(); let bad = 0
const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, c || x === undefined ? '' : JSON.stringify(x)) }
const rd = (f) => fs.readFileSync(f, 'utf8').replace(/\r/g, ''), one = async (q, a) => (await db.query(q, a)).rows[0]
const cfg = async () => (await one(`select v from public.game_config where k = 'raid'`)).v
const sql = rd('supabase/release-1251.sql'), v0 = await cfg()
await db.exec(sql); await db.exec(sql); const v1 = await cfg()
ok(v1.cv.prod === 351 && v1.cv.beta === 351, '兩站最低版本 351', v1.cv)
{ const a = { ...v0 }, b = { ...v1 }; delete a.cv; delete b.cv; ok(JSON.stringify(a) === JSON.stringify(b), '其他設定不動') }
await db.exec(`update public.game_config set v = jsonb_set(v, '{cv}', '{"prod":400,"beta":400}') where k = 'raid'`); await db.exec(sql); ok((await cfg()).cv.prod === 400, '只升不降')
await db.exec(`update public.game_config set v = jsonb_set(v, '{boss,lichlord,tmin}', '120') where k = 'raid'`)
let e = ''; try { await db.exec(sql) } catch (x) { e = String(x.message); await db.exec('rollback') } ok(/75/.test(e), '門檻不是 75 時停下來', e)
const u = await user('w@example.com'); await db.query(`insert into public.profiles (id) values ($1) on conflict do nothing`, [u])
for (const [boss, res, ph, ft, at] of [['lichlord', 'win', 3, 130, '2026-12-25'], ['lichlord', 'win', 2, 49, '2026-12-24 11:00+00'], ['lichlord', 'fail', 3, 150, '2026-12-25']]) {
    const r = (await one(`insert into public.raid_rooms (env, boss, code, leader, state, key, result, n, started_at, ended_at) values ('prod',$1,'X',$2,'done','k',$3,4,$4,$4) returning id`, [boss, u, res, at])).id
    await db.query(`insert into public.raid_members (room, user_id, env, name, slot, live, vote, st) values ($1,$2,'prod','a',0,false,$3,$4)`, [r, u, res, JSON.stringify({ ph, ft, dn: 2, hp: 10, mx: 100, why: 'wipe', mc: [2, 2, 1], mf: [0, 0, 1] })])
}
const w = rd('supabase/raid2b-watch-readonly.sql').replace('@SINCE@', '2026-12-24 14:00+00').replace(/^set transaction read only;$/m, '')
const o = JSON.parse((await db.query(w)).rows[0].report), g = (p) => o.sum.find((x) => x.per === p)
ok(g('after').win === 1 && g('after').fail_p3 === 1 && g('after').win_skip === 0 && g('before').win_skip === 1 && o.fails.length === 1, '觀察查詢：前後分開、跳階段與第三階段失敗', o)
console.log(bad ? `✗ ${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0)
