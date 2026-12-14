// v1.18.2 停機維護更新檔的升級預演（PGlite）：origin/main 的 schema.sql ＋ patch-maint.sql 兩次 ＝ 現在的 schema.sql（函式、權限、設定、資料表、欄位）；
// 套用前後玩家資料（存檔、信件、攤位、重啟紀錄）不變；還原檔兩次 ＝ 回到 origin/main（函式與權限；新增的欄位保留）。
//   node tools/test-maint-upgrade.mjs
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const rd = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const old = execFileSync('git', ['show', (process.env.BASE || 'origin/main') + ':supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 })
const loot = rd('../supabase/loot.sql'), patch = rd('../supabase/patch-maint.sql'), rb = rd('../supabase/patch-maint-rollback.sql')
const snap = async (db) => ({
    fn: (await db.query(`select p.oid::regprocedure::text k, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) h, coalesce(array_to_string(p.proacl, ','), '') a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    all: (await db.query(`select k, v from public.game_config where k <> 'spec' order by k`)).rows,
    tb: (await db.query(`select c.relname, c.relrowsecurity, coalesce(array_to_string(c.relacl, ','), '') a from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    col: (await db.query(`select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = 'restarts' order by ordinal_position`)).rows,
    ix: (await db.query(`select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'restarts' order by 1`)).rows
})
const data = async (db) => (await db.query(`select (select md5(coalesce(string_agg(s.user_id::text || s.rev || s.data::text, ',' order by s.user_id), '')) from public.saves s) sv,
    (select md5(coalesce(string_agg(m.id || coalesce(m.expires_at::text, '') || m.items::text, ',' order by m.id), '')) from public.mails m) ml,
    (select md5(coalesce(string_agg(t.id || t.expires_at::text, ',' order by t.id), '')) from public.stalls t) st,
    (select md5(coalesce(string_agg(r.id || r.at::text || r.min_v, ',' order by r.id), '')) from public.restarts r) rs`)).rows[0]
const diff = (a, b) => { const m = new Map(a.fn.map((x) => [x.k, x.h + x.a])), o = []; for (const x of b.fn) if (m.get(x.k) !== x.h + x.a) o.push(x.k); for (const x of a.fn) if (!b.fn.some((y) => y.k === x.k)) o.push('-' + x.k); return o }
let fails = 0; const ok = (c, m, x) => { if (!c) { fails++; console.log('✗ ' + m, x ? JSON.stringify(x).slice(0, 800) : '') } else console.log('✓ ' + m) }
const same = (a, b, k) => JSON.stringify(a[k]) === JSON.stringify(b[k])
const CUR = await boot(), OLD = await boot({ sql: [old, loot] })
const sCur = await snap(CUR.db), sOld0 = await snap(OLD.db)
// 舊資料庫裡放一些玩家資料：存檔、寄存信、攤位、已經執行過的重啟
const u = (await OLD.db.query(`insert into auth.users (id, email) values (gen_random_uuid(), 'a@x') returning id`)).rows[0].id
await OLD.db.query(`insert into public.saves (user_id, data, rev) values ($1, '{"gold": 123}', 3)`, [u])
await OLD.db.query(`insert into public.mails (user_id, kind, sender, title, items, expires_at) values ($1, 'loot', '系統', '戰利品', '[{"k":"stone","n":1}]', now() + interval '1 hour')`, [u])
await OLD.db.query(`insert into public.stalls (env, user_id, name, x, y, expires_at) values ('prod', $1, '攤', 1, 1, now() + interval '1 hour')`, [u])
await OLD.db.query(`insert into public.restarts (ch, at, reason, msg, min_v, lock_s) values ('prod', now() - interval '1 day', '舊的重啟', '', 0, 300)`)
const d0 = await data(OLD.db)
await OLD.db.exec(patch); await OLD.db.exec(patch)
const sUp = await snap(OLD.db)
ok(!diff(sCur, sUp).length, 'origin/main ＋ 更新檔（兩次）：函式與權限和現在的 schema.sql 完全相同', diff(sCur, sUp))
ok(same(sUp, sCur, 'all'), '設定（game_config）和現在的 schema.sql 相同（更新檔不改設定）')
ok(same(sUp, sCur, 'tb') && same(sUp, sCur, 'col') && same(sUp, sCur, 'ix'), '資料表、RLS、表權限、restarts 欄位與索引相同', [sUp.col, sCur.col])
ok(same(sUp, sOld0, 'all'), '更新檔沒有改任何設定')
ok(JSON.stringify(await data(OLD.db)) === JSON.stringify(d0), '玩家資料（存檔、信件、攤位、重啟紀錄）完全不變')
const st = (await OLD.db.query(`select public.restart_state('prod') r`)).rows[0].r
ok(st.ops.mode === 'normal' && st.ops.maint === null && st.next === null, '舊的重啟紀錄不會被當成停機維護', st)
await OLD.db.exec(rb); await OLD.db.exec(rb)
const sDown = await snap(OLD.db)
ok(!diff(sOld0, sDown).length, '還原檔（兩次）：函式與權限回到 origin/main', diff(sOld0, sDown))
ok(same(sDown, sOld0, 'all') && same(sDown, sOld0, 'tb'), '還原後設定、資料表、表權限和 origin/main 相同')
ok(JSON.stringify(await data(OLD.db)) === JSON.stringify(d0), '還原後玩家資料不變')
await OLD.db.exec(patch)
ok(!diff(sCur, await snap(OLD.db)).length, '還原後可以再套一次更新檔')
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
