// 產生 supabase/patch-forge.sql 與 patch-forge-rollback.sql（第四章「凜冬熔爐」Beta：全服首殺）。
//   node tools/gen-patch-forge.mjs
// 內容（都取自 supabase/schema.sql，不手打）：
//   1. @sfirst 區段：dg_sfirst 表、runs.lord_at 欄位與觸發器（終局王倒下的伺服器時間）、_sfirst（內部）、dg_sfirst_get（讀）。
//   2. @runfin 區段：_run_finish（通關結算；只多了「dg.sf1 的副本通關時呼叫 _sfirst」與回傳的 sum.sf，其他不變）。
// 第四章的掉落設定在 loot-beta.sql（loot_beta，只有測試帳號／GM 讀得到）；正式的 loot 沒有 forge，所以 _run_finish 的新分支在一般玩家的場次不會執行。
// 還原檔的 _run_finish 取自 git 的 origin/main（FORGE_BASE 可以指定其他版本）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const BASE = process.env.FORGE_BASE || 'origin/main'
const git = (f) => execSync(`git show ${BASE}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < i) throw new Error('找不到區段 ' + a); return s.slice(i, j + b.length) }
const S = rd('supabase/schema.sql'), O = git('supabase/schema.sql')
const sf = cut(S, '-- @sfirst-begin', '-- @sfirst-end'), fin = cut(S, '-- @runfin-begin', '-- @runfin-end')
const D0 = 'drop function if exists public._run_finish(uuid, jsonb, integer, integer, boolean, boolean);\n'
const oi = O.indexOf(D0), oc = O.indexOf('create or replace function public._run_finish(', oi), oe = O.indexOf('\nend $$;\n', oc)
if (oi < 0 || oc < 0 || oe < 0) throw new Error('找不到舊版 _run_finish')
const old = O.slice(oi, oe + '\nend $$;\n'.length)
if (!fin.includes("'sf', sfb") || old.includes('sfb')) throw new Error('_run_finish 的新舊版本不對')
const head = (t) => `-- ${t}
-- 由 tools/gen-patch-forge.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg（公開測試服 hgtxlzpjnnsxakbiwycr 等第四章公開時再套）。
-- 不動玩家存檔、裝備、掉落設定；第四章的掉落設定另外套 loot-beta.sql。
`
const out = (f, s) => { fs.writeFileSync(new URL('supabase/' + f, root), s); console.log(`supabase/${f}：${Buffer.byteLength(s)} bytes`) }
out('patch-forge.sql', head('第四章「凜冬熔爐」Beta：全服首殺（每站×副本×難度第一個通關的勇者，伺服器在結算時寫入並廣播）') + `
begin;
${sf}

${fin}
commit;
`)
out('patch-forge-rollback.sql', head('還原 patch-forge.sql：_run_finish 回到套用前，移除首殺的函式與觸發器（dg_sfirst 表與 runs.lord_at 欄位保留，不刪資料）') + `
begin;
drop trigger if exists runs_lord_at on public.runs;
drop function if exists public._runs_lord_at();
drop function if exists public.dg_sfirst_get();
${old}
drop function if exists public._sfirst(public.runs, integer);
commit;
`)
