-- 內測服＋Beta 共用資料庫：第 3 步，頁面部署完成後結束維護，並要求新版頁面（舊頁面會提示重新載入）；團本最低版本同步提高。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '候選版上線（internal/3-end）', true);
do $$
declare rv constant integer := 378; r record;
begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    update public.game_config set v = jsonb_set(v, '{cv}', jsonb_build_object('prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), rv), 'beta', greatest(coalesce((v -> 'cv' ->> 'beta')::integer, 0), rv))), updated_at = now() where k = 'raid';
    for r in select * from public.restarts x where x.reason = '版本更新：正式開服候選版' and x.ended_at is null and x.cancelled_at is null and x.maint_eta is not null loop
        update public.restarts x set ended_at = now(), end_why = '候選版部署完成', min_v = greatest(x.min_v, rv) where x.id = r.id;
        perform public._ops_shift(r.ch, r.at, array['mail', 'market']); -- 信件與擺攤的期限補回維護的時間
    end loop;
end $$;
commit;
select ch, public._rs_now(ch) as now_, public._maint_now(ch) as maint from unnest(array['prod', 'beta']) ch;
