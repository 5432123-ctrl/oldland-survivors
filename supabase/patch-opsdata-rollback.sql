-- 還原 patch-opsdata.sql（營運數據接口 v1）：由 tools/gen-patch-opsdata.mjs 產生，不要手改。
-- 改過的函式換回 origin/main 的版本；移除 ops_reader、兩個營運函式、account_ref、seen_day 與 profiles 的三個歸因欄位。
-- 注意：會刪除已經記錄的玩家來源與每日登入紀錄（統計資料，不影響存檔與資產）。只想停止營運部連線時，不要跑這份，改用：alter role ops_reader nologin;
begin;
create or replace function public.account_bootstrap() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
    gst boolean := public._is_guest(uid);
    nw  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    -- v1.18.3：角色名單只認「已驗證」的信箱（Google 登入一定已驗證）；避免有人用未驗證的信箱註冊或改信箱冒用名單上的身分
    insert into public.profiles (id, role, guest)
        select uid, coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid and u.email_confirmed_at is not null), 'player'), gst
        on conflict (id) do nothing;
    get diagnostics nw = row_count;
    select * into p from public.profiles where id = uid for update;
    -- 帳號數監控（防止匿名帳號被大量建立）：每日新帳號（依登入方式）與訪客綁定 Google 的次數，只在狀態改變時寫一次
    if nw > 0 then perform public._econ(uid, jsonb_build_object(case when gst then 'acct_new|guest' else 'acct_new|google' end, 1));
    elsif p.guest is distinct from gst then
        if p.guest and not gst then
            perform public._econ(uid, jsonb_build_object('acct_link|google', 1));
            insert into public.audit_log (actor, action, target, detail) values (uid, 'link_google', uid, '{}'::jsonb);
            -- 綁定的 Google 信箱在角色名單（role_grants）上：和用 Google 直接登入的人一樣套用
            if p.role = 'player' then
                update public.profiles set role = coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid and u.email_confirmed_at is not null), 'player') where id = uid;
            end if;
        end if;
    end if;
    update public.profiles set last_seen = now(), guest = gst where id = uid returning * into p;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb));
end $$;

create or replace function public._asset_prune() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    a   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    n1  integer; n2 integer; n3 integer := 0; n4 integer := 0;
begin
    delete from public.asset_log al where al.at < now() - make_interval(days => coalesce((a ->> 'keep_days')::integer, 90)) and coalesce(al.q, 0) <= 1 and al.ev not in ('recall', 'return');
    get diagnostics n1 = row_count;
    delete from public.asset_flags af where af.state = 'ok' and af.sev = 1 and af.last_at < now() - interval '180 days';
    get diagnostics n2 = row_count;
    if to_regclass('public.play_day') is not null then delete from public.play_day pd where pd.day < (now() at time zone 'Asia/Taipei')::date - 400; get diagnostics n3 = row_count; end if;
    if to_regclass('public.ops_events') is not null then delete from public.ops_events oe where oe.state = 'closed' and oe.sev <= 1 and oe.last_at < now() - interval '365 days'; get diagnostics n4 = row_count; end if;
    return jsonb_build_object('asset_log', n1, 'flags', n2, 'play_day', n3, 'events', n4);
end $$;

do $$ begin
    if exists (select 1 from pg_roles where rolname = 'ops_reader') then
        execute 'revoke all on schema public from ops_reader';
        execute 'drop owned by ops_reader';
        execute 'drop role ops_reader';
    end if;
end $$;
drop function if exists public.account_ref(text, jsonb);
drop function if exists public.ops_snapshot();
drop function if exists public.ops_attribution();
drop table if exists public.seen_day;
alter table public.profiles drop column if exists ref, drop column if exists utm, drop column if exists ref_at;
commit;
notify pgrst, 'reload schema';
