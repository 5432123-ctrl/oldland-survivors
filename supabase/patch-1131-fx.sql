-- v1.13.1 鐵匠鋪強化特效・結果核對（由 tools/gen-patch-v1131.mjs 產生，請勿手動修改）
-- 新增一個只讀函式 enh_fx_ok：別的玩家在村莊看到你的強化成功／失敗特效之前，先用它核對最近 12 秒的強化紀錄（bless_log；舊路徑 audit_log）。
-- 不改任何既有函式、資料表或資料。可以重複執行。不重啟、不停止進場、不改 min_v。舊版用戶端不會呼叫它。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.1 鐵匠鋪強化特效：結果核對', true);
create or replace function public.enh_fx_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 20 then '[]'::jsonb
        else coalesce((select jsonb_agg(case when jsonb_typeof(x) = 'array' and length(coalesce(x ->> 0, '')) between 1 and 20 and coalesce(x ->> 1, '') in ('2', '3', '4') then
                coalesce((select exists (select 1 from public.bless_log l where l.user_id = p.id and l.at > now() - interval '12 seconds' and l.src = 'save' and l.ev = 'enh'
                                 and (x ->> 1) = case when l.ok then '2' when l.mode = 'b' then '4' else '3' end)
                              or exists (select 1 from public.audit_log a where a.target = p.id and a.actor = p.id and a.action = 'enhance' and a.at > now() - interval '12 seconds'
                                 and (x ->> 1) = case when (a.detail ->> 'success')::boolean then '2' when a.detail ->> 'mode' = 'b' then '4' else '3' end)
                          from public.profiles p where lower(p.name) = lower(x ->> 0)), false)
                else false end order by i)
            from jsonb_array_elements(case when jsonb_typeof(p_q) = 'array' then p_q else '[]'::jsonb end) with ordinality t(x, i)), '[]'::jsonb) end
$$;
revoke execute on function public.enh_fx_ok(jsonb) from public, anon, authenticated;
grant execute on function public.enh_fx_ok(jsonb) to authenticated;
commit;
