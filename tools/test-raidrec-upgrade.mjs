// 團本 1.20 更新檔的升級預演（PGlite）：v1.19.0 的 schema.sql（git 10bebc4）＋ patch-raidrec.sql 兩次 ＝ v1.20.0 的 schema.sql（git f8c4c06，函式、設定、索引）；
// 再接著套 v1.21.0 戰友更新檔 patch-friend.sql 兩次 ＝ 現在的 schema.sql（整條升級鏈，含戰友設定）；最後依序套兩份還原檔 ＝ 回到 v1.20.0、v1.19.0。
//   node tools/test-raidrec-upgrade.mjs
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const rd = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const at = (c) => execFileSync('git', ['show', c + ':supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 })
const old = at('10bebc4'), v120 = at('f8c4c06')
const loot = rd('../supabase/loot.sql'), patch = rd('../supabase/patch-raidrec.sql'), rb = rd('../supabase/patch-raidrec-rollback.sql')
const fpatch = rd('../supabase/patch-friend.sql'), frb = rd('../supabase/patch-friend-rollback.sql')
const snap = async (db) => ({
    fn: (await db.query(`select p.oid::regprocedure::text k, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) h, coalesce(array_to_string(p.proacl, ','), '') a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    cfg: (await db.query(`select v from public.game_config where k = 'raid'`)).rows[0].v,
    // spec 是每個資料庫安裝時隨機產生的觀戰金鑰，各次安裝本來就不同，不比對
    all: (await db.query(`select k, v from public.game_config where k <> 'spec' order by k`)).rows,
    tb: (await db.query(`select c.relname, c.relrowsecurity, coalesce(array_to_string(c.relacl, ','), '') a from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ix: (await db.query(`select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'world_bc' order by 1`)).rows
})
const diff = (a, b) => { const m = new Map(a.fn.map((x) => [x.k, x.h + x.a])), o = []; for (const x of b.fn) if (m.get(x.k) !== x.h + x.a) o.push(x.k); for (const x of a.fn) if (!b.fn.some((y) => y.k === x.k)) o.push('-' + x.k); return o }
let fails = 0; const ok = (c, m, x) => { if (!c) { fails++; console.log('✗ ' + m, x ? JSON.stringify(x).slice(0, 800) : '') } else console.log('✓ ' + m) }
const same = (a, b, k) => JSON.stringify(a[k]) === JSON.stringify(b[k])
const NEW = await boot({ sql: [v120, loot] }), CUR = await boot(), OLD = await boot({ sql: [old, loot] })
const sNew = await snap(NEW.db), sCur = await snap(CUR.db), sOld0 = await snap(OLD.db)
await OLD.db.exec(patch); await OLD.db.exec(patch)
const sUp = await snap(OLD.db)
ok(!diff(sNew, sUp).length, 'v1.19.0 ＋ 更新檔（兩次）：函式與權限和 v1.20.0 的 schema.sql 完全相同', diff(sNew, sUp))
ok(JSON.stringify(sUp.cfg) === JSON.stringify(sNew.cfg), '團本設定相同（rec、cv）', [sUp.cfg.rec, sUp.cfg.cv])
ok(JSON.stringify(sUp.ix) === JSON.stringify(sNew.ix), '世界廣播的索引相同')
ok(same(sUp, sNew, 'all') && same(sUp, sNew, 'tb'), '全部設定、資料表、RLS 與表權限和 v1.20.0 相同')
await OLD.db.exec(fpatch); await OLD.db.exec(fpatch)
const sF = await snap(OLD.db)
ok(!diff(sCur, sF).length, '再套戰友更新檔（兩次）：函式與權限和現在的 schema.sql 完全相同', diff(sCur, sF))
ok(same(sF, sCur, 'all') && same(sF, sCur, 'tb') && same(sF, sCur, 'ix'), '全部設定（含戰友）、資料表、RLS、表權限、索引和現在的 schema.sql 相同', sF.all.filter((x, i) => JSON.stringify(x) !== JSON.stringify(sCur.all[i])))
await OLD.db.exec(frb); await OLD.db.exec(frb)
const sFb = await snap(OLD.db)
ok(!diff(sUp, sFb).length && same(sFb, sUp, 'all') && same(sFb, sUp, 'tb'), '戰友還原檔（兩次）：回到 v1.20.0（函式、權限、設定、資料表）', diff(sUp, sFb))
await OLD.db.exec(rb); await OLD.db.exec(rb)
const sDown = await snap(OLD.db)
ok(!diff(sOld0, sDown).length && JSON.stringify(sDown.cfg) === JSON.stringify(sOld0.cfg) && JSON.stringify(sDown.ix) === JSON.stringify(sOld0.ix) && same(sDown, sOld0, 'all') && same(sDown, sOld0, 'tb'), '還原檔（兩次）：回到 v1.19.0（函式、權限、設定、索引）', diff(sOld0, sDown))
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
