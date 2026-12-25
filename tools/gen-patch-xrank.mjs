// 產生 supabase/patch-xrank.sql 與 patch-xrank-rollback.sql（聖誕討伐貢獻排行榜，2026-12-25，T-XRANK）。
//   node tools/gen-patch-xrank.mjs
// 內容（都取自 supabase/schema.sql，不手打）：
//   1. @xrank 區段：xmas_acct.rbox（紅裝寶箱）、game_config 'xmas'.rank、xmas_rank_state／xmas_rank_final 兩張表、
//      排行榜彙總・鎖榜發獎・玩家讀取・開紅裝寶箱的函式。
//   2. 四個既有函式各多一個掛鉤，其他不變：_xmas_settle（每場結算的最後試著鎖榜發獎）、_xmas_sched（排程時補發）、
//      xmas_info（多回傳 rbox 與 rank）、xmas_test（Beta 測試工具多 rbox／rankev／rankreset）。
// 正式站的開關是 off：套用之後正式站的討伐、結算、活動錢包都不變，不會發任何排名獎勵；開放用 release-xrank.sql。
// 還原檔的四個函式取自 git 的 XRANK_BASE（預設 4972178＝v1.25.7）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const BASE = process.env.XRANK_BASE || '4972178'
const git = (f) => execSync(`git show ${BASE}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < i) throw new Error('找不到區段 ' + a); return s.slice(i, j + b.length) }
const fn = (s, name) => { const a = `create or replace function public.${name}(`; if (s.split(a).length !== 2) throw new Error('函式不是剛好一份：' + name); return cut(s, a, '\nend $$;\n') }
const S = rd('supabase/schema.sql'), O = git('supabase/schema.sql')
const sec = cut(S, '-- @xrank-begin', '-- @xrank-end')
const FN = ['_xmas_settle', '_xmas_sched', 'xmas_info', 'xmas_test']
const now = FN.map((n) => fn(S, n)), old = FN.map((n) => fn(O, n))
if (!now[0].includes('_xmas_rank_try') || !now[1].includes('_xmas_rank_try') || !now[2].includes("'rbox'") || !now[3].includes('rankev') || old.some((x) => /rank/.test(x)) || O.includes('@xrank-begin')) throw new Error('新舊版本不對')
{ const bad = sec.split(';').filter((q) => /^\s*(delete from|update)\s/im.test(q.replace(/--.*/g, '')) && !/\bwhere\b/i.test(q)); if (bad.length) throw new Error('有沒帶 where 的 delete／update（正式資料庫開著 pg_safeupdate）：' + bad[0].trim().slice(0, 120)) }
const head = (t) => `-- ${t}
-- 由 tools/gen-patch-xrank.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：先套內測服＋Beta 共用的 odnhsczwyzajolgubmgg；公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人驗收後再套（需要是 v1.25.7 的資料庫）。
-- 不動玩家存檔、裝備、掉落設定與既有的貢獻紀錄；正式站的開關是 off（不會發任何排名獎勵）。不要在世界 BOSS 活動進行中套用。
`
const out = (f, s) => { fs.writeFileSync(new URL('supabase/' + f, root), s); console.log(`supabase/${f}：${Buffer.byteLength(s)} bytes`) }
out('patch-xrank.sql', head('聖誕討伐貢獻排行榜：三場黑化聖誕老人的累計貢獻排名、第三場結算後自動鎖榜發獎、紅裝寶箱') + `
begin;
${sec}

${now.join('\n')}
commit;
`)
out('patch-xrank-rollback.sql', head('還原 patch-xrank.sql：四個既有函式回到套用前、移除排行榜的函式與設定（排行榜的資料表、已經發出的獎勵與信件保留，不刪資料）') + `
begin;
${old.join('\n')}
drop function if exists public.xmas_rank(), public.xmas_rbox_open(integer), public._xmas_rank_try(text), public._xmas_rank_calc(text), public._xmas_rank_evs(text), public._xmas_rank_rw(integer), public._xmas_rank_txt(jsonb);
update public.game_config set v = v - 'rank' where k = 'xmas';
commit;
`)
const rel = (t) => `-- ${t}
-- 套用位置：公開測試服 hgtxlzpjnnsxakbiwycr（先套 patch-xrank.sql）。可以重複執行。內測服＋Beta 的資料庫不要套（那邊的正式站＝內測服，不在這次排行榜的範圍）。
`
out('release-xrank.sql', rel('聖誕討伐貢獻排行榜：對正式站所有玩家開放（玩家看得到排行榜；第三場黑化聖誕老人結算後自動鎖榜發獎。已經打完三場的話，下一次排程（20 秒內）就會結算）') + `
begin;
update public.game_config set v = jsonb_set(v, '{rank,on,prod}', '"all"'::jsonb) where k = 'xmas' and v ? 'rank';
commit;
select v -> 'rank' as rank from public.game_config where k = 'xmas';
`)
out('release-xrank-rollback.sql', rel('還原 release-xrank.sql：正式站關閉排行榜（玩家看不到、不會鎖榜發獎；已經發出的獎勵與信件不收回）') + `
begin;
update public.game_config set v = jsonb_set(v, '{rank,on,prod}', '"off"'::jsonb) where k = 'xmas' and v ? 'rank';
commit;
select v -> 'rank' as rank from public.game_config where k = 'xmas';
`)
