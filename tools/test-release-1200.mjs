// v1.20.0 正式發布預演（PGlite，schema.sql）：release-1200.sql／release-1200-rollback.sql
//   node tools/test-release-1200.mjs
// 驗證：只改 raid 的 rec.on.prod 與 cv.prod、其他設定逐字不變；正式站舊版（214 以下）團本入口回 cv、新版（215）正常；
//       正式站一般玩家可以發招募訊息、Beta 照舊；可重複執行；結算（raid_end）不檢查版本；還原回到發布前。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args = {}, cl) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const cfg = async () => (await one(`select v from public.game_config where k = 'raid'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const mk = async (name, guest) => {
    const u = guest ? await anon() : await user(name + '@example.com')
    await call(u, 'account_bootstrap', {}, 'prod.215.0'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }, 'prod.215.0')
    await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(mkSave({ name, cls: 'kensei' }))])
    await db.query(`update public.profiles set name = $2, role = 'player' where id = $1`, [u, name])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2) on conflict do nothing`, [u])
    return u
}
// 正式服現況：團本已公開（v1.14.0），招募只開 Beta、最低版本只有 Beta 213
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'raid'`)
const before = await cfg()
ok(before.rec.on.prod === 'off' && before.cv.beta === 213 && before.cv.prod === undefined, '發布前：正式站招募關閉、沒有最低版本')
const G = await mk('訪客玩家', true), P = await mk('一般玩家')
let r = await call(P, 'raid_state', {}, 'prod.212.0'); ok(r.ok && r.on, '發布前：正式站 212 可以進團本大廳', r.reason)

const rel = fs.readFileSync('supabase/release-1200.sql', 'utf8'), rb = fs.readFileSync('supabase/release-1200-rollback.sql', 'utf8')
await db.exec(rel)
const after = await cfg()
ok(after.rec.on.prod === 'all' && after.cv.prod === 215, '發布後：rec.on.prod = all、cv.prod = 215', { rec: after.rec, cv: after.cv })
const strip = (v) => { const c = structuredClone(v); delete c.rec.on.prod; delete c.cv.prod; return JSON.stringify(c) }
ok(strip(before) === strip(after), '其他團本設定逐字不變（王、掉落、次數、價格、Beta 設定）')
await db.exec(rel); ok(JSON.stringify(await cfg()) === JSON.stringify(after), '可重複執行，結果相同')

for (const [u, who] of [[P, 'Google'], [G, '訪客']]) {
    for (const v of [212, 214]) { r = await call(u, 'raid_state', {}, `prod.${v}.0`); ok(r.ok === false && r.reason === 'cv', `正式站 ${who} 舊版 ${v}：團本大廳回 cv`, r) }
    r = await call(u, 'raid_create', { p_boss: 'gobking', p_pub: true }, 'prod.212.0'); ok(r.ok === false && r.reason === 'cv', `正式站 ${who} 舊版不能建立隊伍`, r)
    r = await call(u, 'raid_state', {}, 'prod.215.0'); ok(r.ok && r.on, `正式站 ${who} 新版 215：正常`, r.reason)
}
r = await call(P, 'raid_create', { p_boss: 'gobking', p_pub: true }, 'prod.215.0'); ok(r.ok, '正式站新版可以建立公開隊伍', r)
r = await call(P, 'raid_rec_post', {}, 'prod.215.0'); ok(r.ok, '正式站一般玩家可以發招募訊息', r)
const bc = await one(`select env, kind from public.world_bc where kind = 'raid' order by id desc limit 1`)
ok(bc && bc.env === 'prod', '招募訊息記在正式站', bc)
r = await call(P, 'raid_rec_post', {}, 'prod.215.0'); ok(r.ok === false && r.reason === 'wait', '正式站防洗頻照舊', r)
r = await call(G, 'raid_state', {}, 'beta.213.0'); ok(r.ok === false && r.reason === 'off', 'Beta 照舊：一般玩家不能進 Beta 團本', r.reason)

const sch = fs.readFileSync('supabase/schema.sql', 'utf8'), i = sch.indexOf('create or replace function public.raid_end('), body = sch.slice(i, sch.indexOf('end $$;', i))
ok(i > 0 && !/_raid_gate|_client\(\)/.test(body), '結算（raid_end）不檢查用戶端版本：發布時正在打的團本照常結算')

await db.exec(rb); const back = await cfg()
ok(back.rec.on.prod === 'off' && back.cv.prod === undefined && JSON.stringify(back) === JSON.stringify(before), '還原：回到發布前（逐字相同）', { rec: back.rec, cv: back.cv })
await db.exec(rb); ok(JSON.stringify(await cfg()) === JSON.stringify(before), '還原可重複執行')
r = await call(P, 'raid_state', {}, 'prod.212.0'); ok(r.ok, '還原後正式站 212 又可以進團本大廳', r.reason)

console.log(fails ? `\n${fails}/${n} 失敗` : `\n${n}/${n} 通過`); process.exit(fails ? 1 : 0)
