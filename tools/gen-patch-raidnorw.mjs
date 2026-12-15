// 團本無獎勵參與（v3，2026-12-16 Beta）的資料庫更新檔：
//   node tools/gen-patch-raidnorw.mjs → supabase/patch-raidnorw.sql（＋ patch-raidnorw-rollback.sql）
//   patch-raidnorw.sql ＝ schema.sql 的 @raidnorw-cols 段落（raid_members 加 pay／rw／rwc 三欄）＋ 兩個新函式（_raid_norw、_raid_rw）＋
//     改過的 _raid_view、_raid_enter、_raid_out、raid_match（多一個 p_pay 參數，舊的單參數版本移除）、raid_set、raid_start、raid_end ＋ 權限 ＋ @raidnorw-cfg 段落（開關：正式站 off、Beta tester）。
//   正式站開關是 off：正式站玩家的團本規則與修改前完全相同。不改玩家資料、存檔、資產與帳號；可重複執行。
//   還原檔：上述函式換回修改前的版本（從 git 的 b1361d0 擷取）、移除新函式與開關；三個新欄位保留（只是空的紀錄欄位，留著無害）。
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const old = norm(execFileSync('git', ['show', 'b1361d0:supabase/schema.sql'], { encoding: 'utf8', maxBuffer: 64 << 20 }))
// 擷取函式：從 create or replace function 開始，到第一個以 end $$; 或 $$; 開頭的那一行
const fn = (src, name) => {
    const a = src.indexOf(`create or replace function public.${name}(`)
    if (a < 0) throw new Error('找不到 ' + name)
    const m = /\n(end )?\$\$;/.exec(src.slice(a))
    if (!m) throw new Error('找不到結尾 ' + name)
    return src.slice(a, a + m.index + m[0].length)
}
const sec = (src, tag) => { const a = src.indexOf(`-- @${tag}-begin`), z = src.indexOf(`-- @${tag}-end`); if (a < 0 || z < a) throw new Error('找不到段落 ' + tag); return src.slice(a, z + `-- @${tag}-end`.length) }
const CH = ['_raid_view', '_raid_enter', '_raid_out', 'raid_set', 'raid_start', 'raid_end']
const NEW = ['_raid_norw', '_raid_rw']
const body = [sec(s, 'raidnorw-cols'), ...NEW.map((n) => fn(s, n)), ...CH.map((n) => fn(s, n)),
    'drop function if exists public.raid_match(text);', fn(s, 'raid_match'),
    'revoke execute on function public._raid_norw(uuid), public._raid_rw(uuid, boolean) from public, anon, authenticated;',
    'revoke execute on function public.raid_match(text, boolean) from public, anon;',
    'grant execute on function public.raid_match(text, boolean) to authenticated;',
    sec(s, 'raidnorw-cfg')].join('\n')
for (const n of CH) if (fn(s, n) === fn(old, n)) throw new Error(n + ' 沒有改到')
for (const m of body.matchAll(/\b(update|delete from)\s+public\.(\w+)\b[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120))
const out = `-- 團本無獎勵參與（v3，2026-12-16 Beta）的資料庫更新檔：由 tools/gen-patch-raidnorw.mjs 從 supabase/schema.sql 產生，不要手改。
-- 「能不能參加」與「有沒有獎勵」分開：本週獎勵次數用完、或不選擇用鑽石追加的玩家，仍可建立／加入隊伍、接受邀請、用代碼、隨機匹配並完整參戰（無獎勵挑戰）；
--   獎勵資格在開戰當下由伺服器決定並記在 raid_members.rw，之後不變；無獎勵挑戰不發戰利品與金幣袋、不扣次數、不扣鑽石；追加獎勵只在玩家自己選擇時扣鑽石。
-- 新增：raid_members.pay／rw／rwc 三欄、_raid_norw、_raid_rw、game_config 'raid' 的 norw 開關（正式站 off、Beta tester；已有設定不覆蓋）。
-- 修改：_raid_view、_raid_enter、_raid_out、raid_match（多一個 p_pay，舊單參數版本移除；舊用戶端照常可呼叫）、raid_set、raid_start、raid_end。
-- 正式站開關為 off：正式站的團本規則與修改前完全相同。不修改玩家資料、存檔、資產與帳號。可重複執行。還原：patch-raidnorw-rollback.sql
begin;
${body}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-raidnorw.sql', import.meta.url), out)
const rb = `-- 還原 patch-raidnorw.sql：函式換回修改前的版本（b1361d0）、移除 _raid_norw／_raid_rw、raid_match 換回單參數版本、拿掉 norw 開關。
-- raid_members 的 pay／rw／rwc 三欄保留（舊函式不會用到）。還原後所有站別回到舊規則。可重複執行。
begin;
${CH.map((n) => fn(old, n)).join('\n')}
drop function if exists public.raid_match(text, boolean);
${fn(old, 'raid_match')}
revoke execute on function public.raid_match(text) from public, anon;
grant execute on function public.raid_match(text) to authenticated;
drop function if exists public._raid_rw(uuid, boolean);
drop function if exists public._raid_norw(uuid);
update public.game_config set v = v - 'norw' where k = 'raid' and v ? 'norw';
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-raidnorw-rollback.sql', import.meta.url), rb)
console.log('patch-raidnorw.sql', out.length, 'chars; rollback', rb.length, 'chars')
