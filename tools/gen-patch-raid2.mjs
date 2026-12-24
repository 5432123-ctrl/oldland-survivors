// 第二章團本「永夜聖所・巫妖王」（2026-12-24 Beta）的資料庫更新檔：
//   node tools/gen-patch-raid2.mjs → supabase/patch-raid2.sql（＋ patch-raid2-rollback.sql）
//   patch-raid2.sql ＝ schema.sql 的 @raid2-begin～@raid2-end（各團本自己的開關 _raid_bon）＋ 問這個開關的四個函式（raid_create、raid_match、_raid_enter、_raid_out，原樣擷取）
//                  ＋ @raid2cfg-begin～@raid2cfg-end（game_config 'raid' 加一筆 boss.lichlord，正式站 off、Beta 測試者；Beta 最低用戶端版本 348）。
//   不改玩家資料、存檔、資產與帳號；結算函式 raid_end 沒有動（它本來就依 boss 設定結算）。可重複執行。
//   還原檔：四個函式換回修改前的版本（從 git 的 v1.24.1 提交 be9a752 擷取）、移除 _raid_bon 與 boss.lichlord 的設定（先結束還開著的 lichlord 房間）。
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const old = norm(execFileSync('git', ['show', 'be9a752:supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 }))
const fn = (src, name) => { const a = src.indexOf(`create or replace function public.${name}(`), z = src.indexOf('end $$;', a); if (a < 0 || z < a) throw new Error('找不到 ' + name); return src.slice(a, z + 7) }
const sec = (tag) => { const a = s.indexOf(`-- @${tag}-begin`), z = s.indexOf(`-- @${tag}-end`); if (a < 0 || z < a) throw new Error('schema.sql 找不到 @' + tag); return s.slice(a, z + `-- @${tag}-end`.length) }
const FN = ['raid_create', 'raid_match', '_raid_enter', '_raid_out']
const now = FN.map((n) => fn(s, n)), was = FN.map((n) => fn(old, n))
now.forEach((b, i) => { if (b === was[i] || !b.includes('_raid_bon')) throw new Error(FN[i] + ' 沒有問 _raid_bon') })
const bon = sec('raid2'), cfg = sec('raid2cfg')
for (const m of (bon + cfg + now.join('\n')).matchAll(/\b(update|delete from)\s+public\.(\w+)\b[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120)) // 正式資料庫開著 pg_safeupdate
const out = `-- 第二章團本「永夜聖所・巫妖王」（2026-12-24 Beta）的資料庫更新檔：由 tools/gen-patch-raid2.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：_raid_bon（各團本自己的開關 boss.<id>.on；沒有設定＝跟著團本總開關，第一章哥布林王不受影響）、game_config 'raid' 的 boss.lichlord（正式站 off、Beta 測試者）。
-- 修改：raid_create、raid_match、_raid_enter、_raid_out 多問一次 _raid_bon（沒開放的團本看不到、開不了房、匹配不到、進不了隊伍）；Beta 最低用戶端版本 348。
-- 不修改玩家資料、存檔、資產與帳號；結算（raid_end）沒有動。可重複執行。還原：patch-raid2-rollback.sql
begin;
${bon}
${now.join('\n')}
${cfg}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-raid2.sql', import.meta.url), out)
const rb = `-- 還原 patch-raid2.sql：結束還開著的巫妖王隊伍、四個函式換回 v1.24.1 的版本、移除 _raid_bon 與 boss.lichlord 的設定。
-- 還原後：新版用戶端看不到第二章團本（伺服器不再回傳它的設定），第一章團本不受影響。Beta 的最低用戶端版本維持 348（不影響功能）。可重複執行。
begin;
update public.raid_rooms set state = 'done', result = 'fail', ended_at = now() where boss = 'lichlord' and state in ('open', 'run');
${was.join('\n')}
drop function if exists public._raid_bon(uuid, text);
update public.game_config set v = v #- '{boss,lichlord}' where k = 'raid' and (v -> 'boss') ? 'lichlord';
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-raid2-rollback.sql', import.meta.url), rb)
console.log('patch-raid2.sql', out.length, 'chars; rollback', rb.length, 'chars')
