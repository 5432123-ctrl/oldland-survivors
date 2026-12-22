// 產生 supabase/patch-xmas.sql 與 patch-xmas-rollback.sql（聖誕節活動，2026-12-22 Beta）。
//   node tools/gen-patch-xmas.mjs
// 內容（都取自 supabase/schema.sql，不手打）：
//   1. @xmas 區段：game_config 'xmas'／'pets'、xmas_acct／xmas_tree／xmas_log／xmas_boss_log／pets／pet_use 六張表、wb_events.kind 多一種 xmas、
//      聖誕裝飾掉落・捐贈・兌換・寵物箱・黑化聖誕老人排程與結算的函式。
//   2. 四個既有函式各多一個掛鉤，其他不變：_run_finish（結算時入帳聖誕裝飾，sum.xo）、wb_info（場次帶 boss）、
//      wb_svc（排程時順便建立黑化聖誕老人的場次）、_wb_settle（boss = xmas 的場次轉給 _xmas_settle）。
// 正式站（內測服）的開關是 off：內測服的狩獵、世界 BOSS、存檔都不受影響（掛鉤在活動關閉時直接略過，寫入失敗也不影響結算）。
// 還原檔的四個函式取自 git 的 XMAS_BASE（預設 b6097d4＝v1.21.0，這次活動的起點）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const BASE = process.env.XMAS_BASE || 'b6097d4'
const git = (f) => execSync(`git show ${BASE}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < i) throw new Error('找不到區段 ' + a); return s.slice(i, j + b.length) }
const fn = (s, name) => { const a = `create or replace function public.${name}(`; if (s.split(a).length !== 2) throw new Error('函式不是剛好一份：' + name); return cut(s, a, '\nend $$;\n') }
const S = rd('supabase/schema.sql'), O = git('supabase/schema.sql')
const sec = cut(S, '-- @xmas-begin', '-- @xmas-end')
const FN = ['_run_finish', 'wb_info', 'wb_svc', '_wb_settle']
const now = FN.map((n) => fn(S, n)), old = FN.map((n) => fn(O, n))
if (!now[0].includes('_xmas_run') || !now[1].includes("'boss', e.cfg ->> 'boss'") || !now[2].includes('_xmas_sched') || !now[3].includes('_xmas_settle') || old.some((x) => /xmas/.test(x)) || O.includes('@xmas-begin')) throw new Error('新舊版本不對')
const GR = `revoke execute on function public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer, jsonb, jsonb), public._wb_settle(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.wb_info(), public.wb_svc(text, jsonb) from public, anon, authenticated;
grant execute on function public.wb_info() to authenticated;
grant execute on function public.wb_svc(text, jsonb) to anon;`
const head = (t) => `-- ${t}
-- 由 tools/gen-patch-xmas.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg（需要是 v1.21.0 的資料庫）。公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人確認公開時再套。
-- 不動玩家存檔、裝備、掉落設定；正式站（內測服）的開關是 off。不要在世界 BOSS 活動進行中套用。
`
const out = (f, s) => { fs.writeFileSync(new URL('supabase/' + f, root), s); console.log(`supabase/${f}：${Buffer.byteLength(s)} bytes`) }
out('patch-xmas.sql', head('聖誕節活動（Beta）：聖誕裝飾掉落、捐贈與全服聖誕樹、聖誕老人兌換商店、聖誕寵物、黑化聖誕老人（世界 BOSS 場次）') + `
begin;
${sec}

${now.join('\n')}
${GR}
commit;
`)
out('patch-xmas-rollback.sql', head('還原 patch-xmas.sql：四個既有函式回到套用前、移除活動的函式與設定（活動的資料表與玩家的寵物保留，不刪資料）') + `
begin;
${old.join('\n')}
${GR}
drop function if exists public.xmas_info(), public.xmas_donate(integer), public.xmas_buy(text, text, integer), public.xmas_box_open(), public.pet_set(text), public.xmas_test(text, integer);
drop function if exists public._xmas_cfg(), public._xmas_on(text, text), public._xmas_ph(jsonb), public._xmas_h(bigint, integer), public._xmas_seed(uuid), public._xmas_hits(uuid, integer, integer, integer),
    public._xmas_run(public.runs, integer, numeric), public._xmas_stage(jsonb, bigint), public._pet_view(uuid, text), public._xmas_boss_t(timestamptz, text), public._xmas_sim(text), public._xmas_sched(text),
    public._xmas_settle(uuid, jsonb), public._xmas_red(text, jsonb);
update public.wb_events set state = 'void', ended_at = now() where kind = 'xmas' and state in ('sched', 'open', 'run');
delete from public.game_config where k = 'xmas';
commit;
`)
