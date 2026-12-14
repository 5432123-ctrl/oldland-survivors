// v1.21.0 正式發布預演（PGlite，schema.sql）：release-1210.sql／release-1210-rollback.sql
//   node tools/test-release-1210.mjs
// 驗證：只改 friend 的 on.prod、其他設定逐字不變；正式站 Google 帳號與訪客都能邀請、接受；停權、沒名字仍被擋；
//       Beta 照舊只給測試員；正式站與 Beta 的戰友互不相通；可重複執行；還原回到發布前，資料保留；快照 SQL 可以執行。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const PROD = 'prod.217.0', BETA = 'beta.217.0'
const call = async (uid, fn, args = {}, cl = PROD) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const cfg = async () => (await one(`select v from public.game_config where k = 'friend'`)).v
const others = async () => (await one(`select md5(string_agg(k || '=' || v::text, ',' order by k)) h from public.game_config where k <> 'friend'`)).h
const mk = async (name, guest, role = 'player') => {
    const u = guest ? await anon() : await user(name + '@example.com')
    await call(u, 'account_bootstrap', {})
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role])
    await db.query(`insert into public.saves (user_id, data) values ($1, '{"name": "x", "cls": "mage"}'::jsonb) on conflict (user_id) do nothing`, [u])
    return u
}
const before = await cfg(), oth0 = await others()
ok(before.on.prod === 'off' && before.on.beta === 'tester', '發布前：正式站關閉、Beta 只給測試員', before.on)
const P = await mk('谷哥玩家'), G = await mk('訪客玩家', true), T = await mk('測試員', false, 'tester'), N = await mk('', true)
const X = await mk('停權者'); await db.query(`update public.profiles set banned = true where id = $1`, [X])
let r = await call(P, 'friend_list'); ok(r.reason === 'off', '發布前：正式站一般玩家回 off', r)

const rel = fs.readFileSync('supabase/release-1210.sql', 'utf8'), rb = fs.readFileSync('supabase/release-1210-rollback.sql', 'utf8')
await db.exec(rel)
const after = await cfg()
ok(after.on.prod === 'all', '發布後：on.prod = all', after.on)
const strip = (v) => { const c = structuredClone(v); delete c.on.prod; return JSON.stringify(c) }
ok(strip(before) === strip(after) && oth0 === await others(), '其他戰友設定（上限、冷卻、失效、Beta）與其他遊戲設定逐字不變')
await db.exec(rel); ok(JSON.stringify(await cfg()) === JSON.stringify(after), '可重複執行，結果相同')

r = await call(G, 'friend_list'); ok(r.ok && r.fr.length === 0, '正式站訪客可以用', r)
r = await call(P, 'friend_req', { p_name: '訪客玩家' }); ok(r.ok && r.st === 'sent', '正式站 Google 帳號邀請訪客', r)
r = await call(G, 'friend_list'); ok(r.ok && r.inc.length === 1, '訪客收到邀請', r)
const vP = (await one(`select vid from public.voice_ids where user_id = $1`, [P])).vid
r = await call(G, 'friend_act', { p_vid: vP, p_op: 'yes' }); ok(r.ok && r.st === 'friend', '訪客接受（規則相同）', r)
r = await call(P, 'friend_list'); ok(r.ok && r.fr.length === 1, 'Google 帳號的名單有 1 位戰友', r)
r = await call(X, 'friend_list'); ok(r.reason === 'banned', '停權仍被擋', r)
r = await call(N, 'friend_list'); ok(r.reason === 'noname', '沒有名字仍被擋', r)
r = await call(P, 'friend_req', { p_name: '停權者' }); ok(r.reason === 'gone', '邀請不到停權者', r)
r = await call(P, 'friend_list', {}, BETA); ok(r.reason === 'off', 'Beta 照舊：一般玩家不能用', r)
r = await call(T, 'friend_list', {}, BETA); ok(r.ok && r.fr.length === 0, '正式站的戰友在 Beta 不存在（測試員）', r)
ok((await one(`select count(*)::int c from public.friends where env = 'prod'`)).c === 2, '戰友記在正式站（雙向各一列）')

await db.exec(rb); const back = await cfg()
ok(JSON.stringify(back) === JSON.stringify(before), '還原：回到發布前（逐字相同）', back.on)
await db.exec(rb); ok(JSON.stringify(await cfg()) === JSON.stringify(before), '還原可重複執行')
r = await call(P, 'friend_list'); ok(r.reason === 'off', '還原後正式站回 off', r)
ok((await one(`select count(*)::int c from public.friends`)).c === 2, '還原不刪資料：重新開啟後戰友關係還在')
await db.exec(rel); r = await call(P, 'friend_list'); ok(r.ok && r.fr.length === 1, '重新開啟：關係恢復', r)

const snap = (await db.query(fs.readFileSync('supabase/snap-friend-readonly.sql', 'utf8'))).rows
ok(snap.length === 18 && snap.find((x) => x.k === 'fn_friend_md5').n == 11, '快照 SQL 可以執行（18 項、11 個戰友函式）', snap.map((x) => x.k + ':' + x.n))
console.log(fails ? `\n${fails}/${n} 失敗` : `\n${n}/${n} 通過`); process.exit(fails ? 1 : 0)
