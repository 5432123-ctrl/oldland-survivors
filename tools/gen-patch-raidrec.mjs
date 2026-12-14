// 團本招募訊息＋團本最低用戶端版本（團本 1.20，2026-12-14 Beta）的資料庫更新檔：
//   node tools/gen-patch-raidrec.mjs → supabase/patch-raidrec.sql（＋ patch-raidrec-rollback.sql）
//   patch-raidrec.sql ＝ schema.sql 的 _raid_gate（多一行：raid.cv 這一站的最低用戶端版本）＋ @raidrec-begin～@raidrec-end 段落，原樣擷取。
//   新增兩個函式（raid_rec_post 發招募訊息、raid_rec 讀狀態）、一個索引、game_config 'raid' 的 rec 與 cv（只在沒有時加上）；
//   不改玩家資料、存檔、資產與帳號；可重複執行。
//   還原檔：_raid_gate 換回這次修改前的版本（從 git 的 v1.19.0 提交 10bebc4 擷取）、移除兩個函式與索引、拿掉 rec／cv、刪除招募訊息（world_bc kind = raid，只是顯示用的短期資料）。
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const old = norm(execFileSync('git', ['show', '10bebc4:supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 }))
const fn = (src, name) => { const a = src.indexOf(`create or replace function public.${name}(`), z = src.indexOf('end $$;', a); if (a < 0 || z < a) throw new Error('找不到 ' + name); return src.slice(a, z + 7) }
const a = s.indexOf('-- @raidrec-begin'), z = s.indexOf('-- @raidrec-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @raidrec-begin／@raidrec-end')
const sec = s.slice(a, z + '-- @raidrec-end'.length), gate = fn(s, '_raid_gate'), gate0 = fn(old, '_raid_gate')
if (gate === gate0 || !gate.includes("'cv'")) throw new Error('_raid_gate 沒有最低版本檢查')
// 正式資料庫開著 pg_safeupdate：update／delete 一定要有 where
for (const m of (sec + gate).matchAll(/\b(update|delete from)\s+public\.(\w+)\b[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120))
const out = `-- 團本招募訊息＋團本最低用戶端版本（團本 1.20，2026-12-14 Beta）的資料庫更新檔：由 tools/gen-patch-raidrec.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：raid_rec_post（隊長在聊天室發招募訊息，伺服器檢查資格與防洗頻）、raid_rec（招募訊息的狀態）、world_bc 的招募索引、
--       game_config 'raid' 的 rec（開關：正式站 off、Beta tester；60 秒／10 分鐘 4 則）與 cv（Beta 最低用戶端版本 213）。
-- 修改：_raid_gate 多一個檢查（raid.cv 這一站的最低用戶端版本；正式站沒有設定＝不限制）。不修改玩家資料、存檔、資產與帳號。
-- 可重複執行。還原：patch-raidrec-rollback.sql
begin;
${gate}
${sec}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-raidrec.sql', import.meta.url), out)
const rb = `-- 還原 patch-raidrec.sql：_raid_gate 換回 v1.19.0 的版本、移除招募訊息的函式與索引、拿掉設定的 rec／cv、刪除招募訊息（只是顯示用的短期資料）。
-- 還原後：新版用戶端的「聊天室招募」按鈕自動隱藏（公開招募照舊），其他團本功能不受影響。可重複執行。
begin;
${gate0}
drop function if exists public.raid_rec_post();
drop function if exists public.raid_rec(uuid[]);
drop index if exists public.world_bc_raid;
update public.game_config set v = v - 'rec' - 'cv' where k = 'raid' and (v ? 'rec' or v ? 'cv');
delete from public.world_bc where kind = 'raid';
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-raidrec-rollback.sql', import.meta.url), rb)
console.log('patch-raidrec.sql', out.length, 'chars; rollback', rb.length, 'chars')
