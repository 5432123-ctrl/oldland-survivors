-- 內測服驗收用：給指定的角色一份「封測限定寵物禮包」（旺財、黑喵二選一）。先套 schema.sql（或含 cbtpet_pick 的更新），再用這一份。
-- 用法：把 names 換成角色名稱（完全相同），整份貼到 SQL Editor 執行。填過名稱的版本不要提交到倉庫。
-- 每個角色只會有一份：重複執行不會再發，也不會讓已經選好的人重選。只動內測服（env = 'prod'）的禮包與通知；Beta 站不用這一份（測試帳號進城就有）。
-- 公開測試服不可以用（那邊由封測名單自動發放）：執行會停下來，什麼都不改。
begin;
set local lock_timeout = '5s';
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '封測限定寵物禮包驗收', true);
create temp table _cp_names on commit drop as select distinct btrim(x) as nm from unnest(array[
    '在這裡填角色名稱'
]::text[]) x;
do $guard$ declare miss text; begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if exists (select 1 from _cp_names where nm = '在這裡填角色名稱' or nm = '') or not exists (select 1 from _cp_names) then raise exception '還沒有填角色名稱：停止，什麼都沒有改'; end if;
    if cardinality(public._cbt_pack_ks()) <> 2 then raise exception '禮包的內容還沒設定好：停止，什麼都沒有改'; end if;
    select string_agg(n.nm, '、') into miss from _cp_names n where not exists (select 1 from public.profiles p where p.name = n.nm);
    if miss is not null then raise exception '找不到這些角色：%。停止，什麼都沒有改', miss; end if;
end $guard$;
with a as (
    insert into public.cbt_packs (user_id, env, src) select p.id, 'prod', 'gm' from public.profiles p join _cp_names n on n.nm = p.name on conflict do nothing returning user_id
), b as (
    insert into public.cbt_rw (user_id, env, pack) select a.user_id, 'prod', true from a returning user_id
)
insert into public.audit_log (actor, action, target, detail) select null, 'cbt_pack_gm', b.user_id, '{"env":"prod"}'::jsonb from b;
select p.name as "角色", q.src as "來源", q.at as "發放時間", coalesce(q.k, '還沒選') as "選了哪一隻" from public.cbt_packs q join public.profiles p on p.id = q.user_id join _cp_names n on n.nm = p.name where q.env = 'prod' order by p.name;
commit;
