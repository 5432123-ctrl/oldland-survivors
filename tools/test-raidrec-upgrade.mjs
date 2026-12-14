// 團本 1.20 更新檔的升級預演（PGlite）：v1.19.0 的 schema.sql（git 10bebc4）＋ patch-raidrec.sql 兩次 ＝ 新的 schema.sql（函式、設定、索引）；再套還原檔 ＝ 回到 v1.19.0。
//   node tools/test-raidrec-upgrade.mjs
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const rd = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const old = execFileSync('git', ['show', '10bebc4:supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 })
const loot = rd('../supabase/loot.sql'), patch = rd('../supabase/patch-raidrec.sql'), rb = rd('../supabase/patch-raidrec-rollback.sql')
const snap = async (db) => ({
    fn: (await db.query(`select p.oid::regprocedure::text k, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) h, coalesce(array_to_string(p.proacl, ','), '') a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    cfg: (await db.query(`select v from public.game_config where k = 'raid'`)).rows[0].v,
    ix: (await db.query(`select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'world_bc' order by 1`)).rows
})
const diff = (a, b) => { const m = new Map(a.fn.map((x) => [x.k, x.h + x.a])), o = []; for (const x of b.fn) if (m.get(x.k) !== x.h + x.a) o.push(x.k); for (const x of a.fn) if (!b.fn.some((y) => y.k === x.k)) o.push('-' + x.k); return o }
let fails = 0; const ok = (c, m, x) => { if (!c) { fails++; console.log('✗ ' + m, x ? JSON.stringify(x).slice(0, 800) : '') } else console.log('✓ ' + m) }
const NEW = await boot(), OLD = await boot({ sql: [old, loot] })
const sNew = await snap(NEW.db), sOld0 = await snap(OLD.db)
await OLD.db.exec(patch); await OLD.db.exec(patch)
const sUp = await snap(OLD.db)
ok(!diff(sNew, sUp).length, 'v1.19.0 ＋ 更新檔（兩次）：函式與權限和新的 schema.sql 完全相同', diff(sNew, sUp))
ok(JSON.stringify(sUp.cfg) === JSON.stringify(sNew.cfg), '團本設定相同（rec、cv）', [sUp.cfg.rec, sUp.cfg.cv])
ok(JSON.stringify(sUp.ix) === JSON.stringify(sNew.ix), '世界廣播的索引相同')
await OLD.db.exec(rb); await OLD.db.exec(rb)
const sDown = await snap(OLD.db)
ok(!diff(sOld0, sDown).length && JSON.stringify(sDown.cfg) === JSON.stringify(sOld0.cfg) && JSON.stringify(sDown.ix) === JSON.stringify(sOld0.ix), '還原檔（兩次）：回到 v1.19.0（函式、權限、設定、索引）', diff(sOld0, sDown))
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
