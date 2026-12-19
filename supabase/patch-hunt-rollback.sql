-- OLDLAND Survivors 資料庫還原：自動狩獵・冒險者月卡。由 tools/gen-patch-hunt.mjs 產生，請勿手動修改。可重複執行。
-- 兩站關閉、移除自動狩獵與月卡的函式（用戶端呼叫會失敗 → 入口不顯示，手動出征不受影響）。
-- 保留：資料表 hunt_acct／hunt_day／hunt_runs／mcard_log 與設定 'hunt'（月卡期限、已領紀錄不刪，之後重新套用會接續）、loot 設定裡的 mcard（維持受管制）、
--   _asset_check、_bl_keep、_bl_owe、gm_mail_send（新版）：玩家身上還沒用的月卡不會被舊版用戶端弄丟、月卡不能亂寄、已發的每日鑽石不會被當成異常。
begin;
select set_config('ol.reason', 'T-K01 自動狩獵與冒險者月卡：還原', true);
create or replace function public.gm_ops_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('now', now(), 'ops', (select gc.v from public.game_config gc where gc.k = 'ops'),
        'feats', '["dungeon","raid","market","enhance","shop","mail","soul","wh","job","voice","chat"]'::jsonb, -- v1.18.2：可以個別暫停的功能（順序＝畫面上的順序）
        'maint', jsonb_build_object('prod', public._maint_row('prod'), 'beta', public._maint_row('beta')), -- v1.18.2：進行中或下一次的停機維護
        'rs_prod', coalesce((select (gc.v ->> 'prod')::boolean from public.game_config gc where gc.k = 'restart'), false),
        'rules', jsonb_build_object('assets', (select jsonb_build_object('lucky', gc.v -> 'lucky', 'q3_hi', gc.v -> 'q3_hi', 'q4_hi', gc.v -> 'q4_hi', 'gold_hi', gc.v -> 'gold_hi', 'keep_days', gc.v -> 'keep_days', 'rule_ver', coalesce(gc.v -> 'rule_ver', '1'::jsonb)) from public.game_config gc where gc.k = 'assets'),
            'stall', (select jsonb_build_object('hi_min', gc.v -> 'hi_min', 'hi_x', gc.v -> 'hi_x') from public.game_config gc where gc.k = 'stall')),
        'dgs', coalesce((select jsonb_agg(x.k order by x.k) from jsonb_object_keys(coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb)) x(k)), '[]'::jsonb),
        'runs', (select jsonb_build_object('open', count(*), 'live', count(*) filter (where r.started_at > now() - interval '2 hours')) from public.runs r where r.settled_at is null),
        'events', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (select e.id, e.at, e.site, e.kind, e.sev, e.title, e.detail, e.nstate, coalesce(p.name, e.actor_kind) as by
            from public.ops_events e left join public.profiles p on p.id = e.actor where e.kind in ('emergency', 'resume', 'pause', 'maint') order by e.id desc limit 20) z), '[]'::jsonb));
end $$;

update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'::jsonb), '{unl}', '{"prod":"off","beta":"off"}'::jsonb) where k = 'hunt';
drop function if exists public._hunt_cfg();
drop function if exists public._hunt_charge(p_run uuid, p_secs integer);
drop function if exists public._hunt_close(p_uid uuid);
drop function if exists public._hunt_el(p_at timestamp with time zone, p_run uuid);
drop function if exists public._hunt_env(p_role text);
drop function if exists public._hunt_mode(p_c jsonb, p_k text, p_role text, p_env text);
drop function if exists public._hunt_view(p_uid uuid, p_role text, p_env text);
drop function if exists public.gm_hunt_cfg(p_patch jsonb, p_reason text);
drop function if exists public.gm_hunt_get(p_user uuid);
drop function if exists public.gm_hunt_set(p_user uuid, p_env text, p_patch jsonb, p_reason text);
drop function if exists public.hunt_report(p_run uuid, p_secs integer);
drop function if exists public.hunt_run_start(p_dungeon text, p_diff integer, p_cls text, p_form text, p_rev integer, p_key text);
drop function if exists public.hunt_state();
drop function if exists public.mcard_daily(p_rev integer);
drop function if exists public.mcard_use(p_rev integer, p_k text);
commit;
