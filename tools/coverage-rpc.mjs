// 哪些對玩家開放的伺服器函式，沒有被任何通過中的測試「真的呼叫成功過」。
//   1. OL_COV=<檔案> node tools/test-all.mjs <輸出資料夾> --kind sql      （Windows Git Bash；檔案先清空）
//   2. node tools/coverage-rpc.mjs <檔案> [<輸出資料夾>/result-sql.json]   （給了結果檔，就只算通過的測試）
// 只看有沒有走過成功的路徑，不代表檢查得夠細；測試直接用 SQL 呼叫的（例如 select public.xxx()）不會記到，要自己看。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const [file, result] = process.argv.slice(2)
if (!file) { console.error('用法：node tools/coverage-rpc.mjs <OL_COV 檔案> [result-sql.json]'); process.exit(1) }
const pass = result ? JSON.parse(fs.readFileSync(result, 'utf8')) : null, hit = new Map()
for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    const [fn, st, ok, t] = l.trim().split('\t'); if (!t || (pass && !(pass[t] && pass[t].ok))) continue
    const h = hit.get(fn) || { ok: 0, no: 0, by: new Set() }; st === '200' && ok === 'ok' ? (h.ok++, h.by.add(t.replace(/^test-|\.mjs$/g, ''))) : h.no++; hit.set(fn, h)
}
const { db } = await boot(), open = (await db.query(`select distinct p.proname f, has_function_privilege('anon', p.oid, 'execute') anon from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')) order by 1`)).rows
const none = open.filter((x) => !hit.get(x.f)?.ok)
console.log(`對用戶端開放的函式 ${open.length} 個；有測試呼叫成功過 ${open.length - none.length} 個`)
console.log('沒有任何測試呼叫成功過：'); for (const x of none) console.log(`   ${x.f}${hit.get(x.f) ? `（只測到被拒絕 ${hit.get(x.f).no} 次）` : ''}`)
console.log('只靠一支測試：'); for (const x of open) { const h = hit.get(x.f); if (h && h.by.size === 1) console.log(`   ${x.f} ← ${[...h.by][0]}`) }
