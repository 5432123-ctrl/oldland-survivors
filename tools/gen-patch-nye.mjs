// 產生並驗證 supabase/patch-nye.sql 與復原檔（T-NYE 跨年活動）：node tools/gen-patch-nye.mjs [--check]（PGlite，只在記憶體）
//   只新增兩個函式（nye_info、gm_nye_test），不改任何既有函式、資料表與玩家資料；三套環境的資料庫都可以套（公開測試服沒有 beta 頻道，預演在那裡永遠不成立）。
//   活動本身不需要這一份：沒有套用時頁面照固定時程演出，只是少了「取消開關」和 GM 預演。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = '216ffaa', lf = (s) => s.replace(/\r\n/g, '\n'), U = (f) => new URL('../' + f, import.meta.url)
const old = lf(execSync(`git show ${BASE}:supabase/schema.sql`, { encoding: 'utf8', maxBuffer: 64 << 20 })), cur = lf(fs.readFileSync(U('supabase/schema.sql'), 'utf8')), loot = lf(fs.readFileSync(U('supabase/loot.sql'), 'utf8'))
let bad = 0, n = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 600))) }
const m = cur.match(/-- @nye-begin[\s\S]*?-- @nye-end\n?/); if (!m) throw new Error('schema.sql 找不到 @nye 區段')
ok(cur.replace(m[0], '').trimEnd() === old.trimEnd(), 'schema.sql 相對於開服版只多了 @nye 這一段')
const patch = `-- 跨年活動「奧蘭德・新年的第一道光」（T-NYE）：伺服器端的取消開關與 GM 預演。由 tools/gen-patch-nye.mjs 產生，不要手改。\n-- 只新增兩個函式；不改既有函式、資料表、玩家資料。可以重複執行。復原：patch-nye-rollback.sql\nbegin;\n${m[0].trimEnd()}\ncommit;\n`
const back = `-- 復原 patch-nye.sql（T-NYE）：移除兩個函式與活動設定。頁面問不到函式時照固定時程演出（要取消演出請先保留函式並設 off）。由 tools/gen-patch-nye.mjs 產生。\nbegin;\ndrop function if exists public.gm_nye_test(integer);\ndrop function if exists public.nye_info();\ndelete from public.game_config where k = 'nye';\ncommit;\n`
const FN = `select p.oid::regprocedure::text n, md5(pg_get_functiondef(p.oid)) || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x), '') v from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`
const CFG = `select k n, md5(v::text) v from public.game_config where k <> 'spec'`
const look = async (db) => ({ fn: Object.fromEntries((await db.query(FN)).rows.map((r) => [r.n, r.v])), cfg: Object.fromEntries((await db.query(CFG)).rows.map((r) => [r.n, r.v])) })
const dif = (a, b) => ['fn', 'cfg'].flatMap((k) => [...new Set([...Object.keys(a[k]), ...Object.keys(b[k])])].filter((x) => a[k][x] !== b[k][x]).map((x) => k + ':' + x))
const [A, B] = await Promise.all([boot({ sql: [old, loot] }), boot({ sql: [cur, loot] })]), a0 = await look(A.db), b = await look(B.db)
const body = patch.replace(/^begin;\n/m, '').replace(/\ncommit;\n$/, '\n')
await A.db.exec(body); let a = await look(A.db)
ok(!dif(a, b).filter((x) => x.startsWith('fn:')).length, '開服版＋更新檔＝現在的 schema.sql（函式與權限全部相同）', dif(a, b))
ok(JSON.stringify(dif(a0, a).sort()) === JSON.stringify(['fn:gm_nye_test(integer)', 'fn:nye_info()']), '只多了兩個函式，其他函式與設定都沒變', dif(a0, a))
await A.db.exec(body); ok(!dif(a, await look(A.db)).length, '重複執行：結果相同')
const acl = (await A.db.query(`select p.proname n, coalesce((select string_agg(x::text, ' ' order by x::text) from unnest(p.proacl) x), '') v from pg_proc p where p.proname in ('nye_info', 'gm_nye_test')`)).rows
ok(acl.length === 2 && acl.every((r) => /authenticated=X/.test(r.v) && !/(^| )=X|anon=X/.test(r.v)), '兩個函式：只有登入的玩家能呼叫（沒有 public／anon）', acl)
await A.db.exec(back.replace(/^begin;\n/m, '').replace(/\ncommit;\n$/, '\n')); ok(!dif(a0, await look(A.db)).length, '復原檔：回到開服版，一模一樣')
if (process.argv.includes('--check')) { ok(lf(fs.readFileSync(U('supabase/patch-nye.sql'), 'utf8')) === patch && lf(fs.readFileSync(U('supabase/patch-nye-rollback.sql'), 'utf8')) === back, '檔案和產生結果一致') }
else { fs.writeFileSync(U('supabase/patch-nye.sql'), patch); fs.writeFileSync(U('supabase/patch-nye-rollback.sql'), back); console.log('已寫入 supabase/patch-nye.sql、patch-nye-rollback.sql') }
console.log(bad ? `\n${bad} 項沒過` : `\n全部通過（${n} 項）`); process.exit(bad ? 1 : 0)
