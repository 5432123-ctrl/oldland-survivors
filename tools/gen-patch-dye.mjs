// 產生 supabase/patch-dye.sql 與 patch-dye-rollback.sql（角色染色 T-DYE，2026-12-23 Beta）。
//   node tools/gen-patch-dye.mjs
// 內容（都取自 supabase/schema.sql，不手打）：
//   1. @dye 區段：game_config 'dye'（on.prod off／on.beta tester、單價 500、頭髮 8 色、服裝 12 色）、dyes 表、soul_tdia.dy（Beta 測試染色劑）、
//      _dye_mode／_dye_on／_dye_code／_dye_tok／_dye_state（內部）、dye_state／dye_buy／dye_apply／dye_reset／dye_show_ok。
//   2. 四個既有函式：char_view（查看角色，多一個 dy）、_raid_view（團本名單，多一個 dy）、wb_join（世界 BOSS：skin 後面接 #代碼）、
//      shop_buy（染色劑只在染色功能對這個帳號開放的正式站才賣；其他道具不變）。
// 還原檔的三個函式取自 git 的 DYE_BASE（預設 1c9bd7c＝這次改版的起點 v1.22.2）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const BASE = process.env.DYE_BASE || '1c9bd7c'
const git = (f) => execSync(`git show ${BASE}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < i) throw new Error('找不到區段 ' + a); return s.slice(i, j + b.length) }
const fn = (s, name, end = '\nend $$;\n') => { const a = `create or replace function public.${name}(`; if (s.split(a).length !== 2) throw new Error('函式不是剛好一份：' + name); return cut(s, a, end) }
const S = rd('supabase/schema.sql'), O = git('supabase/schema.sql')
const sec = cut(S, '-- @dye-begin', '-- @dye-end')
const three = (s) => [fn(s, 'char_view'), fn(s, '_raid_view', '\n$$;\n'), fn(s, 'wb_join'), fn(s, 'shop_buy')]
const now = three(S), old = three(O)
if (now.some((x) => !x.includes('_dye_')) || old.some((x) => x.includes('_dye')) || O.includes('@dye-begin')) throw new Error('新舊版本不對')
const GR = `revoke execute on function public.char_view(text) from public, anon;
grant execute on function public.char_view(text) to authenticated;
revoke execute on function public._raid_view(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.wb_join() from public, anon, authenticated;
grant execute on function public.wb_join() to authenticated;
revoke execute on function public.shop_buy(text, integer, integer) from public, anon, authenticated;
grant execute on function public.shop_buy(text, integer, integer) to authenticated;`
const head = (t) => `-- ${t}
-- 由 tools/gen-patch-dye.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg。公開測試服 hgtxlzpjnnsxakbiwycr 等正式公開時再套。
-- 不動玩家存檔、裝備、掉落設定；正式站（內測服）的開關是 off：內測服沒有染色功能，名單與查看角色的配色代碼一律是 0。
`
const out = (f, s) => { fs.writeFileSync(new URL('supabase/' + f, root), s); console.log(`supabase/${f}：${Buffer.byteLength(s)} bytes`) }
out('patch-dye.sql', head('角色染色（Beta）：頭髮／服裝固定色票、每個職業各記一組、伺服器保存與驗證，確認套用才消耗 1 瓶染色劑') + `
begin;
${sec}

${now.join('\n')}
${GR}
commit;
`)
out('patch-dye-rollback.sql', head('還原 patch-dye.sql：移除染色的函式與設定，四個既有函式回到套用前（dyes 表與 soul_tdia.dy 欄位保留，不刪資料）') + `
begin;
${old.join('\n')}
${GR}
drop function if exists public.dye_state();
drop function if exists public.dye_buy(integer);
drop function if exists public.dye_apply(text, integer, integer, integer);
drop function if exists public.dye_reset(text);
drop function if exists public.dye_show_ok(jsonb);
drop function if exists public._dye_state(uuid);
drop function if exists public._dye_tok(text, text, text, integer, date);
drop function if exists public._dye_code(uuid, text, text);
drop function if exists public._dye_on(text);
drop function if exists public._dye_mode(text);
delete from public.game_config where k = 'dye';
commit;
`)
