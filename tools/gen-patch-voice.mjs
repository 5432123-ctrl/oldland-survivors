// 產生遊戲內語音（冒險者酒館）的資料庫更新檔：supabase/patch-voice.sql ＝ schema.sql 的 @voice-begin～@voice-end 段落（全部是新增，可重複執行）
//   node tools/gen-patch-voice.mjs
import fs from 'node:fs'
const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
const a = schema.indexOf('-- @voice-begin'), z = schema.indexOf('-- @voice-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @voice-begin／@voice-end')
const sec = schema.slice(a, z + '-- @voice-end'.length)
// 正式資料庫開著 pg_safeupdate：不能有沒有 where 的 update／delete
for (const m of sec.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120))
const out = `-- 遊戲內語音（冒險者酒館，LiveKit）的資料庫更新檔：由 tools/gen-patch-voice.mjs 從 supabase/schema.sql 產生，不要手改。
-- 全部是新增：啟用 pg_net（Supabase 內建的對外 HTTP 擴充，免費）、1 筆設定 voice（正式站關閉、Beta 只開放測試玩家）、4 張資料表、
-- 21 個函式；收回 anon／authenticated 對 pg_net（net 綱要）的權限；不修改任何既有函式、資料表或玩家資料；可重複執行。
-- LiveKit 金鑰不在這裡，由經營者另外存進 Vault（livekit_keys ＝「API 金鑰: 密鑰」，或 livekit_keys ＝ 密鑰＋livekit_api_key ＝ API 金鑰）。
-- 還原：patch-voice-rollback.sql
begin;
${sec}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-voice.sql', import.meta.url), out)
console.log('patch-voice.sql', out.length, 'bytes')
