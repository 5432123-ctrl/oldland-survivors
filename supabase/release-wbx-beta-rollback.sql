-- OLDLAND Survivors：拿掉 Beta 驗收用的專屬掉落機率（ex.bp）。要連 Beta 的世界 BOSS 一起關掉，另外執行：update public.game_config set v = jsonb_set(v, '{on,beta}', '"off"') where k = 'wb';最低版本不往回調。可以重複執行。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '血月古龍全面重整：拿掉 Beta 驗收機率', true);
update public.game_config set v = v #- '{ex,bp}', updated_at = now() where k = 'wb' and v -> 'ex' ? 'bp';
commit;
select v -> 'ex' as ex from public.game_config where k = 'wb';
