-- v1.25.7（T-W06）：世界 BOSS 平衡調整——黑化聖誕老人與血月古龍的生命、階段門檻、階段傷害倍率、核心機制間隔（創辦人 2026-12-25 核准）。
--   兩個資料庫各套一次：共用庫 odnhsczwyzajolgubmgg（內測服＋Beta）、公開測試服 hgtxlzpjnnsxakbiwycr。新版用戶端（?v=365，聖誕老人接上魂魄附體）部署之後才套。可重複執行。
-- 只改設定：game_config 'xmas'.boss.sim、'wb'.sim.v2、'wb'.cv。不改結構、不動玩家資料、不必換世界 BOSS 服務（服務每一場都用場次裡的設定）。
--   場次在開場前 10 分鐘建立並複製設定：要在開場前 10 分鐘以前套好；已經建立的場次不受影響。
-- 生命仍然＝12 人基準 × 計入人數 ÷ 12（等比例），不看玩家戰力。
--   聖誕老人：12 人基準 1,080 萬 → 1,650 萬；第二／三階段 70／35% → 75／45%；永夜煤暴間隔 72 → 60 秒；傷害倍率 0.6／1／1.3 → 0.75／1.15／1.45。
--   古龍：12 人基準 1,500 萬 → 2,000 萬；第二／三階段 70／40% → 75／50%；滅世龍焰間隔 80 → 65 秒；傷害倍率同上。
--   botDps：Beta 演練同伴的輸出跟著真實玩家的平均提高（只影響演練場，正式場沒有同伴）。
-- 最低版本 365：舊頁面進黑化聖誕老人不會附體，要先更新才能進場。
-- 還原：release-1257-rollback.sql。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.25.7 世界 BOSS 平衡（T-W06）', true);
do $$
begin
    if jsonb_typeof((select v -> 'boss' from public.game_config where k = 'xmas')) is distinct from 'object' then raise exception '缺少 xmas.boss 設定'; end if;
    if jsonb_typeof((select v -> 'sim' from public.game_config where k = 'wb')) is distinct from 'object' then raise exception '缺少 wb.sim 設定'; end if;
    update public.game_config set v = jsonb_set(v, '{boss,sim}', coalesce(v -> 'boss' -> 'sim', '{}'::jsonb) || jsonb_build_object('xHp12', 16500000,
            'x', coalesce(v -> 'boss' -> 'sim' -> 'x', '{}'::jsonb) || '{"ph2":0.75,"ph3":0.45,"stormEvery":60,"phK":[1,0.75,1.15,1.45],"botDps":2800}'::jsonb), true), updated_at = now()
     where k = 'xmas';
    update public.game_config set v = jsonb_set(jsonb_set(v, '{sim,v2}', coalesce(v -> 'sim' -> 'v2', '{}'::jsonb) || '{"hp12":20000000,"ph2":0.75,"ph3":0.5,"phK":[1,0.75,1.15,1.45],"botDps":2900}'::jsonb
            || jsonb_build_object('clash', coalesce(v -> 'sim' -> 'v2' -> 'clash', '{}'::jsonb) || '{"cd":65}'::jsonb), true),
            '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || jsonb_build_object(
            'prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), 365), 'beta', greatest(coalesce((v -> 'cv' ->> 'beta')::integer, 0), 365)), true), updated_at = now()
     where k = 'wb';
end $$;
commit;
select (select v -> 'boss' -> 'sim' from public.game_config where k = 'xmas') as xmas_sim, (select v -> 'sim' -> 'v2' from public.game_config where k = 'wb') as wb_v2, (select v -> 'cv' from public.game_config where k = 'wb') as cv;
