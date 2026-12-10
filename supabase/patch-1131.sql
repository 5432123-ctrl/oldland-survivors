-- v1.13.1 勇者榜同分排序・伺服器修補（由 tools/gen-patch-v1131.mjs 產生，請勿手動修改）
-- 內容和 schema.sql 的同名函式逐字相同。可以重複執行。不重啟、不停止進場、不改 min_v。
--   _job_add        拿到 JOB 經驗時記下時間 job.<職業>.at（毫秒）；滿級後不再變
--   _job_guard      存檔上傳不能改 at（保留伺服器記下的值）
--   _job_rank_build 排序：等級高 → 累積經驗多 → 先達到（at 早）的在前；舊紀錄沒有 at 用 run_obs／runs 補
--   run_obs_user    索引（補舊紀錄的時間用）
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.1 勇者榜同分排序', true);
create or replace function public._job_add(p_d jsonb, p_cls text, p_xp integer, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    j   jsonb := p_cfg -> 'job';
    mx  integer := coalesce((j ->> 'max')::integer, 50);
    r   jsonb;
    s   jsonb;
    lv  integer;
    lv0 integer;
    xp  numeric;
    jb  jsonb;
begin
    if j is null or p_cls is null or not coalesce(j -> 'nodes' ? p_cls, false) or coalesce(p_xp, 0) <= 0 then
        return jsonb_build_object('d', p_d, 'lv0', null, 'lv1', null, 'xp', 0);
    end if;
    jb := case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end;
    r := case when jsonb_typeof(jb -> p_cls) = 'object' then jb -> p_cls else '{}'::jsonb end;
    s := public._job_lvxp(r, j);
    lv := (s ->> 'lv')::integer; lv0 := lv; xp := (s ->> 'xp')::numeric;
    if lv < mx then
        xp := xp + p_xp;
        while lv < mx and xp >= public._job_need(j -> 'curve', lv) loop xp := xp - public._job_need(j -> 'curve', lv); lv := lv + 1; end loop;
        if lv >= mx then xp := 0; end if;
        r := r || jsonb_build_object('at', floor(extract(epoch from now()) * 1000)::bigint);
    end if;
    r := r || jsonb_build_object('lv', lv, 'xp', xp, 'xv', s -> 'xv');
    return jsonb_build_object('d', p_d || jsonb_build_object('job', jb || jsonb_build_object(p_cls, r)), 'lv0', lv0, 'lv1', lv, 'xp', case when lv0 < mx then p_xp else 0 end);
end $$;

create or replace function public._job_guard(p_new jsonb, p_old jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    j     jsonb := p_cfg -> 'job';
    nj    jsonb;
    oj    jsonb;
    cls   text;
    r     jsonb;
    o     jsonb;
    s     jsonb;
    nd    jsonb;
    id    text;
    v     jsonb;
    spent numeric;
    fixed boolean := false;
begin
    if j is null or jsonb_typeof(p_new) <> 'object' then return jsonb_build_object('d', p_new, 'fixed', false); end if;
    oj := case when jsonb_typeof(p_old -> 'job') = 'object' then p_old -> 'job' else '{}'::jsonb end;
    if jsonb_typeof(p_new -> 'job') is distinct from 'object' then
        return jsonb_build_object('d', p_new || jsonb_build_object('job', oj), 'fixed', oj <> '{}'::jsonb);
    end if;
    nj := p_new -> 'job';
    for cls, r in select t.k, t.x from jsonb_each(p_new -> 'job') t(k, x) loop
        if jsonb_typeof(r) <> 'object' then nj := nj - cls; fixed := true; continue; end if;
        o := oj -> cls;
        s := public._job_lvxp(o, j); -- 雲端的等級與經驗（沒有紀錄 = Lv 1、0 經驗）
        if (r -> 'lv') is distinct from (s -> 'lv') or (r -> 'xp') is distinct from (s -> 'xp') or (r -> 'xv') is distinct from (s -> 'xv') then
            -- 數字寫法不同（1 和 1.0）不算改動
            if not (jsonb_typeof(r -> 'lv') = 'number' and jsonb_typeof(r -> 'xp') = 'number' and jsonb_typeof(r -> 'xv') = 'number'
                    and (r ->> 'lv')::numeric = (s ->> 'lv')::numeric and (r ->> 'xp')::numeric = (s ->> 'xp')::numeric and (r ->> 'xv')::numeric = (s ->> 'xv')::numeric) then
                fixed := true;
            end if;
            r := r || s;
        end if;
        -- v1.13.1：達到目前等級與經驗的時間（at，勇者榜同分排序用）只由伺服器寫入
        if (r -> 'at') is distinct from (o -> 'at') then
            r := case when o -> 'at' is not null then r || jsonb_build_object('at', o -> 'at') else r - 'at' end; fixed := true;
        end if;
        -- 洗點次數只能增加（洗點的收費看次數）
        if jsonb_typeof(o -> 'rs') = 'number' and coalesce(case when jsonb_typeof(r -> 'rs') = 'number' then (r ->> 'rs')::numeric end, -1) < (o ->> 'rs')::numeric then
            r := r || jsonb_build_object('rs', o -> 'rs'); fixed := true;
        end if;
        -- 技能點：花掉的點數（節點等級 × 每級點數，超過最高等級的部分照最高等級算）不能超過等級可得的點數
        nd := j -> 'nodes' -> cls;
        if nd is not null and jsonb_typeof(r -> 'n') = 'object' then
            spent := 0;
            for id, v in select t.k, t.x from jsonb_each(r -> 'n') t(k, x) loop
                continue when not (nd ? id) or jsonb_typeof(v) <> 'number';
                spent := spent + least(greatest(floor((v #>> '{}')::numeric), 0), (nd -> id ->> 0)::numeric) * (nd -> id ->> 1)::numeric;
            end loop;
            if spent > public._job_sp((s ->> 'lv')::integer) then
                r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
            end if;
        end if;
        nj := nj || jsonb_build_object(cls, r);
    end loop;
    -- 雲端有、這次沒送來的職業紀錄：保留雲端的
    for cls, o in select t.k, t.x from jsonb_each(oj) t(k, x) loop
        if not (nj ? cls) then nj := nj || jsonb_build_object(cls, o); fixed := true; end if;
    end loop;
    -- 舊的「王國強化」（meta，已停止販售、只會退費歸零）：等級不能比雲端高（改存檔加能力）
    if exists (select 1 from jsonb_each(case when jsonb_typeof(p_new -> 'meta') = 'object' then p_new -> 'meta' else '{}'::jsonb end) m(k, v)
               where jsonb_typeof(m.v) <> 'number' or (m.v #>> '{}')::numeric > coalesce(case when jsonb_typeof(p_old -> 'meta' -> m.k) = 'number' then (p_old -> 'meta' ->> m.k)::numeric end, 0)) then
        return jsonb_build_object('d', p_new || jsonb_build_object('job', nj, 'meta', case when jsonb_typeof(p_old -> 'meta') = 'object' then p_old -> 'meta' else '{}'::jsonb end), 'fixed', true);
    end if;
    return jsonb_build_object('d', p_new || jsonb_build_object('job', nj), 'fixed', fixed);
end $$;

create or replace function public._job_rank_build() returns integer
language plpgsql security definer set search_path = '' as $$
declare
    c jsonb := (select g.v from public.game_config g where g.k = 'loot');
    n integer;
begin
    delete from public.job_rank where true; -- Supabase 的 pg_safeupdate 不接受沒有 where 的 delete
    with s as (
        select sv.user_id, coalesce(p.name, sv.data ->> 'name', '勇者') as name, public._job_sum(sv.data, c) as js,
               case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end as jd
        from public.saves sv join public.profiles p on p.id = sv.user_id
        where p.role = 'player' and not p.banned),
    x0 as (
        select s.user_id, s.name, e.key as cls, (e.value ->> 'lv')::integer as lv, (e.value ->> 'cum')::bigint as cum,
               case when jsonb_typeof(s.jd -> e.key -> 'at') = 'number' then (s.jd -> e.key ->> 'at')::numeric end as at
        from s, jsonb_each(s.js -> 'cls') e where (e.value ->> 'cum')::bigint > 0),
    x as (
        select x0.user_id, x0.name, x0.cls, x0.lv, x0.cum, coalesce(x0.at,
            (select floor(extract(epoch from max(o.at)) * 1000) from public.run_obs o where o.user_id = x0.user_id and o.cls = x0.cls and o.jobxp > 0),
            (select floor(extract(epoch from max(r.settled_at)) * 1000) from public.runs r where r.user_id = x0.user_id and r.cls = x0.cls and r.settled_at is not null)) as at
        from x0),
    a as (
        select distinct on (x.user_id) x.* from x
        order by x.user_id, x.cum desc, x.lv desc, array_position(array['knight', 'mage', 'archer', 'swordsman'], x.cls)),
    u as (select 'all' as b, a.* from a union all select x.cls as b, x.* from x)
    insert into public.job_rank (b, user_id, rk, ord, name, cls, lv, cum)
        select u.b, u.user_id, rank() over (partition by u.b order by u.lv desc, u.cum desc, u.at asc nulls last),
               row_number() over (partition by u.b order by u.lv desc, u.cum desc, u.at asc nulls last, u.user_id), left(u.name, 20), u.cls, u.lv, u.cum
        from u;
    get diagnostics n = row_count;
    return n;
end $$;

create index if not exists run_obs_user on public.run_obs (user_id, cls, at); -- v1.13.1：勇者榜同分排序找舊紀錄的達成時間（_job_rank_build）
commit;
