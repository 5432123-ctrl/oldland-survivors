-- 攤位收購（T-WANT）正式開放：打開正式站的收購開關。先套 patch-want.sql、三套頁面都更新到 ?v=398 之後才執行；可以重複執行。
-- 還原：patch-want-off.sql（關閉所有站、把還在保管的鑽石用信件退還）。
begin;
do $$ begin
    if to_regprocedure('public.stall_want_sell(bigint,integer[],integer,numeric,integer,text)') is null then raise exception '還沒套 patch-want.sql'; end if;
end $$;
update public.game_config set v = jsonb_set(v, '{want,prod}', '"all"'), updated_at = now() where k = 'stall' and v ? 'want';
commit;
select (select v -> 'want' from public.game_config where k = 'stall') as want, (select v -> 'on' from public.game_config where k = 'bless') as bless, (select v ->> 'cur' from public.game_config where k = 'stall') as cur;
