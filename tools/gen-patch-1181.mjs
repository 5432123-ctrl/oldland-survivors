// v1.18.1「新手體驗與初期生存經濟」的資料庫更新檔：node tools/gen-patch-1181.mjs → supabase/patch-1181.sql（＋ patch-1181-rollback.sql）
//   patch-1181.sql ＝ schema.sql 原樣擷取：
//     1. _save_guard：初心者禮包的藥水設定 pot.gift 可以是 { 藥水: 瓶數 }（紅 500・橙 100・白 50）；舊的數字格式照舊（＝紅水瓶數）。
//     2. submit_clear：有「命危・死騎降臨」資格的場次不寫通關秒數紀錄。
//     3. @ng-begin～@ng-end：runs.ng 欄位、game_config 'ng'（正式站 off／Beta all）、ng_roll、ng_fire。
//     4. _pot_nb（新）＋ shop_buy：初心者藥水價（設定 pot.nb；loot 設定沒有 pot.nb 就是原價，所以先跑這個檔不會改變正式站的價格）。
//   可重複執行；不改任何玩家資料、存檔與資產。
//   順序（正式站）：先跑這個檔，再換 loot 設定（pot.gift 物件），最後才換用戶端——舊的 _save_guard 看不懂物件格式，會把禮包藥水拿掉。
//   還原：patch-1181-rollback.sql（兩個函式換回 main 的版本、移除 ng 函式與設定；runs.ng 欄位留著，沒有用到不影響）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const base = norm(execSync('git show main:supabase/schema.sql', { maxBuffer: 64 << 20 }).toString('utf8'))
const fn = (src, name) => {
    const a = src.indexOf(`create or replace function public.${name}(`); if (a < 0) throw new Error('找不到 ' + name)
    if (src.indexOf(`create or replace function public.${name}(`, a + 10) >= 0) throw new Error(name + ' 有兩個定義')
    const z = src.indexOf('\nend $$;', a); return src.slice(a, z + '\nend $$;'.length)
}
const a = s.indexOf('-- @ng-begin'), z = s.indexOf('-- @ng-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @ng-begin／@ng-end')
const sec = s.slice(a, z + '-- @ng-end'.length)
for (const m of sec.matchAll(/\b(update|delete from)\s+public\.(\w+)[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('pg_safeupdate：update／delete 要有 where：' + m[0].slice(0, 120))
const F = ['_save_guard', 'submit_clear', 'shop_buy'], NEW = ['_pot_nb']
for (const f of F) if (fn(s, f) === fn(base, f)) throw new Error(f + ' 和 main 一樣：不需要放進更新檔？')
const out = `-- v1.18.1 新手體驗與初期生存經濟：由 tools/gen-patch-1181.mjs 從 supabase/schema.sql 產生，不要手改。
-- 1. _save_guard：初心者禮包藥水改成 { 藥水: 瓶數 }（舊的數字格式仍相容）　2. submit_clear：死騎降臨資格場次不寫通關秒數　3. 命危・死騎降臨（runs.ng、game_config 'ng'、ng_roll、ng_fire）　4. 初心者藥水價（_pot_nb、shop_buy；設定 pot.nb）
-- 可重複執行；不改玩家資料、存檔與資產。正式站：先跑這個檔，再換 loot 設定，最後換用戶端。還原：patch-1181-rollback.sql
begin;
${NEW.map((f) => fn(s, f) + `\nrevoke execute on function public.${f}(jsonb, jsonb) from public, anon, authenticated;`).join('\n\n')}

${F.map((f) => fn(s, f)).join('\n\n')}

${sec}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-1181.sql', import.meta.url), out)
const rb = `-- 還原 patch-1181.sql：_save_guard、submit_clear、shop_buy 換回 v1.18.0（main）的版本，移除死騎降臨與初心者藥水價的函式、死騎降臨的設定。runs.ng 欄位保留（沒有函式用到就不影響）。
-- 注意：還原前先把 loot 設定的 pot.gift 換回數字（例如 200），否則舊的 _save_guard 不認得物件格式，新帳號領禮包時藥水會被拿掉。
begin;
${F.map((f) => fn(base, f)).join('\n\n')}

drop function if exists public.ng_roll(uuid);
drop function if exists public.ng_fire(uuid, integer);
drop function if exists public._ng_cfg();
drop function if exists public._pot_nb(jsonb, jsonb);
delete from public.game_config where k = 'ng';
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-1181-rollback.sql', import.meta.url), rb)
console.log('patch-1181.sql', out.length, 'chars; rollback', rb.length, 'chars')
