-- OLDLAND Survivors 資料庫更新：副本節奏加速（Beta）。由 tools/gen-patch-pace.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或設定：
--   一場的 JOB 經驗再乘章節倍率 dg.jm（沒有設定 = 1）。正式設定（loot v15）沒有 jm，正式服行為完全不變；只有測試設定（loot_beta v17）的亡骨墓穴是 1.1。
--   變更的函式：_job_run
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
