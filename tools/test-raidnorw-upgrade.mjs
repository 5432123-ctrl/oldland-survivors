// 團本無獎勵參與更新檔的升級預演（PGlite）：修改前的 schema.sql（git b1361d0）＋ patch-raidnorw.sql 兩次 ＝ 現在的 schema.sql（函式、權限、設定、資料表、欄位）；
// 再套還原檔兩次 ＝ 回到修改前（函式、權限、設定；新增的三個欄位保留）。也驗證：升級前的進行中房間與每週次數照常保留。
//   node tools/test-raidnorw-upgrade.mjs
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const rd = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const old = execFileSync('git', ['show', 'b1361d0:supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 })
const loot = rd('../supabase/loot.sql'), patch = rd('../supabase/patch-raidnorw.sql'), rb = rd('../supabase/patch-raidnorw-rollback.sql')
const snap = async (db) => ({
    fn: (await db.query(`select p.oid::regprocedure::text k, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) h, coalesce(array_to_string(p.proacl, ','), '') a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    all: (await db.query(`select k, v from public.game_config where k <> 'spec' order by k`)).rows,
    tb: (await db.query(`select c.relname, c.relrowsecurity, coalesce(array_to_string(c.relacl, ','), '') a from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    col: (await db.query(`select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'raid_members' order by column_name`)).rows
})
const diff = (a, b) => { const m = new Map(a.fn.map((x) => [x.k, x.h + x.a])), o = []; for (const x of b.fn) if (m.get(x.k) !== x.h + x.a) o.push(x.k); for (const x of a.fn) if (!b.fn.some((y) => y.k === x.k)) o.push('-' + x.k); return o }
let fails = 0; const ok = (c, m, x) => { if (!c) { fails++; console.log('✗ ' + m, x ? JSON.stringify(x).slice(0, 800) : '') } else console.log('✓ ' + m) }
const same = (a, b, k) => JSON.stringify(a[k]) === JSON.stringify(b[k])
const CUR = await boot(), OLD = await boot({ sql: [old, loot] })
const sCur = await snap(CUR.db), sOld0 = await snap(OLD.db)
// 升級前的資料：一筆每週紀錄、一個進行中的房間（模擬正式資料庫上線當下）
const u = await OLD.user('up@example.com')
await OLD.db.query(`insert into public.raid_week (user_id, env, wk, free, paid, spent) values ($1, 'prod', public._raid_wk(), 3, 1, 200)`, [u])
const room = (await OLD.db.query(`insert into public.raid_rooms (boss, env, code, leader, state, key, started_at) values ('gobking', 'prod', 'ABC123', $1, 'run', md5('k'), now()) returning id`, [u])).rows[0].id
await OLD.db.query(`insert into public.raid_members (room, user_id, env, slot, name, cls, ready, live) values ($1, $2, 'prod', 0, 'up', 'knight', true, true)`, [room, u])
await OLD.db.exec(patch); await OLD.db.exec(patch)
const sUp = await snap(OLD.db)
ok(!diff(sCur, sUp).length, '修改前 ＋ 更新檔（兩次）：函式與權限和現在的 schema.sql 完全相同', diff(sCur, sUp))
ok(same(sUp, sCur, 'all'), '全部設定相同（raid.norw：正式站 off、Beta tester）', sUp.all.find((x) => x.k === 'raid')?.v?.norw)
ok(same(sUp, sCur, 'tb') && same(sUp, sCur, 'col'), '資料表、RLS、表權限、raid_members 欄位（不論順序）和現在的 schema.sql 相同', sUp.col.map((c) => c.column_name))
const m = (await OLD.db.query(`select m.pay, m.rw, m.rwc, w.free, w.paid, w.spent from public.raid_members m, public.raid_week w where m.room = $1 and w.user_id = $2`, [room, u])).rows[0]
ok(m && m.pay === false && m.rw === null && m.rwc === null && m.free === 3 && m.paid === 1 && +m.spent === 200, '升級前的進行中房間：rw 為 null（照舊規則結算）；每週次數保留', m)
await OLD.db.query(`update public.game_config set v = jsonb_set(v, '{norw,on,prod}', '"all"') where k = 'raid'`)
await OLD.db.exec(patch)
ok((await OLD.db.query(`select v -> 'norw' -> 'on' ->> 'prod' p from public.game_config where k = 'raid'`)).rows[0].p === 'all', '再執行更新檔：不覆蓋已經改過的開關')
await OLD.db.query(`update public.game_config set v = jsonb_set(v, '{norw,on,prod}', '"off"') where k = 'raid'`)
await OLD.db.exec(rb); await OLD.db.exec(rb)
const sDown = await snap(OLD.db)
ok(!diff(sOld0, sDown).length, '還原檔（兩次）：函式與權限回到修改前', diff(sOld0, sDown))
ok(same(sDown, sOld0, 'all') && same(sDown, sOld0, 'tb'), '還原後設定、資料表、表權限回到修改前')
ok(sDown.col.length === sOld0.col.length + 3, '還原後 raid_members 保留三個空欄位（舊函式不使用）', sDown.col.map((c) => c.column_name))
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
