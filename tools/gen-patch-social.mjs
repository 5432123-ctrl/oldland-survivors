// 社群安全（對外封測前，2026-12-14 Beta）的資料庫更新檔：node tools/gen-patch-social.mjs → supabase/patch-social.sql（＋ patch-social-rollback.sql）
//   patch-social.sql ＝ schema.sql 的 @social-begin～@social-end 段落（新增：設定 chat、資料表 chat_keys／chat_bans、voice_reports 兩個欄位、
//   聊天金鑰／查詢／不雅字／檢舉／文字禁言／戰報 6 個函式）＋ 語音段落裡改過的兩個函式（voice_report、gm_voice_list），都從 schema.sql 原樣擷取。
//   不改玩家資料、存檔與資產；可重複執行。
//   patch-social-rollback.sql：移除新增的函式與資料表，兩個語音函式換回 main 分支上的版本（git show main:supabase/schema.sql）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const base = norm(execSync('git show main:supabase/schema.sql', { cwd: new URL('..', import.meta.url), encoding: 'utf8', maxBuffer: 64 << 20 }))
const a = s.indexOf('-- @social-begin'), z = s.indexOf('-- @social-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @social-begin／@social-end')
const sec = s.slice(a, z + '-- @social-end'.length)
// 擷取一個函式的完整定義（從 create or replace function 到結尾的 end $$;）
const fn = (src, name) => {
    const i = src.indexOf(`create or replace function public.${name}(`); if (i < 0) throw new Error('找不到 ' + name)
    const j = src.indexOf('\nend $$;', i); if (j < 0) throw new Error(name + ' 沒有結尾')
    return src.slice(i, j + '\nend $$;'.length)
}
const VOICE = ['voice_report', 'gm_voice_list']
const now = VOICE.map((f) => fn(s, f)), old = VOICE.map((f) => fn(base, f))
VOICE.forEach((f, i) => { if (now[i] === old[i]) throw new Error(f + ' 和 main 一樣（不必放進更新檔？）') })
// 正式資料庫開著 pg_safeupdate：不能有沒有 where 的 update／delete
for (const t of [sec, ...now]) for (const m of t.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120))
const out = `-- 社群安全（對外封測前，2026-12-14 Beta）的資料庫更新檔：由 tools/gen-patch-social.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：設定 chat（金鑰效期與限速）、資料表 chat_keys（聊天金鑰登記）／chat_bans（文字禁言）、voice_reports 的 src／ev 欄位（文字檢舉共用語音檢舉表）、
--   函式 chat_key／chat_who／chat_words／chat_report／gm_chat_ban／run_bc（＋3 個內部函式）。
-- 修改：voice_report（沒進過語音的人不能被語音檢舉；同一人 24 小時一次只看語音檢舉）、gm_voice_list（多回傳文字檢舉的來源與證據、文字禁言名單）。
-- 不修改玩家的存檔、資產、帳號；既有的語音檢舉 src 預設為 voice。可重複執行。還原：patch-social-rollback.sql
begin;
${sec}

-- ── 語音段落裡改過的函式（和 schema.sql 的 @voice 段落相同）
${now.join('\n\n')}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-social.sql', import.meta.url), out)
const rb = `-- 還原 patch-social.sql：移除聊天金鑰、文字禁言、文字檢舉欄位與戰報函式；voice_report／gm_voice_list 換回之前的版本。
-- 注意：文字聊天的檢舉紀錄（voice_reports.src = chat）與文字禁言名單會一起刪除（GM 操作的 audit_log 保留）；語音檢舉不受影響。
-- 已經寫入世界廣播的戰報（world_bc kind = run）是短期顯示資料，3 天後自動清掉。
-- 還原後，新版用戶端拿不到聊天金鑰：聊天送不出去、也看不到別人的訊息——要同時把用戶端換回之前的版本。
begin;
drop function if exists public.run_bc(uuid);
drop function if exists public.gm_chat_ban(uuid, integer, text);
drop function if exists public.chat_report(text, text, text, jsonb);
drop function if exists public.chat_words();
drop function if exists public.chat_who(jsonb);
drop function if exists public.chat_key(text, text);
drop function if exists public._chat_pub_ok(text);
drop function if exists public._chat_ban(uuid);
drop function if exists public._chat_env();
drop table if exists public.chat_keys;
drop table if exists public.chat_bans;
delete from public.voice_reports r where r.src = 'chat';
alter table public.voice_reports drop constraint if exists voice_reports_src_chk;
alter table public.voice_reports drop column if exists ev;
alter table public.voice_reports drop column if exists src;
delete from public.game_config g where g.k = 'chat';

${old.join('\n\n')}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-social-rollback.sql', import.meta.url), rb)
console.log('patch-social.sql', out.length, 'chars; rollback', rb.length, 'chars')
