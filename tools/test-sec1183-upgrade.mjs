// v1.18.3 安全修正更新檔的升級預演（PGlite）：v1.18.2 的 schema.sql（git db947a7）＋ patch-1183.sql 兩次 ＝ 現在的 schema.sql（函式、權限、設定、資料表）；
// 再套還原檔兩次 ＝ 回到 v1.18.2 的函式（權限撤銷、新增的欄位與 Beta 團本版本要求刻意不還原，見 patch-1183-rollback.sql 開頭）。
//   node tools/test-sec1183-upgrade.mjs
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const rd = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const old = execFileSync('git', ['show', 'db947a7:supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 })
const loot = rd('../supabase/loot.sql'), patch = rd('../supabase/patch-1183.sql'), rb = rd('../supabase/patch-1183-rollback.sql')
const snap = async (db) => ({
    fn: (await db.query(`select p.oid::regprocedure::text k, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) h, coalesce(array_to_string(p.proacl, ','), '') a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    all: (await db.query(`select k, v from public.game_config where k <> 'spec' order by k`)).rows,
    tb: (await db.query(`select c.relname, c.relrowsecurity, coalesce(array_to_string(c.relacl, ','), '') a from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    col: (await db.query(`select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' order by 1, 2`)).rows
})
const diff = (a, b) => { const m = new Map(a.fn.map((x) => [x.k, x.h + x.a])), o = []; for (const x of b.fn) if (m.get(x.k) !== x.h + x.a) o.push(x.k); for (const x of a.fn) if (!b.fn.some((y) => y.k === x.k)) o.push('-' + x.k); return o }
let fails = 0; const ok = (c, m, x) => { if (!c) { fails++; console.log('✗ ' + m, x ? JSON.stringify(x).slice(0, 800) : '') } else console.log('✓ ' + m) }
const same = (a, b, k) => JSON.stringify(a[k]) === JSON.stringify(b[k])
const CUR = await boot(), OLD = await boot({ sql: [old, loot] })
const sCur = await snap(CUR.db), sOld0 = await snap(OLD.db)
const ops = rd('../supabase/patch-opsdata.sql'), opsRb = rd('../supabase/patch-opsdata-rollback.sql') // 之後的營運數據接口 v1：正式資料庫依序執行，還原時倒過來
await OLD.db.exec(patch); await OLD.db.exec(patch); await OLD.db.exec(ops); await OLD.db.exec(ops)
const sUp = await snap(OLD.db)
ok(!diff(sCur, sUp).length, 'v1.18.2 ＋ 更新檔（兩次）：函式與權限和現在的 schema.sql 完全相同', diff(sCur, sUp))
ok(same(sUp, sCur, 'all'), '全部設定相同（含團本 cv.beta 227）', sUp.all.filter((x, i) => JSON.stringify(x) !== JSON.stringify(sCur.all[i])))
ok(same(sUp, sCur, 'tb') && same(sUp, sCur, 'col'), '資料表、RLS、表權限、欄位（runs.sup）相同')
await OLD.db.exec(opsRb); await OLD.db.exec(rb); await OLD.db.exec(rb)
const sDown = await snap(OLD.db)
const d = diff(sOld0, sDown)
const keep = ['_backup_save(uuid,text)', '_enh_clamp(jsonb,jsonb)'] // 撤銷的權限刻意不還原
ok(d.every((k) => keep.includes(k)), '還原檔（兩次）：函式回到 v1.18.2（只差刻意保留的權限撤銷）', d)
console.log(fails ? `${fails} 項失敗` : '全部通過')
process.exit(fails ? 1 : 0)
