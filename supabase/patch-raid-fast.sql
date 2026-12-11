-- 團本 fast 異常標記扣掉安全時間的資料庫更新檔：由 tools/gen-patch-raid.mjs 從 supabase/schema.sql 產生，不要手改。
-- 修改：_raid_flags（只給 GM 觀察用的標記）的 fast 改成「開戰到通關的秒數 − 隊員回報的安全時間（最多到結算緩衝）」。
-- 不動 raid_end、資料表、玩家資料、次數、鑽石、掉落、門檻；可重複執行。還原：patch-raid-fast-rollback.sql

create or replace function public._raid_flags(p_room uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    r    public.raid_rooms;
    lg   jsonb := coalesce(public._raid_cfg() -> 'log', '{}'::jsonb);
    f    text[] := '{}';
    nv   integer; wins integer; fails integer; nost integer; nomech integer; gap integer;
    dmax numeric; dmin numeric; mx numeric; pz numeric;
begin
    select * into r from public.raid_rooms where id = p_room;
    if not found or r.started_at is null then return '[]'::jsonb; end if;
    -- 安全時間（選卡、轉階段）不算戰鬥：取回報通關的隊員裡最大的安全秒數，最多到這隻王的結算緩衝（沒有設定時 60）
    select max(least(greatest((m.st ->> 'pz')::numeric, 0), coalesce((public._raid_cfg() #>> array['boss', r.boss, 'grace'])::numeric, 60))) into pz
      from public.raid_members m where m.room = p_room and m.vote = 'win' and jsonb_typeof(m.st -> 'pz') = 'number';
    select count(*) filter (where m.left_at is null or m.vote is not null), count(*) filter (where m.vote = 'win'), count(*) filter (where m.vote = 'fail'),
           count(*) filter (where m.vote = 'win' and (m.st is null or not (m.st ? 'pl'))),
           count(*) filter (where m.vote = 'win' and m.st ? 'pl' and (jsonb_typeof(m.st -> 'mc') is distinct from 'array'
               or coalesce((m.st -> 'mc' ->> 0)::numeric, 0) < 1 or coalesce((m.st -> 'mc' ->> 1)::numeric, 0) < 1 or coalesce((m.st -> 'mc' ->> 2)::numeric, 0) < 1)),
           count(*) filter (where m.vote = 'win' and m.st ? 'ct' and abs((m.st ->> 'ct')::numeric - extract(epoch from (m.voted_at - r.started_at))) > coalesce((lg ->> 'gap')::numeric, 30))
      into nv, wins, fails, nost, nomech, gap from public.raid_members m where m.room = p_room;
    select max(t.d), min(t.d), max(t.mx) into dmax, dmin, mx from (
        select (select coalesce(sum(case when jsonb_typeof(e.value -> 0) = 'number' then (e.value ->> 0)::numeric else 0 end), 0) from jsonb_each(m.st -> 'pl') e) as d,
               case when jsonb_typeof(m.st -> 'mx') = 'number' then (m.st ->> 'mx')::numeric end as mx
        from public.raid_members m where m.room = p_room and m.vote = 'win' and jsonb_typeof(m.st -> 'pl') = 'object') t;
    if wins > 0 and fails > 0 then f := array_append(f, 'split'); end if;
    if r.result = 'win' then
        if wins * 2 <= nv then f := array_append(f, 'minority'); end if;
        if extract(epoch from (coalesce(r.first_win, r.ended_at) - r.started_at)) - coalesce(pz, 0) < coalesce((lg ->> 'fast')::numeric, 150) then f := array_append(f, 'fast'); end if;
        if nost > 0 then f := array_append(f, 'nostat'); end if;
        if nomech > 0 then f := array_append(f, 'nomech'); end if;
        if dmax is not null and mx > 0 and dmax < mx * coalesce((lg ->> 'dmg')::numeric, 0.7) then f := array_append(f, 'lowdmg'); end if;
        if dmax > 0 and (dmax - dmin) / dmax > coalesce((lg ->> 'diff')::numeric, 0.25) then f := array_append(f, 'mismatch'); end if;
        if gap > 0 then f := array_append(f, 'timegap'); end if;
    elsif r.result = 'fail' and wins + fails = 0 then f := array_append(f, 'abandon');
    end if;
    return to_jsonb(f);
end $$;
revoke all on function public._raid_flags(uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
