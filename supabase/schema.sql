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

-- 角色名稱：帳號的角色名稱全服唯一（不分大小寫），由 claim_name 設定，存檔裡的 name 一律以這裡為準
alter table public.profiles add column if not exists name text;
create unique index if not exists profiles_name_key on public.profiles (lower(name));

-- 名稱字詞清單（和 src/names.js 的 BAD / RESERVED 同一份）
create table if not exists public.banned_words (
    word text primary key,
    kind text not null check (kind in ('bad', 'reserved'))
);
insert into public.banned_words (word, kind) values ('幹你', 'bad'), ('幹妳', 'bad'), ('幹您', 'bad'), ('幹拎', 'bad'), ('幹林', 'bad'), ('干你', 'bad'), ('操你', 'bad'), ('操妳', 'bad'), ('肏', 'bad'), ('屌', 'bad'), ('屄', 'bad'), ('雞巴', 'bad'), ('鸡巴', 'bad'), ('機巴', 'bad'), ('机巴', 'bad'), ('雞掰', 'bad'), ('機掰', 'bad'), ('鸡掰', 'bad'), ('雞歪', 'bad'), ('機歪', 'bad'), ('懶趴', 'bad'), ('懒趴', 'bad'), ('卵葩', 'bad'), ('懶覺', 'bad'), ('婊', 'bad'), ('賤人', 'bad'), ('贱人', 'bad'), ('賤貨', 'bad'), ('贱货', 'bad'), ('妓女', 'bad'), ('去死', 'bad'), ('他媽', 'bad'), ('他妈', 'bad'), ('你媽', 'bad'), ('你妈', 'bad'), ('妳媽', 'bad'), ('媽的', 'bad'), ('妈的', 'bad'), ('馬的', 'bad'), ('白癡', 'bad'), ('白痴', 'bad'), ('智障', 'bad'), ('腦殘', 'bad'), ('脑残', 'bad'), ('王八', 'bad'), ('混蛋', 'bad'), ('狗娘', 'bad'), ('傻逼', 'bad'), ('傻屄', 'bad'), ('傻比', 'bad'), ('煞筆', 'bad'), ('傻b', 'bad'), ('三小', 'bad'), ('靠北', 'bad'), ('靠杯', 'bad'), ('靠腰', 'bad'), ('靠夭', 'bad'), ('淫', 'bad'), ('色情', 'bad'), ('陰莖', 'bad'), ('阴茎', 'bad'), ('陰道', 'bad'), ('阴道', 'bad'), ('強姦', 'bad'), ('强奸', 'bad'), ('強暴', 'bad'), ('强暴', 'bad'), ('做愛', 'bad'), ('做爱', 'bad'), ('性交', 'bad'), ('自慰', 'bad'), ('口交', 'bad'), ('肛交', 'bad'), ('屁眼', 'bad'), ('吸毒', 'bad'), ('毒品', 'bad'), ('納粹', 'bad'), ('纳粹', 'bad'), ('希特勒', 'bad'), ('fuck', 'bad'), ('fuk', 'bad'), ('shit', 'bad'), ('bitch', 'bad'), ('cunt', 'bad'), ('asshole', 'bad'), ('bastard', 'bad'), ('whore', 'bad'), ('slut', 'bad'), ('pussy', 'bad'), ('penis', 'bad'), ('vagina', 'bad'), ('porn', 'bad'), ('rape', 'bad'), ('nigger', 'bad'), ('nigga', 'bad'), ('faggot', 'bad'), ('retard', 'bad'), ('nazi', 'bad'), ('hitler', 'bad'), ('motherf', 'bad'), ('wtf', 'bad'), ('stfu', 'bad'), ('管理員', 'reserved'), ('管理员', 'reserved'), ('管理者', 'reserved'), ('官方', 'reserved'), ('客服', 'reserved'), ('系統', 'reserved'), ('系统', 'reserved'), ('營運', 'reserved'), ('运营', 'reserved'), ('公告', 'reserved'), ('測試員', 'reserved'), ('测试员', 'reserved'), ('奧蘭德', 'reserved'), ('巴洛克', 'reserved'), ('葛倫', 'reserved'), ('雷恩', 'reserved'), ('莉娜', 'reserved'), ('admin', 'reserved'), ('system', 'reserved'), ('moderator', 'reserved'), ('official', 'reserved'), ('oldland', 'reserved'), ('support', 'reserved')
    on conflict (word) do update set kind = excluded.kind;

