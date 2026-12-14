// 查看其他勇者（角色資訊，2026-12-14 Beta）的資料庫更新檔：node tools/gen-patch-peek.mjs → supabase/patch-peek.sql（＋ patch-peek-rollback.sql）
//   patch-peek.sql ＝ schema.sql 的 @peek-begin～@peek-end 段落（新增一個唯讀函式 char_view），從 schema.sql 原樣擷取。
//   新增頻率表 peek_rl（只有 char_view 寫）；不改玩家資料、存檔與資產；可重複執行。還原：patch-peek-rollback.sql（移除 char_view 與 peek_rl）。
import fs from 'node:fs'
const norm = (s) => s.replace(/\r\n/g, '\n')
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const a = s.indexOf('-- @peek-begin'), z = s.indexOf('-- @peek-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @peek-begin／@peek-end')
const sec = s.slice(a, z + '-- @peek-end'.length)
// 正式資料庫開著 pg_safeupdate：不能有沒有 where 的 update／delete（這個段落本來就沒有寫入）
for (const m of sec.matchAll(/\b(update|delete from|insert into)\s+public\.(\w+)[^;]*;/gi)) if (m[2] !== 'peek_rl') throw new Error('查看角色只寫頻率紀錄（peek_rl），不應該有其他寫入：' + m[0].slice(0, 120))
const out = `-- 查看其他勇者（角色資訊，2026-12-14 Beta）的資料庫更新檔：由 tools/gen-patch-peek.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：函式 char_view（以角色名稱查詢別的勇者公開的角色資訊）與查詢頻率表 peek_rl（v1.19.0）。不修改任何既有函式、資料表、存檔、資產與帳號。
-- 可重複執行。還原：patch-peek-rollback.sql
begin;
${sec}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-peek.sql', import.meta.url), out)
const rb = `-- 還原 patch-peek.sql：移除 char_view（沒有資料要清）。還原後新版用戶端打開角色資訊會顯示「伺服器還沒有開放這個功能」，其他功能不受影響。
begin;
drop function if exists public.char_view(text);
drop table if exists public.peek_rl;
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-peek-rollback.sql', import.meta.url), rb)
console.log('patch-peek.sql', out.length, 'chars; rollback', rb.length, 'chars')
