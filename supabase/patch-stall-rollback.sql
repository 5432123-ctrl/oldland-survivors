-- OLDLAND Survivors：停用玩家擺攤。由 tools/gen-patch-stall.mjs 產生，請勿手動修改。可重複執行。
-- 先把所有營業中的攤位收掉（未售商品用沒有期限的信寄回給攤主），關閉設定，再移除玩家用的 stall_* 函式。
-- stalls／stall_items 兩張表與交易紀錄保留（GM 追蹤還看得到）；mail_claim 等函式維持新版，玩家才領得回擺攤信件裡的商品與所得。
begin;
do $$
declare r record;
begin
    if to_regprocedure('public._stall_shut(bigint, text, uuid)') is not null and to_regclass('public.stalls') is not null then
        for r in select t.id from public.stalls t where t.closed_at is null order by t.id loop perform public._stall_shut(r.id, 'gm', null); end loop;
    end if;
end $$;
update public.game_config set v = jsonb_set(v, '{on}', '"off"') where k = 'stall';
drop function if exists public.stall_list(boolean);
drop function if exists public.stall_open(text, integer, integer, integer, jsonb, integer);
drop function if exists public.stall_view(bigint);
drop function if exists public.stall_buy(bigint, numeric, integer);
drop function if exists public.stall_close();
commit;
