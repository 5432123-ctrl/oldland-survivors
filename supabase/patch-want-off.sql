-- 停用攤位收購（T-WANT）：所有站都關掉，並把還在收購的預存款用信件退還給攤主（沒有領取期限）。由 tools/gen-patch-want.mjs 產生，不要手改。
-- 函式與資料表都留著（收購關閉後它們的行為和舊版相同；已經成交的紀錄、到貨信與退款信不受影響）。可以重複執行。
-- 重新開放：update public.game_config set v = jsonb_set(v, '{want}', '{"prod":"off","beta":"tester"}') where k = 'stall';
begin;
set local lock_timeout = '5s';
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '停用攤位收購（T-WANT）', true);
update public.game_config set v = jsonb_set(v, '{want}', '{"prod":"off","beta":"off"}'), updated_at = now() where k = 'stall';
do $off$ declare r record; begin
    for r in select t.id, t.left_n from public.stalls t where t.closed_at is null and t.want_n > 0 order by t.id for update loop
        if r.left_n = 0 then perform public._stall_shut(r.id, 'gm', null); -- 只有收購單的攤位：直接收攤（退款信由收攤流程寄出）
        else perform public._stall_want_back(r.id, null, 'back', 'gm'); update public.stalls set want_n = 0 where id = r.id; end if;
    end loop;
end $off$;
commit;
select 'ok' as want_off, (select count(*) from public.stall_wants where state = 'on') as still_on, (select coalesce(sum(held), 0) from public.stall_wants) as held;
