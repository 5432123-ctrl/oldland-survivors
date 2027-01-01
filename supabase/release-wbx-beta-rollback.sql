-- OLDLAND Survivors：拿掉 Beta 驗收用的專屬掉落機率（ex.bp）。最低版本不往回調。可以重複執行。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '血月古龍全面重整：拿掉 Beta 驗收機率', true);
update public.game_config set v = v #- '{ex,bp}', updated_at = now() where k = 'wb' and v -> 'ex' ? 'bp';
commit;
select v -> 'ex' as ex from public.game_config where k = 'wb';
