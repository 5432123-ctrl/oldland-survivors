-- 典藏錄（T-CODEX）正式開放：打開正式站的開關。先套 patch-codex.sql、頁面更新到 ?v=402 之後才執行；可以重複執行。
-- 還原：patch-codex-off.sql（所有站關閉；登錄紀錄留著，已經登錄的裝備不會回來）。
begin;
set local lock_timeout = '5s';
do $$ begin
    if to_regprocedure('public.codex_reg(text,integer,integer,integer)') is null then raise exception '還沒套 patch-codex.sql'; end if;
end $$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '典藏錄正式開放（T-CODEX，v2.1.0）', true);
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now() where k = 'codex' and v ? 'on';
commit;
select (select v -> 'on' from public.game_config where k = 'codex') as codex_on, (select count(*) from jsonb_object_keys((select v -> 'sets' from public.game_config where k = 'codex'))) as sets, (select count(*) from public.codex_slots) as slots, (select count(*) from public.saves) as saves;
