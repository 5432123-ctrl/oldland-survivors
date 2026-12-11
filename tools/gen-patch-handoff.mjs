// 產生訪客跨瀏覽器接續的資料庫更新檔：supabase/patch-handoff.sql ＝ schema.sql 的 @handoff-begin～@handoff-end 段落（全部是新增，可重複執行）
//   node tools/gen-patch-handoff.mjs
import fs from 'node:fs'
const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
const a = schema.indexOf('-- @handoff-begin'), z = schema.indexOf('-- @handoff-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @handoff-begin／@handoff-end')
const sec = schema.slice(a, z + '-- @handoff-end'.length)
// 正式資料庫開著 pg_safeupdate：不能有沒有 where 的 update／delete
for (const m of sec.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120))
const out = `-- 訪客跨瀏覽器接續（綁定 Google 用）的資料庫更新檔：由 tools/gen-patch-handoff.mjs 從 supabase/schema.sql 產生，不要手改。\n-- 全部是新增（1 張資料表 handoffs、6 個函式），不修改任何既有函式、資料表、登入流程或玩家資料；可重複執行。還原：patch-handoff-rollback.sql\nbegin;\n${sec}\ncommit;\nnotify pgrst, 'reload schema';\n`
fs.writeFileSync(new URL('../supabase/patch-handoff.sql', import.meta.url), out)
console.log('patch-handoff.sql', out.length, 'bytes')
