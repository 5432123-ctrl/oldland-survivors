-- OLDLAND Survivors 資料庫還原：取消魂魄的 JOB 經驗加成。由 tools/gen-patch-soulxp.mjs 產生，請勿手動修改。可重複執行。
begin;
create or replace function public._job_run(p_r public.runs, p_mobs integer, p_t numeric, p_won boolean, p_cfg jsonb) returns integer
language plpgsql immutable set search_path = '' as $$
declare
    j  jsonb := p_cfg -> 'job';
    k  jsonb;
    m  numeric;
    kx numeric;
begin
    if j is null then return 0; end if;
    k := j -> 'kill';
    m := least(greatest(coalesce(p_mobs, 0), 0), public._at(j -> 'cap', p_r.diff), floor(greatest(coalesce(p_t, 0), 0) * public._at(j -> 'mps', p_r.diff)));
    kx := (m * (k ->> 'mob')::numeric + p_r.elites * (k ->> 'elite')::numeric + p_r.kings * (k ->> 'king')::numeric + p_r.lords * (k ->> 'lord')::numeric)
        * public._at(j -> 'df', p_r.diff);
    -- 章節倍率 dg.jm（v17 起；沒有設定 = 1，正式設定不受影響）
    return floor((kx + case when p_won then public._at(j -> 'clear', p_r.diff) else 0 end) * coalesce((j ->> 'rate')::numeric, 1)
        * coalesce((p_cfg -> 'dg' -> p_r.dungeon ->> 'jm')::numeric, 1))::integer;
end $$;
commit;
