// v1.18.4 正式發布 SQL 的預演（PGlite，schema.sql＋loot.sql）：backup-v1184.sql、release-1184.sql、release-1184-rollback.sql
//   node tools/test-release-1184.mjs
// 驗證：備份含資料表與受影響函式定義；發布後正式站（Google＋訪客）啟用無獎勵參與、團本最低版本 233（舊版收到 cv、已開打的照舊結算）；
//       可重複執行；還原回到 v1.18.3 規則；只改 game_config 'raid'。
import { boot } from './pg-mock.mjs'
import { readFileSync } from 'node:fs'
const rd = (f) => readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args, cl) => { const r = await rpc(uid, fn, args || {}, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const one = async (q) => (await db.query(q)).rows[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const ep0 = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1, ep = typeof ep0 === 'number' ? ep0 : 1
const mk = async (name, guest) => {
    const u = guest ? await anon() : await user(name + '@example.com')
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave({ ep, name, cls: 'knight' }), p_rev: 0 })
    await db.query(`update public.profiles set name = $2, role = 'player' where id = $1`, [u, name])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 1), ($1, 'goblin', 2) on conflict do nothing`, [u])
    return u
}
// v1.18.3 正式站的狀態：raid.cv.prod 227
await db.exec(rd('release-1140.sql')); await db.exec(rd('release-1183.sql'))
const P = await mk('pa'), G = await mk('pg', true)
const others = async () => (await one(`select md5(string_agg(k || v::text, ',' order by k)) h from public.game_config where k <> 'raid'`)).h
const cfg0 = await others(), saves0 = (await one(`select md5(string_agg(user_id::text || md5(data::text), ',' order by user_id)) h from public.saves`)).h

let r = await call(P, 'raid_state', {}, 'prod.233.0'); ok(r.ok && r.cfg.norw === false, '發布前：正式站無獎勵參與關閉（v1.18.3 規則）', r.cfg)
// 備份
await db.exec(rd('backup-v1184.sql'))
r = await one(`select (select count(*) from bak_v1184.fn_defs)::int fn, (select count(*) from bak_v1184.fn_defs where sig like 'raid_end(%')::int e, (select count(*) from bak_v1184.saves)::int s`)
ok(r.fn >= 20 && r.e === 1 && r.s === 2, '備份：受影響函式定義與資料表都在 bak_v1184', r)
r = await db.query(`select has_table_privilege('authenticated', 'bak_v1184.fn_defs', 'select') a, has_schema_privilege('anon', 'bak_v1184', 'usage') b`)
ok(!r.rows[0].a && !r.rows[0].b, '備份不對外')
const fn1 = (await one(`select count(*)::int c, max(taken_at) t from bak_v1184.fn_defs`)); await db.exec(rd('backup-v1184.sql')); const fn2 = (await one(`select count(*)::int c, max(taken_at) t from bak_v1184.fn_defs`)); ok(fn1.c === fn2.c && +fn1.t === +fn2.t, '備份可重複執行（保留第一次的快照）')

// 發布
for (let i = 0; i < 2; i++) await db.exec(rd('release-1184.sql'))
r = await one(`select v -> 'norw' -> 'on' n, v -> 'cv' c from public.game_config where k = 'raid'`)
ok(r.n.prod === 'all' && r.n.beta === 'all' && r.c.prod === 233 && r.c.beta === 233, '發布後設定：norw prod/beta all、cv 233（執行兩次相同）', r)
r = await call(P, 'raid_state', {}, 'prod.232.0'); ok(r.reason === 'cv', '舊版用戶端（232）打開團本：請更新', r)
r = await call(P, 'raid_state', {}, 'prod.233.0'); ok(r.ok && r.cfg.norw === true && r.week.left === 10, '新版（233）Google 玩家：無獎勵參與開啟、次數不變', { cfg: r.cfg, week: r.week })
r = await call(G, 'raid_state', {}, 'prod.233.0'); ok(r.ok && r.cfg.norw === true, '新版訪客：同規則', r.cfg)
r = await call(P, 'raid_create', { p_boss: 'gobking', p_pub: false }, 'prod.233.0'); ok(r.ok && r.room.mem[0].w === 'free', '有免費次數：顯示本場有獎勵（free）', r.room && r.room.mem)
ok(await others() === cfg0, '其他設定沒有變')
ok((await one(`select md5(string_agg(user_id::text || md5(data::text), ',' order by user_id)) h from public.saves`)).h === saves0, '存檔沒有變')

// 還原
for (let i = 0; i < 2; i++) await db.exec(rd('release-1184-rollback.sql'))
r = await one(`select v -> 'norw' -> 'on' n, v -> 'cv' c from public.game_config where k = 'raid'`)
ok(r.n.prod === 'off' && r.n.beta === 'tester' && r.c.prod === 227, '還原：norw prod off、cv 227', r)
r = await call(P, 'raid_state', {}, 'prod.232.0'); ok(r.ok && r.cfg.norw === false, '還原後舊版可用、v1.18.3 規則', r.cfg)
console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
