-- OLDLAND Survivors：v2.2.0 血月古龍正式發布的還原（設定）。可以重複執行。
--   關掉古龍專屬額外掉落（ex.on 兩站 off）；已經發出去的箱子、裝備、寵物都保留；關閉期間箱子暫時不能開，重新開放後可以開。
--   最低頁面版本不往回調。每週場開關 on 不動：公開服要連每週場一起關，另外執行：update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = 'wb';
--   戰鬥本身（速度、弱點、霜化、侵蝕）在 VPS 的服務程式裡：要回到舊版戰鬥，把 /opt/oldland-wb 換回備份並重啟 oldland-wb@int／@play，頁面也要回到上一版。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v2.2.0 血月古龍全面重整：還原（關閉專屬掉落）', true);
update public.game_config set v = jsonb_set(v, '{ex,on}', '{"prod":"off","beta":"off"}'::jsonb, true), updated_at = now() where k = 'wb' and jsonb_typeof(v -> 'ex') = 'object';
commit;
select v -> 'on' as "on", v -> 'cv' as cv, v -> 'ex' as ex from public.game_config where k = 'wb';
