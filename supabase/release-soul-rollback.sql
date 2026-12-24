-- release-soul.sql 的還原：關閉正式站的魂魄附體（團本、世界 BOSS、競技場）與保底、招魂卷軸。可重複執行。
-- 只關開關：保底進度（soul_pity）、背包裡的卷軸、已收服的魂魄都留著，重新開放後原樣回來。最低用戶端版本不往回調（?v= 只遞增）。
-- 同時要做：用戶端退回上一版（SOULC_PUBLIC = false，?v= 照樣遞增）。單人副本與自動狩獵的附體只看用戶端，所以用戶端要一起退。
-- 關閉期間：卷軸不會被折抵、也不能再寄給一般玩家；招魂與融合回到原本的規則（沒有保底、普通招魂沒有十連）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '魂魄附體・招魂保底・招魂卷軸：還原（關閉正式站）', true);
update public.game_config set v = v || jsonb_build_object(
        'raid', coalesce(v -> 'raid', '{}'::jsonb) || '{"prod":"off"}'::jsonb,
        'wb',   coalesce(v -> 'wb', '{}'::jsonb) || '{"prod":"off"}'::jsonb,
        'pvp',  coalesce(v -> 'pvp', '{}'::jsonb) || '{"prod":"off"}'::jsonb,
        'pity', coalesce(v -> 'pity', '{}'::jsonb) || '{"prod":"off"}'::jsonb), updated_at = now()
 where k = 'tf';
commit;
select jsonb_build_object('raid', v -> 'raid', 'wb', v -> 'wb', 'pvp', v -> 'pvp', 'pity', v -> 'pity') as tf from public.game_config where k = 'tf';
