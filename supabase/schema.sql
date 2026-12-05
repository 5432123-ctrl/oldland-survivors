-- OLDLAND Survivors — 帳號後台（Supabase / Postgres）
-- 這份檔案是整個後台的定義，可以重複執行（idempotent）。在「OLDLAND Survivors 專用」的 Supabase 專案的 SQL Editor 貼上執行。
-- 不要在其他專案（例如自由人主站）執行。
--
-- 設計：
--   * 登入交給 Supabase Auth（Google）。auth.users 是帳號本體，這裡只放遊戲資料。
--   * 用戶端只有 publishable key，所有資料表都開 RLS，而且「沒有任何寫入 policy」：
--     寫入一律走下面的 security definer 函式，由函式檢查身分、停權、資料大小與版本。
--   * 角色（player / tester / gm）只存在 profiles.role，玩家自己改不到；存檔裡的同名欄位一律無效。
--   * 存檔是一份 jsonb（就是遊戲原本的 localStorage 存檔），用 rev 做樂觀鎖，避免兩台裝置互相蓋掉。
--   * 遊戲邏輯目前在用戶端執行，所以伺服器擋的是「改別人的資料、改自己的權限、塞爆資料庫」，
--     擋不了「改自己的金幣」。之後要做排行榜獎勵或交易，再把結算搬到 Edge Function。

-- ───────────────────────── tables ─────────────────────────
create table if not exists public.profiles (
    id         uuid primary key references auth.users (id) on delete cascade,
    role       text not null default 'player' check (role in ('player', 'tester', 'gm')),
    banned     boolean not null default false,
    note       text,
    created_at timestamptz not null default now(),
    last_seen  timestamptz not null default now()
);

create table if not exists public.saves (
    user_id    uuid primary key references auth.users (id) on delete cascade,
    data       jsonb not null,
    rev        integer not null default 1,
    updated_at timestamptz not null default now()
);

-- 存檔備份：每人每天第一次存檔前留一份、被「用這台裝置的進度覆蓋」或 GM 改檔前也留一份。每人最多留 12 份。
create table if not exists public.save_backups (
    id         bigint generated always as identity primary key,
    user_id    uuid not null references auth.users (id) on delete cascade,
    data       jsonb not null,
    rev        integer not null,
    reason     text not null,
    created_at timestamptz not null default now()
);
create index if not exists save_backups_user on public.save_backups (user_id, created_at desc);

-- 營運紀錄：誰在什麼時候改了誰的權限／停權／存檔
create table if not exists public.audit_log (
    id     bigint generated always as identity primary key,
    actor  uuid,
    action text not null,
    target uuid,
    detail jsonb,
    at     timestamptz not null default now()
);

-- 預先授權：對方還沒登入過也能先指定角色，第一次登入時自動套用（只在建立 profile 的那一刻套用一次）
create table if not exists public.role_grants (
    email      text primary key,
    role       text not null check (role in ('player', 'tester', 'gm')),
    created_at timestamptz not null default now()
);

alter table public.role_grants  enable row level security;
alter table public.profiles     enable row level security;
alter table public.saves        enable row level security;
alter table public.save_backups enable row level security;
alter table public.audit_log    enable row level security;

-- ───────────────────────── helpers ─────────────────────────
create or replace function public.is_gm() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'gm' and not banned)
$$;

-- 只有讀取 policy；沒有 insert / update / delete policy = 用戶端不能直接寫
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated using (id = auth.uid() or public.is_gm());
drop policy if exists saves_read on public.saves;
create policy saves_read on public.saves for select to authenticated using (user_id = auth.uid() or public.is_gm());
drop policy if exists backups_read on public.save_backups;
create policy backups_read on public.save_backups for select to authenticated using (public.is_gm());
drop policy if exists audit_read on public.audit_log;
create policy audit_read on public.audit_log for select to authenticated using (public.is_gm());

revoke all on public.profiles, public.saves, public.save_backups, public.audit_log, public.role_grants from anon, authenticated; -- role_grants 沒有 policy 也沒有 grant：只有後台工具讀寫
grant select on public.profiles, public.saves, public.save_backups, public.audit_log to authenticated;

create or replace function public._backup_save(p_user uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
    insert into public.save_backups (user_id, data, rev, reason)
        select user_id, data, rev, p_reason from public.saves where user_id = p_user;
    delete from public.save_backups where user_id = p_user and id not in
        (select id from public.save_backups where user_id = p_user order by created_at desc, id desc limit 12);
end $$;

-- ───────────────────────── player API ─────────────────────────
-- 登入後呼叫一次：建立 profile（第一次）、更新最後上線時間，回傳角色與雲端存檔。
create or replace function public.account_bootstrap() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    insert into public.profiles (id, role)
        select uid, coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid), 'player')
        on conflict (id) do nothing;
    update public.profiles set last_seen = now() where id = uid returning * into p;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at);
end $$;

