-- 競技場：Beta 開發服專用的「重置今天的挑戰次數」（給測試用；內測服與公開測試服呼叫會被拒絕）。
-- 只新增一個函式，不動資料表與既有函式；可以重複套用。還原：drop function if exists public.pvp_test_reset();
begin;
-- 測試環境專用：把自己今天的挑戰次數歸零（Beta 開發服才有；內測服、公開測試服一律拒絕）。
-- 只刪自己今天在 Beta 的那一列次數紀錄；排名、戰績、每週場次、獎勵與戰鬥紀錄都不動。
-- 回傳 { ok: true, left } 或 { ok: false, reason: env（不是測試環境）｜off｜banned }
create or replace function public.pvp_test_reset() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    ev   text := public._soul_env();
    dayn integer := public._pvp_num(public._pvp_cfg(), 'day', 5, 0, 100)::integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if ev is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'env'); end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._pvp_role_ok(ev, p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    delete from public.pvp_day d where d.env = 'beta' and d.user_id = uid and d.day = public._today();
    return jsonb_build_object('ok', true, 'left', dayn);
end $$;

revoke all on function public.pvp_test_reset() from public, anon, authenticated;
grant execute on function public.pvp_test_reset() to authenticated;
commit;
