// 產生 supabase/patch-revive.sql 與 patch-revive-rollback.sql（單人副本的死亡復活，2026-12-22 Beta）。
//   node tools/gen-patch-revive.mjs
// 內容（都取自 supabase/schema.sql，不手打）：
//   1. @revive 區段：runs.revives、run_obs.rv、dg_sfirst.rv、clear_records.rv 欄位，game_config 'revive'（on.prod off／on.beta all），
//      _rv_rule（內部）、run_revive（扣款與次數）、revive_info（城鎮讀一次）。
//   2. 帶上復活次數的三個既有函式：_run_obs（營運觀察）、_sfirst（全服首殺）、submit_clear（最快通關）——只多了 rv 欄位，其他不變。
// 需要先套過 patch-forge.sql（全服首殺的 dg_sfirst 表；內測服＋Beta 共用的資料庫已經套過）。
// 還原檔的三個函式取自 git 的 REVIVE_BASE（預設 11c3d08＝這次改版的起點；合併之後可以改成 origin/main 之前的版本）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const BASE = process.env.REVIVE_BASE || '11c3d08'
const git = (f) => execSync(`git show ${BASE}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < i) throw new Error('找不到區段 ' + a); return s.slice(i, j + b.length) }
const fn = (s, name) => { const a = `create or replace function public.${name}(`; if (s.split(a).length !== 2) throw new Error('函式不是剛好一份：' + name); return cut(s, a, '\nend $$;\n') }
const S = rd('supabase/schema.sql'), O = git('supabase/schema.sql')
const sec = cut(S, '-- @revive-begin', '-- @revive-end')
const FN = ['_run_obs', '_sfirst', 'submit_clear']
const now = FN.map((n) => fn(S, n)), old = FN.map((n) => fn(O, n))
if (!now[0].includes('r.revives') || !now[1].includes('p_run.revives') || !now[2].includes('rvs') || old.some((x) => /revives|rvs/.test(x)) || O.includes('@revive-begin')) throw new Error('新舊版本不對')
const GR = `revoke execute on function public._run_obs(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public._sfirst(public.runs, integer) from public, anon, authenticated;
revoke execute on function public.submit_clear(text, integer, integer, text) from public, anon;
grant execute on function public.submit_clear(text, integer, integer, text) to authenticated;`
const head = (t) => `-- ${t}
-- 由 tools/gen-patch-revive.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg（需要先套過 patch-forge.sql）。公開測試服 hgtxlzpjnnsxakbiwycr 等正式公開時再套。
-- 不動玩家存檔、裝備、掉落設定；正式站（內測服）的開關是 off，內測服的倒下流程不變。
`
const out = (f, s) => { fs.writeFileSync(new URL('supabase/' + f, root), s); console.log(`supabase/${f}：${Buffer.byteLength(s)} bytes`) }
out('patch-revive.sql', head('單人副本的死亡復活（Beta）：倒下後 10 秒內花鑽石復活（第 1 次 20、第 2 次 50，每場最多 2 次），伺服器驗證扣款、次數與資格') + `
begin;
${sec}

${now.join('\n')}
${GR}
commit;
`)
out('patch-revive-rollback.sql', head('還原 patch-revive.sql：移除復活的函式與設定，三個既有函式回到套用前（新增的欄位保留，不刪資料）') + `
begin;
drop function if exists public.run_revive(uuid, integer, integer);
drop function if exists public.revive_info();
drop function if exists public._rv_rule(text);
delete from public.game_config where k = 'revive';
${old.join('\n')}
${GR}
commit;
`)