-- 寫入存檔。p_rev 是用戶端手上的版本：和伺服器一致才寫入（rev + 1），不一致回傳 conflict 與伺服器上的版本。
-- p_force = true：使用者明確選擇「用這台裝置的進度覆蓋雲端」，先備份再覆蓋。
create or replace function public.save_put(p_data jsonb, p_rev integer, p_force boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
    d   jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'banned', true); end if;
    if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'bad save' using errcode = '22023'; end if;
    if octet_length(p_data::text) > 131072 then raise exception 'save too large' using errcode = '22023'; end if;
    if jsonb_typeof(p_data -> 'gold') is distinct from 'number' or (p_data ->> 'gold')::numeric < 0 or (p_data ->> 'gold')::numeric > 1e12 then
        raise exception 'bad save' using errcode = '22023';
    end if;
    d := p_data - 'tester' - 'role' - 'migrated';   -- 權限只看 profiles.role

    select * into s from public.saves where user_id = uid for update;
    if not found then
        insert into public.saves (user_id, data, rev) values (uid, d, 1);
        return jsonb_build_object('ok', true, 'rev', 1);
    end if;
    if s.rev <> p_rev and not p_force then
        return jsonb_build_object('ok', false, 'conflict', true, 'rev', s.rev, 'data', s.data);
    end if;
    if p_force then
        perform public._backup_save(uid, 'overwrite');
    elsif not exists (select 1 from public.save_backups where user_id = uid and created_at > now() - interval '20 hours') then
        perform public._backup_save(uid, 'daily');
    end if;
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
end $$;

-- ───────────────────────── GM API ─────────────────────────
create or replace function public.gm_list_players(p_search text default '', p_limit integer default 50, p_offset integer default 0)
returns table (id uuid, email text, role text, banned boolean, name text, gold numeric, wins numeric, best numeric, rev integer, updated_at timestamptz, last_seen timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return query
        select p.id, u.email::text, p.role, p.banned, s.data ->> 'name',
               (s.data ->> 'gold')::numeric, (s.data ->> 'wins')::numeric, (s.data ->> 'best')::numeric,
               s.rev, s.updated_at, p.last_seen, p.created_at
        from public.profiles p
        join auth.users u on u.id = p.id
        left join public.saves s on s.user_id = p.id
        where coalesce(p_search, '') = ''
           or u.email ilike '%' || p_search || '%'
           or (s.data ->> 'name') ilike '%' || p_search || '%'
        order by (p.role = 'gm') desc, (p.role = 'tester') desc, p.last_seen desc
        limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0);
end $$;

create or replace function public.gm_set_role(p_user uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare old text;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_role not in ('player', 'tester', 'gm') then raise exception 'bad role' using errcode = '22023'; end if;
    if p_user = auth.uid() then raise exception 'cannot change your own role' using errcode = '42501'; end if; -- 避免把自己降級後沒有 GM
    select role into old from public.profiles where id = p_user for update;
    if not found then raise exception 'no such player' using errcode = '22023'; end if;
    update public.profiles set role = p_role where id = p_user;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'set_role', p_user, jsonb_build_object('from', old, 'to', p_role));
    return jsonb_build_object('ok', true, 'role', p_role);
end $$;

create or replace function public.gm_set_banned(p_user uuid, p_banned boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_user = auth.uid() then raise exception 'cannot ban yourself' using errcode = '42501'; end if;
    update public.profiles set banned = coalesce(p_banned, false) where id = p_user;
    if not found then raise exception 'no such player' using errcode = '22023'; end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'set_banned', p_user, jsonb_build_object('banned', coalesce(p_banned, false)));
    return jsonb_build_object('ok', true, 'banned', coalesce(p_banned, false));
end $$;

-- 函式預設任何人都能執行：收回，只開給登入的使用者（內部函式不開）
revoke execute on function public.is_gm(), public._backup_save(uuid, text), public.account_bootstrap(), public.save_put(jsonb, integer, boolean),
    public.gm_list_players(text, integer, integer), public.gm_set_role(uuid, text), public.gm_set_banned(uuid, boolean) from public, anon;
grant execute on function public.is_gm(), public.account_bootstrap(), public.save_put(jsonb, integer, boolean),
    public.gm_list_players(text, integer, integer), public.gm_set_role(uuid, text), public.gm_set_banned(uuid, boolean) to authenticated;

-- ───────────────────────── 第一位 GM ─────────────────────────
-- 第一位 GM 沒有人可以替他授權，要在 SQL Editor 手動執行一次：
--   已經登入過遊戲：update public.profiles set role = 'gm' where id = (select id from auth.users where email = '你的 Google 信箱');
--   還沒登入過：    insert into public.role_grants (email, role) values ('你的 Google 信箱', 'gm') on conflict (email) do update set role = excluded.role;
-- 之後的 GM／測試玩家都可以在遊戲裡的「GM 管理」面板授權。
