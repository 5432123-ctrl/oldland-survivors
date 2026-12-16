// v1.18.5 更新檔的升級預演（PGlite）：部署中的 schema.sql（BASE，預設 git HEAD）＋ patch-1185.sql 兩次 ＝ 現在的 schema.sql（函式與權限、設定、資料表）；
// 再套還原檔兩次 ＝ 回到 BASE 的函式。  node tools/test-sec1185-upgrade.mjs
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const rd = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const old = execFileSync('git', ['show', (process.env.BASE || 'HEAD') + ':supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 })
const loot = rd('../supabase/loot.sql'), patch = rd('../supabase/patch-1185.sql'), rb = rd('../supabase/patch-1185-rollback.sql')
const snap = async (db) => ({
    fn: (await db.query(`select p.oid::regprocedure::text k, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) h, coalesce(array_to_string(p.proacl, ','), '') a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    cfg: (await db.query(`select k, v from public.game_config where k <> 'spec' order by k`)).rows,
    tb: (await db.query(`select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' order by 1, 2`)).rows
})
const diff = (a, b) => { const m = new Map(a.fn.map((x) => [x.k, x.h + x.a])), o = []; for (const x of b.fn) if (m.get(x.k) !== x.h + x.a) o.push(x.k); for (const x of a.fn) if (!b.fn.some((y) => y.k === x.k)) o.push('-' + x.k); return o }
let fails = 0; const ok = (c, m, x) => { if (!c) { fails++; console.log('✗ ' + m, x ? JSON.stringify(x).slice(0, 800) : '') } else console.log('✓ ' + m) }
const CUR = await boot(), OLD = await boot({ sql: [old, loot] })
const sCur = await snap(CUR.db), sOld = await snap(OLD.db)
ok(diff(sOld, sCur).length > 0, `BASE 和現在不同（${diff(sOld, sCur).length} 個函式）`)
await OLD.db.exec(patch); await OLD.db.exec(patch)
const sUp = await snap(OLD.db)
ok(!diff(sCur, sUp).length, 'BASE ＋ 更新檔（兩次）：函式與權限和現在的 schema.sql 完全相同', diff(sCur, sUp))
ok(JSON.stringify(sUp.cfg) === JSON.stringify(sOld.cfg), '設定沒有被更動')
ok(JSON.stringify(sUp.tb) === JSON.stringify(sCur.tb), '資料表欄位相同（沒有新增欄位）')
const pub = (await OLD.db.query(`select p.proname, has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') b from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('_raid_go', '_raid_auto')`)).rows
ok(pub.length === 2 && pub.every((x) => !x.a && !x.b), '新增的內部函式玩家不能呼叫', pub)
await OLD.db.exec(rb); await OLD.db.exec(rb)
ok(!diff(sOld, await snap(OLD.db)).length, '還原檔（兩次）：函式回到 BASE', diff(sOld, await snap(OLD.db)))
console.log(fails ? `${fails} 項失敗` : '全部通過')
process.exit(fails ? 1 : 0)
