-- 還原 patch-fin.sql：移除函式與設定（cbt_rec 資料表與已經保存的紀錄保留，不刪資料）
-- 由 tools/gen-patch-fin.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：先套內測服＋Beta 共用的 odnhsczwyzajolgubmgg；公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人驗收後再套。
-- 全部是新增（一張表、一筆設定、五個函式）：不動玩家存檔、裝備、掉落設定與任何既有函式；正式站的開關是 off。

begin;
drop function if exists public.cbt_record(), public.fin_info(), public._fin_sch(text, timestamptz, integer), public._cbt_rec_freeze(text, text, integer), public._cbt_rec_freeze(text, text), public._cbt_rec_build(uuid, text);
delete from public.game_config where k = 'fin';
commit;
