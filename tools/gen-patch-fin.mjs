// 產生 supabase/patch-fin.sql 與 patch-fin-rollback.sql（奧蘭德・冒險的起點：個人封測冒險紀錄，2026-12-26，T-FIN）。
//   node tools/gen-patch-fin.mjs
// 內容取自 supabase/schema.sql 的 @fin 區段（不手打）：game_config 'fin'、cbt_rec 資料表、
//   _cbt_rec_build／cbt_record／_cbt_rec_freeze／fin_info／_fin_sch 五個函式。全部是新增，不改任何既有的函式與資料表。
// 正式站的開關是 off、Beta 只給測試玩家：套用之後正式站完全不變。開放用 release-fin.sql。
import fs from 'node:fs'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < i) throw new Error('找不到區段 ' + a); return s.slice(i, j + b.length) }
const sec = cut(rd('supabase/schema.sql'), '-- @fin-begin', '-- @fin-end')
{ const bad = sec.split(';').filter((q) => /^\s*(delete from|update)\s/im.test(q.replace(/--.*/g, '')) && !/\bwhere\b/i.test(q)); if (bad.length) throw new Error('有沒帶 where 的 delete／update（正式資料庫開著 pg_safeupdate）：' + bad[0].trim().slice(0, 120)) }
const head = (t) => `-- ${t}
-- 由 tools/gen-patch-fin.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：先套內測服＋Beta 共用的 odnhsczwyzajolgubmgg；公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人驗收後再套。
-- 全部是新增（一張表、一筆設定、五個函式）：不動玩家存檔、裝備、掉落設定與任何既有函式；正式站的開關是 off。
`
const out = (f, s) => { fs.writeFileSync(new URL('supabase/' + f, root), s); console.log(`supabase/${f}：${Buffer.byteLength(s)} bytes`) }
out('patch-fin.sql', head('奧蘭德・冒險的起點：個人封測冒險紀錄（冒險紀念碑）、刪檔前保存最終紀錄') + `
begin;
${sec}
commit;
select v from public.game_config where k = 'fin';
`)
out('patch-fin-rollback.sql', head('還原 patch-fin.sql：移除函式與設定（cbt_rec 資料表與已經保存的紀錄保留，不刪資料）') + `
begin;
drop function if exists public.cbt_record(), public.fin_info(), public._fin_sch(text, timestamptz, integer), public._cbt_rec_freeze(text, text, integer), public._cbt_rec_freeze(text, text), public._cbt_rec_build(uuid, text);
delete from public.game_config where k = 'fin';
commit;
`)
const rel = (t) => `-- ${t}
-- 套用位置：要開放的那個資料庫（先套 patch-fin.sql）。可以重複執行。內測服＋Beta 共用的資料庫套了＝內測服開放；公開測試服要另外套。
`
out('release-fin.sql', rel('冒險紀念碑：對正式站所有玩家開放（訪客與 Google 登入相同）') + `
begin;
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'::jsonb) where k = 'fin';
commit;
select v from public.game_config where k = 'fin';
`)
out('release-fin-rollback.sql', rel('還原 release-fin.sql：正式站關閉冒險紀念碑（已經保存的紀錄不刪）') + `
begin;
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'::jsonb) where k = 'fin';
commit;
select v from public.game_config where k = 'fin';
`)