alter table public.banned_words enable row level security;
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

revoke all on public.profiles, public.saves, public.save_backups, public.audit_log, public.role_grants, public.banned_words from anon, authenticated; -- role_grants 沒有 policy 也沒有 grant：只有後台工具讀寫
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
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at);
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
    if p.name is not null then d := jsonb_set(d, '{name}', to_jsonb(p.name)); end if; -- 名稱只能透過 claim_name 改

    select * into s from public.saves where user_id = uid for update;
    if not found then
        insert into public.saves (user_id, data, rev) values (uid, public._enh_clamp(d, '{}'::jsonb), 1);
        return jsonb_build_object('ok', true, 'rev', 1);
    end if;
    if s.rev <> p_rev and not p_force then
        return jsonb_build_object('ok', false, 'conflict', true, 'rev', s.rev, 'data', s.data);
    end if;
    d := public._enh_clamp(d, s.data); -- 強化等級只能由 enhance_item 提高
    if p_force then
        perform public._backup_save(uid, 'overwrite');
    elsif not exists (select 1 from public.save_backups where user_id = uid and created_at > now() - interval '20 hours') then
        perform public._backup_save(uid, 'daily');
    end if;
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
end $$;

-- ───────────────────────── 角色名稱 ─────────────────────────
-- 回傳名稱的問題代碼，null = 可以使用。規則和 src/names.js 的 check() 相同。
create or replace function public.name_problem(p_name text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
    n  text := normalize(btrim(coalesce(p_name, '')), NFKC);
    lo text := lower(n);
    w  integer;
begin
    if n = '' then return 'empty'; end if;
    if n ~ '\s' then return 'space'; end if;
    if n !~ '^[A-Za-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+$' then return 'charset'; end if;
    w := length(n) + length(regexp_replace(n, '[^\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]', '', 'g'));
    if w < 4 then return 'short'; end if;
    if w > 14 then return 'long'; end if;
    if n ~ '^[0-9]+$' then return 'digits'; end if;
    if lo ~ '^gm' or lo ~ 'gm$' then return 'gm'; end if;
    if exists (select 1 from public.banned_words b where b.kind = 'reserved' and position(b.word in lo) > 0) then return 'reserved'; end if;
    if exists (select 1 from public.banned_words b where b.kind = 'bad' and (position(b.word in lo) > 0 or position(b.word in translate(lo, '0134578', 'oieastb')) > 0)) then return 'bad'; end if;
    return null;
end $$;

-- 設定自己的角色名稱（只能設定一次；之後改名要找 GM）。回傳 { ok, name } 或 { ok: false, reason: 問題代碼 | taken | named | banned }
create or replace function public.claim_name(p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    n    text := normalize(btrim(coalesce(p_name, '')), NFKC);
    prob text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid for update;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p.name = n then return jsonb_build_object('ok', true, 'name', n); end if;
    if p.name is not null then return jsonb_build_object('ok', false, 'reason', 'named'); end if; -- 之後改名要用更名卷軸（rename_with_item）
    prob := public.name_problem_for(n, p.role);
    if prob is not null then return jsonb_build_object('ok', false, 'reason', prob); end if;
    begin
        update public.profiles set name = n where id = uid;
    exception when unique_violation then
        return jsonb_build_object('ok', false, 'reason', 'taken');
    end;
    update public.saves set data = jsonb_set(data, '{name}', to_jsonb(n)) where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'claim_name', uid, jsonb_build_object('name', n));
    return jsonb_build_object('ok', true, 'name', n);
end $$;

-- 依角色檢查名稱：GM 不受命名規則限制（可用 GM 字樣、保留字、符號、空白），只擋空白名稱、超過 20 字、控制字元；其他人走 name_problem
create or replace function public.name_problem_for(n text, p_role text) returns text
language sql immutable set search_path = '' as $$
    select case when p_role = 'gm' then
        case when n = '' then 'empty' when char_length(n) > 20 then 'long' when n ~ '[[:cntrl:]]' then 'charset' end
    else public.name_problem(n) end
$$;

-- 用更名卷軸改名：伺服器從雲端存檔扣掉一張卷軸並改名，一次完成。
-- p_rev 必須是用戶端目前的存檔版本（用戶端先把待上傳的進度送出再呼叫），不一致回 stale。
create or replace function public.rename_with_item(p_name text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    n    text := normalize(btrim(coalesce(p_name, '')), NFKC);
    prob text;
    d    jsonb;
    r    integer;
    idx  integer;
    cnt  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid for update;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p.name is null then return jsonb_build_object('ok', false, 'reason', 'unnamed'); end if;
    if p.name = n then return jsonb_build_object('ok', false, 'reason', 'same'); end if;
    prob := public.name_problem_for(n, p.role);
    if prob is not null then return jsonb_build_object('ok', false, 'reason', prob); end if;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    select e.i - 1 into idx from jsonb_array_elements(coalesce(d -> 'bag', '[]'::jsonb)) with ordinality as e(v, i)
        where jsonb_typeof(e.v) = 'object' and e.v ->> 'k' = 'rename' order by e.i limit 1;
    if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    begin
        update public.profiles set name = n where id = uid;
    exception when unique_violation then
        return jsonb_build_object('ok', false, 'reason', 'taken');
    end;
    cnt := coalesce((d -> 'bag' -> idx ->> 'n')::integer, 1);
    if cnt > 1 then d := jsonb_set(d, array['bag', idx::text, 'n'], to_jsonb(cnt - 1));
    else d := jsonb_set(d, array['bag', idx::text], 'null'::jsonb); end if;
    d := jsonb_set(d, '{name}', to_jsonb(n));
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'rename_item', uid, jsonb_build_object('from', p.name, 'to', n));
    return jsonb_build_object('ok', true, 'name', n, 'rev', r + 1);
end $$;

-- ───────────────────────── GM API ─────────────────────────
create or replace function public.gm_list_players(p_search text default '', p_limit integer default 50, p_offset integer default 0)
returns table (id uuid, email text, role text, banned boolean, name text, gold numeric, wins numeric, best numeric, rev integer, updated_at timestamptz, last_seen timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return query
        select p.id, u.email::text, p.role, p.banned, coalesce(p.name, s.data ->> 'name'),
               (s.data ->> 'gold')::numeric, (s.data ->> 'wins')::numeric, (s.data ->> 'best')::numeric,
               s.rev, s.updated_at, p.last_seen, p.created_at
        from public.profiles p
        join auth.users u on u.id = p.id
        left join public.saves s on s.user_id = p.id
        where coalesce(p_search, '') = ''
           or u.email ilike '%' || p_search || '%'
           or coalesce(p.name, s.data ->> 'name') ilike '%' || p_search || '%'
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

-- GM 改名（處理不當名稱用）。同樣檢查名稱規則與唯一性；對方下次存檔或重新整理後生效。
create or replace function public.gm_rename(p_user uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    n    text := normalize(btrim(coalesce(p_name, '')), NFKC);
    old  text;
    prob text;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    prob := public.name_problem(n);
    if prob is not null then return jsonb_build_object('ok', false, 'reason', prob); end if;
    select name into old from public.profiles where id = p_user for update;
    if not found then raise exception 'no such player' using errcode = '22023'; end if;
    begin
        update public.profiles set name = n where id = p_user;
    exception when unique_violation then
        return jsonb_build_object('ok', false, 'reason', 'taken');
    end;
    update public.saves set data = jsonb_set(data, '{name}', to_jsonb(n)), rev = rev + 1, updated_at = now() where user_id = p_user;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'rename', p_user, jsonb_build_object('from', old, 'to', n));
    return jsonb_build_object('ok', true, 'name', n);
end $$;

-- ───────────────────────── 最速通關紀錄 ─────────────────────────
-- 每個帳號在每個副本・難度只留自己最快的一筆（秒數＝從出征到討伐終局王）。討伐委託視窗顯示每個副本・難度的第一名。
-- 和其他資料一樣是用戶端回報，擋得住亂寫別人的紀錄與不合理的數值，擋不住改過的用戶端；之後要發獎勵再把結算搬到伺服器。
create table if not exists public.clear_records (
    dungeon text not null,
    diff    smallint not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    secs    integer not null,
    cls     text,
    at      timestamptz not null default now(),
    primary key (dungeon, diff, user_id)
);
alter table public.clear_records enable row level security;
revoke all on public.clear_records from anon, authenticated;

create or replace function public.submit_clear(p_dungeon text, p_diff integer, p_secs integer, p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if p.id is null or p.banned then raise exception 'not allowed' using errcode = '42501'; end if;
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 or p_secs is null or p_secs not between 60 and 7200 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    insert into public.clear_records as r (dungeon, diff, user_id, secs, cls) values (p_dungeon, p_diff, uid, p_secs, left(coalesce(p_cls, ''), 12))
        on conflict (dungeon, diff, user_id) do update set secs = excluded.secs, cls = excluded.cls, at = now() where excluded.secs < r.secs;
    return jsonb_build_object('ok', true);
end $$;

-- 每個副本・難度的第一名：{ "goblin@0": { n: 名稱, t: 秒數, c: 職業 }, … }。不用登入也能讀（訪客也看得到紀錄）。
create or replace function public.dungeon_records() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from (
        select distinct on (r.dungeon, r.diff) r.dungeon || '@' || r.diff as k, jsonb_build_object('n', p.name, 't', r.secs, 'c', r.cls) as v
        from public.clear_records r join public.profiles p on p.id = r.user_id
        where not p.banned and p.name is not null
        order by r.dungeon, r.diff, r.secs, r.at
    ) x;
$$;
revoke execute on function public.submit_clear(text, integer, integer, text), public.dungeon_records() from public, anon;
grant execute on function public.submit_clear(text, integer, integer, text) to authenticated;
grant execute on function public.dungeon_records() to anon, authenticated;

-- ───────────────────────── 裝備強化 ─────────────────────────
-- 帳號玩家的強化一律由伺服器擲骰：扣金幣、扣強化石、成功提高強化等級、失敗刪除裝備，一次寫進雲端存檔。
-- save_put 會把用戶端送來的強化等級限制在「雲端存檔裡同一件裝備（同 u、同 k）原本的等級」以內，
-- 所以改用戶端、改存檔都無法憑空提高強化等級，也無法把強化失敗的結果重骰。
-- 數值和 src/game.js 的 ENH_* 表相同，改的時候兩邊一起改。

-- 能強化的裝備：k = 道具 key（src/game.js 的 ITEMS），kind = weapon / armor。新增可強化的裝備時要加進來。
create table if not exists public.enh_items (
    k    text primary key,
    kind text not null check (kind in ('weapon', 'armor'))
);
alter table public.enh_items enable row level security;
revoke all on public.enh_items from anon, authenticated;
insert into public.enh_items (k, kind) values ('t_blade', 'weapon'), ('t_guard', 'armor')
    on conflict (k) do update set kind = excluded.kind;

-- 新存檔 p_new 裡每件裝備的強化等級 e，不得超過舊存檔 p_old 裡同一件（u 與 k 都相同）的等級；找不到、或同一個 u 出現第二次，就歸零。
create or replace function public._enh_clamp(p_new jsonb, p_old jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    prev jsonb := '{}'::jsonb; -- u → { k, e }
    seen jsonb := '{}'::jsonb;
    v    jsonb;
    o    jsonb;
    i    integer;
    key  text;
    e    integer;
    ok   integer;
begin
    if jsonb_typeof(p_new) <> 'object' then return p_new; end if;
    for v in
        select a.x from jsonb_array_elements(case when jsonb_typeof(p_old -> 'bag') = 'array' then p_old -> 'bag' else '[]'::jsonb end) a(x)
        union all
        select b.x from jsonb_each(case when jsonb_typeof(p_old -> 'eq') = 'object' then p_old -> 'eq' else '{}'::jsonb end) b(kk, x)
    loop
        if jsonb_typeof(v) = 'object' and jsonb_typeof(v -> 'e') = 'number' and v ? 'u' then
            prev := prev || jsonb_build_object(v ->> 'u', jsonb_build_object('k', v -> 'k', 'e', v -> 'e'));
        end if;
    end loop;
    if jsonb_typeof(p_new -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(p_new -> 'bag') - 1 loop
            v := p_new -> 'bag' -> i;
            continue when jsonb_typeof(v) <> 'object' or not v ? 'e';
            e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end;
            o := prev -> (v ->> 'u');
            ok := case when o is not null and o -> 'k' = v -> 'k' and not seen ? (v ->> 'u') then least(e, (o ->> 'e')::integer) else 0 end;
            if v ? 'u' then seen := seen || jsonb_build_object(v ->> 'u', true); end if;
            p_new := jsonb_set(p_new, array['bag', i::text], case when ok > 0 then jsonb_set(v, '{e}', to_jsonb(ok)) else v - 'e' end);
        end loop;
    end if;
    if jsonb_typeof(p_new -> 'eq') = 'object' then
        for key, v in select t.slot, t.x from jsonb_each(p_new -> 'eq') t(slot, x) loop
            continue when jsonb_typeof(v) <> 'object' or not v ? 'e';
            e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end;
            o := prev -> (v ->> 'u');
            ok := case when o is not null and o -> 'k' = v -> 'k' and not seen ? (v ->> 'u') then least(e, (o ->> 'e')::integer) else 0 end;
            if v ? 'u' then seen := seen || jsonb_build_object(v ->> 'u', true); end if;
            p_new := jsonb_set(p_new, array['eq', key], case when ok > 0 then jsonb_set(v, '{e}', to_jsonb(ok)) else v - 'e' end);
        end loop;
    end if;
    return p_new;
end $$;

-- 強化一件裝備。p_uid = 道具實體的 u，p_rev = 用戶端目前的存檔版本（用戶端先把待上傳的進度送出再呼叫），不一致回 stale。
-- 回傳 { ok: true, success, e, rate, rev, data } 或 { ok: false, reason: banned | stale | noitem | cannot | max | gold | stone }
create or replace function public.enhance_item(p_uid integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    rate_w integer[] := array[100, 100, 100, 100, 100, 100, 70, 60, 50, 40, 30, 20, 10, 5, 1];
    rate_a integer[] := array[100, 100, 100, 100, 100, 80, 70, 60, 50, 40, 30, 20, 10, 5, 1];
    stones integer[] := array[1, 1, 2, 2, 3, 3, 5, 5, 10, 10, 20, 20, 40, 40, 80];
    golds  integer[] := array[50, 100, 150, 200, 250, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 10000];
    uid   uuid := auth.uid();
    p     public.profiles;
    d     jsonb;
    r     integer;
    path  text[];
    v     jsonb;
    w     jsonb;
    kind  text;
    e     integer;
    rate  integer;
    ng    integer;
    ns    integer;
    have  integer;
    gold  numeric;
    i     integer;
    c     integer;
    tk    integer;
    win   boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    -- 找裝備：先找背包，再找身上
    select array['bag', (x.idx - 1)::text], x.val into path, v
        from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality x(val, idx)
        where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    if path is null then
        select array['eq', x.slot], x.val into path, v
            from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) x(slot, val)
            where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    end if;
    if path is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, floor((v ->> 'e')::numeric)::integer) else 0 end;
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    rate := case when kind = 'weapon' then rate_w[e + 1] else rate_a[e + 1] end;
    ng := golds[e + 1]; ns := stones[e + 1];
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    select coalesce(sum(case when jsonb_typeof(sx.x -> 'n') = 'number' then (sx.x ->> 'n')::integer else 1 end), 0) into have
        from jsonb_array_elements(d -> 'bag') sx(x) where jsonb_typeof(sx.x) = 'object' and sx.x ->> 'k' = 'stone';
    if have < ns then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    -- 扣強化石（從背包前面的堆疊開始扣）與金幣
    c := ns;
    for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
        exit when c <= 0;
        w := d -> 'bag' -> i;
        continue when jsonb_typeof(w) <> 'object' or w ->> 'k' <> 'stone';
        have := case when jsonb_typeof(w -> 'n') = 'number' then (w ->> 'n')::integer else 1 end;
        tk := least(c, have); c := c - tk;
        if have - tk <= 0 then d := jsonb_set(d, array['bag', i::text], 'null'::jsonb);
        else d := jsonb_set(d, array['bag', i::text, 'n'], to_jsonb(have - tk)); end if;
    end loop;
    d := jsonb_set(d, '{gold}', to_jsonb(gold - ng));
    -- 擲骰（安定值內成功率是 100，一定成功）
    win := rate >= 100 or random() * 100 < rate;
    if win then d := jsonb_set(d, path, jsonb_set(v, '{e}', to_jsonb(e + 1)));
    else d := jsonb_set(d, path, 'null'::jsonb); end if;
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    if rate < 100 then
        insert into public.audit_log (actor, action, target, detail)
            values (uid, 'enhance', uid, jsonb_build_object('k', v ->> 'k', 'u', p_uid, 'from', e, 'rate', rate, 'success', win));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'rev', r + 1, 'data', d);
end $$;
revoke execute on function public._enh_clamp(jsonb, jsonb), public.enhance_item(integer, integer) from public, anon;
grant execute on function public.enhance_item(integer, integer) to authenticated;

-- 函式預設任何人都能執行：收回，只開給登入的使用者（內部函式不開）
revoke execute on function public.is_gm(), public._backup_save(uuid, text), public.account_bootstrap(), public.save_put(jsonb, integer, boolean),
    public.name_problem(text), public.name_problem_for(text, text), public.claim_name(text), public.rename_with_item(text, integer), public.gm_rename(uuid, text),
    public.gm_list_players(text, integer, integer), public.gm_set_role(uuid, text), public.gm_set_banned(uuid, boolean) from public, anon;
grant execute on function public.is_gm(), public.account_bootstrap(), public.save_put(jsonb, integer, boolean),
    public.claim_name(text), public.rename_with_item(text, integer), public.gm_rename(uuid, text),
    public.gm_list_players(text, integer, integer), public.gm_set_role(uuid, text), public.gm_set_banned(uuid, boolean) to authenticated;

-- ───────────────────────── 第一位 GM ─────────────────────────
-- 第一位 GM 沒有人可以替他授權，要在 SQL Editor 手動執行一次：
--   已經登入過遊戲：update public.profiles set role = 'gm' where id = (select id from auth.users where email = '你的 Google 信箱');
--   還沒登入過：    insert into public.role_grants (email, role) values ('你的 Google 信箱', 'gm') on conflict (email) do update set role = excluded.role;
-- 之後的 GM／測試玩家都可以在遊戲裡的「GM 管理」面板授權。
