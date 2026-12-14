// 戰友（2026-12-14 Beta）的資料庫更新檔：node tools/gen-patch-friend.mjs → supabase/patch-friend.sql（＋ patch-friend-rollback.sql）
//   patch-friend.sql ＝ schema.sql 的 @friend-begin～@friend-end 段落，原樣擷取。只新增資料表（friends、friend_reqs、friend_rl）、設定（game_config 'friend'，正式站 off）
//   與函式；不改任何既有函式、存檔、資產與帳號；可重複執行。還原：patch-friend-rollback.sql（移除新的資料表、函式與設定）。
import fs from 'node:fs'
const norm = (s) => s.replace(/\r\n/g, '\n')
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const a = s.indexOf('-- @friend-begin'), z = s.indexOf('-- @friend-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @friend-begin／@friend-end')
const sec = s.slice(a, z + '-- @friend-end'.length)
// 正式資料庫開著 pg_safeupdate：update／delete 一定要有 where；只能寫戰友自己的資料表（與 voice_ids 的語音代號、game_config 的初始設定）
for (const m of sec.matchAll(/\b(update|delete from)\s+public\.(\w+)(?:\s+\w+)?\s+([^;]*);/gi)) {
    if (!/\bwhere\b/i.test(m[3])) throw new Error('沒有 where 的 ' + m[1] + '：' + m[0].slice(0, 120))
    if (!/^friend/.test(m[2])) throw new Error('戰友只能改自己的資料表：' + m[0].slice(0, 120))
}
for (const m of sec.matchAll(/\binsert into\s+public\.(\w+)/gi)) if (!/^(friend|friends|friend_reqs|friend_rl|voice_ids|game_config)$/.test(m[1])) throw new Error('不應該寫入 ' + m[1])
const out = `-- 戰友（2026-12-14 Beta）的資料庫更新檔：由 tools/gen-patch-friend.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：資料表 friends、friend_reqs、friend_rl，設定 game_config 'friend'（正式站 off、Beta 只給測試員），函式 friend_list／friend_req／friend_act 與內部的 _fr_*。
-- 不修改任何既有函式、資料表、存檔、資產與帳號（只會替還沒有語音代號的帳號補一個，和聊天登記同一個公式）。可重複執行。還原：patch-friend-rollback.sql
begin;
${sec}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-friend.sql', import.meta.url), out)
const rb = `-- 還原 patch-friend.sql：移除戰友的函式、資料表與設定（戰友關係與待回覆的邀請會一起消失；存檔、資產、聊天、語音不受影響）。
-- 還原後新版用戶端的戰友按鈕會自動隱藏（伺服器沒有這個功能）。
begin;
drop function if exists public.friend_act(text, text);
drop function if exists public.friend_req(text);
drop function if exists public.friend_list();
drop function if exists public._fr_make(uuid, uuid, text, jsonb);
drop function if exists public._fr_lock(uuid, uuid);
drop function if exists public._fr_gate(uuid);
drop function if exists public._fr_blk(uuid, text);
drop function if exists public._fr_vid(uuid);
drop function if exists public._fr_num(jsonb, text, integer);
drop function if exists public._fr_on(text, jsonb, text);
drop function if exists public._fr_cfg();
drop table if exists public.friend_rl;
drop table if exists public.friend_reqs;
drop table if exists public.friends;
delete from public.game_config where k = 'friend';
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-friend-rollback.sql', import.meta.url), rb)
console.log('patch-friend.sql', Buffer.byteLength(out), 'bytes; rollback', Buffer.byteLength(rb), 'bytes')
