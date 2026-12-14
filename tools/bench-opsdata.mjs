// 營運數據接口 v1 的負載量測（PGlite，合成資料，不碰正式服）：node tools/bench-opsdata.mjs [玩家數…]（預設 1000 5000）
//   量：ops_snapshot／ops_attribution 的執行時間（每天約一次）、account_bootstrap 加上 seen_day 前後的時間（每次載入遊戲一次）。
//   限制：PGlite 是單執行緒的 WebAssembly 版 PostgreSQL，通常比正式服慢數倍；只能看量級與成長趨勢，不能當正式服的實際數字。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const root = new URL('..', import.meta.url)
const NS = process.argv.slice(2).map(Number).filter(Boolean); if (!NS.length) NS.push(1000, 5000)
const t = async (f) => { const a = performance.now(); await f(); return performance.now() - a }
const seed = async (db, n) => db.exec(`
    insert into auth.users (id, email, is_anonymous) select gen_random_uuid(), '', true from generate_series(1, ${n});
    insert into public.profiles (id, role, created_at, last_seen, guest) select id, 'player', now() - (random() * 60) * interval '1 day', now() - (random() * 10) * interval '1 day', true from auth.users;
    -- 存檔約 12 KB：金幣、身上 8 件裝備、背包 120 件、任務進度
    insert into public.saves (user_id, data) select id, jsonb_build_object('gold', (random() * 1e6)::int, 'name', 'p' || left(id::text, 6),
        'eq', (select jsonb_object_agg('s' || i, jsonb_build_object('k', 'g_sword' || i, 'u', i, 'q', 3, 'e', (random() * 15)::int)) from generate_series(1, 8) i),
        'inv', (select jsonb_agg(jsonb_build_object('k', 'g_item' || i, 'u', 100 + i, 'q', 1 + i % 4, 'e', i % 10, 'n', 1)) from generate_series(1, 120) i),
        'q', jsonb_build_object('t', jsonb_build_object('s', 1, 'run', 50, 'end', 200, 'done', 900))) from auth.users;
    -- 60 天的每日遊玩摘要（每人每天 40% 機率有出征）、30 天的場次觀察、每日登入
    insert into public.play_day (day, user_id, env, role, runs, wins, play_s, gold, kills, oc, dg, cls)
        select (now() at time zone 'Asia/Taipei')::date - d, u.id, 'prod', 'player', 3, 2, 1500, 5000, 900, '{"win":2,"dead":1}', '{"goblin@1":[3,2,1500,5000]}', '{"knight":3}'
        from auth.users u cross join generate_series(0, 59) d where random() < 0.4;
    insert into public.run_obs (run, user_id, env, role, at, dungeon, diff, cls, outcome, play_s, gold)
        select gen_random_uuid(), user_id, 'prod', 'player', (day::timestamp at time zone 'Asia/Taipei') + interval '12 hours', 'goblin', 1, 'knight', case when random() < 0.7 then 'win' else 'dead' end, 300 + (random() * 300)::int, 1500
        from public.play_day cross join generate_series(1, 3) where day > (now() at time zone 'Asia/Taipei')::date - 30;
    insert into public.seen_day (user_id, day, env) select user_id, day, 'prod' from public.play_day;
    insert into public.econ_daily (day, env, role, m, dim, v) select (now() at time zone 'Asia/Taipei')::date - d, 'prod', 'player', m, '', 1000 from generate_series(0, 29) d cross join (values ('gold_in:run'), ('gold_out:shop'), ('enh_ok')) x(m) on conflict do nothing;
    analyze;`)
for (const n of NS) {
    const { db, rpc, anon } = await boot({ sql: [read('../supabase/schema.sql'), read('../supabase/loot.sql')] })
    const ms = await t(() => seed(db, n))
    const sz = (await db.query(`select (select count(*) from public.play_day)::int pd, (select count(*) from public.run_obs)::int ro, (select count(*) from public.seen_day)::int sd, pg_size_pretty(pg_total_relation_size('public.saves')) saves`)).rows[0]
    await db.exec(`set role ops_reader`)
    const s1 = await t(() => db.exec(`begin read only; select public.ops_snapshot(); rollback`))
    const s2 = await t(() => db.query(`select public.ops_snapshot()`)), a1 = await t(() => db.query(`select public.ops_attribution()`))
    const out = (await db.query(`select length(public.ops_snapshot()::text) n`)).rows[0].n
    await db.exec(`reset role`)
    console.log(`玩家 ${n}（建資料 ${(ms / 1000).toFixed(1)} 秒；play_day ${sz.pd}、run_obs ${sz.ro}、seen_day ${sz.sd}、存檔 ${sz.saves}）：ops_snapshot ${(s1 / 1000).toFixed(2)}／${(s2 / 1000).toFixed(2)} 秒、ops_attribution ${(a1 / 1000).toFixed(2)} 秒、快照 ${(out / 1024).toFixed(1)} KB`)
    await db.close()
}
// account_bootstrap：舊版（origin/main）與新版（多一筆 seen_day）各呼叫 300 次（同一個帳號，第一次之後都是「今天已經有紀錄」）
for (const [name, sql] of [['origin/main', execSync('git show origin/main:supabase/schema.sql', { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })], ['新版', read('../supabase/schema.sql')]]) {
    const { db, rpc, anon } = await boot({ sql: [sql, read('../supabase/loot.sql')] })
    const us = []; for (let i = 0; i < 300; i++) us.push(await anon())
    const first = await t(async () => { for (const u of us) await rpc(u, 'account_bootstrap', {}, 'prod.229.0') })
    const again = await t(async () => { for (const u of us) await rpc(u, 'account_bootstrap', {}, 'prod.229.0') })
    const w = name === '新版' ? (await db.query(`select count(*)::int n from public.seen_day`)).rows[0].n : 0
    console.log(`account_bootstrap（${name}）：第一次 ${(first / 300).toFixed(2)} ms／次、同一天再載入 ${(again / 300).toFixed(2)} ms／次${name === '新版' ? `；seen_day ${w} 列（600 次載入）` : ''}`)
    await db.close()
}
