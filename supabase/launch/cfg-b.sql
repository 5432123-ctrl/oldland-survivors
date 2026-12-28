-- 正式開服・開發線 B（資產安全，P0-14／P0-16）的線上設定。可重複執行；由整合時一起套用，開發階段不執行。
-- 順序：schema.sql → loot.sql（掉落設定，含金幣上限 gp／gv、道具使用 use、洗點費用 job.rsc、技能樹版本 job.tv）→ 這一份 → 部署新版用戶端。
-- 存檔的全部資產以伺服器為準，靠這兩個開關同時是 all（內測服與公開測試服原本就是；這裡確保重置後的正式服也是）：
insert into public.game_config (k, v) values ('loot_strict', '"all"'::jsonb) on conflict (k) do update set v = excluded.v; -- 第一份存檔一律是新角色、金幣與道具不能由用戶端增加
insert into public.game_config (k, v) values ('keep', '"all"'::jsonb) on conflict (k) do update set v = excluded.v;        -- 資產守恆（_asset_keep）對所有玩家開啟；緊急時改成 "off" 會退回舊的檢查
-- 確認掉落設定已經是新版（沒有 gp 時金幣上限會照舊公式，太寬）
do $$ begin
    if not exists (select 1 from public.game_config where k = 'loot' and v ? 'gp' and v ? 'use' and v -> 'job' ? 'tv') then raise exception '請先套用新版 supabase/loot.sql'; end if;
end $$;
