-- OLDLAND Survivors 資料庫更新：魂魄的 JOB 經驗加成（2026-12-13，Beta）。由 tools/gen-patch-soulxp.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 變更 public._job_run：入體的魂魄（runs.tf）依品質乘上設定的 tf.jx[品質] %。設定沒有 tf.jx（正式設定 loot 在公開前沒有）= 不加成。
-- 不改任何存檔、帳號、設定或權限。回退：執行 supabase/patch-soulxp-rollback.sql。
begin;
create or replace function public._job_run(p_r public.runs, p_mobs integer, p_t numeric, p_won boolean, p_cfg jsonb) returns integer
language plpgsql immutable set search_path = '' as $$
declare
    j  jsonb := p_cfg -> 'job';
    k  jsonb;
    m  numeric;
    kx numeric;
    sx numeric := 1;
begin
    if j is null then return 0; end if;
    -- 魂魄的 JOB 經驗加成（2026-12-13，Beta）：這一場入體的魂魄（runs.tf，tf_run_start 扣過招魂幡才寫入）依品質乘上 tf.jx[品質] %。
    --   設定沒有 tf.jx（正式設定在公開前沒有）= 不加成；不認得的魂魄 = 不加成
    if p_r.tf is not null and jsonb_typeof(p_cfg -> 'tf' -> 'jx') = 'array' and p_cfg -> 'tf' -> 'forms' ? p_r.tf then
        sx := 1 + greatest(coalesce(public._at(p_cfg -> 'tf' -> 'jx', coalesce((p_cfg -> 'tf' -> 'forms' -> p_r.tf ->> 'q')::integer, 0)), 0), 0) / 100;
    end if;
    k := j -> 'kill';
    m := least(greatest(coalesce(p_mobs, 0), 0), public._at(j -> 'cap', p_r.diff), floor(greatest(coalesce(p_t, 0), 0) * public._at(j -> 'mps', p_r.diff)));
    kx := (m * (k ->> 'mob')::numeric + p_r.elites * (k ->> 'elite')::numeric + p_r.kings * (k ->> 'king')::numeric + p_r.lords * (k ->> 'lord')::numeric)
        * public._at(j -> 'df', p_r.diff);
    -- 章節倍率 dg.jm（v17 起；沒有設定 = 1，正式設定不受影響）
    return floor((kx + case when p_won then public._at(j -> 'clear', p_r.diff) else 0 end) * coalesce((j ->> 'rate')::numeric, 1)
        * coalesce((p_cfg -> 'dg' -> p_r.dungeon ->> 'jm')::numeric, 1) * sx)::integer;
end $$;
commit;
