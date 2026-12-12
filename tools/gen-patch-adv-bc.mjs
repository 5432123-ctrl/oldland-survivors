// 正式二轉流程（Beta v180）的資料庫更新檔：node tools/gen-patch-adv-bc.mjs → supabase/patch-adv-bc.sql（＋ patch-adv-bc-rollback.sql）
//   只新增一個函式 job_adv_bc（二轉達成的全服廣播），從 supabase/schema.sql 原樣擷取，和 schema.sql 永遠一致。
//   不改既有函式、不改設定、不動存檔；可重複執行。正式設定 loot 沒有 job.adv，所以正式服呼叫一律回 ok = false。
import fs from 'node:fs'
const s = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const a = s.indexOf('-- 二轉達成的全服廣播（Beta v180）'), z = s.indexOf('grant execute on function public.job_adv_bc(text) to authenticated;')
if (a < 0 || z < 0) throw new Error('job_adv_bc not found in schema.sql')
const body = s.slice(a, z) + 'grant execute on function public.job_adv_bc(text) to authenticated;'
fs.writeFileSync(new URL('../supabase/patch-adv-bc.sql', import.meta.url), [
    '-- 正式二轉流程（Beta v180）：新增 job_adv_bc（二轉達成的全服廣播）。只新增函式，不改設定、不動存檔，可重複執行。還原：patch-adv-bc-rollback.sql',
    '-- 由 tools/gen-patch-adv-bc.mjs 從 supabase/schema.sql 擷取', 'begin;', '', body, '', 'commit;', ''].join('\n'))
fs.writeFileSync(new URL('../supabase/patch-adv-bc-rollback.sql', import.meta.url), [
    '-- 還原 patch-adv-bc.sql：拿掉 job_adv_bc。舊的用戶端不會呼叫它；新的用戶端呼叫失敗只是不廣播，轉職照常。已經寫入的廣播（world_bc kind = adv）是短期顯示資料，3 天後自動清掉。',
    'begin;', '', 'drop function if exists public.job_adv_bc(text);', '', 'commit;', ''].join('\n'))
console.log('supabase/patch-adv-bc.sql：' + body.length + ' 字')
