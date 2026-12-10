// 產生 v1.13.0 裝備池擴充的伺服器修補檔（Beta 測試階段）：supabase/patch-1130.sql 與 patch-1130-rollback.sql。
//   函式內容直接從 supabase/schema.sql 逐字取出（回復檔取自 main 分支擴充前的版本），tools/test-gear-1130.mjs 驗證套用後和完整的 schema.sql 相同。
//   node tools/gen-patch-v1130.mjs
// 對正式玩家沒有影響：正式設定（loot）沒有 gn 與 g2 → _gear_g2 原樣回傳、_keep_new 的 gn 保護是空的；GM 信件只擋「只在測試設定裡的裝備」；
//   破碎精華只對賣價 > 0 的裝備產生（正式設定裡所有副本裝備的賣價都 > 0）。新掉落池要等 loot_beta（測試玩家）或正式發布時的 loot 有 gn 才生效。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const NEW = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r/g, '')
const OLD = execSync('git show main:supabase/schema.sql', { maxBuffer: 1 << 26 }).toString().replace(/\r/g, '')
const fn = (src, name) => { const a = src.indexOf(`create or replace function public.${name}(`); if (a < 0) throw new Error('找不到 ' + name); const end = src.indexOf('\n$$;\n', a), b = src.indexOf('\nend $$;\n', a); const e = b >= 0 && (end < 0 || b < end) ? b + 9 : end + 5; return src.slice(a, e) }
const pre = (src, name) => { const a = src.indexOf(`create or replace function public.${name}(`); const c = src.lastIndexOf('\n\n', a); return src.slice(c + 2, a) } // 函式前面的說明註解
const FNS = ['_keep_new', '_run_drop', 'gm_mail_send', 'enhance_bless']
const g2 = pre(NEW, '_gear_g2') + fn(NEW, '_gear_g2') + 'revoke execute on function public._gear_g2(jsonb, jsonb) from public, anon, authenticated;\n'
const up = `-- v1.13.0 裝備池擴充・伺服器修補（Beta 測試階段；由 tools/gen-patch-v1130.mjs 產生，請勿手動修改）
-- 內容和 schema.sql 的同名函式逐字相同。可以重複執行。不重啟、不停止進場、不改 min_v。之後再套用 supabase/loot-beta.sql（只影響測試玩家）。
-- 套用後正式玩家的規則完全不變（正式設定 loot 沒有 gn／g2）：
--   _gear_g2     用戶端版本 ≥ gn.cv 的場次改用新規則的掉落池 g2（只換抽中品質之後的裝備清單；品質機率、判定次數不變）
--   _run_drop    呼叫 _gear_g2（終局王的討伐寶箱盤面也跟著用 g2.wheel）
--   _keep_new    正式設定有 gn 時，舊版用戶端（版本 < gn.cv）存檔丟掉的新裝備放回暫存箱（正式發布時才生效）
--   gm_mail_send 只在測試設定裡的裝備（Beta 測試資產）只能寄給單一測試帳號或 GM
--   enhance_bless 一般強化碎裂：只有賣價 > 0 的裝備產生破碎精華（測試裝備不產生真的材料）
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.0 裝備池擴充（Beta）：新掉落池版本隔離與測試資產隔離', true);
${g2}
${FNS.map((n) => fn(NEW, n)).join('\n')}
commit;
`
const down = `-- v1.13.0 裝備池擴充・回復（由 tools/gen-patch-v1130.mjs 產生）：函式回到擴充前（main 分支）的版本。
-- 先把測試設定換回舊的：執行 git main 版本的 supabase/loot-beta.sql（沒有 gn／g2），再執行這個檔。可以重複執行。
-- 測試玩家已經拿到的新裝備：舊設定不認得 → 存檔檢查會把它們丟掉；要保留就先不要回復，或先用 GM 工具收回。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.0 裝備池擴充（Beta）回復', true);
${FNS.map((n) => fn(OLD, n)).join('\n')}
drop function if exists public._gear_g2(jsonb, jsonb);
commit;
`
fs.writeFileSync(new URL('../supabase/patch-1130.sql', import.meta.url), up)
fs.writeFileSync(new URL('../supabase/patch-1130-rollback.sql', import.meta.url), down)
console.log('patch-1130.sql', up.length, 'patch-1130-rollback.sql', down.length)
