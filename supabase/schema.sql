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
-- 訪客（Supabase 匿名帳號）：登入方式之一，不是玩家階級——遊戲規則、資產、經濟與 Google 玩家完全相同。
-- guest 只是記下「上次看到時是不是訪客」，用來統計新訪客與綁定 Google 的次數；判斷一律看 auth.users.is_anonymous（public._is_guest）
alter table public.profiles add column if not exists guest boolean;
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
-- 這個帳號目前是不是訪客（匿名帳號）。只給「帳號管理」用（綁定提醒、GM 標示、統計），不可以拿來做遊戲規則的分支（見 AI自我開發/共通開發準則Skill）
create or replace function public._is_guest(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select u.is_anonymous from auth.users u where u.id = p_uid), false)
$$;
revoke all on function public._is_guest(uuid) from public, anon, authenticated;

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
    insert into public.profiles (id, role, guest)
        select uid, coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid), 'player'), gst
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
                update public.profiles set role = coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid), 'player') where id = uid;
            end if;
        end if;
    end if;
    update public.profiles set last_seen = now(), guest = gst where id = uid returning * into p;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0),
        'legacy', (select jsonb_build_object('id', lc.id, 'state', lc.state, 'note', case when lc.state = 'rejected' then lc.note end, 'at', coalesce(lc.decided_at, lc.created_at))
                   from public.legacy_claims lc where lc.user_id = uid order by lc.id desc limit 1), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb));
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
    g   jsonb;
    is_strict boolean;
    force  boolean := coalesce(p_force, false);
    diafix boolean := false;
    ep     integer;
    jg     jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'banned', true); end if;
    -- 資料世代（見檔案後段「資料重置」）：存檔上的 ep 不是目前的世代 = 重置前的舊存檔（舊分頁、舊版用戶端、本機快取、訪客存檔），一律拒收。
    -- _epoch(true) 會鎖住世代設定那一列，和重置互斥：重置進行中送來的存檔會等重置完成，再用新的世代判斷。
    ep := public._epoch(true);
    if p_data is null or jsonb_typeof(p_data) <> 'object' or coalesce(case when jsonb_typeof(p_data -> 'ep') = 'number' then (p_data ->> 'ep')::integer end, 1) <> ep then
        return jsonb_build_object('ok', false, 'epoch', true, 'ep', ep);
    end if;
    -- 嚴格模式（見「副本掉落・討伐獎勵・結算」）：裝備、強化石、金幣不能由用戶端憑空增加
    is_strict := coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false);
    if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'bad save' using errcode = '22023'; end if;
    if octet_length(p_data::text) > 131072 then raise exception 'save too large' using errcode = '22023'; end if;
    if jsonb_typeof(p_data -> 'gold') is distinct from 'number' or (p_data ->> 'gold')::numeric < 0 or (p_data ->> 'gold')::numeric > 1e12 then
        raise exception 'bad save' using errcode = '22023';
    end if;
    d := (p_data - 'tester' - 'role' - 'migrated') || jsonb_build_object('ep', ep);   -- 權限只看 profiles.role
    if p.name is not null then d := jsonb_set(d, '{name}', to_jsonb(p.name)); end if; -- 名稱只能透過 claim_name 改

    select * into s from public.saves where user_id = uid for update;
    if not found then
        if is_strict then -- 嚴格模式：第一份存檔一律是新角色（訪客存檔、改過的本機存檔都不能帶進帳號）
            d := public._fresh_save(d);
            insert into public.saves (user_id, data, rev) values (uid, d, 1);
            return jsonb_build_object('ok', true, 'rev', 1, 'fresh', true, 'data', d);
        end if;
        insert into public.saves (user_id, data, rev) values (uid, public._enh_clamp(d - 'dia' - 'wh', '{}'::jsonb), 1); -- 鑽石只能由伺服器發放；倉庫只能由 wh_move 存取
        return jsonb_build_object('ok', true, 'rev', 1);
    end if;
    if force and is_strict then force := false; end if; -- 嚴格模式不能「用這台裝置的進度覆蓋雲端」（會略過檢查）；照一般存檔處理（版本不符就回傳雲端的進度）
    if s.rev <> p_rev and not force then
        return jsonb_build_object('ok', false, 'conflict', true, 'rev', s.rev, 'data', s.data);
    end if;
    d := public._enh_clamp(d, s.data); -- 強化等級只能由 enhance_item 提高
    -- 倉庫（v1.0.3）只能由 wh_move 存取：存檔上的倉庫一律以雲端為準（不分嚴格模式，覆蓋雲端時也一樣），用戶端送來的內容不採用
    d := case when s.data ? 'wh' then jsonb_set(d, '{wh}', s.data -> 'wh') else d - 'wh' end;
    -- 鑽石只能由伺服器發放（郵件附件）：存檔上的鑽石不能比雲端多（不分嚴格模式，覆蓋雲端時也一樣）
    if coalesce(case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric end, -1) not between 0 and
       coalesce(case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric end, 0) then
        diafix := (d ? 'dia') or (s.data ? 'dia');
        d := case when s.data ? 'dia' then jsonb_set(d, '{dia}', s.data -> 'dia') else d - 'dia' end;
    end if;
    if is_strict and not force then
        g := public._save_guard(d, s.data);
        jg := public._job_guard(g -> 'd', s.data, public._cfg()); -- JOB 等級／經驗以雲端為準
        if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix then
            d := case when coalesce((g ->> 'reset')::boolean, false) then g -> 'd' else jg -> 'd' end;
            insert into public.audit_log (actor, action, target, detail) values (uid, 'save_fix', uid, jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false)));
            -- 資產監控（v1.0.5）：存檔被伺服器修正記一筆異常；金幣／裝備的變動記進彙總與履歷
            perform public._flag(uid, 'save_fix', case when coalesce((g ->> 'reset')::boolean, false) then 3 else 2 end, public._today(), jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false), 'dia', diafix));
            perform public._save_track(uid, s.data, d);
            update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
            return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d);
        end if;
    end if;
    if force then
        update public.profiles set force_used = true where id = uid;
        perform public._backup_save(uid, 'overwrite');
    elsif not exists (select 1 from public.save_backups where user_id = uid and created_at > now() - interval '20 hours') then
        perform public._backup_save(uid, 'daily');
    end if;
    perform public._save_track(uid, s.data, d); -- 資產監控（v1.0.5）：只有金幣或道具欄有變動時才會寫入
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    if diafix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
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
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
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
        where not p.banned and p.name is not null and p.role = 'player' -- 最速通關榜只列一般玩家（測試玩家／GM 是內部帳號，不上榜）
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
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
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
    if public._frozen(uid, p_uid) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if; -- 回收案件凍結中的裝備不能強化（v1.0.5）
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
    -- 資產監控（v1.0.5）：每日彙總（金幣與強化石消耗、各品質成功／失敗次數）；有風險的強化（或紫裝以上）另外寫裝備履歷
    tk := coalesce(((select gc.v from public.game_config gc where gc.k = 'loot') -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'stone_out:enhance', ns, case when win then 'enh_ok|q' else 'enh_fail|q' end || tk, 1));
    if rate < 100 or tk >= 3 then
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', case when win then 'enh_ok' else 'enh_fail' end, 'k', v ->> 'k', 'u', p_uid, 'e', case when win then e + 1 else e end, 'ref', jsonb_build_object('from', e, 'rate', rate))));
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

-- ───────────────────────── 副本掉落・討伐獎勵・結算 ─────────────────────────
-- 帳號玩家的裝備掉落、強化石、討伐寶箱（轉盤）與金幣結算都由伺服器決定：
--   run_start   出征時開一筆 run（記下副本、難度與開始時間）
--   run_drop    擊殺菁英／王時由伺服器照掉落表擲骰，結果記在 run 裡（用戶端只負責演出）。
--               伺服器用經過的時間擋灌水：菁英數量上限隨時間增加、王與終局王要過了出場時間才算。
--   run_settle  結算：金幣（用戶端回報這場撿到的數量，伺服器以「時間 × 難度」的上限裁切）＋通關／首通獎勵＋
--               run 裡記的戰利品，一次寫進雲端存檔。背包放不下的進暫存箱（box），再放不下折成金幣。
--   run_claim   補領：上一場沒結算就離開（例如王倒下後直接關掉網頁），進城時把 run 裡的戰利品發下去。
-- save_put 另外加上 _save_guard：嚴格模式的帳號，存檔裡的裝備／強化石不能比雲端多、金幣與有價道具的總值不能憑空增加，
--   所以改用戶端或改存檔都變不出裝備與金幣。嚴格模式的對象由 game_config 的 loot_strict 決定：
--   "tester" = 只有測試玩家與 GM（測試期間，一般玩家仍用舊的用戶端結算）；正式公開時改成 "all"。
-- 擋不住的：改過的用戶端「打得比較輕鬆」（無敵、秒殺）——戰鬥本身仍在用戶端執行。
-- 掉落表在 src/loot.js，改完執行 node tools/gen-loot-sql.mjs 產生 supabase/loot.sql，貼到 SQL Editor 執行即可更新。
create table if not exists public.game_config (
    k          text primary key,
    v          jsonb not null,
    updated_at timestamptz not null default now()
);
alter table public.game_config enable row level security;
revoke all on public.game_config from anon, authenticated;
insert into public.game_config (k, v) values ('loot_strict', '"tester"'::jsonb) on conflict (k) do nothing;

alter table public.profiles add column if not exists force_used boolean not null default false; -- 已經用過一次「用這台裝置的進度覆蓋雲端」

create table if not exists public.runs (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references auth.users (id) on delete cascade,
    dungeon    text not null,
    diff       smallint not null,
    cls        text,
    started_at timestamptz not null default now(),
    elites     integer not null default 0,
    kings      integer not null default 0,
    lords      integer not null default 0,
    loot       jsonb not null default '[]'::jsonb,  -- [[道具, 數量, 是否轉盤獎勵], …]
    stones     integer not null default 0,
    wheel      smallint,                            -- 討伐寶箱停在第幾格
    settled_at timestamptz
);
alter table public.runs add column if not exists spins smallint not null default 0; -- 討伐寶箱付費轉動了幾次（第 1 次免費不算）
alter table public.runs add column if not exists board jsonb; -- 這一場的討伐寶箱盤面 [[道具, 數量, 機率%], …]（終局王倒下時產生，每場不同）
create index if not exists runs_user on public.runs (user_id, settled_at, started_at);
alter table public.runs enable row level security;
revoke all on public.runs from anon, authenticated;

-- 首次通關獎勵：每個帳號每個副本・難度只發一次
create table if not exists public.run_firsts (
    user_id uuid not null references auth.users (id) on delete cascade,
    dungeon text not null,
    diff    smallint not null,
    at      timestamptz not null default now(),
    primary key (user_id, dungeon, diff)
);
alter table public.run_firsts enable row level security;
revoke all on public.run_firsts from anon, authenticated;

-- 把存檔裡已有的通關紀錄補進 run_firsts（v1.0.3 起，掉落設定 lock = true 時出征困難／地獄與下一章要看 run_firsts）。
-- 只補「存檔裡 clear > 0、run_firsts 還沒有」的，不動存檔、不發首次通關獎勵（用戶端看到已通關就不會再要首次獎勵）。可重複執行；回傳補了幾筆。
-- 執行時機：更新檔（測試期間）與正式公開時各一次——讓既有角色原本的解鎖進度完整保留。
create or replace function public._firsts_backfill() returns integer
language sql security definer set search_path = '' as $$
    with x as (
        insert into public.run_firsts (user_id, dungeon, diff)
        select s.user_id, split_part(e.key, '@', 1), coalesce(nullif(split_part(e.key, '@', 2), ''), '0')::smallint
        from public.saves s, jsonb_each(case when jsonb_typeof(s.data -> 'dg') = 'object' then s.data -> 'dg' else '{}'::jsonb end) e
        where jsonb_typeof(e.value) = 'object' and coalesce(e.value ->> 'clear', '') ~ '^[0-9]*[1-9][0-9]*(\.[0-9]+)?$'
          and e.key ~ '^[a-z_]+(@[0-9])?$'
        on conflict do nothing returning 1)
    select count(*)::integer from x
$$;
revoke execute on function public._firsts_backfill() from public, anon, authenticated;

-- 掉落、轉盤、結算、倉庫與商店的設定。v1.0.3：測試玩家／GM 用 'loot_beta'（測試中的設定，由 gen-loot-sql.mjs --beta 寫入），
-- 一般玩家與後台作業（沒有登入者，例如 _qlock）用 'loot'。沒有 loot_beta 時所有人都用 loot。
create or replace function public._cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(
        (select b.v from public.game_config b where b.k = 'loot_beta'
            and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('tester', 'gm'))),
        (select g.v from public.game_config g where g.k = 'loot'))
$$;

-- 陣列第 i 個數值（超過長度取最後一個）
create or replace function public._at(p_arr jsonb, p_i integer) returns numeric
language sql immutable set search_path = '' as $$
    select (p_arr ->> least(greatest(p_i, 0), jsonb_array_length(p_arr) - 1))::numeric
$$;

-- 存檔裡所有的道具實體（背包＋身上＋暫存箱）
create or replace function public._inv(p_d jsonb) returns setof jsonb
language sql immutable set search_path = '' as $$
    select a.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) a(x) where jsonb_typeof(a.x) = 'object' and a.x ? 'k'
    union all
    select b.x from jsonb_each(case when jsonb_typeof(p_d -> 'eq') = 'object' then p_d -> 'eq' else '{}'::jsonb end) b(kk, x) where jsonb_typeof(b.x) = 'object' and b.x ? 'k'
    union all
    select e.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'box') = 'array' then p_d -> 'box' else '[]'::jsonb end) e(x) where jsonb_typeof(e.x) = 'object' and e.x ? 'k'
$$;

-- 存檔裡所有的道具實體，連倉庫（wh，v1.0.3）一起。倉庫只能由 wh_move 存取（save_put 一律沿用雲端的倉庫），
-- 所以存檔檢查（_save_guard）比對的 _inv 不含倉庫；需要掃過「帳號擁有的全部道具」的地方（_qlock）用這個。
create or replace function public._inv_all(p_d jsonb) returns setof jsonb
language sql immutable set search_path = '' as $$
    select t.x from public._inv(p_d) t(x)
    union all
    select w.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'wh') = 'array' then p_d -> 'wh' else '[]'::jsonb end) w(x) where jsonb_typeof(w.x) = 'object' and w.x ? 'k'
$$;

-- 王國強化（舊系統）買過的總金額：第 n 級 40×n，每項最多 5 級
create or replace function public._meta_refund(p_meta jsonb) returns numeric
language sql immutable set search_path = '' as $$
    select coalesce(sum(20 * l * (l + 1)), 0) from (
        select least(greatest(case when jsonb_typeof(m.v) = 'number' then floor((m.v #>> '{}')::numeric) else 0 end, 0), 5) as l
        from jsonb_each(case when jsonb_typeof(p_meta) = 'object' then p_meta else '{}'::jsonb end) m(k, v)
    ) q
$$;

-- 依權重抽一個：p_pool = [[道具, 權重, …], …]（p_w = 權重在第幾個），權重再乘上該道具品質的倍率 p_qm[品質]。回傳抽中的索引（從 0 起算）
create or replace function public._loot_pick(p_pool jsonb, p_w integer, p_qm jsonb, p_items jsonb) returns integer
language plpgsql volatile set search_path = '' as $$
declare
    tot numeric := 0;
    r   numeric;
    e   jsonb;
    i   bigint;
    w   numeric;
begin
    for e in select t.x from jsonb_array_elements(p_pool) with ordinality t(x, i) order by t.i loop
        tot := tot + (e ->> p_w)::numeric * coalesce((p_qm ->> coalesce((p_items -> (e ->> 0) ->> 'q')::integer, 0))::numeric, 1);
    end loop;
    r := random() * tot;
    for e, i in select t.x, t.i from jsonb_array_elements(p_pool) with ordinality t(x, i) order by t.i loop
        w := (e ->> p_w)::numeric * coalesce((p_qm ->> coalesce((p_items -> (e ->> 0) ->> 'q')::integer, 0))::numeric, 1);
        r := r - w;
        if r < 0 then return (i - 1)::integer; end if;
    end loop;
    return jsonb_array_length(p_pool) - 1;
end $$;

-- 這個職業穿得上嗎（p_cls 空白 = 不限）：通用、自己職業的、或借穿的職業（game_config.loot 的 wear）。和 src/loot.js 的 wearOK 一樣
create or replace function public._wear_ok(p_k text, p_cls text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_cls, '') = '' or (p_cfg -> 'items' -> p_k ->> 'c') is null
        or (p_cfg -> 'items' -> p_k ->> 'c') = p_cls or (p_cfg -> 'items' -> p_k ->> 'c') = (p_cfg -> 'wear' ->> p_cls)
$$;

-- 擲一次裝備掉落：p_pq = [白, 綠, 藍, 紫, 紅, 金] 的實際掉落機率（%），剩下的機率是沒掉（回傳 null）。
-- 掉了就從掉落池 p_pool 抽同品質的一件；池裡沒有這個品質就從整個副本的裝備 p_all 裡同品質的平均抽；白裝只抽 p_cls 穿得上的（和 src/loot.js 的 rollGear 同一套演算法）
drop function if exists public._gear_pick(jsonb, jsonb, jsonb, jsonb);
create or replace function public._gear_pick(p_pool jsonb, p_all jsonb, p_pq jsonb, p_cfg jsonb, p_cls text) returns text
language plpgsql volatile set search_path = '' as $$
declare
    its  jsonb := p_cfg -> 'items';
    q    integer := -1;
    r    numeric := random() * 100;
    p    numeric;
    i    integer;
    cand jsonb;
begin
    for i in 0 .. jsonb_array_length(p_pq) - 1 loop
        p := coalesce((p_pq ->> i)::numeric, 0);
        if r < p then q := i; exit; end if;
        r := r - p;
    end loop;
    if q < 0 then return null; end if;
    select jsonb_agg(t.x order by t.i) into cand from jsonb_array_elements(p_pool) with ordinality t(x, i)
        where coalesce((its -> (t.x ->> 0) ->> 'q')::integer, 0) = q and (q > 0 or public._wear_ok(t.x ->> 0, p_cls, p_cfg));
    -- nofb（v1.0.3 起）：有色裝備只從這個來源的掉落池抽，池裡沒有就不掉（王專屬裝備不會從精英身上掉出來）；白裝仍從整個副本的白裝抽
    if cand is null and q > 0 and coalesce((p_cfg ->> 'nofb')::boolean, false) then return null; end if;
    if cand is null then
        select jsonb_agg(jsonb_build_array(t.x, 1) order by t.i) into cand from jsonb_array_elements_text(coalesce(p_all, '[]'::jsonb)) with ordinality t(x, i)
            where coalesce((its -> t.x ->> 'q')::integer, 0) = q and (q > 0 or public._wear_ok(t.x, p_cls, p_cfg));
    end if;
    if cand is null then return null; end if;
    return cand -> public._loot_pick(cand, 1, '[]'::jsonb, '{}'::jsonb) ->> 0;
end $$;

-- 討伐寶箱：產生一個新的獎勵盤面（和 src/loot.js 的 makeBoard 同一套演算法）。回傳 [[道具, 數量, 機率%], …]，20 格、機率合計 100。
--   每個品質放 最少～最多 格（隨機），每格機率固定；同品質盡量不重複；白裝只放 p_cls 穿得上的；品質 > qmax 整列跳過。
--   剩下的格子放道具：先每種一格，其餘依權重補滿；道具格依權重平分剩下的機率。最後整個盤面打亂。
create or replace function public._board_make(p_dg jsonb, p_diff integer, p_cls text, p_cfg jsonb) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
    bd    jsonb := p_dg -> 'board' -> least(greatest(p_diff, 0), jsonb_array_length(p_dg -> 'board') - 1);
    its   jsonb := p_cfg -> 'items';
    qm    integer := coalesce((p_cfg ->> 'qmax')::integer, 5);
    cells jsonb := '[]'::jsonb;
    mis   jsonb := '[]'::jsonb;
    g     jsonb;
    cand  jsonb;
    q     integer;
    n     integer;
    i     integer;
    j     integer := 0;
    used  numeric := 0;
    tw    numeric := 0;
    e     jsonb;
begin
    for g in select t.x from jsonb_array_elements(bd -> 'g') with ordinality t(x, i) order by t.i loop
        q := (g ->> 0)::integer;
        continue when q > qm;
        -- 有色裝備格只放王／終局王掉落池裡的裝備（dg.wheel，v1.0.3 起）；沒有 wheel 的舊設定用整個副本
        select jsonb_agg(to_jsonb(t.x) order by random()) into cand from jsonb_array_elements_text(case when q > 0 and p_dg ? 'wheel' then p_dg -> 'wheel' else p_dg -> 'all' end) t(x)
            where coalesce((its -> t.x ->> 'q')::integer, 0) = q and (q > 0 or public._wear_ok(t.x, p_cls, p_cfg));
        continue when cand is null;
        n := (g ->> 1)::integer + floor(random() * ((g ->> 2)::integer - (g ->> 1)::integer + 1))::integer;
        for i in 0 .. n - 1 loop
            cells := cells || jsonb_build_array(jsonb_build_array(cand ->> (i % jsonb_array_length(cand)), 1, (g ->> 3)::numeric));
            used := used + (g ->> 3)::numeric;
        end loop;
    end loop;
    while jsonb_array_length(cells) + jsonb_array_length(mis) < 20 loop
        if j < jsonb_array_length(bd -> 'm') then e := bd -> 'm' -> j;
        else e := bd -> 'm' -> public._loot_pick(bd -> 'm', 2, '[]'::jsonb, '{}'::jsonb); end if;
        mis := mis || jsonb_build_array(e); tw := tw + (e ->> 2)::numeric; j := j + 1;
    end loop;
    for e in select t.x from jsonb_array_elements(mis) with ordinality t(x, i) order by t.i loop
        cells := cells || jsonb_build_array(jsonb_build_array(e ->> 0, (e ->> 1)::integer, round((100 - used) * (e ->> 2)::numeric / tw, 4)));
    end loop;
    select jsonb_agg(t.x order by random()) into cells from jsonb_array_elements(cells) t(x);
    return cells;
end $$;

-- 把 p_n 個 p_k 放進存檔：先補滿堆疊、再放背包空格、放不下進暫存箱（box）、再放不下折成金幣。回傳 { d, boxed, sold }
create or replace function public._bag_add(p_d jsonb, p_k text, p_n integer, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    d     jsonb := p_d;
    n     integer := greatest(coalesce(p_n, 0), 0);
    stack integer := (p_cfg -> 'stack' ->> p_k)::integer;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    box_n integer := coalesce((p_cfg ->> 'box')::integer, 60);
    u     integer := case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end;
    bag   jsonb := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    box   jsonb := case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end;
    v     jsonb;
    i     integer;
    have  integer;
    a     integer;
    boxed integer := 0;
    sold  numeric := 0;
    each  numeric := coalesce((p_cfg -> 'items' -> p_k ->> 'sell')::numeric, 0) + coalesce((p_cfg -> 'val' ->> p_k)::numeric, 0);
begin
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    if stack is not null then
        for i in 0 .. jsonb_array_length(bag) - 1 loop
            exit when n <= 0;
            v := bag -> i;
            continue when jsonb_typeof(v) <> 'object' or v ->> 'k' <> p_k;
            have := case when jsonb_typeof(v -> 'n') = 'number' then (v ->> 'n')::integer else 1 end;
            continue when have >= stack;
            a := least(n, stack - have); n := n - a;
            bag := jsonb_set(bag, array[i::text], v || jsonb_build_object('n', have + a));
        end loop;
    end if;
    while n > 0 loop
        select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
        exit when i is null;
        u := u + 1; a := case when stack is null then 1 else least(n, stack) end; n := n - a;
        bag := jsonb_set(bag, array[i::text], case when stack is null then jsonb_build_object('u', u, 'k', p_k) else jsonb_build_object('u', u, 'k', p_k, 'n', a) end);
    end loop;
    while n > 0 and jsonb_array_length(box) < box_n loop
        u := u + 1; a := case when stack is null then 1 else least(n, stack) end; n := n - a; boxed := boxed + 1;
        box := box || jsonb_build_array(case when stack is null then jsonb_build_object('u', u, 'k', p_k) else jsonb_build_object('u', u, 'k', p_k, 'n', a) end);
    end loop;
    if n > 0 then sold := each * n; end if;
    d := d || jsonb_build_object('bag', bag, 'box', box, 'uid', u);
    return jsonb_build_object('d', d, 'boxed', boxed, 'sold', sold);
end $$;

create or replace function public.run_start(p_dungeon text, p_diff integer, p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    dg  jsonb;
    rid uuid;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    -- 重啟前的最後一段時間（game_config 'restart' 的 lock 秒，預設 720 = 一場正常討伐）不再開新副本
    if public._rs_lock() is not null then return jsonb_build_object('ok', false, 'reason', 'rslock', 'at', public._rs_lock()); end if;
    dg := c -> 'dg' -> p_dungeon;
    if dg is null or p_diff is null or p_diff < 0 or p_diff >= coalesce((dg ->> 'nd')::integer, 1) then return jsonb_build_object('ok', false, 'reason', 'dungeon'); end if;
    -- 解鎖檢查（設定 lock = true 時；GM 不受限）：困難以上要有前一個難度的通關紀錄，有 need 的副本要先通關那個副本的普通難度
    if coalesce((c ->> 'lock')::boolean, false) and p.role <> 'gm' then
        if (p_diff > 0 and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = p_dungeon and f.diff = p_diff - 1))
           or (dg ? 'need' and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = dg ->> 'need' and f.diff = 0)) then
            return jsonb_build_object('ok', false, 'reason', 'locked');
        end if;
    end if;
    delete from public.runs where user_id = uid and started_at < now() - interval '3 days';
    insert into public.runs (user_id, dungeon, diff, cls) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12)) returning id into rid;
    return jsonb_build_object('ok', true, 'run', rid);
end $$;

-- 內部：替某一場擲一次掉落並記錄。p_src = 怪物種類（菁英）／king／lord。
-- 一場最多可以有幾次精英掉落判定（v1.0.3）：依副本的出怪規則（dg.ef 固定精英、dg.ew 怪潮速度、dg.en／ep 難度的數量倍率與精英機率）
-- 算出「到經過 p_el 秒為止」正常遊玩最多可能出現的精英數。隨機精英近似卜瓦松分布（右尾較長），取 期望值 + 5 個標準差 + 10 的寬鬆上限（超過的機率低於千萬分之一），正常玩家不會碰到；
-- 實際經過時間一定 ≥ 遊戲內時間（暫停、升級選擇時遊戲時間不走），另外多給 15 秒網路延遲。沒有 ef 的舊設定照舊用 er（每秒幾隻）。
create or replace function public._elite_cap(p_dg jsonb, p_diff integer, p_el numeric) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
    te  numeric := greatest(coalesce(p_el, 0), 0) + 15;
    fx  numeric := 0;
    lam numeric := 0;
    ep  numeric;
    e   jsonb;
    n   integer;
    i   integer;
    a   numeric;
    b   numeric;
    r   numeric;
begin
    if not (p_dg ? 'ef') then return 4 + p_el * public._at(p_dg -> 'er', p_diff); end if;
    for e in select jsonb_array_elements(p_dg -> 'ef') loop
        if te >= (e ->> 0)::numeric then fx := fx + (e ->> 1)::numeric; end if;
    end loop;
    ep := coalesce(public._at(p_dg -> 'ep', p_diff), 0);
    if ep > 0 and te > 90 then
        n := jsonb_array_length(p_dg -> 'ew');
        for i in 0 .. n - 1 loop
            a := greatest((p_dg -> 'ew' -> i ->> 0)::numeric, 90);
            b := case when i < n - 1 then (p_dg -> 'ew' -> (i + 1) ->> 0)::numeric else te end;
            b := least(b, te); r := (p_dg -> 'ew' -> i ->> 1)::numeric;
            if b > a then
                lam := lam + r * (b - a);
                if i = n - 1 then -- 最後一段每秒再加 ewg
                    lam := lam + coalesce((p_dg ->> 'ewg')::numeric, 0) * ((b - (p_dg -> 'ew' -> i ->> 0)::numeric) ^ 2 - (a - (p_dg -> 'ew' -> i ->> 0)::numeric) ^ 2) / 2;
                end if;
            end if;
        end loop;
        lam := lam * coalesce(public._at(p_dg -> 'en', p_diff), 1) * ep;
        return fx + floor(lam + 5 * sqrt(lam) + 10);
    end if;
    return fx;
end $$;

create or replace function public._run_drop(p_uid uuid, p_run uuid, p_src text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    pq    jsonb;
    wl    jsonb;
    its   jsonb;
    pool  jsonb;
    b     jsonb;
    el    numeric;
    res   jsonb := '[]'::jsonb;
    add   jsonb := '[]'::jsonb;
    k     text;
    st    integer := 0;
    wh    integer;
    i     integer;
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    el := extract(epoch from now() - r.started_at);
    if p_src = 'lord' then
        if r.lords >= 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb, 'stones', 0, 'wheel', r.wheel, 'board', r.board); end if; -- 同一場只擲一次
        if el < 590 then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
        b := dg -> 'lord';
    elsif p_src = 'king' then
        -- 一般王：kmax[難度] 次（普通・困難 1 次，地獄 2 次；沒有 kmax 的舊設定 2 次）。第二隻在終局（10:00）才出現
        if r.kings >= coalesce(public._at(dg -> 'kmax', r.diff)::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
        if el < 290 or (r.kings >= 1 and dg ? 'kmax' and el < 590) then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
        b := dg -> 'king';
    else
        pool := dg -> 'mobs' -> p_src;
        if pool is null then return jsonb_build_object('ok', false, 'reason', 'src'); end if;
        if el < 60 or r.elites >= public._elite_cap(dg, r.diff, el) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if; -- 依出怪規則驗證精英數
    end if;
    -- 這個難度的掉落機率表（超過長度取最後一列）：精英用 pe，王・終局王用 pq。各擲一次，不保證掉裝備
    pq := case when b is null then coalesce(c -> 'pe', c -> 'pq') when p_src = 'king' then coalesce(c -> 'pk', c -> 'pq') else coalesce(c -> 'pl', c -> 'pq') end; -- 精英 pe、王 pk、終局王 pl（舊設定：王與終局王共用 pq）
    pq := pq -> least(r.diff, jsonb_array_length(pq) - 1);
    -- 還沒開放的品質（> qmax，例如金裝）直接截掉：機率不轉給其他品質，算沒掉
    select jsonb_agg(t.x order by t.i) into pq from jsonb_array_elements(pq) with ordinality t(x, i)
        where t.i <= coalesce((c ->> 'qmax')::integer, 5) + 1;
    if b is not null then pool := b; end if;
    k := public._gear_pick(pool, dg -> 'all', pq, c, r.cls);
    if k is not null then res := res || to_jsonb(k); end if;
    if b is not null then st := public._at(dg -> 'sb', r.diff)::integer;
    elsif random() < public._at(dg -> 'se', r.diff) then st := 1; end if;
    for k in select jsonb_array_elements_text(res) loop add := add || jsonb_build_array(jsonb_build_array(k, 1, 0)); end loop;
    if p_src = 'lord' then
        wl := public._board_make(dg, r.diff, r.cls, c); -- 討伐寶箱：每場重新產生盤面，再依每格的機率抽一格
        wh := public._loot_pick(wl, 2, '[]'::jsonb, '{}'::jsonb);
        add := add || jsonb_build_array(jsonb_build_array(wl -> wh ->> 0, (wl -> wh ->> 1)::integer, 1));
    end if;
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board),
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl);
end $$;

create or replace function public.run_drop(p_run uuid, p_src text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    res := public._run_drop(uid, p_run, coalesce(p_src, ''));
    -- 資產監控（v1.0.5）：掉落判定被伺服器拒絕（次數超過出怪規則、時間還沒到）記一筆異常；正常遊玩不會發生，不影響這次回傳的結果
    if res ->> 'reason' in ('limit', 'early') then
        perform public._flag(uid, 'drop_reject', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(coalesce(p_src, ''), 16), 'reason', res ->> 'reason'));
    end if;
    return res;
end $$;

-- 內部：把一場的獎勵寫進存檔 p_d 並把這場標成已結算。回傳 { d, sum }
drop function if exists public._run_finish(uuid, jsonb, integer, integer, boolean, boolean);
-- p_kills = 用戶端回報的總擊殺數（JOB 經驗用：扣掉伺服器記錄的精英／王／終局王就是一般怪，會再裁切）
create or replace function public._run_finish(p_run uuid, p_d jsonb, p_gold integer, p_t integer, p_won boolean, p_first boolean, p_kills integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    d     jsonb := p_d;
    el    numeric;
    tt    numeric;
    cap   numeric;
    g     numeric;
    clr   numeric := 0;
    fst   numeric := 0;
    st    integer;
    won   boolean;
    isnew integer := 0;
    res   jsonb;
    e     jsonb;
    boxed integer := 0;
    sold  numeric := 0;
    gold  numeric;
    jx    integer;
    jr    jsonb;
    jsum  jsonb := null;
    alog  jsonb := '[]'::jsonb; -- 資產監控（v1.0.5）：這場入帳的裝備
    mobs  integer;
    dim   text;
begin
    select * into r from public.runs where id = p_run for update;
    dg := c -> 'dg' -> r.dungeon;
    el := extract(epoch from now() - r.started_at);
    tt := least(greatest(coalesce(p_t, 0), 0), 7200, el + 15);              -- 戰鬥時間不會比實際經過的時間長
    cap := floor(public._at(dg -> 'coin', r.diff) * (100 + 2.0 * tt));      -- 這段時間最多撿得到的金幣
    g := least(greatest(coalesce(p_gold, 0), 0), cap);
    won := coalesce(p_won, false) and r.lords >= 1;
    st := r.stones;
    if won then
        clr := public._at(dg -> 'clear', r.diff);
        insert into public.run_firsts (user_id, dungeon, diff) values (r.user_id, r.dungeon, r.diff) on conflict do nothing;
        get diagnostics isnew = row_count;
        if isnew = 1 and coalesce(p_first, false) then fst := public._at(dg -> 'first', r.diff); st := st + (dg ->> 'sf')::integer; end if;
        st := st + public._at(dg -> 'sc', r.diff)::integer;
    end if;
    for e in select t2.x from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
        res := public._bag_add(d, e ->> 0, (e ->> 1)::integer, c);
        d := res -> 'd'; boxed := boxed + (res ->> 'boxed')::integer; sold := sold + (res ->> 'sold')::numeric;
        if (c -> 'items' -> (e ->> 0)) ? 'sell' then -- 裝備：記下入帳的識別碼（背包與暫存箱都滿而折成金幣的記 autosell）
            alog := alog || jsonb_build_array(jsonb_build_object('k', e ->> 0,
                'ev', case when (res ->> 'sold')::numeric > 0 then 'autosell' else case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end end,
                'u', case when (res ->> 'sold')::numeric > 0 then null else res -> 'd' -> 'uid' end,
                'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
        end if;
    end loop;
    if st > 0 then
        res := public._bag_add(d, 'stone', st, c);
        d := res -> 'd'; boxed := boxed + (res ->> 'boxed')::integer;
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('gold', gold + g + clr + fst + sold);
    if jsonb_array_length(r.loot) > 0 or st > 0 then d := d || jsonb_build_object('bagNew', true); end if;
    -- JOB 經驗（見「JOB 經驗（伺服器結算）」）：通關與否以伺服器記錄的終局王為準（won）
    jx := public._job_run(r, coalesce(p_kills, 0) - r.elites - r.kings - r.lords, tt, won, c);
    if jx > 0 then
        jr := public._job_add(d, r.cls, jx, c);
        d := jr -> 'd';
        if jr ->> 'lv1' is not null then jsum := jsonb_build_object('cls', r.cls, 'xp', jr -> 'xp', 'lv0', jr -> 'lv0', 'lv1', jr -> 'lv1'); end if;
    end if;
    update public.runs set settled_at = now() where id = p_run;
    -- 資產監控（v1.0.5）：裝備履歷＋這一場的結算摘要（每日彙總）。寫入失敗不影響結算
    perform public._alog(r.user_id, alog);
    dim := '|' || r.dungeon || '@' || r.diff; mobs := coalesce(p_kills, 0) - r.elites - r.kings - r.lords;
    perform public._econ(r.user_id, jsonb_build_object('runs' || dim, 1, 'clears' || dim, case when won then 1 else 0 end, 'gold_in:pickup' || dim, g, 'gold_in:clear' || dim, clr + fst,
            'gold_in:autosell' || dim, sold, 'stone_in' || dim, st, 'jobxp' || dim, jx, 'secs' || dim, round(tt))
        || coalesce((select jsonb_object_agg(z.kk, z.amt) from (
            select case when (c -> 'items' -> (x.v ->> 0)) ? 'sell' then 'gear:q' || coalesce(c -> 'items' -> (x.v ->> 0) ->> 'q', '0') || ':' || (x.v ->> 2)
                        else case when (x.v ->> 2)::integer > 0 then 'wheel_out:' else 'drop_out:' end || (x.v ->> 0) end || dim as kk, sum((x.v ->> 1)::numeric) as amt
            from jsonb_array_elements(r.loot) x(v) group by 1) z), '{}'::jsonb));
    if coalesce(p_gold, 0) > cap then perform public._flag(r.user_id, 'gold_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt)); end if;
    if mobs > least(public._at(c -> 'job' -> 'cap', r.diff), floor(tt * public._at(c -> 'job' -> 'mps', r.diff))) then
        perform public._flag(r.user_id, 'kills_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'kills', mobs, 't', tt));
    end if;
    if coalesce(p_gold, 0) > cap or exists (select 1 from jsonb_array_elements(r.loot) x(v) where coalesce((c -> 'items' -> (x.v ->> 0) ->> 'q')::integer, 0) >= 4) then
        insert into public.audit_log (actor, action, target, detail) values (r.user_id, 'run_settle', r.user_id,
            jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 't', tt, 'el', round(el), 'gold', p_gold, 'cap', cap, 'won', won, 'loot', r.loot));
    end if;
    return jsonb_build_object('d', d, 'sum', jsonb_build_object('gold', g, 'clear', clr, 'first', fst, 'stones', st, 'items', r.loot, 'boxed', boxed, 'sold', sold,
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'job', jsum));
end $$;

-- 結算。p_rev 必須是用戶端目前的存檔版本（先把待上傳的進度送出再呼叫）。
-- 回傳 { ok: true, rev, data, sum } 或 { ok: false, reason: banned | stale | norun | done }
create or replace function public.run_settle(p_run uuid, p_rev integer, p_t integer, p_gold integer, p_kills integer, p_won boolean, p_hp50 boolean, p_king boolean, p_first boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    d   jsonb;
    rv  integer;
    res jsonb;
    won boolean := coalesce(p_won, false);
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.settled_at is not null then
        perform public._flag(uid, 'dup_settle', 1, public._today(), jsonb_build_object('run', p_run)); -- 資產監控（v1.0.5）：同一場重複要求結算（多半是網路重送；已擋下）
        return jsonb_build_object('ok', false, 'reason', 'done');
    end if;
    -- 通關了但終局王的掉落沒送到伺服器（當下斷線）：時間夠就在這裡補擲，討伐寶箱不會因此消失
    -- 全服重啟後才送來的結算（還沒重新載入的分頁、斷線後補結算）：已記錄的戰利品、金幣與經驗照常發放；
    -- 終局王沒有在重啟前倒下（伺服器沒有紀錄）就不算通關——不補擲終局王掉落、不發通關獎勵
    if won and r.lords = 0 and public._rs_stale() then won := false; end if;
    if won and r.lords = 0 then perform public._run_drop(uid, p_run, 'lord'); end if;
    res := public._run_finish(p_run, d, p_gold, p_t, won, p_first, p_kills);
    update public.saves set data = res -> 'd', rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', res -> 'd', 'sum', res -> 'sum');
end $$;

-- 補領：把還沒結算的 run 裡記的戰利品發下去（不含金幣；終局王已經倒下的場次照發通關獎勵）。回傳 { ok, n, rev, data }
create or replace function public.run_claim(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    d   jsonb;
    rv  integer;
    r   public.runs;
    res jsonb;
    n   integer := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for r in select * from public.runs where user_id = uid and settled_at is null order by started_at loop
        if jsonb_array_length(r.loot) = 0 and r.stones = 0 and r.lords = 0 and r.elites = 0 and r.kings = 0 then
            update public.runs set settled_at = now() where id = r.id;
        else
            res := public._run_finish(r.id, d, 0, 0, r.lords >= 1, true, 0); -- 補領：一般怪的擊殺數不明，只算精英／王／終局王與通關
            d := res -> 'd'; n := n + 1;
        end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', true, 'n', 0); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d);
end $$;

-- 討伐寶箱再轉一次：用這一場固定的盤面（runs.board）、同樣的每格機率再抽一格，獎勵記進這場的戰利品（結算時發放）。
-- 第 1 次免費（王倒下時已擲好）；之後的付費轉動依序是第 2 次、第 3 次（runs.spins = 已付費轉動幾次）。
--   p_pay = 'gold'：只有第 2 次可以用，價格 = 副本的 spin[難度]，從存檔的金幣扣（不是這場撿到的金幣）。
--   p_pay = 'dia'：鑽石轉動，第 2 次 spind[0][難度]、第 3 次 spind[1][難度]，從存檔的鑽石扣。
-- 鑽石轉動由設定 dia = { on: 'tester' | 'all', n: 付費轉動上限 } 控制：on = 'tester' 時只有測試玩家／GM 能用；沒開放時維持舊規則（只有 respin 次金幣轉動）。
-- 存檔與這一場都先鎖住，扣款、擲骰、記錄在同一個交易裡完成；p_rev 必須是用戶端目前的存檔版本，重送同一個請求會回 stale，不會重複扣款。
-- 回傳 { ok: true, wheel, cost, pay, spins, rev, data } 或 { ok: false, reason: banned | stale | norun | noboard | limit | off | gold | dia }
drop function if exists public.run_respin(uuid, integer);
create or replace function public.run_respin(p_run uuid, p_rev integer, p_pay text default 'gold') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    p    public.profiles;
    r    public.runs;
    d    jsonb;
    rv   integer;
    cost numeric;
    have numeric;
    wh   integer;
    don  boolean;
    lim  integer;
    pay  text := coalesce(p_pay, 'gold');
    fld  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if pay not in ('gold', 'dia') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.lords < 1 or r.board is null or jsonb_typeof(r.board) <> 'array' or jsonb_array_length(r.board) = 0 then return jsonb_build_object('ok', false, 'reason', 'noboard'); end if;
    don := coalesce((c -> 'dia' ->> 'on') = 'all' or ((c -> 'dia' ->> 'on') = 'tester' and p.role in ('tester', 'gm')), false); -- 沒有設定 = 不開放
    lim := case when don then greatest(coalesce((c -> 'dia' ->> 'n')::integer, 0), coalesce((c ->> 'respin')::integer, 0)) else coalesce((c ->> 'respin')::integer, 0) end;
    if r.spins >= lim then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
    if pay = 'gold' then
        if r.spins >= coalesce((c ->> 'respin')::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'off'); end if; -- 金幣只能付第 2 次
        cost := public._at(c -> 'dg' -> r.dungeon -> 'spin', r.diff); fld := 'gold';
    else
        if not don then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        cost := public._at(c -> 'dg' -> r.dungeon -> 'spind' -> r.spins, r.diff); fld := 'dia';
    end if;
    if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    have := case when jsonb_typeof(d -> fld) = 'number' then (d ->> fld)::numeric else 0 end;
    if have < cost then return jsonb_build_object('ok', false, 'reason', fld); end if;
    wh := public._loot_pick(r.board, 2, '[]'::jsonb, '{}'::jsonb);
    update public.runs set spins = spins + 1,
        loot = loot || jsonb_build_array(jsonb_build_array(r.board -> wh ->> 0, (r.board -> wh ->> 1)::integer, 2))
        where id = p_run;
    d := jsonb_set(d, array[fld], to_jsonb(have - cost));
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._econ(uid, jsonb_build_object('spins|' || r.dungeon || '@' || r.diff, 1, 'wheel_in:' || fld || '|' || r.dungeon || '@' || r.diff, cost)); -- 資產監控（v1.0.5）：小瑪莉收入
    if pay = 'dia' then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'dia_spin', uid, jsonb_build_object('run', p_run, 'cost', cost, 'spin', r.spins + 2, 'left', have - cost));
    end if;
    return jsonb_build_object('ok', true, 'wheel', wh, 'cost', cost, 'pay', pay, 'spins', r.spins + 1, 'rev', rv + 1, 'data', d);
end $$;

-- 測試補給（測試玩家／GM）：試煉之劍、試煉護手、強化石 ×300、◉ 50000
create or replace function public.tester_supply(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    d   jsonb;
    rv  integer;
    u0  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    u0 := coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer end, 0);
    d := public._bag_add(d, 't_blade', 1, c) -> 'd';
    d := public._bag_add(d, 't_guard', 1, c) -> 'd';
    d := public._bag_add(d, 'stone', 300, c) -> 'd';
    d := d || jsonb_build_object('gold', coalesce((d ->> 'gold')::numeric, 0) + 50000, 'bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tester_supply', uid, null);
    -- 資產監控（v1.0.5）
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'supply', 'k', t.x ->> 'k', 'u', t.x -> 'u')) from public._inv(d) t(x)
        where t.x ->> 'k' in ('t_blade', 't_guard') and public._ju(t.x) > u0));
    perform public._econ(uid, jsonb_build_object('gold_in:supply', 50000, 'stone_in:supply', 300));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d);
end $$;

-- 存檔檢查：新存檔 p_new 和雲端的 p_old 比對，回傳 { d: 修正後的存檔, fixed: 有沒有改到 }
--   1. 受管制的道具（裝備、強化石等：不是有標價的消耗品）數量不能比雲端多——多出來的拿掉。
--   2. 金幣＋有價道具（金幣袋、更名卷軸、補給箱，以及已移除的舊藥水）＋裝備賣價的總值不能增加——多出來的從金幣扣；
--      允許的增加只有：第一次領初心者補給箱、王國強化退費。扣到金幣不夠就整份退回雲端的版本。
create or replace function public._save_guard(p_new jsonb, p_old jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c      jsonb := public._cfg();
    its    jsonb;
    val    jsonb;
    d      jsonb := p_new;
    rem    jsonb := '{}'::jsonb;   -- 受管制道具還能放幾個（= 雲端的數量）
    fixed  boolean := false;
    v      jsonb;
    k      text;
    key    text;
    i      integer;
    n      integer;
    have   integer;
    box    jsonb := '[]'::jsonb;
    v_old  numeric;
    v_new  numeric;
    allow  numeric := 0;
    gold   numeric;
    ex     numeric;
begin
    if c is null or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    its := c -> 'items'; val := c -> 'val';
    for v in select t.x from public._inv(p_old) t(x) loop
        k := v ->> 'k';
        rem := rem || jsonb_build_object(k, coalesce((rem ->> k)::integer, 0) + greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1));
    end loop;
    if jsonb_typeof(d -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
            v := d -> 'bag' -> i;
            continue when jsonb_typeof(v) <> 'object';
            k := coalesce(v ->> 'k', '');
            continue when val ? k;
            n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            have := coalesce((rem ->> k)::integer, 0);
            if have >= n then rem := rem || jsonb_build_object(k, have - n);
            elsif have > 0 then rem := rem || jsonb_build_object(k, 0); d := jsonb_set(d, array['bag', i::text, 'n'], to_jsonb(have)); fixed := true;
            else d := jsonb_set(d, array['bag', i::text], 'null'::jsonb); fixed := true; end if;
        end loop;
    end if;
    if jsonb_typeof(d -> 'eq') = 'object' then
        for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) loop
            continue when jsonb_typeof(v) <> 'object';
            k := coalesce(v ->> 'k', '');
            continue when val ? k;
            have := coalesce((rem ->> k)::integer, 0);
            if have >= 1 then rem := rem || jsonb_build_object(k, have - 1);
            else d := jsonb_set(d, array['eq', key], 'null'::jsonb); fixed := true; end if;
        end loop;
    end if;
    if jsonb_typeof(d -> 'box') = 'array' then
        for v in select t.x from jsonb_array_elements(d -> 'box') with ordinality t(x, i) order by t.i loop
            if jsonb_typeof(v) <> 'object' then fixed := true; continue; end if;
            k := coalesce(v ->> 'k', '');
            if val ? k then box := box || jsonb_build_array(v); continue; end if;
            n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            have := coalesce((rem ->> k)::integer, 0);
            if have >= n then rem := rem || jsonb_build_object(k, have - n); box := box || jsonb_build_array(v);
            elsif have > 0 then rem := rem || jsonb_build_object(k, 0); box := box || jsonb_build_array(v || jsonb_build_object('n', have)); fixed := true;
            else fixed := true; end if;
        end loop;
        d := jsonb_set(d, '{box}', box);
    end if;
    -- 總值
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_old from public._inv(p_old) t(x);
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_new from public._inv(d) t(x);
    v_old := v_old + case when jsonb_typeof(p_old -> 'gold') = 'number' then (p_old ->> 'gold')::numeric else 0 end;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    v_new := v_new + gold;
    if coalesce(p_old -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null') and coalesce(d -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null') then
        allow := allow + coalesce((val ->> 'nb_box')::numeric, 0);
    end if;
    allow := allow + greatest(0, public._meta_refund(p_old -> 'meta') - public._meta_refund(d -> 'meta'));
    ex := v_new - v_old - allow;
    if ex > 0 then
        fixed := true;
        if gold >= ex then d := jsonb_set(d, '{gold}', to_jsonb(gold - ex));
        else return jsonb_build_object('d', p_old, 'fixed', true, 'reset', true); end if;
    end if;
    return jsonb_build_object('d', d, 'fixed', fixed);
end $$;

-- 還沒開放的品質（game_config.loot 的 qmax 以上，目前是金裝）不能留在存檔裡：每件換成賣給商人的價格（金裝 800 金幣），從背包、裝備欄、暫存箱拿掉。
-- loot.sql 每次執行完都會呼叫一次；可重複執行，動到的存檔會先備份（reason 'qlock'）。重新開放金裝（qmax = 5）之後就不會再動到任何存檔。回傳處理了幾份存檔。
create or replace function public._qlock() returns integer
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := public._cfg();
    qm  integer := coalesce((c ->> 'qmax')::integer, 5);
    n   integer := 0;
    s   record;
begin
    if c is null then return 0; end if;
    for s in select sv.user_id, sv.data from public.saves sv
        where exists (select 1 from public._inv_all(sv.data) t(x) where coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm) for update loop
        perform public._backup_save(s.user_id, 'qlock');
        update public.saves sv set rev = sv.rev + 1, updated_at = now(), data = sv.data || jsonb_build_object(
            'gold', (case when jsonb_typeof(sv.data -> 'gold') = 'number' then (sv.data ->> 'gold')::numeric else 0 end) + (
                select coalesce(sum(coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'sell')::numeric, 0)), 0) from public._inv_all(sv.data) t(x)
                where coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm),
            'bag', (select coalesce(jsonb_agg(case when jsonb_typeof(t.x) = 'object' and coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm then 'null'::jsonb else t.x end order by t.i), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(sv.data -> 'bag') = 'array' then sv.data -> 'bag' else '[]'::jsonb end) with ordinality t(x, i)),
            'eq', (select coalesce(jsonb_object_agg(t.kk, case when jsonb_typeof(t.x) = 'object' and coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm then 'null'::jsonb else t.x end), '{}'::jsonb)
                    from jsonb_each(case when jsonb_typeof(sv.data -> 'eq') = 'object' then sv.data -> 'eq' else '{}'::jsonb end) t(kk, x)),
            'box', (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(sv.data -> 'box') = 'array' then sv.data -> 'box' else '[]'::jsonb end) with ordinality t(x, i)
                    where not (jsonb_typeof(t.x) = 'object' and coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm)),
            'wh', (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(sv.data -> 'wh') = 'array' then sv.data -> 'wh' else '[]'::jsonb end) with ordinality t(x, i)
                    where not (jsonb_typeof(t.x) = 'object' and coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm)))
            where sv.user_id = s.user_id;
        n := n + 1;
    end loop;
    return n;
end $$;

revoke execute on function public._qlock() from public, anon, authenticated;
revoke execute on function public._cfg(), public._at(jsonb, integer), public._loot_pick(jsonb, integer, jsonb, jsonb), public._gear_pick(jsonb, jsonb, jsonb, jsonb, text), public._wear_ok(text, text, jsonb), public._board_make(jsonb, integer, text, jsonb), public._bag_add(jsonb, text, integer, jsonb),
    public._run_drop(uuid, uuid, text), public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer), public._save_guard(jsonb, jsonb), public._inv(jsonb), public._inv_all(jsonb), public._meta_refund(jsonb),
    public.run_start(text, integer, text), public.run_drop(uuid, text), public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean),
    public.run_claim(integer), public.run_respin(uuid, integer, text), public.tester_supply(integer) from public, anon, authenticated;
grant execute on function public.run_start(text, integer, text), public.run_drop(uuid, text), public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean),
    public.run_claim(integer), public.run_respin(uuid, integer, text), public.tester_supply(integer) to authenticated;

-- ───────────────────────── JOB 經驗（伺服器結算） ─────────────────────────
-- 帳號玩家（嚴格模式，見 loot_strict）的 JOB 等級與經驗只由伺服器寫入：
--   run_settle／run_claim  依這場伺服器記錄的精英／王／終局王（run_drop 計數）＋裁切過的一般怪擊殺數算經驗，
--                          通關獎勵只在伺服器確認終局王真的倒下（runs.lords）時給；寫進 save.job[這場的職業]。
--   use_jobbook            從雲端存檔扣一本勇者手記並加經驗。
--   save_put（_job_guard） 用戶端送來的 job.*.lv／xp／xv 一律換回雲端的值；洗點次數不能變少；
--                          技能樹花掉的點數超過「等級可得的點數」就把節點全部退回（和用戶端 jobRec 的處理一樣）。
-- 參數全部在 game_config.loot 的 job（來源 src/loot.js 的 CFG.job，gen-loot-sql.mjs 另外加上各職業的節點花費 job.nodes）。
-- 一般怪的擊殺數仍是用戶端回報的：每場最多 cap 隻，而且不超過「實際經過的秒數 × mps」，所以灌報的收益有上限。

-- 升到下一級需要的經驗（和 game.js 的 jobNeed 相同）
create or replace function public._job_need(p_curve jsonb, p_lv integer) returns integer
language sql immutable set search_path = '' as $$
    select (round(((p_curve ->> 0)::numeric + (p_curve ->> 1)::numeric * (p_lv - 1) + (p_curve ->> 2)::numeric * (p_lv - 1)::numeric ^ 2) / 10) * 10)::integer
$$;
-- 這個等級累計可得的技能點（和 game.js 的 jobSpAt 相同）
create or replace function public._job_sp(p_lv integer) returns integer
language sql immutable set search_path = '' as $$ select p_lv + p_lv / 10 $$;

-- 整理一筆 JOB 紀錄的等級與經驗：{ lv, xp, xv }（舊版 xv 1 的經驗換算成同樣比例，和 game.js 的 jobRec 相同）
create or replace function public._job_lvxp(p_r jsonb, p_j jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    mx integer := coalesce((p_j ->> 'max')::integer, 50);
    xv integer := coalesce((p_j ->> 'xv')::integer, 2);
    lv integer := 1;
    xp numeric := 0;
    n1 numeric;
begin
    if jsonb_typeof(p_r) = 'object' then
        if jsonb_typeof(p_r -> 'lv') = 'number' then lv := least(greatest(floor((p_r ->> 'lv')::numeric)::integer, 1), mx); end if;
        if jsonb_typeof(p_r -> 'xp') = 'number' then xp := greatest((p_r ->> 'xp')::numeric, 0); end if;
        if coalesce(case when jsonb_typeof(p_r -> 'xv') = 'number' then (p_r ->> 'xv')::integer end, 0) <> xv then
            n1 := floor(50 + 25 * (lv - 1) + 0.6 * (lv - 1)::numeric ^ 2);
            xp := coalesce(least(public._job_need(p_j -> 'curve', lv) - 1, floor(xp / n1 * public._job_need(p_j -> 'curve', lv))), 0);
        end if;
    end if;
    if lv >= mx then xp := 0; end if;
    return jsonb_build_object('lv', lv, 'xp', floor(xp), 'xv', xv);
end $$;

-- 內部：替存檔 p_d 的職業 p_cls 加 p_xp 經驗（會升級）。回傳 { d, lv0, lv1, xp }
create or replace function public._job_add(p_d jsonb, p_cls text, p_xp integer, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    j   jsonb := p_cfg -> 'job';
    mx  integer := coalesce((j ->> 'max')::integer, 50);
    r   jsonb;
    s   jsonb;
    lv  integer;
    lv0 integer;
    xp  numeric;
    jb  jsonb;
begin
    if j is null or p_cls is null or not coalesce(j -> 'nodes' ? p_cls, false) or coalesce(p_xp, 0) <= 0 then
        return jsonb_build_object('d', p_d, 'lv0', null, 'lv1', null, 'xp', 0);
    end if;
    jb := case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end;
    r := case when jsonb_typeof(jb -> p_cls) = 'object' then jb -> p_cls else '{}'::jsonb end;
    s := public._job_lvxp(r, j);
    lv := (s ->> 'lv')::integer; lv0 := lv; xp := (s ->> 'xp')::numeric;
    if lv < mx then
        xp := xp + p_xp;
        while lv < mx and xp >= public._job_need(j -> 'curve', lv) loop xp := xp - public._job_need(j -> 'curve', lv); lv := lv + 1; end loop;
        if lv >= mx then xp := 0; end if;
    end if;
    r := r || jsonb_build_object('lv', lv, 'xp', xp, 'xv', s -> 'xv');
    return jsonb_build_object('d', p_d || jsonb_build_object('job', jb || jsonb_build_object(p_cls, r)), 'lv0', lv0, 'lv1', lv, 'xp', case when lv0 < mx then p_xp else 0 end);
end $$;

-- 內部：一場的 JOB 經驗（和 game.js 的 jobGain 相同的公式）。p_mobs = 用戶端回報的一般怪擊殺數（會裁切）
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
    return floor((kx + case when p_won then public._at(j -> 'clear', p_r.diff) else 0 end) * coalesce((j ->> 'rate')::numeric, 1))::integer;
end $$;

-- 內部（save_put 用）：用戶端送來的 JOB 資料只能改技能樹配點與攜帶技能；等級、經驗以雲端為準。回傳 { d, fixed }
create or replace function public._job_guard(p_new jsonb, p_old jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    j     jsonb := p_cfg -> 'job';
    nj    jsonb;
    oj    jsonb;
    cls   text;
    r     jsonb;
    o     jsonb;
    s     jsonb;
    nd    jsonb;
    id    text;
    v     jsonb;
    spent numeric;
    fixed boolean := false;
begin
    if j is null or jsonb_typeof(p_new) <> 'object' then return jsonb_build_object('d', p_new, 'fixed', false); end if;
    oj := case when jsonb_typeof(p_old -> 'job') = 'object' then p_old -> 'job' else '{}'::jsonb end;
    if jsonb_typeof(p_new -> 'job') is distinct from 'object' then
        return jsonb_build_object('d', p_new || jsonb_build_object('job', oj), 'fixed', oj <> '{}'::jsonb);
    end if;
    nj := p_new -> 'job';
    for cls, r in select t.k, t.x from jsonb_each(p_new -> 'job') t(k, x) loop
        if jsonb_typeof(r) <> 'object' then nj := nj - cls; fixed := true; continue; end if;
        o := oj -> cls;
        s := public._job_lvxp(o, j); -- 雲端的等級與經驗（沒有紀錄 = Lv 1、0 經驗）
        if (r -> 'lv') is distinct from (s -> 'lv') or (r -> 'xp') is distinct from (s -> 'xp') or (r -> 'xv') is distinct from (s -> 'xv') then
            -- 數字寫法不同（1 和 1.0）不算改動
            if not (jsonb_typeof(r -> 'lv') = 'number' and jsonb_typeof(r -> 'xp') = 'number' and jsonb_typeof(r -> 'xv') = 'number'
                    and (r ->> 'lv')::numeric = (s ->> 'lv')::numeric and (r ->> 'xp')::numeric = (s ->> 'xp')::numeric and (r ->> 'xv')::numeric = (s ->> 'xv')::numeric) then
                fixed := true;
            end if;
            r := r || s;
        end if;
        -- 洗點次數只能增加（洗點的收費看次數）
        if jsonb_typeof(o -> 'rs') = 'number' and coalesce(case when jsonb_typeof(r -> 'rs') = 'number' then (r ->> 'rs')::numeric end, -1) < (o ->> 'rs')::numeric then
            r := r || jsonb_build_object('rs', o -> 'rs'); fixed := true;
        end if;
        -- 技能點：花掉的點數（節點等級 × 每級點數，超過最高等級的部分照最高等級算）不能超過等級可得的點數
        nd := j -> 'nodes' -> cls;
        if nd is not null and jsonb_typeof(r -> 'n') = 'object' then
            spent := 0;
            for id, v in select t.k, t.x from jsonb_each(r -> 'n') t(k, x) loop
                continue when not (nd ? id) or jsonb_typeof(v) <> 'number';
                spent := spent + least(greatest(floor((v #>> '{}')::numeric), 0), (nd -> id ->> 0)::numeric) * (nd -> id ->> 1)::numeric;
            end loop;
            if spent > public._job_sp((s ->> 'lv')::integer) then
                r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
            end if;
        end if;
        nj := nj || jsonb_build_object(cls, r);
    end loop;
    -- 雲端有、這次沒送來的職業紀錄：保留雲端的
    for cls, o in select t.k, t.x from jsonb_each(oj) t(k, x) loop
        if not (nj ? cls) then nj := nj || jsonb_build_object(cls, o); fixed := true; end if;
    end loop;
    -- 舊的「王國強化」（meta，已停止販售、只會退費歸零）：等級不能比雲端高（改存檔加能力）
    if exists (select 1 from jsonb_each(case when jsonb_typeof(p_new -> 'meta') = 'object' then p_new -> 'meta' else '{}'::jsonb end) m(k, v)
               where jsonb_typeof(m.v) <> 'number' or (m.v #>> '{}')::numeric > coalesce(case when jsonb_typeof(p_old -> 'meta' -> m.k) = 'number' then (p_old -> 'meta' ->> m.k)::numeric end, 0)) then
        return jsonb_build_object('d', p_new || jsonb_build_object('job', nj, 'meta', case when jsonb_typeof(p_old -> 'meta') = 'object' then p_old -> 'meta' else '{}'::jsonb end), 'fixed', true);
    end if;
    return jsonb_build_object('d', p_new || jsonb_build_object('job', nj), 'fixed', fixed);
end $$;

-- 使用勇者手記：從雲端存檔的背包扣一本，替 p_cls 加 CFG.job.book × rate 經驗。p_rev 必須是用戶端目前的存檔版本。
-- 回傳 { ok: true, rev, data, xp, lv0, lv1 } 或 { ok: false, reason: banned | stale | cls | noitem | max }
create or replace function public.use_jobbook(p_cls text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := public._cfg();
    j   jsonb := c -> 'job';
    d   jsonb;
    rv  integer;
    i   integer;
    v   jsonb;
    n   integer;
    slot integer := null;
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if j is null or p_cls is null or not coalesce(j -> 'nodes' ? p_cls, false) then return jsonb_build_object('ok', false, 'reason', 'cls'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if jsonb_typeof(d -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
            v := d -> 'bag' -> i;
            if jsonb_typeof(v) = 'object' and v ->> 'k' = 'jobbook' then slot := i; exit; end if;
        end loop;
    end if;
    if slot is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if (public._job_lvxp(d -> 'job' -> p_cls, j) ->> 'lv')::integer >= coalesce((j ->> 'max')::integer, 50) then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
    d := jsonb_set(d, array['bag', slot::text], case when n > 1 then v || jsonb_build_object('n', n - 1) else 'null'::jsonb end);
    res := public._job_add(d, p_cls, floor(coalesce((j ->> 'book')::numeric, 0) * coalesce((j ->> 'rate')::numeric, 1))::integer, c);
    d := res -> 'd';
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'xp', res -> 'xp', 'lv0', res -> 'lv0', 'lv1', res -> 'lv1');
end $$;

-- 新帳號的第一份存檔（嚴格模式）：只收外觀與設定，不收任何進度。訪客存檔、改過的本機存檔、舊世代的資料都不能帶進帳號。
create or replace function public._fresh_save(p_d jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce((select jsonb_object_agg(t.k, t.x) from jsonb_each(p_d) t(k, x)
        where t.k in ('name', 'cls', 'mute', 'set', 'news', 'hatShow', 'ep', 'dgSel', 'dfSel')), '{}'::jsonb) || jsonb_build_object('gold', 0)
$$;

revoke execute on function public._job_need(jsonb, integer), public._job_sp(integer), public._job_lvxp(jsonb, jsonb), public._job_add(jsonb, text, integer, jsonb),
    public._job_run(public.runs, integer, numeric, boolean, jsonb), public._job_guard(jsonb, jsonb, jsonb), public._fresh_save(jsonb), public.use_jobbook(text, integer) from public, anon, authenticated;
grant execute on function public.use_jobbook(text, integer) to authenticated;

-- 初心者裝備已經從遊戲移除（只留下補給箱）：把所有存檔裡的 nb_* 裝備清掉。可重複執行；動到的存檔會先備份一份。
select public._backup_save(s.user_id, 'nb_gear') from public.saves s where s.data::text ~ '"k": ?"nb_(?!box")';
update public.saves s set rev = s.rev + 1, updated_at = now(), data = s.data || jsonb_build_object(
    'bag', (select coalesce(jsonb_agg(case when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'nb\_%' and t.x ->> 'k' <> 'nb_box' then 'null'::jsonb else t.x end order by t.i), '[]'::jsonb)
            from jsonb_array_elements(case when jsonb_typeof(s.data -> 'bag') = 'array' then s.data -> 'bag' else '[]'::jsonb end) with ordinality t(x, i)),
    'eq', (select coalesce(jsonb_object_agg(t.kk, case when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'nb\_%' and t.x ->> 'k' <> 'nb_box' then 'null'::jsonb else t.x end), '{}'::jsonb)
            from jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}'::jsonb end) t(kk, x)),
    'box', (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb)
            from jsonb_array_elements(case when jsonb_typeof(s.data -> 'box') = 'array' then s.data -> 'box' else '[]'::jsonb end) with ordinality t(x, i)
            where not (jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'nb\_%' and t.x ->> 'k' <> 'nb_box')))
    where s.data::text ~ '"k": ?"nb_(?!box")';

-- 背包消耗品「紅色藥水」已經移除（副本裡撿到立刻回血的補給藥水不受影響）：舊存檔裡的藥水每瓶換成 20 金幣。可重複執行；動到的存檔會先備份一份。
select public._backup_save(s.user_id, 'potion') from public.saves s where s.data::text ~ '"k": ?"potion"';
update public.saves s set rev = s.rev + 1, updated_at = now(), data = s.data || jsonb_build_object(
    'gold', (case when jsonb_typeof(s.data -> 'gold') = 'number' then (s.data ->> 'gold')::numeric else 0 end) + 20 * (
        select coalesce(sum(greatest(case when jsonb_typeof(q.x -> 'n') = 'number' then floor((q.x ->> 'n')::numeric) else 1 end, 1)), 0) from (
            select t.x from jsonb_array_elements(case when jsonb_typeof(s.data -> 'bag') = 'array' then s.data -> 'bag' else '[]'::jsonb end) t(x)
            union all
            select t.x from jsonb_array_elements(case when jsonb_typeof(s.data -> 'box') = 'array' then s.data -> 'box' else '[]'::jsonb end) t(x)
        ) q(x) where jsonb_typeof(q.x) = 'object' and q.x ->> 'k' = 'potion'),
    'bag', (select coalesce(jsonb_agg(case when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = 'potion' then 'null'::jsonb else t.x end order by t.i), '[]'::jsonb)
            from jsonb_array_elements(case when jsonb_typeof(s.data -> 'bag') = 'array' then s.data -> 'bag' else '[]'::jsonb end) with ordinality t(x, i)),
    'box', (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb)
            from jsonb_array_elements(case when jsonb_typeof(s.data -> 'box') = 'array' then s.data -> 'box' else '[]'::jsonb end) with ordinality t(x, i)
            where not (jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = 'potion')))
    where s.data::text ~ '"k": ?"potion"';

-- ───────────────────────── 資料重置（世代 epoch） ─────────────────────────
-- 封測換版時把所有玩家的角色資料重新開始：角色名稱、存檔（金幣、等級、裝備、背包、技能、JOB、討伐紀錄）、存檔備份、
-- 副本場次、首通紀錄、最速通關紀錄全部清空；保留 Google 帳號（auth.users）、角色權限（profiles.role：GM／測試玩家）、
-- 停權狀態、預先授權（role_grants）與營運紀錄（audit_log）。
-- 世代：game_config.epoch（從 1 開始）。存檔裡記著自己屬於哪一個世代（ep），save_put 只收目前世代的存檔，
-- 所以重置之後，舊的本機快取、訪客存檔、沒關的舊分頁、舊版用戶端都無法把舊資料寫回雲端，也不能轉移成新角色。
-- 備份：清除前把每一列原封不動存進 backup.season_snapshot（不在 API 開放的 schema，玩家讀不到），可以逐筆查詢或還原。
--   先備份（不清除，可以隨時執行）：select public._season_backup('手動備份');
--   正式重置：見 supabase/reset-season.sql（需要輸入確認字串；同一個交易裡會先自動再備份一次）
insert into public.game_config (k, v) values ('epoch', '1'::jsonb) on conflict (k) do nothing;
create schema if not exists backup;
revoke all on schema backup from public, anon, authenticated;
create table if not exists backup.season_snapshot (
    id    bigint generated always as identity primary key,
    snap  bigint not null,            -- 同一次備份的編號
    ep    integer not null,           -- 備份當下的世代
    note  text,
    tbl   text not null,              -- 來源資料表
    row   jsonb not null,             -- 那一列的完整內容（to_jsonb）
    at    timestamptz not null default now()
);
create index if not exists season_snapshot_snap on backup.season_snapshot (snap, tbl);
create sequence if not exists backup.season_snap_seq;
revoke all on all tables in schema backup from public, anon, authenticated;
revoke all on all sequences in schema backup from public, anon, authenticated;

-- 目前的世代。p_lock = true 時鎖住設定那一列（存檔寫入用 for share，重置用 for update，兩者互斥）
create or replace function public._epoch(p_lock boolean) returns integer
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
    if p_lock then select gc.v into v from public.game_config gc where gc.k = 'epoch' for share;
    else select gc.v into v from public.game_config gc where gc.k = 'epoch'; end if;
    return coalesce((v #>> '{}')::integer, 1);
end $$;

-- 備份：把會被重置清掉的資料表整份存進 backup.season_snapshot。回傳 { snap, ep, counts }
create or replace function public._season_backup(p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    sn bigint := nextval('backup.season_snap_seq');
    ep integer := public._epoch(false);
    t  text;
    n  integer;
    cnt jsonb := '{}'::jsonb;
begin
    foreach t in array array['profiles', 'saves', 'save_backups', 'runs', 'run_firsts', 'clear_records', 'mails'] loop
        execute format('insert into backup.season_snapshot (snap, ep, note, tbl, row) select $1, $2, $3, %L, to_jsonb(x) from public.%I x', t, t) using sn, ep, p_note;
        get diagnostics n = row_count;
        cnt := cnt || jsonb_build_object(t, n);
    end loop;
    return jsonb_build_object('snap', sn, 'ep', ep, 'counts', cnt);
end $$;

-- 正式重置。p_confirm 必須是 'RESET EPOCH <目前世代>'（例如 'RESET EPOCH 1'），避免誤執行。
-- 同一個交易裡：鎖住世代 → 備份 → 清除 → 世代 +1 → 寫營運紀錄。任何一步失敗都會整個復原。回傳 { ok, from, to, snap, counts }
create or replace function public._season_reset(p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    ep  integer;
    bk  jsonb;
begin
    ep := public._epoch(false);
    perform 1 from public.game_config where k = 'epoch' for update; -- 先鎖住：重置期間送來的存檔會等到重置完成，再被新世代拒收
    if p_confirm is distinct from 'RESET EPOCH ' || ep then
        raise exception '確認字串不符：請輸入 RESET EPOCH %', ep using errcode = '22023';
    end if;
    bk := public._season_backup('season reset ' || ep || ' -> ' || (ep + 1));
    delete from public.mails; -- 舊世代的郵件與附件不帶進新角色（發送紀錄 mail_batches 保留）
    delete from public.clear_records;
    delete from public.run_firsts;
    delete from public.runs;
    delete from public.save_backups;
    delete from public.saves;
    update public.profiles set name = null, force_used = false;
    update public.game_config set v = to_jsonb(ep + 1), updated_at = now() where k = 'epoch';
    insert into public.audit_log (actor, action, target, detail) values (null, 'season_reset', null, jsonb_build_object('from', ep, 'to', ep + 1, 'snap', bk -> 'snap', 'counts', bk -> 'counts'));
    return jsonb_build_object('ok', true, 'from', ep, 'to', ep + 1, 'snap', bk -> 'snap', 'counts', bk -> 'counts');
end $$;

-- 只給 SQL Editor（postgres）用：玩家、GM 都不能從遊戲呼叫
revoke execute on function public._epoch(boolean), public._season_backup(text), public._season_reset(text) from public, anon, authenticated;

-- ───────────────────────── 第一位 GM ─────────────────────────
-- 第一位 GM 沒有人可以替他授權，要在 SQL Editor 手動執行一次：
--   已經登入過遊戲：update public.profiles set role = 'gm' where id = (select id from auth.users where email = '你的 Google 信箱');
--   還沒登入過：    insert into public.role_grants (email, role) values ('你的 Google 信箱', 'gm') on conflict (email) do update set role = excluded.role;
-- 之後的 GM／測試玩家都可以在遊戲裡的「GM 管理」面板授權。

-- ───────────────────────── 郵件（v1.0.1） ─────────────────────────
-- 營運寄給玩家的信：補償、活動獎勵、營運通知。玩家只能收信（不能互寄、不能轉送道具），信件與附件都存在伺服器：
--   * 寄信 = 在 mails 為每位收件人插一列，離線的玩家下次上線就看得到（「全體玩家」= 寄送當下已有帳號的所有玩家）。
--   * 附件 items = [{ k, n }, …]：k 是道具代碼（和 src/loot.js／game.js 的 ITEMS 一樣），另外 'gold' = 金幣、'dia' = 鑽石。
--   * 領取（mail_claim）在同一個交易裡鎖住存檔與信件：已領過的不能再領；背包放不下就整封不領（不會進暫存箱、不會折成金幣），
--     玩家整理出空位再領即可，所以附件不會因為背包滿而消失。
--   * 刪除只是隱藏（deleted_at），而且附件還沒領的信不能刪；發送紀錄（mail_batches）與營運紀錄（audit_log）永久保留。
--   * 資料重置（_season_reset）會清掉所有郵件（先備份），發送紀錄保留。
create table if not exists public.mail_batches (
    id          bigint generated always as identity primary key,
    sender_id   uuid,                       -- 寄件的 GM（null = 後台工具）
    sender      text not null,              -- 顯示給玩家的寄件人
    target      text not null check (target in ('one', 'all')),
    target_user uuid,                       -- target = 'one' 時的收件人
    target_name text,                       -- 寄送當下的收件人名稱（顯示用）
    title       text not null,
    body        text not null default '',
    items       jsonb not null default '[]'::jsonb,
    recipients  integer not null default 0,
    created_at  timestamptz not null default now()
);
create table if not exists public.mails (
    id         bigint generated always as identity primary key,
    batch_id   bigint references public.mail_batches (id) on delete set null,
    user_id    uuid not null references auth.users (id) on delete cascade,
    to_name    text,                        -- 寄送當下的收件人名稱
    sender     text not null,
    title      text not null,
    body       text not null default '',
    items      jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now(),
    read_at    timestamptz,
    claimed_at timestamptz,
    deleted_at timestamptz
);
create index if not exists mails_user on public.mails (user_id, created_at desc) where deleted_at is null;
create index if not exists mails_batch on public.mails (batch_id);
alter table public.mail_batches enable row level security;
alter table public.mails enable row level security;
revoke all on public.mail_batches, public.mails from anon, authenticated;

-- 附件整理與檢查：回傳整理過的 [{ k, n }, …]（同一種合併）；不合法就丟出例外。p_cfg = game_config.loot
-- 可以寄的：金幣（1～100,000,000）、鑽石（1～1,000,000）、掉落表裡的道具與裝備、有金幣價值的道具（金幣袋、更名卷軸、補給箱…）。
-- 不能寄：已移除的道具、還沒開放品質的裝備（金裝）。可堆疊的一次最多 9,999 個，不可堆疊的（裝備、補給箱）一次最多 20 件；最多 10 種附件。
create or replace function public._mail_items(p_items jsonb, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    out jsonb := '[]'::jsonb;
    e   jsonb;
    k   text;
    n   numeric;
    i   integer;
    hit integer;
begin
    if p_items is null or jsonb_typeof(p_items) = 'null' then return out; end if;
    if jsonb_typeof(p_items) <> 'array' then raise exception 'bad items' using errcode = '22023'; end if;
    for e in select t.x from jsonb_array_elements(p_items) with ordinality t(x, i) order by t.i loop
        if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'k') <> 'string' or jsonb_typeof(e -> 'n') <> 'number' then raise exception 'bad item' using errcode = '22023'; end if;
        k := e ->> 'k'; n := (e ->> 'n')::numeric;
        if n <> floor(n) or n < 1 then raise exception 'bad count: %', k using errcode = '22023'; end if;
        if k = 'gold' then
            if n > 100000000 then raise exception 'too much gold' using errcode = '22023'; end if;
        elsif k = 'dia' then
            if n > 1000000 then raise exception 'too many diamonds' using errcode = '22023'; end if;
        else
            if k = 'potion' or not ((p_cfg -> 'items') ? k or (p_cfg -> 'val') ? k or (p_cfg -> 'stack') ? k) then raise exception 'unknown item: %', k using errcode = '22023'; end if;
            if coalesce((p_cfg -> 'items' -> k ->> 'q')::integer, 0) > coalesce((p_cfg ->> 'qmax')::integer, 5) and (p_cfg -> 'items' -> k ->> 'sell') is not null then
                raise exception 'quality locked: %', k using errcode = '22023';
            end if;
            if n > (case when (p_cfg -> 'stack') ? k then 9999 else 20 end) then raise exception 'too many: %', k using errcode = '22023'; end if;
        end if;
        hit := null;
        for i in 0 .. jsonb_array_length(out) - 1 loop if out -> i ->> 'k' = k then hit := i; end if; end loop;
        if hit is null then out := out || jsonb_build_array(jsonb_build_object('k', k, 'n', n));
        else out := jsonb_set(out, array[hit::text, 'n'], to_jsonb((out -> hit ->> 'n')::numeric + n)); end if;
    end loop;
    if jsonb_array_length(out) > 10 then raise exception 'too many attachments' using errcode = '22023'; end if;
    return out;
end $$;

-- 把附件放進存檔 p_d。回傳 { ok, d } 或 { ok: false, need: 還要再空出幾格背包 }。背包放不下時不放任何東西（暫存箱、折金幣都不用）。
create or replace function public._mail_give(p_d jsonb, p_items jsonb, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    d    jsonb := p_d;
    c    jsonb := p_cfg || jsonb_build_object('box', 100000); -- 試放：放不下的都進暫存箱，算出還差幾格
    box0 integer := case when jsonb_typeof(p_d -> 'box') = 'array' then jsonb_array_length(p_d -> 'box') else 0 end;
    e    jsonb;
    res  jsonb;
    need integer;
begin
    for e in select t.x from jsonb_array_elements(p_items) with ordinality t(x, i) order by t.i loop
        if e ->> 'k' in ('gold', 'dia') then
            d := jsonb_set(d, array[e ->> 'k'], to_jsonb(coalesce(case when jsonb_typeof(d -> (e ->> 'k')) = 'number' then (d ->> (e ->> 'k'))::numeric end, 0) + (e ->> 'n')::numeric));
        else
            res := public._bag_add(d, e ->> 'k', (e ->> 'n')::integer, c);
            d := res -> 'd';
        end if;
    end loop;
    need := case when jsonb_typeof(d -> 'box') = 'array' then jsonb_array_length(d -> 'box') else 0 end - box0;
    if need > 0 then return jsonb_build_object('ok', false, 'need', need); end if;
    if exists (select 1 from jsonb_array_elements(p_items) t(x) where t.x ->> 'k' not in ('gold', 'dia')) then d := d || jsonb_build_object('bagNew', true); end if;
    return jsonb_build_object('ok', true, 'd', d);
end $$;

-- 信件給用戶端的樣子
create or replace function public._mail_row(m public.mails) returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_build_object('id', m.id, 'sender', m.sender, 'to', m.to_name, 'title', m.title, 'body', m.body, 'items', m.items,
        'at', m.created_at, 'read', m.read_at is not null, 'claimed', m.claimed_at is not null, 'claimed_at', m.claimed_at)
$$;

-- 紅點用：未讀幾封、附件沒領的有幾封
create or replace function public.mail_count() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('unread', count(*) filter (where read_at is null), 'unclaimed', count(*) filter (where claimed_at is null and jsonb_array_length(items) > 0))
    from public.mails where user_id = auth.uid() and deleted_at is null
$$;

-- 信箱：最新的 100 封（沒刪除的）
create or replace function public.mail_list() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_agg(public._mail_row(m) order by m.created_at desc, m.id desc), '[]'::jsonb) from (
        select * from public.mails where user_id = auth.uid() and deleted_at is null order by created_at desc, id desc limit 100) m
$$;

create or replace function public.mail_read(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
    update public.mails set read_at = now() where id = p_id and user_id = auth.uid() and read_at is null and deleted_at is null;
    return jsonb_build_object('ok', true);
end $$;

-- 領取附件。p_ids = 要領的信（「全部領取」就傳所有信的編號），p_rev = 用戶端目前的存檔版本。
-- 依寄送時間由舊到新一封一封放；某一封放不下就跳過（整封不領），繼續試下一封。
-- 回傳 { ok: true, got: [領到的信], need: 放不下的那幾封還差幾格（0 = 全部領完）, rev, data }
--   或 { ok: false, reason: banned | stale | nosave | none | room, need }
create or replace function public.mail_claim(p_ids bigint[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    d    jsonb;
    rv   integer;
    m    public.mails;
    res  jsonb;
    got  jsonb := '[]'::jsonb;
    need integer := 0;
    tried integer := 0;
    alog  jsonb := '[]'::jsonb;
    mgold numeric := 0;
    mdia  numeric := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 先鎖存檔、再鎖信（順序固定，不會互卡）
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for m in select * from public.mails where user_id = uid and id = any(coalesce(p_ids, '{}')) and deleted_at is null and claimed_at is null
             and jsonb_array_length(items) > 0 order by created_at, id for update loop
        tried := tried + 1;
        res := public._mail_give(d, m.items, c);
        if (res ->> 'ok')::boolean then
            -- 資產監控（v1.0.5）：附件裡的裝備記下入帳的識別碼（比領取前的配號大的就是這封信放進來的）
            alog := alog || coalesce((select jsonb_agg(jsonb_build_object('ev', 'mail', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'ref', jsonb_build_object('mail', m.id, 'batch', m.batch_id))) from public._inv(res -> 'd') t(x)
                where (c -> 'items' -> (t.x ->> 'k')) ? 'sell' and public._ju(t.x) > coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then (d ->> 'uid')::numeric end, 0)), '[]'::jsonb);
            mgold := mgold + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(m.items) t(x) where t.x ->> 'k' = 'gold'), 0);
            mdia := mdia + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(m.items) t(x) where t.x ->> 'k' = 'dia'), 0);
            d := res -> 'd';
            update public.mails set claimed_at = now(), read_at = coalesce(read_at, now()) where id = m.id;
            got := got || jsonb_build_array(jsonb_build_object('id', m.id, 'items', m.items));
        else
            need := greatest(need, (res ->> 'need')::integer);
        end if;
    end loop;
    if tried = 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if jsonb_array_length(got) = 0 then return jsonb_build_object('ok', false, 'reason', 'room', 'need', need); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mail_claim', uid, jsonb_build_object('rev', rv + 1, 'mails', got));
    perform public._alog(uid, alog);
    perform public._econ(uid, jsonb_build_object('gold_in:mail', mgold, 'dia_in:mail', mdia, 'mail_claims', jsonb_array_length(got)));
    return jsonb_build_object('ok', true, 'got', got, 'need', need, 'rev', rv + 1, 'data', d);
end $$;

-- 刪除（隱藏）信件。附件還沒領的不會被刪。回傳 { ok, n: 刪了幾封, kept: 因為附件沒領而保留的封數 }
create or replace function public.mail_delete(p_ids bigint[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n integer; k integer;
begin
    if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
    update public.mails set deleted_at = now(), read_at = coalesce(read_at, now())
        where user_id = auth.uid() and id = any(coalesce(p_ids, '{}')) and deleted_at is null and (claimed_at is not null or jsonb_array_length(items) = 0);
    get diagnostics n = row_count;
    select count(*) into k from public.mails where user_id = auth.uid() and id = any(coalesce(p_ids, '{}')) and deleted_at is null;
    return jsonb_build_object('ok', true, 'n', n, 'kept', k);
end $$;

-- ── GM：寄信
-- 收件範圍：'one' = 指定一位玩家（p_user），'all' = 目前所有帳號。回傳 { n: 收件人數, name }（寄信前的確認畫面用）
create or replace function public.gm_mail_scope(p_target text, p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r record;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_target = 'all' then return jsonb_build_object('n', (select count(*) from public.profiles)); end if;
    if p_target <> 'one' then raise exception 'bad target' using errcode = '22023'; end if;
    select p.id, coalesce(p.name, s.data ->> 'name') as name, u.email::text as email into r
        from public.profiles p join auth.users u on u.id = p.id left join public.saves s on s.user_id = p.id where p.id = p_user;
    if not found then raise exception 'no such player' using errcode = '22023'; end if;
    return jsonb_build_object('n', 1, 'name', r.name, 'email', r.email);
end $$;

-- 寄信。回傳 { ok, batch, n }
create or replace function public.gm_mail_send(p_target text, p_user uuid, p_sender text, p_title text, p_body text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    its   jsonb;
    snd   text := btrim(coalesce(p_sender, ''));
    ttl   text := btrim(coalesce(p_title, ''));
    bdy   text := btrim(coalesce(p_body, ''));
    tname text;
    b     bigint;
    n     integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_target not in ('one', 'all') then raise exception 'bad target' using errcode = '22023'; end if;
    if snd = '' then snd := '奧蘭德營運團隊'; end if;
    if char_length(snd) > 20 then raise exception 'sender too long' using errcode = '22023'; end if;
    if char_length(ttl) not between 1 and 40 then raise exception 'bad title' using errcode = '22023'; end if;
    if char_length(bdy) > 1000 then raise exception 'body too long' using errcode = '22023'; end if;
    its := public._mail_items(p_items, public._cfg());
    if p_target = 'one' then
        select coalesce(p.name, s.data ->> 'name') into tname from public.profiles p left join public.saves s on s.user_id = p.id where p.id = p_user;
        if not found then raise exception 'no such player' using errcode = '22023'; end if;
    end if;
    insert into public.mail_batches (sender_id, sender, target, target_user, target_name, title, body, items)
        values (uid, snd, p_target, case when p_target = 'one' then p_user end, tname, ttl, bdy, its) returning id into b;
    insert into public.mails (batch_id, user_id, to_name, sender, title, body, items)
        select b, p.id, coalesce(p.name, s.data ->> 'name'), snd, ttl, bdy, its
        from public.profiles p left join public.saves s on s.user_id = p.id
        where p_target = 'all' or p.id = p_user;
    get diagnostics n = row_count;
    update public.mail_batches set recipients = n where id = b;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mail_send', case when p_target = 'one' then p_user end,
        jsonb_build_object('batch', b, 'target', p_target, 'n', n, 'title', ttl, 'items', its));
    return jsonb_build_object('ok', true, 'batch', b, 'n', n);
end $$;

-- 發送紀錄（新的在前）：每批的收件人數、已讀、已領取
create or replace function public.gm_mail_log(p_limit integer default 30, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return (select coalesce(jsonb_agg(x order by (x ->> 'id')::bigint desc), '[]'::jsonb) from (
        select jsonb_build_object('id', b.id, 'at', b.created_at, 'sender', b.sender, 'target', b.target, 'target_name', b.target_name,
            'title', b.title, 'body', b.body, 'items', b.items, 'n', b.recipients,
            'gm', coalesce((select coalesce(p.name, u.email::text) from public.profiles p join auth.users u on u.id = p.id where p.id = b.sender_id), '後台工具'),
            'read', (select count(*) from public.mails m where m.batch_id = b.id and m.read_at is not null),
            'claimed', (select count(*) from public.mails m where m.batch_id = b.id and m.claimed_at is not null)) as x
        from public.mail_batches b order by b.id desc limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0)) q);
end $$;

revoke execute on function public._mail_items(jsonb, jsonb), public._mail_give(jsonb, jsonb, jsonb), public._mail_row(public.mails),
    public.mail_count(), public.mail_list(), public.mail_read(bigint), public.mail_claim(bigint[], integer), public.mail_delete(bigint[]),
    public.gm_mail_scope(text, uuid), public.gm_mail_send(text, uuid, text, text, text, jsonb), public.gm_mail_log(integer, integer) from public, anon, authenticated;
grant execute on function public.mail_count(), public.mail_list(), public.mail_read(bigint), public.mail_claim(bigint[], integer), public.mail_delete(bigint[]),
    public.gm_mail_scope(text, uuid), public.gm_mail_send(text, uuid, text, text, text, jsonb), public.gm_mail_log(integer, integer) to authenticated;

-- ───────────────────────── 倉庫・裝備商店（v1.0.3） ─────────────────────────
-- 城鎮的兩個 NPC：倉庫管理員（酷酷虎）與裝備商人（班洛）。倉庫存取、買賣裝備與金幣異動全部在這裡完成：
--   wh_move    背包 ⇄ 倉庫。倉庫是存檔裡的 wh 陣列（緊密排列，沒有空格），同一個帳號的所有職業共用，最多 game_config.loot 的 wh 格。
--              可堆疊的道具會先補滿對面現有的堆疊；放不下的部分留在原處（不會消失、不會折成金幣）。身上穿著的裝備要先卸下才能存。
--   shop_buy   用金幣買一件商店販售的裝備（loot 的 shop.buy：道具 → 價格，只有白色基礎裝備），直接放進背包空格；背包滿了不能買。
--   shop_sell  把背包裡的裝備賣掉，每件得到 loot 的 shop.sell[k]（班洛的收購價；沒有列的照 items[k].sell）。強化過或紫色以上的會留營運紀錄。
-- 防複製／重複交易：每個函式都先鎖住存檔那一列，而且 p_rev 必須等於目前的存檔版本（成功後版本 +1）——
--   同一個請求重送、兩台裝置同時操作，第二個都會拿到 stale，不會重複扣款或複製道具。
-- 道具是「搬移」不是「複製再刪除」：同一個交易裡從來源拿掉、放進目的地，任何一步失敗整個交易復原。
-- save_put 不採用用戶端送來的 wh（見 save_put），所以改用戶端或改存檔都動不到倉庫。
-- 開放對象：loot 的 town.on = 'tester'（只有測試玩家／GM）或 'all'（所有玩家）；沒有設定 = 不開放。

create or replace function public._town_on(p_role text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce((p_cfg -> 'town' ->> 'on') = 'all' or ((p_cfg -> 'town' ->> 'on') = 'tester' and p_role in ('tester', 'gm')), false)
$$;

-- p_dir：'in' 背包 → 倉庫、'out' 倉庫 → 背包。p_uids：要搬的道具實體（u），依序處理，一次最多 200 個。
-- 回傳 { ok: true, moved: 搬了幾件, full: 有東西因為對面滿了沒搬（或只搬了一部分）, rev, data }
--   或 { ok: false, reason: banned | off | bad | stale | noitem | full }
create or replace function public.wh_move(p_dir text, p_uids integer[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    cap   integer := coalesce((c ->> 'wh')::integer, 96);
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    wh    jsonb;
    u     integer;
    v     jsonb;
    w     jsonb;
    k     text;
    stack integer;
    n     integer;
    n0    integer;
    have  integer;
    a     integer;
    i     integer;
    idx   integer;
    moved integer := 0;
    is_full boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_dir is null or p_dir not in ('in', 'out') or coalesce(array_length(p_uids, 1), 0) not between 1 and 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) into wh
        from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end) with ordinality t(x, i)
        where jsonb_typeof(t.x) = 'object' and t.x ? 'k';
    foreach u in array p_uids loop
        continue when u is null;
        if p_dir = 'in' then
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
                where jsonb_typeof(t.x) = 'object' and t.x ? 'k' and t.x ->> 'u' = u::text order by t.i limit 1;
            continue when idx is null;
            k := v ->> 'k'; stack := (c -> 'stack' ->> k)::integer;
            n := case when stack is null then 1 else greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1) end;
            n0 := n;
            if stack is not null then -- 先補滿倉庫裡現有的堆疊
                for i in 0 .. jsonb_array_length(wh) - 1 loop
                    exit when n <= 0;
                    w := wh -> i;
                    continue when w ->> 'k' <> k;
                    have := greatest(case when jsonb_typeof(w -> 'n') = 'number' then floor((w ->> 'n')::numeric)::integer else 1 end, 1);
                    continue when have >= stack;
                    a := least(n, stack - have); n := n - a;
                    wh := jsonb_set(wh, array[i::text], w || jsonb_build_object('n', have + a));
                end loop;
            end if;
            if n > 0 and jsonb_array_length(wh) < cap then
                wh := wh || jsonb_build_array(case when stack is null then v else v || jsonb_build_object('n', n) end); n := 0;
            end if;
            if n > 0 then is_full := true; end if;
            continue when n = n0;
            bag := jsonb_set(bag, array[idx::text], case when n > 0 then v || jsonb_build_object('n', n) else 'null'::jsonb end);
            moved := moved + 1;
        else
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(wh) with ordinality t(x, i)
                where t.x ->> 'u' = u::text order by t.i limit 1;
            continue when idx is null;
            k := v ->> 'k'; stack := (c -> 'stack' ->> k)::integer;
            n := case when stack is null then 1 else greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1) end;
            n0 := n;
            if stack is not null then -- 先補滿背包裡現有的堆疊
                for i in 0 .. jsonb_array_length(bag) - 1 loop
                    exit when n <= 0;
                    w := bag -> i;
                    continue when jsonb_typeof(w) <> 'object' or w ->> 'k' <> k;
                    have := greatest(case when jsonb_typeof(w -> 'n') = 'number' then floor((w ->> 'n')::numeric)::integer else 1 end, 1);
                    continue when have >= stack;
                    a := least(n, stack - have); n := n - a;
                    bag := jsonb_set(bag, array[i::text], w || jsonb_build_object('n', have + a));
                end loop;
            end if;
            if n > 0 then
                select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
                if i is not null then
                    bag := jsonb_set(bag, array[i::text], case when stack is null then v else v || jsonb_build_object('n', n) end); n := 0;
                end if;
            end if;
            if n > 0 then is_full := true; end if;
            continue when n = n0;
            if n > 0 then wh := jsonb_set(wh, array[idx::text], v || jsonb_build_object('n', n));
            else wh := wh - idx; end if;
            moved := moved + 1;
        end if;
    end loop;
    if moved = 0 then return jsonb_build_object('ok', false, 'reason', case when is_full then 'full' else 'noitem' end); end if;
    d := d || jsonb_build_object('bag', bag, 'wh', wh);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'moved', moved, 'full', is_full, 'rev', rv + 1, 'data', d);
end $$;

-- 買一件商店的裝備。回傳 { ok: true, u: 新道具的實體編號, price, rev, data } 或 { ok: false, reason: banned | off | stale | noitem | gold | full }
create or replace function public.shop_buy(p_k text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    price numeric;
    gold  numeric;
    i     integer;
    u     integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'buy' -> p_k) = 'number' then (c -> 'shop' -> 'buy' ->> p_k)::numeric end;
    if price is null or price <= 0 or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    u := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', u, 'k', p_k));
    d := d || jsonb_build_object('bag', bag, 'uid', u, 'gold', gold - price);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    -- 資產監控（v1.0.5）
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'u', u, 'ref', jsonb_build_object('gold', price))));
    perform public._econ(uid, jsonb_build_object('gold_out:shop_buy', price, 'shop_buy_n', 1));
    return jsonb_build_object('ok', true, 'u', u, 'price', price, 'rev', rv + 1, 'data', d);
end $$;

-- 賣掉背包裡的裝備（p_uids：道具實體的 u，一次最多 100 件；不能賣的、找不到的會跳過）。
-- 回傳 { ok: true, n: 賣了幾件, gold: 得到的金幣, rev, data } 或 { ok: false, reason: banned | off | bad | stale | noitem }
create or replace function public.shop_sell(p_uids integer[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    bag   jsonb;
    u     integer;
    v     jsonb;
    idx   integer;
    price numeric;
    total numeric := 0;
    n     integer := 0;
    note  jsonb := '[]'::jsonb;
    gold  numeric;
    alog  jsonb := '[]'::jsonb; -- 資產監控（v1.0.5）
    frz   integer := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(array_length(p_uids, 1), 0) not between 1 and 100 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    foreach u in array p_uids loop
        continue when u is null;
        select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
            where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = u::text order by t.i limit 1;
        continue when idx is null;
        price := case when coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 -- 本來就能賣的裝備，才用班洛的收購價（shop.sell）
            then coalesce((c -> 'shop' -> 'sell' ->> (v ->> 'k'))::numeric, (c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric) else 0 end;
        continue when price <= 0;
        if public._frozen(uid, u) then frz := frz + 1; continue; end if; -- 回收案件凍結中的裝備不能賣（v1.0.5）
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        total := total + price; n := n + 1;
        alog := alog || jsonb_build_array(jsonb_build_object('ev', 'sell', 'k', v ->> 'k', 'u', u, 'e', coalesce(v -> 'e', '0'::jsonb), 'ref', jsonb_build_object('gold', price)));
        if coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0) >= 3 or v ? 'e' then note := note || jsonb_build_array(v); end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', false, 'reason', case when frz > 0 then 'frozen' else 'noitem' end); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('bag', bag, 'gold', gold + total);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    if jsonb_array_length(note) > 0 then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'shop_sell', uid, jsonb_build_object('rev', rv + 1, 'gold', total, 'items', note));
    end if;
    perform public._alog(uid, alog);
    perform public._econ(uid, jsonb_build_object('gold_in:shop_sell', total, 'shop_sell_n', n));
    return jsonb_build_object('ok', true, 'n', n, 'gold', total, 'rev', rv + 1, 'data', d);
end $$;

revoke execute on function public._town_on(text, jsonb), public.wh_move(text, integer[], integer), public.shop_buy(text, integer), public.shop_sell(integer[], integer) from public, anon, authenticated;
grant execute on function public.wh_move(text, integer[], integer), public.shop_buy(text, integer), public.shop_sell(integer[], integer) to authenticated;

-- ───────────────────────── 全服重啟（GM；v1.0.3） ─────────────────────────
-- GM 在管理介面排定「幾分鐘後重啟」：所有在線玩家看到公告與倒數，歸零時用戶端自動結算戰鬥、存檔、重新載入最新版本。
-- 重啟狀態只存在伺服器（restarts），不依賴 GM 的瀏覽器：用戶端開頁、登入、回到前景、恢復連線與定時都會呼叫 restart_state 取得目前狀態。
--   頻道 ch：'prod' 正式站、'beta' 測試站（/beta/）。兩邊各自排程、互不影響；一個頻道同時只有一筆「等待中」的重啟（重新排定會取代舊的）。
--   時間到（at <= now()）就算「已執行」，不需要任何背景工作；已執行的最後一筆的編號就是這個頻道的「世代」gen。
-- 用戶端每個請求都帶 x-ol-client: <頻道>.<版本>.<世代>（src/account.js；版本 = index.html 的 ?v=，世代 = 開頁時 restart_state 回傳的 gen）。
--   沒帶的（這個功能之前的舊版用戶端）視為 prod.0.0。
-- 擋舊版（_rs_stale）：世代比頻道目前的世代舊（重啟時沒有重新載入），或版本低於那次重啟指定的最低版本 min_v（重新載入後仍拿到舊的快取）
--   → 出征、掉落判定、轉盤、強化、買賣、倉庫、領信、手記、改名一律回 { ok: false, reason: 'restart' }。
--   仍然可以：account_bootstrap、save_put（存檔，照常經過伺服器的存檔檢查）、run_settle／run_claim（中斷結算：只發伺服器已記錄的戰利品與經驗，
--   終局王沒有在重啟前倒下就不發通關獎勵；同一場只能結算一次）、讀信。
-- 重啟前 lock 秒（game_config 'restart' 的 lock，預設 720 = 一場正常討伐 11:05＋結算）起 run_start 回 rslock：不再開新副本。
-- 正式服的重啟由 game_config 'restart' 的 prod 開關控制（v1.0.4 起 true；設成 false 就只能排 beta）。
-- 只有 GM 能排定／取消；每次操作都寫進 audit_log（restart_set／restart_cancel），restarts 本身也保留完整紀錄（誰、何時、原因、被誰取消）。
create table if not exists public.restarts (
    id           bigint generated always as identity primary key,
    ch           text not null check (ch in ('prod', 'beta')),
    at           timestamptz not null,
    reason       text not null default '',
    msg          text not null default '',
    min_v        integer not null default 0,     -- 重啟後要求的最低用戶端版本（index.html 的 ?v=）；0 = 不限
    created_by   uuid,
    created_at   timestamptz not null default now(),
    cancelled_at timestamptz,
    cancelled_by uuid,
    cancel_why   text                            -- 'gm' 手動取消、'replaced' 被新的排程取代
);
create index if not exists restarts_live on public.restarts (ch, at) where cancelled_at is null;
alter table public.restarts enable row level security;
revoke all on public.restarts from anon, authenticated;
insert into public.game_config (k, v) values ('restart', '{"lock": 720, "prod": true}'::jsonb) on conflict (k) do nothing;
update public.game_config set v = v || '{"prod": true}'::jsonb where k = 'restart' and coalesce((v ->> 'prod')::boolean, false) = false; -- v1.0.4（2026-12-06）正式公開：開放正式服的重啟

-- 這個請求的用戶端：{ ch, v, gen }（來自請求標頭 x-ol-client；沒有或格式不對 = 舊版用戶端 prod.0.0）
create or replace function public._client() returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    h text;
    m text[];
begin
    begin
        h := (nullif(current_setting('request.headers', true), '')::jsonb) ->> 'x-ol-client';
    exception when others then h := null;
    end;
    m := regexp_match(coalesce(h, ''), '^(prod|beta)\.([0-9]{1,6})\.([0-9]{1,15})$');
    if m is null then return jsonb_build_object('ch', 'prod', 'v', 0, 'gen', 0); end if;
    return jsonb_build_object('ch', m[1], 'v', m[2]::integer, 'gen', m[3]::bigint);
end $$;

-- 頻道目前的世代與最低版本：最後一筆已執行（時間已到、沒被取消）的重啟。還沒重啟過 = { gen: 0, min_v: 0 }
create or replace function public._rs_now(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_build_object('gen', r.id, 'min_v', r.min_v) from public.restarts r
        where r.ch = p_ch and r.cancelled_at is null and r.at <= now() order by r.at desc, r.id desc limit 1),
        jsonb_build_object('gen', 0, 'min_v', 0))
$$;

-- 這個請求是不是來自「重啟後還沒重新載入」或「版本過舊」的用戶端
create or replace function public._rs_stale() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
    c jsonb := public._client();
    g jsonb := public._rs_now(c ->> 'ch');
begin
    return (c ->> 'gen')::bigint < (g ->> 'gen')::bigint or (c ->> 'v')::integer < (g ->> 'min_v')::integer;
end $$;

-- 這個請求的頻道是不是已經進入「重啟前不再開新副本」的時段：回傳重啟時間（毫秒），不是就回 null
create or replace function public._rs_lock() returns bigint
language sql stable security definer set search_path = '' as $$
    select floor(extract(epoch from min(r.at)) * 1000)::bigint from public.restarts r
    where r.ch = public._client() ->> 'ch' and r.cancelled_at is null and r.at > now()
      and r.at <= now() + make_interval(secs => coalesce((select (gc.v ->> 'lock')::numeric from public.game_config gc where gc.k = 'restart'), 720)::double precision)
$$;

-- 用戶端查詢重啟狀態（不用登入也能查：訪客同樣要看到公告與倒數）。
-- 回傳 { now, gen, min_v, lock, next: { id, at, set, reason, msg } | null }（時間都是伺服器時間的毫秒；用戶端用 now 校正自己的時鐘）
create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now() order by x.at limit 1;
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen', 'min_v', g -> 'min_v',
        'lock', coalesce((select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg) end);
end $$;

-- GM：排定重啟。p_ch = 'beta' | 'prod'；p_minutes = 幾分鐘後（1～1440）；p_min_v = 重啟後要求的最低用戶端版本（0 = 不限）。
-- 同一個頻道原本等待中的重啟會被取代。回傳 { ok: true, id, at } 或 { ok: false, reason: bad | prod_off }
create or replace function public.gm_restart_set(p_ch text, p_minutes integer, p_reason text, p_msg text, p_min_v integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    cfg jsonb;
    rs  text := btrim(coalesce(p_reason, ''));
    ms  text := btrim(coalesce(p_msg, ''));
    mv  integer := greatest(coalesce(p_min_v, 0), 0);
    t   timestamptz;
    rid bigint;
    old bigint[];
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_ch is null or p_ch not in ('prod', 'beta') or p_minutes is null or p_minutes < 1 or p_minutes > 1440
       or rs = '' or char_length(rs) > 80 or char_length(ms) > 500 or mv > 999999 then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    select v into cfg from public.game_config where k = 'restart' for update; -- 排程一次一個：同時按下的兩個 GM 依序處理
    if p_ch = 'prod' and not coalesce((cfg ->> 'prod')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'prod_off'); end if;
    with x as (update public.restarts set cancelled_at = now(), cancelled_by = uid, cancel_why = 'replaced'
        where ch = p_ch and cancelled_at is null and at > now() returning id)
    select array_agg(id) into old from x;
    t := now() + make_interval(mins => p_minutes);
    insert into public.restarts (ch, at, reason, msg, min_v, created_by) values (p_ch, t, rs, ms, mv, uid) returning id into rid;
    insert into public.audit_log (actor, action, detail) values (uid, 'restart_set',
        jsonb_build_object('id', rid, 'ch', p_ch, 'minutes', p_minutes, 'at', t, 'reason', rs, 'msg', ms, 'min_v', mv, 'replaced', coalesce(to_jsonb(old), '[]'::jsonb)));
    return jsonb_build_object('ok', true, 'id', rid, 'at', floor(extract(epoch from t) * 1000)::bigint);
end $$;

-- GM：取消還沒執行的重啟。回傳 { ok: true } 或 { ok: false, reason: gone }（已經執行、已經取消或不存在）
create or replace function public.gm_restart_cancel(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.restarts;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    update public.restarts set cancelled_at = now(), cancelled_by = uid, cancel_why = 'gm'
        where id = p_id and cancelled_at is null and at > now() returning * into r;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    insert into public.audit_log (actor, action, detail) values (uid, 'restart_cancel',
        jsonb_build_object('id', r.id, 'ch', r.ch, 'at', r.at, 'reason', r.reason, 'left_s', round(extract(epoch from r.at - now()))));
    return jsonb_build_object('ok', true);
end $$;

-- GM：重啟排程與操作紀錄（新的在前，最多 40 筆）。
-- 回傳 { now, lock, prod: 正式站是否開放, gen: { prod, beta }, rows: [{ id, ch, at, set, reason, msg, min_v, by, st: wait | done | cancel, cat, cby, why }] }
create or replace function public.gm_restart_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cfg jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select v into cfg from public.game_config where k = 'restart';
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
        'lock', coalesce((cfg ->> 'lock')::integer, 720), 'prod', coalesce((cfg ->> 'prod')::boolean, false),
        'gen', jsonb_build_object('prod', public._rs_now('prod'), 'beta', public._rs_now('beta')),
        'rows', coalesce((select jsonb_agg(t.j order by t.id desc) from (
            select r.id, jsonb_build_object('id', r.id, 'ch', r.ch, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
                'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg, 'min_v', r.min_v,
                'by', coalesce(p1.name, 'GM'), 'st', case when r.cancelled_at is not null then 'cancel' when r.at <= now() then 'done' else 'wait' end,
                'cat', floor(extract(epoch from r.cancelled_at) * 1000)::bigint, 'cby', p2.name, 'why', r.cancel_why) j
            from public.restarts r left join public.profiles p1 on p1.id = r.created_by left join public.profiles p2 on p2.id = r.cancelled_by
            order by r.id desc limit 40) t), '[]'::jsonb));
end $$;

revoke execute on function public._client(), public._rs_now(text), public._rs_stale(), public._rs_lock(), public.restart_state(text),
    public.gm_restart_set(text, integer, text, text, integer), public.gm_restart_cancel(bigint), public.gm_restart_list() from public, anon, authenticated;
grant execute on function public.restart_state(text) to anon, authenticated;
grant execute on function public.gm_restart_set(text, integer, text, text, integer), public.gm_restart_cancel(bigint), public.gm_restart_list() to authenticated;

-- ───────────────────────── 資產監控・回收・經濟統計（v1.0.5） ─────────────────────────
-- 目的：正式營運前把「誰有什麼、從哪裡來、去了哪裡」記在伺服器，GM 可以查詢、偵測異常、回收與補償。
-- 原則（效能）：
--   * 全部在伺服器完成，寫入都搭在既有的交易裡（結算、強化、買賣、領信…）：用戶端不多送任何請求，戰鬥中的請求頻率不變。
--   * 不記錄移動、攻擊、受傷、一般怪物死亡、撿金幣；戰鬥只在結算時記一筆摘要（econ_daily 的每日彙總）。
--   * 只有「裝備」的取得／強化／銷毀／交易／回收寫履歷（asset_log）；經濟統計是每日彙總（econ_daily），查詢不用掃歷史。
--   * 異常掃描（_asset_scan）與持有量統計只在 GM 開啟管理介面時執行，唯讀存檔、不鎖任何玩家資料；一般玩家讀不到這些資料表。
--   * 監控本身出錯不會影響遊戲：_alog／_econ／_flag／_save_track 內部吃掉所有例外（寧可少記一筆，不能讓結算失敗）。
-- 裝備識別碼：帳號 + 存檔內的實體編號 u（_bag_add 由 save.uid 遞增配發，同一帳號內不重複；裝備不能交易，所以 帳號+u 就是全服唯一）。
-- 設定 game_config 'assets'：
--   exec       回收／凍結／返還可以作用的對象：'tester' = 只能對測試玩家與 GM 的帳號執行（測試期間）；'all' = 所有帳號（營運確認後才開）
--   gold_hi／q3_hi／q4_hi／lucky   統計型異常的門檻（金幣持有、紫裝／紅裝持有件數、24 小時內取得紫裝以上件數）
--   keep_days  白／綠裝履歷保留天數（藍裝以上、回收與返還紀錄永久保留）
insert into public.game_config (k, v) values ('assets', '{"exec": "tester", "gold_hi": 1000000, "q3_hi": 8, "q4_hi": 4, "lucky": 4, "keep_days": 90}'::jsonb) on conflict (k) do nothing;

-- 裝備履歷。ev：drop 怪物掉落／wheel 討伐寶箱（免費）／spin 討伐寶箱（付費）／mail 郵件附件／buy 商店購買／supply 測試補給／
--   legacy 舊版資產（v1.0.5 之前就持有，沒有履歷）／enh_ok 強化成功／enh_fail 強化失敗（銷毀）／sell 賣給商人／autosell 背包與暫存箱都滿，結算時自動折成金幣／
--   gone 從存檔消失（用戶端本機賣出或舊版流程）／recall GM 回收／return GM 返還
create table if not exists public.asset_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    ev      text not null,
    k       text not null,
    u       integer,
    q       smallint,
    e       smallint not null default 0,
    env     text,                -- prod／beta（請求來自哪個站）
    role    text,                -- 當下的角色：player／tester／gm
    ref     jsonb                -- 佐證：{ run, dg, diff } / { mail } / { from, rate } / { gold } / { case }
);
create index if not exists asset_log_item on public.asset_log (user_id, u);
create index if not exists asset_log_at on public.asset_log (at);

-- 每日經濟彙總（台灣時間的日期）。m = 指標、dim = 細項（例如 goblin@2）。同一天同一指標只有一列，數值累加。
create table if not exists public.econ_daily (
    day  date not null,
    env  text not null,
    role text not null,
    m    text not null,
    dim  text not null default '',
    v    numeric not null default 0,
    primary key (day, env, role, m, dim)
);
-- 全服持有量快照（每天一列，GM 開啟經濟頁時更新；同一天內 10 分鐘更新一次）
create table if not exists public.econ_snap (
    day date primary key,
    at  timestamptz not null default now(),
    v   jsonb not null
);

-- 異常紀錄。sev 風險：1 低（統計註記）2 中 3 高。同一個帳號・種類・dkey 只有一列（重複發生累加 n、更新 last_at 與證據）。
-- state：open 待處理／watch 觀察中／ok 已確認沒問題。異常不等於作弊：這裡只記錄，不會自動回收或停權。
create table if not exists public.asset_flags (
    id         bigint generated always as identity primary key,
    at         timestamptz not null default now(),
    last_at    timestamptz not null default now(),
    user_id    uuid,
    kind       text not null,
    sev        smallint not null default 1,
    dkey       text not null default '',
    n          integer not null default 1,
    detail     jsonb,
    state      text not null default 'open' check (state in ('open', 'watch', 'ok')),
    note       text,
    handled_by uuid,
    handled_at timestamptz
);
create unique index if not exists asset_flags_key on public.asset_flags (user_id, kind, dkey);
create index if not exists asset_flags_open on public.asset_flags (state, sev desc, last_at desc);

-- 回收案件。state：draft 已建立（只有清單，玩家不受影響）／frozen 已凍結（清單上的裝備不能強化、不能賣）／done 已執行／void 已作廢
create table if not exists public.recall_cases (
    id         bigint generated always as identity primary key,
    title      text not null,
    reason     text not null,
    filter     jsonb not null,
    comp       jsonb not null default '{}'::jsonb,   -- 補償規則 { dia: { "3": 50 }, gold: { "3": 0 }, enh: true }
    mail       jsonb not null default '{}'::jsonb,   -- 補償信 { sender, title, body }
    state      text not null default 'draft' check (state in ('draft', 'frozen', 'done', 'void')),
    created_by uuid,
    created_at timestamptz not null default now(),
    done_by    uuid,
    done_at    timestamptz,
    sum        jsonb
);
-- 案件裡的每一件裝備。item = 原始資料（含強化等級），回收後留在這裡，不刪除；返還時照這份還回去。
-- state：listed 列入／frozen 凍結／recalled 已回收／missing 執行時已不在（玩家已賣掉或強化失敗，不回收也不補償）／returned 已返還／void 案件作廢
create table if not exists public.recall_items (
    id      bigint generated always as identity primary key,
    case_id bigint not null references public.recall_cases (id),
    user_id uuid not null,
    loc     text not null,       -- bag／eq／box／wh／mail（未領郵件）／run（未結算場次）
    pos     text not null,       -- 存檔內：u；mail：信件編號；run：場次編號
    k       text not null,
    u       integer,
    q       smallint,
    e       smallint not null default 0,
    n       integer not null default 1,
    item    jsonb not null,
    src     text,                -- 建立案件當下查到的取得來源（asset_log 的 ev；pending = 尚未入帳）
    got_at  timestamptz,
    comp    jsonb,               -- 這一件的補償 { dia, gold, stone }
    state   text not null default 'listed' check (state in ('listed', 'frozen', 'recalled', 'missing', 'returned', 'void')),
    at      timestamptz,
    ret_by  uuid,
    ret_at  timestamptz,
    ret_u   integer
);
create unique index if not exists recall_items_key on public.recall_items (case_id, user_id, loc, pos, k);
-- 同一件裝備同時只能在一個進行中的案件裡（不會被兩個案件各回收／補償一次）
create unique index if not exists recall_items_live on public.recall_items (user_id, u, k) where state in ('listed', 'frozen') and u is not null;
create index if not exists recall_items_frozen on public.recall_items (user_id, u) where state = 'frozen';
-- 每個案件每位玩家只發一次補償（主鍵擋重複）
create table if not exists public.recall_comps (
    case_id    bigint not null references public.recall_cases (id),
    user_id    uuid not null,
    items      jsonb not null,
    mail_id    bigint,
    at         timestamptz not null default now(),
    revoked_at timestamptz,
    primary key (case_id, user_id)
);
alter table public.asset_log    enable row level security;
alter table public.econ_daily   enable row level security;
alter table public.econ_snap    enable row level security;
alter table public.asset_flags  enable row level security;
alter table public.recall_cases enable row level security;
alter table public.recall_items enable row level security;
alter table public.recall_comps enable row level security;
revoke all on public.asset_log, public.econ_daily, public.econ_snap, public.asset_flags, public.recall_cases, public.recall_items, public.recall_comps from anon, authenticated;

-- ── 內部：記錄（都不會丟出例外）
-- 寫裝備履歷。p_rows = [{ ev, k, u, e, ref }, …]，一次寫完。
create or replace function public._alog(p_uid uuid, p_rows jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare c jsonb;
begin
    if p_uid is null or p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then return; end if;
    begin
        c := public._cfg();
        insert into public.asset_log (user_id, ev, k, u, q, e, env, role, ref)
            select p_uid, t.x ->> 'ev', t.x ->> 'k', (t.x ->> 'u')::integer, (c -> 'items' -> (t.x ->> 'k') ->> 'q')::smallint,
                   coalesce((t.x ->> 'e')::smallint, 0), public._client() ->> 'ch', (select p.role from public.profiles p where p.id = p_uid), t.x -> 'ref'
            from jsonb_array_elements(p_rows) with ordinality t(x, i) where t.x ->> 'k' is not null order by t.i;
    exception when others then null;
    end;
end $$;

-- 累加每日彙總。p_m = { "指標|細項": 數值, … }（沒有 | 就是沒有細項）；0 與 null 不寫。依鍵排序寫入，同時結算的玩家不會互相死結。
create or replace function public._econ(p_uid uuid, p_m jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
    if p_m is null or jsonb_typeof(p_m) <> 'object' then return; end if;
    begin
        insert into public.econ_daily as d (day, env, role, m, dim, v)
            select (now() at time zone 'Asia/Taipei')::date, public._client() ->> 'ch', coalesce((select p.role from public.profiles p where p.id = p_uid), 'player'),
                   split_part(t.k, '|', 1), split_part(t.k, '|', 2), (t.v #>> '{}')::numeric
            from jsonb_each(p_m) t(k, v) where jsonb_typeof(t.v) = 'number' and (t.v #>> '{}')::numeric <> 0 order by t.k
            on conflict (day, env, role, m, dim) do update set v = d.v + excluded.v;
    exception when others then null;
    end;
end $$;

-- 記一筆異常（同帳號・種類・dkey 已經有就累加）。已經被 GM 標記過的狀態不會被改掉。
create or replace function public._flag(p_uid uuid, p_kind text, p_sev integer, p_dkey text, p_detail jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
    begin
        insert into public.asset_flags as f (user_id, kind, sev, dkey, detail) values (p_uid, p_kind, p_sev, coalesce(p_dkey, ''), p_detail)
            on conflict (user_id, kind, dkey) do update set n = f.n + 1, last_at = now(), detail = excluded.detail, sev = greatest(f.sev, excluded.sev);
    exception when others then null;
    end;
end $$;
create or replace function public._today() returns text
language sql stable set search_path = '' as $$ select to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD') $$;

-- 這件裝備是不是被回收案件凍結（凍結中不能強化、不能賣）
create or replace function public._frozen(p_uid uuid, p_u integer) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.recall_items i where i.user_id = p_uid and i.u = p_u and i.state = 'frozen')
$$;

-- 強化到 +p_e 累計花掉的金幣與強化石（和 enhance_item 的 golds／stones 同一份表；武器與防具相同）
create or replace function public._enh_spent(p_e integer) returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_build_object(
        'gold', coalesce((select sum(t.g) from unnest(array[50, 100, 150, 200, 250, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 10000]) with ordinality t(g, i) where t.i <= p_e), 0),
        'stone', coalesce((select sum(t.s) from unnest(array[1, 1, 2, 2, 3, 3, 5, 5, 10, 10, 20, 20, 40, 40, 80]) with ordinality t(s, i) where t.i <= p_e), 0))
$$;

-- save_put 用：存檔寫入前後的差異。金幣在用戶端的增減（使用金幣袋、洗點…）記進每日彙總；藍裝以上從存檔消失記一筆履歷（gone）。
-- 只有金幣或道具欄真的有變動時才會計算與寫入；一般的存檔（設定、位置、技能配點）不產生任何額外寫入。
create or replace function public._save_track(p_uid uuid, p_old jsonb, p_new jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb;
    g0   numeric;
    g1   numeric;
    gone jsonb;
begin
    begin
        if (p_new -> 'gold') is distinct from (p_old -> 'gold') then
            g0 := case when jsonb_typeof(p_old -> 'gold') = 'number' then (p_old ->> 'gold')::numeric else 0 end;
            g1 := case when jsonb_typeof(p_new -> 'gold') = 'number' then (p_new ->> 'gold')::numeric else 0 end;
            perform public._econ(p_uid, jsonb_build_object(case when g1 > g0 then 'gold_in:client' else 'gold_out:client' end, abs(g1 - g0)));
        end if;
        if (p_new -> 'bag') is distinct from (p_old -> 'bag') or (p_new -> 'eq') is distinct from (p_old -> 'eq') or (p_new -> 'box') is distinct from (p_old -> 'box') then
            c := public._cfg();
            select jsonb_agg(jsonb_build_object('ev', 'gone', 'k', o.x ->> 'k', 'u', o.x -> 'u', 'e', coalesce(o.x -> 'e', '0'::jsonb))) into gone
                from public._inv(p_old) o(x)
                where coalesce((c -> 'items' -> (o.x ->> 'k') ->> 'q')::integer, 0) >= 2 and (c -> 'items' -> (o.x ->> 'k')) ? 'sell'
                  and not exists (select 1 from public._inv(p_new) w(x) where w.x ->> 'u' = o.x ->> 'u' and w.x ->> 'k' = o.x ->> 'k');
            if gone is not null then perform public._alog(p_uid, gone); end if;
        end if;
    exception when others then null;
    end;
end $$;

-- 帳號擁有的全部道具實體與所在位置（背包、身上、暫存箱、倉庫）
create or replace function public._inv_loc(p_d jsonb) returns table (loc text, pos text, x jsonb)
language sql immutable set search_path = '' as $$
    select 'bag', (t.i - 1)::text, t.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) with ordinality t(x, i) where jsonb_typeof(t.x) = 'object' and t.x ? 'k'
    union all select 'eq', t.k, t.x from jsonb_each(case when jsonb_typeof(p_d -> 'eq') = 'object' then p_d -> 'eq' else '{}'::jsonb end) t(k, x) where jsonb_typeof(t.x) = 'object' and t.x ? 'k'
    union all select 'box', (t.i - 1)::text, t.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'box') = 'array' then p_d -> 'box' else '[]'::jsonb end) with ordinality t(x, i) where jsonb_typeof(t.x) = 'object' and t.x ? 'k'
    union all select 'wh', (t.i - 1)::text, t.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'wh') = 'array' then p_d -> 'wh' else '[]'::jsonb end) with ordinality t(x, i) where jsonb_typeof(t.x) = 'object' and t.x ? 'k'
$$;
-- 安全地把道具的 u 轉成整數（不是整數回 null）
create or replace function public._ju(p_x jsonb) returns integer
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p_x -> 'u') = 'number' and (p_x ->> 'u') ~ '^[0-9]{1,9}$' then (p_x ->> 'u')::integer end
$$;

-- 基準：把目前所有存檔裡「還沒有任何履歷」的裝備記成舊版資產（legacy）。不捏造來源；
-- 只有在場次紀錄（runs，只保留 3 天）裡這個帳號、這種裝備剛好只有一筆、帳號也只持有一件時，才把那一場附在 ref 當佐證（from_run）。
-- v1.0.5 更新檔執行一次；可重複執行（已有履歷的不會再寫）。回傳寫了幾筆。
create or replace function public._asset_baseline() returns integer
language sql security definer set search_path = '' as $$
    with c as (select v from public.game_config where k = 'loot'),
    it as (select s.user_id, t.x ->> 'k' as k, public._ju(t.x) as u, coalesce(case when jsonb_typeof(t.x -> 'e') = 'number' then (t.x ->> 'e')::numeric end, 0)::smallint as e,
                  (c.v -> 'items' -> (t.x ->> 'k') ->> 'q')::smallint as q, count(*) over (partition by s.user_id, t.x ->> 'k') as held
           from public.saves s cross join c cross join lateral public._inv_all(s.data) t(x) where (c.v -> 'items' -> (t.x ->> 'k')) ? 'sell'),
    rn as (select r.user_id, e.x ->> 0 as k, count(*) as n, min(r.id::text) as run, min(r.dungeon) as dg, min(r.diff) as diff, min((e.x ->> 2)::integer) as src, min(r.settled_at) as at
           from public.runs r cross join lateral jsonb_array_elements(r.loot) e(x) where r.settled_at is not null group by 1, 2),
    ins as (insert into public.asset_log (user_id, ev, k, u, q, e, env, role, ref)
        select it.user_id, 'legacy', it.k, it.u, it.q, it.e, null, (select p.role from public.profiles p where p.id = it.user_id),
               case when it.held = 1 and rn.n = 1 then jsonb_build_object('from_run', true, 'run', rn.run, 'dg', rn.dg, 'diff', rn.diff, 'src', rn.src, 'at', rn.at) end
        from it left join rn on rn.user_id = it.user_id and rn.k = it.k
        where it.u is not null and not exists (select 1 from public.asset_log a where a.user_id = it.user_id and a.u = it.u and a.k = it.k)
        returning 1)
    select count(*)::integer from ins
$$;

-- ── 異常掃描：唯讀掃過所有存檔，把結果寫進 asset_flags。只由 GM 介面觸發（gm_scan），不在任何玩家的請求裡執行。回傳 { found, pruned }
create or replace function public._asset_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    a    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    j    jsonb := c -> 'job';
    r    record;
    cnt  integer := 0;
    prn  integer := 0;
    xn   integer;
begin
    if c is null then return jsonb_build_object('found', 0, 'pruned', 0); end if;
    for r in
        with it as (select s.user_id, s.data, l.loc, l.x, l.x ->> 'k' as k, public._ju(l.x) as u,
                           (c -> 'items' -> (l.x ->> 'k') ->> 'q')::integer as q, (c -> 'items' -> (l.x ->> 'k')) ? 'sell' as gear,
                           (c -> 'items' -> (l.x ->> 'k')) is not null or (c -> 'val') ? (l.x ->> 'k') or (c -> 'stack') ? (l.x ->> 'k') as known,
                           greatest(coalesce(case when jsonb_typeof(l.x -> 'n') = 'number' then (l.x ->> 'n')::numeric end, 1), 1) as amt,
                           coalesce(case when jsonb_typeof(l.x -> 'e') = 'number' then (l.x ->> 'e')::numeric end, 0) as e
                    from public.saves s cross join lateral public._inv_loc(s.data) l)
        -- 重複識別碼（同一個存檔裡兩個道具用同一個 u）
        select it.user_id, 'dup_uid' as kind, 3 as sev, 'u' || it.u as dkey, jsonb_build_object('u', it.u, 'items', jsonb_agg(jsonb_build_object('k', it.k, 'loc', it.loc, 'e', it.e))) as detail
            from it where it.u is not null group by it.user_id, it.u having count(*) > 1
        union all -- 識別碼超過存檔的配號計數（不是伺服器配出來的）
        select it.user_id, 'uid_ahead', 2, 'u' || it.u, jsonb_build_object('u', it.u, 'k', it.k, 'loc', it.loc, 'uid', it.data -> 'uid') from it
            where it.u is not null and it.u > coalesce(case when jsonb_typeof(it.data -> 'uid') = 'number' then (it.data ->> 'uid')::numeric end, 0)
        union all -- 不存在的道具
        select it.user_id, 'unknown_item', 2, it.k || '@' || it.loc, jsonb_build_object('k', it.k, 'loc', it.loc, 'n', sum(it.amt)) from it where not it.known group by it.user_id, it.k, it.loc
        union all -- 還沒開放的品質
        select it.user_id, 'locked_q', 3, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'q', it.q) from it where it.gear and it.q > coalesce((c ->> 'qmax')::integer, 5)
        union all -- 強化等級異常：超過 +15、不是整數、或不能強化的裝備有強化值
        select it.user_id, 'enh_bad', 3, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'e', it.e) from it
            where it.e > 15 or it.e <> floor(it.e) or (it.e > 0 and not exists (select 1 from public.enh_items ei where ei.k = it.k))
        union all -- 堆疊數量超過上限
        select it.user_id, 'stack_bad', 2, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'n', it.amt, 'max', coalesce((c -> 'stack' ->> it.k)::numeric, 1)) from it
            where it.amt > coalesce((c -> 'stack' ->> it.k)::numeric, 1)
        union all -- 藍裝以上卻沒有任何履歷（基準之後取得的裝備都應該有）
        select it.user_id, 'no_origin', 2, 'u' || it.u, jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'q', it.q, 'e', it.e) from it
            where it.gear and it.q >= 2 and it.u is not null and not exists (select 1 from public.asset_log l where l.user_id = it.user_id and l.u = it.u and l.k = it.k)
        union all -- 持有件數偏高（統計註記）
        select it.user_id, 'gear_count', 1, 'q' || it.q, jsonb_build_object('q', it.q, 'n', count(*)) from it where it.gear and it.q >= 3 group by it.user_id, it.q
            having count(*) >= coalesce((a ->> (case when it.q = 3 then 'q3_hi' else 'q4_hi' end))::integer, 8)
        union all -- 倉庫格數超過上限
        select s.user_id, 'wh_over', 2, '', jsonb_build_object('n', jsonb_array_length(s.data -> 'wh'), 'max', coalesce((c ->> 'wh')::integer, 96)) from public.saves s
            where jsonb_typeof(s.data -> 'wh') = 'array' and jsonb_array_length(s.data -> 'wh') > coalesce((c ->> 'wh')::integer, 96)
        union all -- 金幣持有偏高（統計註記）
        select s.user_id, 'gold_high', 1, '', jsonb_build_object('gold', s.data -> 'gold') from public.saves s
            where jsonb_typeof(s.data -> 'gold') = 'number' and (s.data ->> 'gold')::numeric >= coalesce((a ->> 'gold_hi')::numeric, 1000000)
        union all -- 鑽石比「郵件領到的」還多（鑽石只能從郵件取得）
        select s.user_id, 'dia_mismatch', 3, '', jsonb_build_object('dia', s.data -> 'dia', 'mailed', coalesce(md.d, 0)) from public.saves s
            left join (select ml.user_id, sum((me.x ->> 'n')::numeric) as d from public.mails ml cross join lateral jsonb_array_elements(ml.items) me(x) where ml.claimed_at is not null and me.x ->> 'k' = 'dia' group by 1) md on md.user_id = s.user_id
            where jsonb_typeof(s.data -> 'dia') = 'number' and (s.data ->> 'dia')::numeric > coalesce(md.d, 0)
        union all -- 通關時間比終局王出場還早
        select cr.user_id, 'fast_clear', 2, cr.dungeon || '@' || cr.diff, jsonb_build_object('dg', cr.dungeon, 'diff', cr.diff, 'secs', cr.secs, 'at', cr.at) from public.clear_records cr where cr.secs < 600
        union all -- JOB 經驗超過帳號存在時間內可能取得的上限（每小時 2 萬）
        select s.user_id, 'job_fast', 2, t.cls, jsonb_build_object('cls', t.cls, 'lv', t.lv, 'hours', round((extract(epoch from now() - p.created_at) / 3600)::numeric, 1)) from public.saves s
            join public.profiles p on p.id = s.user_id
            cross join lateral (select jj.k as cls, (public._job_lvxp(jj.v, j) ->> 'lv')::integer as lv from jsonb_each(case when jsonb_typeof(s.data -> 'job') = 'object' then s.data -> 'job' else '{}'::jsonb end) jj(k, v)) t
            where j is not null and t.lv > 1
              and (select coalesce(sum(public._job_need(j -> 'curve', g.i)), 0) from generate_series(1, t.lv - 1) g(i)) > 20000 * (extract(epoch from now() - p.created_at) / 3600 + 1)
        union all -- 24 小時內取得紫裝以上的件數偏高（統計註記：運氣好不代表作弊）
        select l.user_id, 'lucky', 1, public._today(), jsonb_build_object('n', count(*), 'items', jsonb_agg(jsonb_build_object('k', l.k, 'ev', l.ev, 'at', l.at))) from public.asset_log l
            where l.at > now() - interval '24 hours' and l.q >= 3 and l.ev in ('drop', 'wheel', 'spin') group by l.user_id
            having count(*) >= coalesce((a ->> 'lucky')::integer, 4)
    loop
        perform public._flag(r.user_id, r.kind, r.sev, r.dkey, r.detail); cnt := cnt + 1;
    end loop;
    -- 保留期限：白／綠裝的履歷超過 keep_days 天就清掉（藍裝以上、回收／返還永久保留）；已確認沒問題的低風險異常保留 180 天
    delete from public.asset_log al where al.at < now() - make_interval(days => coalesce((a ->> 'keep_days')::integer, 90)) and coalesce(al.q, 0) <= 1 and al.ev not in ('recall', 'return');
    get diagnostics prn = row_count;
    delete from public.asset_flags af where af.state = 'ok' and af.sev = 1 and af.last_at < now() - interval '180 days';
    get diagnostics xn = row_count;
    update public.game_config gc set v = gc.v || jsonb_build_object('scan_at', now(), 'scan_n', cnt), updated_at = now() where gc.k = 'assets';
    return jsonb_build_object('found', cnt, 'pruned', prn + xn);
end $$;

-- ── 回收：比對、補償計算
-- 依條件找出裝備。p_f = { user: 帳號, roles: ["player"], q: [3], k: ["g_belt3"], src: ["drop", "legacy", …], from, to, emin, emax }（都可省略）
-- 涵蓋背包、身上、暫存箱、倉庫、未領郵件的附件、未結算場次的戰利品。src／got_at 來自履歷的第一筆取得紀錄；沒有履歷 = legacy（舊版資產）。
create or replace function public._recall_match(p_f jsonb) returns table (user_id uuid, role text, name text, loc text, pos text, k text, u integer, q integer, e integer, n integer, item jsonb, src text, got_at timestamptz)
language sql stable security definer set search_path = '' as $$
    with c as (select gc.v from public.game_config gc where gc.k = 'loot'),
    pr as (select p.id, p.role, coalesce(p.name, s.data ->> 'name') as name, s.data from public.profiles p left join public.saves s on s.user_id = p.id
           where (p_f ->> 'user' is null or p.id = (p_f ->> 'user')::uuid) and (jsonb_typeof(p_f -> 'roles') is distinct from 'array' or p_f -> 'roles' ? p.role)),
    inv as (
        select pr.id, pr.role, pr.name, l.loc, coalesce(public._ju(l.x)::text, l.pos) as pos, l.x, null::timestamptz as t0 from pr cross join lateral public._inv_loc(coalesce(pr.data, '{}'::jsonb)) l
        union all
        select pr.id, pr.role, pr.name, 'mail', m.id::text, jsonb_build_object('k', me.x ->> 'k', 'n', me.x -> 'n'), m.created_at
            from pr join public.mails m on m.user_id = pr.id and m.claimed_at is null and m.deleted_at is null cross join lateral jsonb_array_elements(m.items) me(x)
        union all
        select pr.id, pr.role, pr.name, 'run', r.id::text, jsonb_build_object('k', re.k, 'n', re.amt), r.started_at
            from pr join public.runs r on r.user_id = pr.id and r.settled_at is null
            cross join lateral (select t.x ->> 0 as k, sum((t.x ->> 1)::integer) as amt from jsonb_array_elements(r.loot) t(x) group by 1) re),
    it as (select inv.id, inv.role, inv.name, inv.loc, inv.pos, inv.x, inv.t0, inv.x ->> 'k' as k, case when inv.loc in ('mail', 'run') then null else public._ju(inv.x) end as u,
                  (c.v -> 'items' -> (inv.x ->> 'k') ->> 'q')::integer as q,
                  coalesce(case when jsonb_typeof(inv.x -> 'e') = 'number' then floor((inv.x ->> 'e')::numeric) end, 0)::integer as e,
                  case when inv.loc in ('mail', 'run') then greatest(coalesce((inv.x ->> 'n')::integer, 1), 1) else 1 end as amt
           from inv cross join c where (c.v -> 'items' -> (inv.x ->> 'k')) ? 'sell'),
    og as (select it.*, case when it.loc in ('mail', 'run') then 'pending' else coalesce(a.ev, 'legacy') end as src, coalesce(a.at, it.t0) as got_at
           from it left join lateral (select l.ev, coalesce((l.ref ->> 'at')::timestamptz, case when l.ev = 'legacy' then null else l.at end) as at from public.asset_log l
               where l.user_id = it.id and l.u = it.u and l.k = it.k and l.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate') order by l.id limit 1) a on true)
    select og.id, og.role, og.name, og.loc, og.pos, og.k, og.u, og.q, og.e, og.amt, og.x, og.src, og.got_at from og
    where (jsonb_typeof(p_f -> 'q') is distinct from 'array' or p_f -> 'q' @> to_jsonb(og.q))
      and (jsonb_typeof(p_f -> 'k') is distinct from 'array' or p_f -> 'k' ? og.k)
      and (jsonb_typeof(p_f -> 'src') is distinct from 'array' or p_f -> 'src' ? og.src)
      and (p_f ->> 'from' is null or og.got_at >= (p_f ->> 'from')::timestamptz)
      and (p_f ->> 'to' is null or og.got_at <= (p_f ->> 'to')::timestamptz)
      and (p_f ->> 'emin' is null or og.e >= (p_f ->> 'emin')::integer)
      and (p_f ->> 'emax' is null or og.e <= (p_f ->> 'emax')::integer)
      and (og.loc in ('mail', 'run') or og.u is not null)
$$;

-- 一件（p_n 件同樣的）裝備的補償。規則 p_r = { dia: { "品質": 每件鑽石 }, gold: { "品質": 每件金幣 }, enh: true 退還強化花掉的金幣與強化石 }
create or replace function public._recall_comp(p_r jsonb, p_q integer, p_e integer, p_n integer) returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_build_object(
        'dia', floor(greatest(coalesce((p_r -> 'dia' ->> p_q::text)::numeric, 0), 0)) * p_n,
        'gold', floor(greatest(coalesce((p_r -> 'gold' ->> p_q::text)::numeric, 0), 0)) * p_n + case when coalesce((p_r ->> 'enh')::boolean, false) then (public._enh_spent(p_e) ->> 'gold')::numeric * p_n else 0 end,
        'stone', case when coalesce((p_r ->> 'enh')::boolean, false) then (public._enh_spent(p_e) ->> 'stone')::numeric * p_n else 0 end)
$$;
-- 補償合計 → 郵件附件
create or replace function public._comp_items(p_dia numeric, p_gold numeric, p_stone numeric) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('k', t.k, 'n', t.amt) order by t.o), '[]'::jsonb)
    from (values (1, 'dia', coalesce(p_dia, 0)), (2, 'gold', coalesce(p_gold, 0)), (3, 'stone', coalesce(p_stone, 0))) t(o, k, amt) where t.amt > 0
$$;
-- 回收能不能作用在這個案件的帳號：設定 assets.exec = 'all' 才能動一般玩家；'tester'（預設）只能動測試玩家／GM
create or replace function public._recall_gate(p_case bigint) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester') = 'all'
        or not exists (select 1 from public.recall_items i left join public.profiles p on p.id = i.user_id where i.case_id = p_case and coalesce(p.role, 'player') not in ('tester', 'gm'))
$$;

-- ── GM API（全部先檢查 is_gm()；用戶端只是介面）
-- 玩家資產：貨幣、JOB、全部道具（含位置、識別碼、強化、取得來源與時間、是否凍結）、未領郵件、未結算場次、最近履歷、異常、回收紀錄
create or replace function public.gm_assets(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c  jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    pf public.profiles;
    sv public.saves;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into pf from public.profiles where id = p_user;
    if not found then raise exception 'no such player' using errcode = '22023'; end if;
    select * into sv from public.saves where user_id = p_user;
    return jsonb_build_object('id', pf.id, 'name', coalesce(pf.name, sv.data ->> 'name'), 'role', pf.role, 'banned', pf.banned, 'guest', public._is_guest(p_user), 'created', pf.created_at, 'seen', pf.last_seen,
        'rev', sv.rev, 'upd', sv.updated_at, 'gold', coalesce(sv.data -> 'gold', '0'::jsonb), 'dia', coalesce(sv.data -> 'dia', '0'::jsonb), 'wins', sv.data -> 'wins',
        'job', (select jsonb_object_agg(jb.k, public._job_lvxp(jb.v, c -> 'job')) from jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) jb(k, v)),
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = p_user), '[]'::jsonb),
        'items', coalesce((select jsonb_agg(jsonb_build_object('loc', l.loc, 'pos', l.pos, 'k', l.x ->> 'k', 'u', l.x -> 'u', 'e', coalesce(l.x -> 'e', '0'::jsonb), 'n', coalesce(l.x -> 'n', '1'::jsonb),
                'q', c -> 'items' -> (l.x ->> 'k') -> 'q', 'gear', (c -> 'items' -> (l.x ->> 'k')) ? 'sell',
                'src', o.ev, 'at', o.at, 'ref', o.ref, 'frozen', public._frozen(p_user, public._ju(l.x))) order by l.loc, l.pos)
            from public._inv_loc(coalesce(sv.data, '{}'::jsonb)) l left join lateral (select a.ev, coalesce((a.ref ->> 'at')::timestamptz, case when a.ev = 'legacy' then null else a.at end) as at, a.ref from public.asset_log a
                where a.user_id = p_user and a.u = public._ju(l.x) and a.k = l.x ->> 'k' and a.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate') order by a.id limit 1) o on true), '[]'::jsonb),
        'mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'at', m.created_at, 'items', m.items) order by m.id) from public.mails m
            where m.user_id = p_user and m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0), '[]'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'dg', r.dungeon, 'diff', r.diff, 'at', r.started_at, 'loot', r.loot, 'stones', r.stones) order by r.started_at) from public.runs r
            where r.user_id = p_user and r.settled_at is null and (jsonb_array_length(r.loot) > 0 or r.stones > 0)), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.ref from public.asset_log a where a.user_id = p_user order by a.id desc limit 80) x), '[]'::jsonb),
        'flags', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc) from (select f.id, f.at, f.last_at, f.kind, f.sev, f.n, f.detail, f.state, f.note from public.asset_flags f where f.user_id = p_user order by f.last_at desc limit 40) x), '[]'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('case', i.case_id, 'title', rc.title, 'k', i.k, 'u', i.u, 'e', i.e, 'state', i.state, 'at', i.at, 'comp', i.comp) order by i.id desc)
            from public.recall_items i join public.recall_cases rc on rc.id = i.case_id where i.user_id = p_user), '[]'::jsonb));
end $$;

-- 一件裝備的完整履歷（帳號 + u）
create or replace function public.gm_asset_log(p_user uuid, p_u integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.role, a.ref from public.asset_log a
        where a.user_id = p_user and a.u = p_u order by a.id limit 200) x), '[]'::jsonb);
end $$;

-- 異常清單。p_state：open／watch／ok／all。回傳 { scan_at, counts: { "open:3": n, … }, rows: [...] }
create or replace function public.gm_flags(p_state text default 'open', p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('scan_at', (select gc.v -> 'scan_at' from public.game_config gc where gc.k = 'assets'),
        'counts', coalesce((select jsonb_object_agg(z.kk, z.cnt) from (select f.state || ':' || f.sev as kk, count(*) as cnt from public.asset_flags f group by 1) z), '{}'::jsonb),
        'rows', coalesce((select jsonb_agg(x.j order by x.sev desc, x.last_at desc) from (
            select f.sev, f.last_at, jsonb_build_object('id', f.id, 'at', f.at, 'last', f.last_at, 'user', f.user_id, 'name', coalesce(p.name, '（尚未建立角色）'), 'role', coalesce(p.role, 'player'),
                'kind', f.kind, 'sev', f.sev, 'n', f.n, 'detail', f.detail, 'state', f.state, 'note', f.note, 'by', h.name, 'hat', f.handled_at) as j
            from public.asset_flags f left join public.profiles p on p.id = f.user_id left join public.profiles h on h.id = f.handled_by
            where coalesce(p_state, 'open') = 'all' or f.state = coalesce(p_state, 'open')
            order by f.sev desc, f.last_at desc limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb));
end $$;

-- 標記異常的處理狀態（open／watch／ok）與備註
create or replace function public.gm_flag_set(p_id bigint, p_state text, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare fl public.asset_flags;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_state is null or p_state not in ('open', 'watch', 'ok') or char_length(coalesce(p_note, '')) > 300 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    update public.asset_flags set state = p_state, note = nullif(btrim(coalesce(p_note, '')), ''), handled_by = auth.uid(), handled_at = now() where id = p_id returning * into fl;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'flag_set', fl.user_id, jsonb_build_object('id', fl.id, 'kind', fl.kind, 'state', p_state, 'note', fl.note));
    return jsonb_build_object('ok', true);
end $$;

-- 立刻掃描一次異常（順便清過期的低價值紀錄）
create or replace function public.gm_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return public._asset_scan() || jsonb_build_object('ok', true);
end $$;

-- 全服經濟：目前持有量（依角色分開；10 分鐘內重複查詢用同一份快照）＋最近 p_days 天的每日彙總＋異常與回收摘要
create or replace function public.gm_econ(p_days integer default 7) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    d0   date := (now() at time zone 'Asia/Taipei')::date;
    nd   integer := least(greatest(coalesce(p_days, 7), 1), 60);
    sn   public.econ_snap;
    hold jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into sn from public.econ_snap es where es.day = d0;
    if not found or sn.at < now() - interval '10 minutes' then
        select coalesce(jsonb_object_agg(z.role, z.j), '{}'::jsonb) into hold from (
            select p.role, jsonb_build_object('n', count(*), 'saves', count(s.user_id),
                'gold', coalesce(sum(case when jsonb_typeof(s.data -> 'gold') = 'number' then (s.data ->> 'gold')::numeric else 0 end), 0),
                'dia', coalesce(sum(case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric else 0 end), 0),
                'stone', coalesce(sum(i.stone), 0), 'jobbook', coalesce(sum(i.jobbook), 0),
                'gear', jsonb_build_array(coalesce(sum(i.q0), 0), coalesce(sum(i.q1), 0), coalesce(sum(i.q2), 0), coalesce(sum(i.q3), 0), coalesce(sum(i.q4), 0), coalesce(sum(i.q5), 0)),
                'owners', jsonb_build_array(count(*) filter (where i.q0 > 0), count(*) filter (where i.q1 > 0), count(*) filter (where i.q2 > 0), count(*) filter (where i.q3 > 0), count(*) filter (where i.q4 > 0), count(*) filter (where i.q5 > 0))) as j
            from public.profiles p left join public.saves s on s.user_id = p.id
            left join lateral (select
                sum(case when t.x ->> 'k' = 'stone' then greatest(coalesce(case when jsonb_typeof(t.x -> 'n') = 'number' then (t.x ->> 'n')::numeric end, 1), 1) else 0 end) as stone,
                sum(case when t.x ->> 'k' = 'jobbook' then greatest(coalesce(case when jsonb_typeof(t.x -> 'n') = 'number' then (t.x ->> 'n')::numeric end, 1), 1) else 0 end) as jobbook,
                count(*) filter (where g.gear and g.q = 0) as q0, count(*) filter (where g.gear and g.q = 1) as q1, count(*) filter (where g.gear and g.q = 2) as q2,
                count(*) filter (where g.gear and g.q = 3) as q3, count(*) filter (where g.gear and g.q = 4) as q4, count(*) filter (where g.gear and g.q = 5) as q5
                from public._inv_all(coalesce(s.data, '{}'::jsonb)) t(x)
                cross join lateral (select (c -> 'items' -> (t.x ->> 'k')) ? 'sell' as gear, (c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer as q) g) i on true
            group by p.role) z;
        insert into public.econ_snap (day, at, v) values (d0, now(), hold) on conflict (day) do update set at = excluded.at, v = excluded.v;
        select * into sn from public.econ_snap es where es.day = d0;
    end if;
    return jsonb_build_object('now', now(), 'day', d0, 'hold', sn.v, 'hold_at', sn.at,
        'snaps', coalesce((select jsonb_agg(jsonb_build_object('day', es.day, 'v', es.v) order by es.day) from public.econ_snap es where es.day > d0 - nd), '[]'::jsonb),
        'daily', coalesce((select jsonb_agg(jsonb_build_array(ed.day, ed.env, ed.role, ed.m, ed.dim, ed.v) order by ed.day desc, ed.m, ed.dim, ed.env, ed.role) from public.econ_daily ed where ed.day > d0 - nd), '[]'::jsonb),
        'pending', (select jsonb_build_object('mails', count(*),
            'gold', coalesce(sum((select sum((me.x ->> 'n')::numeric) from jsonb_array_elements(m.items) me(x) where me.x ->> 'k' = 'gold')), 0),
            'dia', coalesce(sum((select sum((me.x ->> 'n')::numeric) from jsonb_array_elements(m.items) me(x) where me.x ->> 'k' = 'dia')), 0))
            from public.mails m where m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0),
        'flags', coalesce((select jsonb_object_agg(z.kk, z.cnt) from (select f.state || ':' || f.sev as kk, count(*) as cnt from public.asset_flags f group by 1) z), '{}'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'state', r.state, 'at', coalesce(r.done_at, r.created_at), 'sum', r.sum) order by r.id desc) from public.recall_cases r), '[]'::jsonb),
        'exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester'));
end $$;

-- 回收預覽（唯讀，不寫任何資料）：符合條件的裝備清單、每位玩家與全服的補償合計
create or replace function public.gm_recall_preview(p_filter jsonb, p_comp jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    ft jsonb := coalesce(p_filter, '{}'::jsonb);
    rl jsonb := coalesce(p_comp, '{}'::jsonb);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return (with mt as (select t.*, public._recall_comp(rl, t.q, t.e, t.n) as comp,
                              exists (select 1 from public.recall_items i where i.user_id = t.user_id and i.u = t.u and i.k = t.k and i.state in ('listed', 'frozen')) as busy
                       from public._recall_match(ft) t),
        us as (select mt.user_id, min(mt.name) as name, min(mt.role) as role, sum(mt.n) as cnt, sum((mt.comp ->> 'dia')::numeric) as dia, sum((mt.comp ->> 'gold')::numeric) as gold, sum((mt.comp ->> 'stone')::numeric) as stone from mt group by mt.user_id)
        select jsonb_build_object(
            'items', coalesce((select jsonb_agg(jsonb_build_object('user', mt.user_id, 'name', mt.name, 'role', mt.role, 'loc', mt.loc, 'pos', mt.pos, 'k', mt.k, 'u', mt.u, 'q', mt.q, 'e', mt.e, 'n', mt.n,
                'src', mt.src, 'at', mt.got_at, 'comp', mt.comp, 'busy', mt.busy) order by mt.role, mt.name, mt.user_id, mt.k, mt.pos) from mt), '[]'::jsonb),
            'users', coalesce((select jsonb_agg(jsonb_build_object('user', us.user_id, 'name', us.name, 'role', us.role, 'n', us.cnt, 'dia', us.dia, 'gold', us.gold, 'stone', us.stone) order by us.role, us.name) from us), '[]'::jsonb),
            'total', (select jsonb_build_object('n', coalesce(sum(us.cnt), 0), 'users', count(*), 'dia', coalesce(sum(us.dia), 0), 'gold', coalesce(sum(us.gold), 0), 'stone', coalesce(sum(us.stone), 0)) from us),
            'exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester')));
end $$;

-- 建立回收案件：把符合條件的裝備列成清單（draft）。這一步不動任何玩家資料。回傳 { ok, id, n } 或 { ok: false, reason: bad | none | overlap }
create or replace function public.gm_recall_create(p_title text, p_reason text, p_filter jsonb, p_comp jsonb, p_mail jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    gm  uuid := auth.uid();
    ft  jsonb := coalesce(p_filter, '{}'::jsonb);
    rl  jsonb := coalesce(p_comp, '{}'::jsonb);
    ml  jsonb := coalesce(p_mail, '{}'::jsonb);
    cid bigint;
    cnt integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if char_length(btrim(coalesce(p_title, ''))) not between 1 and 40 or char_length(btrim(coalesce(p_reason, ''))) not between 1 and 300
       or char_length(coalesce(ml ->> 'title', '')) > 40 or char_length(coalesce(ml ->> 'body', '')) > 1000 or char_length(coalesce(ml ->> 'sender', '')) > 20 then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    insert into public.recall_cases (title, reason, filter, comp, mail, created_by) values (btrim(p_title), btrim(p_reason), ft, rl, ml, gm) returning id into cid;
    begin
        insert into public.recall_items (case_id, user_id, loc, pos, k, u, q, e, n, item, src, got_at, comp)
            select cid, t.user_id, t.loc, t.pos, t.k, t.u, t.q, t.e, t.n, t.item, t.src, t.got_at, public._recall_comp(rl, t.q, t.e, t.n) from public._recall_match(ft) t;
        get diagnostics cnt = row_count;
    exception when unique_violation then
        raise exception 'overlap' using errcode = 'P0001'; -- 有裝備已經在另一個進行中的案件裡：整個建立動作復原
    end;
    if cnt = 0 then raise exception 'none' using errcode = 'P0001'; end if;
    insert into public.audit_log (actor, action, detail) values (gm, 'recall_create', jsonb_build_object('case', cid, 'title', btrim(p_title), 'reason', btrim(p_reason), 'filter', ft, 'comp', rl, 'n', cnt));
    return jsonb_build_object('ok', true, 'id', cid, 'n', cnt);
exception when sqlstate 'P0001' then
    return jsonb_build_object('ok', false, 'reason', sqlerrm);
end $$;

-- 案件清單（新的在前）與單一案件的內容
create or replace function public.gm_recall_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester'),
        'rows', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'reason', r.reason, 'state', r.state, 'at', r.created_at, 'by', coalesce(p.name, 'GM'), 'done_at', r.done_at, 'sum', r.sum,
            'n', (select coalesce(sum(i.n), 0) from public.recall_items i where i.case_id = r.id), 'users', (select count(distinct i.user_id) from public.recall_items i where i.case_id = r.id)) order by r.id desc)
            from public.recall_cases r left join public.profiles p on p.id = r.created_by), '[]'::jsonb));
end $$;
create or replace function public.gm_recall_get(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare rc public.recall_cases;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    return jsonb_build_object('ok', true, 'id', rc.id, 'title', rc.title, 'reason', rc.reason, 'state', rc.state, 'filter', rc.filter, 'comp', rc.comp, 'mail', rc.mail, 'at', rc.created_at, 'done_at', rc.done_at, 'sum', rc.sum,
        'by', (select coalesce(p.name, 'GM') from public.profiles p where p.id = rc.created_by), 'done_by', (select coalesce(p.name, 'GM') from public.profiles p where p.id = rc.done_by),
        'gate', public._recall_gate(rc.id), 'exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester'),
        'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'user', i.user_id, 'name', coalesce(p.name, '（尚未建立角色）'), 'role', coalesce(p.role, 'player'), 'loc', i.loc, 'pos', i.pos, 'k', i.k, 'u', i.u, 'q', i.q, 'e', i.e, 'n', i.n,
            'src', i.src, 'got', i.got_at, 'comp', i.comp, 'state', i.state, 'at', i.at, 'ret_at', i.ret_at, 'ret_u', i.ret_u) order by p.role, p.name, i.user_id, i.id)
            from public.recall_items i left join public.profiles p on p.id = i.user_id where i.case_id = rc.id), '[]'::jsonb),
        'comps', coalesce((select jsonb_agg(jsonb_build_object('user', cp.user_id, 'name', coalesce(p.name, '（尚未建立角色）'), 'items', cp.items, 'mail', cp.mail_id, 'at', cp.at, 'revoked', cp.revoked_at,
            'claimed', (select m.claimed_at from public.mails m where m.id = cp.mail_id)) order by p.name) from public.recall_comps cp left join public.profiles p on p.id = cp.user_id where cp.case_id = rc.id), '[]'::jsonb));
end $$;

-- 凍結／解除凍結：清單上的裝備不能強化、不能賣（仍可穿戴與搬移）。回傳 { ok, n } 或 { ok: false, reason: gone | state | gate }
create or replace function public.gm_recall_freeze(p_id bigint, p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    rc  public.recall_cases;
    cnt integer;
    frz boolean := coalesce(p_on, true);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state <> (case when frz then 'draft' else 'frozen' end) then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if not public._recall_gate(p_id) then return jsonb_build_object('ok', false, 'reason', 'gate'); end if;
    update public.recall_items ri set state = case when frz then 'frozen' else 'listed' end where ri.case_id = p_id and ri.state in ('listed', 'frozen');
    get diagnostics cnt = row_count;
    update public.recall_cases set state = case when frz then 'frozen' else 'draft' end where id = p_id;
    insert into public.audit_log (actor, action, detail) values (auth.uid(), case when frz then 'recall_freeze' else 'recall_unfreeze' end, jsonb_build_object('case', p_id, 'n', cnt));
    return jsonb_build_object('ok', true, 'n', cnt);
end $$;

-- 作廢還沒執行的案件（解除凍結，清單保留作紀錄）
create or replace function public.gm_recall_void(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare rc public.recall_cases;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state not in ('draft', 'frozen') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    update public.recall_items ri set state = 'void' where ri.case_id = p_id and ri.state in ('listed', 'frozen');
    update public.recall_cases set state = 'void', done_by = auth.uid(), done_at = now() where id = p_id;
    insert into public.audit_log (actor, action, detail) values (auth.uid(), 'recall_void', jsonb_build_object('case', p_id));
    return jsonb_build_object('ok', true);
end $$;

-- 執行回收。p_confirm 必須是 'RECALL <案件編號>'。同一個交易裡：鎖案件 → 逐位玩家鎖存檔、備份、拿掉裝備（原始資料留在 recall_items）、存檔版本 +1 →
-- 寄補償信（每位玩家一封）→ 案件標成 done。任何一步失敗整個復原；案件只能執行一次（第二次回 state）。
-- 存檔版本 +1 之後，玩家還開著的舊畫面下一次存檔／結算會拿到 conflict／stale 並同步成伺服器的進度；save_put 的存檔檢查也不收比雲端多的裝備，
-- 所以回收掉的裝備不會被舊的用戶端寫回來。執行時已經不在玩家身上的（已賣掉、強化失敗）標成 missing：不回收、不補償。
-- 回傳 { ok: true, recalled, missing, users, dia, gold, stone } 或 { ok: false, reason: gone | state | confirm | gate }
create or replace function public.gm_recall_exec(p_id bigint, p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    gm    uuid := auth.uid();
    c     jsonb := public._cfg();
    rc    public.recall_cases;
    usr   uuid;
    it    public.recall_items;
    d     jsonb;
    rv    integer;
    has   boolean;
    v     jsonb;
    idx   integer;
    slot  text;
    hit   boolean;
    chg   boolean;
    nn    integer;
    ne    integer;
    logs  jsonb;
    cmp   jsonb;
    its   jsonb;
    bid   bigint;
    mid   bigint;
    tname text;
    n_ok  integer := 0;
    n_ms  integer := 0;
    n_us  integer := 0;
    t_d   numeric := 0;
    t_g   numeric := 0;
    t_s   numeric := 0;
    u_d   numeric;
    u_g   numeric;
    u_s   numeric;
    snd   text;
    ttl   text;
    bdy   text;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state not in ('draft', 'frozen') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if p_confirm is distinct from 'RECALL ' || p_id then return jsonb_build_object('ok', false, 'reason', 'confirm'); end if;
    if not public._recall_gate(p_id) then return jsonb_build_object('ok', false, 'reason', 'gate'); end if;
    snd := coalesce(nullif(btrim(coalesce(rc.mail ->> 'sender', '')), ''), '奧蘭德營運團隊');
    ttl := coalesce(nullif(btrim(coalesce(rc.mail ->> 'title', '')), ''), left(rc.title, 40));
    bdy := btrim(coalesce(rc.mail ->> 'body', ''));
    for usr in select distinct ri.user_id from public.recall_items ri where ri.case_id = p_id and ri.state in ('listed', 'frozen') order by 1 loop
        select s.data, s.rev into d, rv from public.saves s where s.user_id = usr for update; -- 先鎖存檔，再鎖信與場次（和 mail_claim／run_settle 同樣的順序）
        has := found; chg := false; logs := '[]'::jsonb; u_d := 0; u_g := 0; u_s := 0;
        for it in select * from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state in ('listed', 'frozen') order by ri.id loop
            hit := false; nn := it.n; v := null; idx := null; slot := null;
            if it.loc = 'mail' then
                select coalesce(sum((me.x ->> 'n')::integer), 0) into nn from public.mails m cross join lateral jsonb_array_elements(m.items) me(x)
                    where m.id = it.pos::bigint and m.user_id = usr and m.claimed_at is null and m.deleted_at is null and me.x ->> 'k' = it.k;
                if nn > 0 then
                    update public.mails m set items = (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) from jsonb_array_elements(m.items) with ordinality t(x, i) where t.x ->> 'k' <> it.k)
                        where m.id = it.pos::bigint and m.user_id = usr and m.claimed_at is null;
                    hit := true;
                end if;
            elsif it.loc = 'run' then
                select coalesce(sum((re.x ->> 1)::integer), 0) into nn from public.runs r cross join lateral jsonb_array_elements(r.loot) re(x)
                    where r.id = it.pos::uuid and r.user_id = usr and r.settled_at is null and re.x ->> 0 = it.k;
                if nn > 0 then
                    update public.runs r set loot = (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) from jsonb_array_elements(r.loot) with ordinality t(x, i) where t.x ->> 0 <> it.k)
                        where r.id = it.pos::uuid and r.user_id = usr and r.settled_at is null;
                    hit := true;
                end if;
            elsif has then -- 存檔裡的裝備：用 u 與 k 找（建立案件之後玩家可能把它在背包／身上／倉庫之間搬過）
                select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality t(x, i)
                    where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1;
                if idx is not null then d := jsonb_set(d, array['bag', idx::text], 'null'::jsonb); hit := true; end if;
                if not hit then
                    select t.kk, t.x into slot, v from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) t(kk, x)
                        where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1;
                    if slot is not null then d := jsonb_set(d, array['eq', slot], 'null'::jsonb); hit := true; end if;
                end if;
                if not hit then
                    select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end) with ordinality t(x, i)
                        where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1;
                    if idx is not null then d := jsonb_set(d, '{box}', (d -> 'box') - idx); hit := true; end if;
                end if;
                if not hit then
                    select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end) with ordinality t(x, i)
                        where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1;
                    if idx is not null then d := jsonb_set(d, '{wh}', (d -> 'wh') - idx); hit := true; end if;
                end if;
                if hit then chg := true; end if;
            end if;
            if hit then
                if v is null then v := it.item; end if;
                -- 以執行當下的實際狀態為準（強化等級可能在建立案件之後變過）重算這一件的補償
                ne := case when it.u is null then 0 else coalesce(case when jsonb_typeof(v -> 'e') = 'number' then floor((v ->> 'e')::numeric)::integer end, 0) end;
                cmp := public._recall_comp(rc.comp, it.q, ne, nn);
                update public.recall_items ri set state = 'recalled', at = now(), item = v, n = nn, comp = cmp, e = ne where ri.id = it.id;
                u_d := u_d + (cmp ->> 'dia')::numeric; u_g := u_g + (cmp ->> 'gold')::numeric; u_s := u_s + (cmp ->> 'stone')::numeric;
                logs := logs || jsonb_build_array(jsonb_build_object('ev', 'recall', 'k', it.k, 'u', it.u, 'e', ne, 'ref', jsonb_build_object('case', p_id, 'loc', it.loc, 'n', nn)));
                n_ok := n_ok + nn;
            else
                update public.recall_items ri set state = 'missing', at = now(), comp = null where ri.id = it.id;
                n_ms := n_ms + 1;
            end if;
        end loop;
        if chg then
            perform public._backup_save(usr, 'recall');
            update public.saves s set data = d, rev = rv + 1, updated_at = now() where s.user_id = usr;
        end if;
        perform public._alog(usr, logs);
        its := public._comp_items(u_d, u_g, u_s);
        if jsonb_array_length(its) > 0 then
            its := public._mail_items(its, c); -- 檢查上限（超過會丟例外，整個執行復原）
            select coalesce(p.name, s.data ->> 'name') into tname from public.profiles p left join public.saves s on s.user_id = p.id where p.id = usr;
            insert into public.mail_batches (sender_id, sender, target, target_user, target_name, title, body, items, recipients) values (gm, snd, 'one', usr, tname, ttl, bdy, its, 1) returning id into bid;
            insert into public.mails (batch_id, user_id, to_name, sender, title, body, items) values (bid, usr, tname, snd, ttl, bdy, its) returning id into mid;
            insert into public.recall_comps (case_id, user_id, items, mail_id) values (p_id, usr, its, mid); -- 主鍵 (case, user)：同一個案件不會補償第二次
            t_d := t_d + u_d; t_g := t_g + u_g; t_s := t_s + u_s;
        end if;
        if jsonb_array_length(logs) > 0 then n_us := n_us + 1; end if;
    end loop;
    update public.recall_cases set state = 'done', done_by = gm, done_at = now(),
        sum = jsonb_build_object('recalled', n_ok, 'missing', n_ms, 'users', n_us, 'dia', t_d, 'gold', t_g, 'stone', t_s) where id = p_id;
    insert into public.audit_log (actor, action, detail) values (gm, 'recall_exec', jsonb_build_object('case', p_id, 'title', rc.title, 'recalled', n_ok, 'missing', n_ms, 'users', n_us, 'dia', t_d, 'gold', t_g, 'stone', t_s));
    perform public._econ(gm, jsonb_build_object('recall_n', n_ok, 'comp:dia', t_d, 'comp:gold', t_g, 'comp:stone', t_s));
    return jsonb_build_object('ok', true, 'recalled', n_ok, 'missing', n_ms, 'users', n_us, 'dia', t_d, 'gold', t_g, 'stone', t_s);
end $$;

-- 返還：把已回收的裝備照原始資料（含強化等級）還給玩家，放進背包空格（背包滿了放暫存箱），配新的識別碼。p_items = recall_items 的編號（null = 整個案件）。
-- 一件只能返還一次。玩家這個案件的裝備全部返還、而且補償信還沒領取時，補償信一併收回；已經領取的補償不追回（由 GM 另行處理），結果裡會註明。
-- 回傳 { ok: true, returned, full: 放不下而沒還的件數, revoked: 收回幾封補償信, kept: 補償已領取的玩家數 } 或 { ok: false, reason: gone | state | gate | none }
create or replace function public.gm_recall_return(p_id bigint, p_items bigint[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    gm   uuid := auth.uid();
    c    jsonb := public._cfg();
    rc   public.recall_cases;
    usr  uuid;
    it   public.recall_items;
    d    jsonb;
    rv   integer;
    bag  jsonb;
    box  jsonb;
    nu   integer;
    bi   integer;
    j    integer;
    v    jsonb;
    logs jsonb;
    n_ok integer := 0;
    n_fl integer := 0;
    n_rv integer := 0;
    n_kp integer := 0;
    cp   public.recall_comps;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state <> 'done' then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if not public._recall_gate(p_id) then return jsonb_build_object('ok', false, 'reason', 'gate'); end if;
    for usr in select distinct ri.user_id from public.recall_items ri where ri.case_id = p_id and ri.state = 'recalled' and (p_items is null or ri.id = any(p_items)) order by 1 loop
        select s.data, s.rev into d, rv from public.saves s where s.user_id = usr for update;
        continue when not found;
        bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
        while jsonb_array_length(bag) < coalesce((c ->> 'bag')::integer, 48) loop bag := bag || 'null'::jsonb; end loop;
        box := case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end;
        nu := case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end;
        logs := '[]'::jsonb;
        for it in select * from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled' and (p_items is null or ri.id = any(p_items)) order by ri.id for update loop
            -- 一列可能是好幾件（未領郵件／未結算場次裡的同一種裝備）；全部放得下才返還這一列
            if (select count(*) from jsonb_array_elements(bag) t(x) where jsonb_typeof(t.x) = 'null') + greatest(coalesce((c ->> 'box')::integer, 60) - jsonb_array_length(box), 0) < it.n then n_fl := n_fl + it.n; continue; end if;
            for j in 1 .. it.n loop
                nu := nu + 1;
                v := jsonb_build_object('u', nu, 'k', it.k) || case when it.u is not null and it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end;
                select min(t.i - 1)::integer into bi from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
                if bi is not null then bag := jsonb_set(bag, array[bi::text], v); else box := box || jsonb_build_array(v); end if;
                logs := logs || jsonb_build_array(jsonb_build_object('ev', 'return', 'k', it.k, 'u', nu, 'e', case when it.u is not null then it.e else 0 end, 'ref', jsonb_build_object('case', p_id, 'old_u', it.u, 'item', it.id)));
            end loop;
            update public.recall_items ri set state = 'returned', ret_by = gm, ret_at = now(), ret_u = nu where ri.id = it.id;
            n_ok := n_ok + it.n;
        end loop;
        if jsonb_array_length(logs) > 0 then
            perform public._backup_save(usr, 'recall_return');
            update public.saves s set data = d || jsonb_build_object('bag', bag, 'box', box, 'uid', nu, 'bagNew', true), rev = rv + 1, updated_at = now() where s.user_id = usr;
            perform public._alog(usr, logs);
            -- 這位玩家在這個案件已經沒有「已回收」的裝備：補償信還沒領就收回
            if not exists (select 1 from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled') then
                select * into cp from public.recall_comps rq where rq.case_id = p_id and rq.user_id = usr and rq.revoked_at is null for update;
                if found then
                    update public.mails m set deleted_at = now() where m.id = cp.mail_id and m.claimed_at is null and m.deleted_at is null;
                    if found then update public.recall_comps rq set revoked_at = now() where rq.case_id = p_id and rq.user_id = usr; n_rv := n_rv + 1; else n_kp := n_kp + 1; end if;
                end if;
            else
                -- 只返還一部分：補償信還沒領的話，把內容改成「還沒返還的那幾件」的補償，避免裝備拿回去了補償也照領
                select * into cp from public.recall_comps rq where rq.case_id = p_id and rq.user_id = usr and rq.revoked_at is null for update;
                if found then
                    select public._comp_items(sum(coalesce((ri.comp ->> 'dia')::numeric, 0)), sum(coalesce((ri.comp ->> 'gold')::numeric, 0)), sum(coalesce((ri.comp ->> 'stone')::numeric, 0))) into v
                        from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled';
                    update public.mails m set items = v where m.id = cp.mail_id and m.claimed_at is null and m.deleted_at is null;
                    if found then update public.recall_comps rq set items = v where rq.case_id = p_id and rq.user_id = usr; else n_kp := n_kp + 1; end if;
                end if;
            end if;
        end if;
    end loop;
    if n_ok = 0 and n_fl = 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    insert into public.audit_log (actor, action, detail) values (gm, 'recall_return', jsonb_build_object('case', p_id, 'items', to_jsonb(p_items), 'returned', n_ok, 'full', n_fl, 'revoked', n_rv, 'kept', n_kp));
    perform public._econ(gm, jsonb_build_object('return_n', n_ok));
    return jsonb_build_object('ok', true, 'returned', n_ok, 'full', n_fl, 'revoked', n_rv, 'kept', n_kp);
end $$;

revoke execute on function public._alog(uuid, jsonb), public._econ(uuid, jsonb), public._flag(uuid, text, integer, text, jsonb), public._today(), public._frozen(uuid, integer), public._enh_spent(integer),
    public._save_track(uuid, jsonb, jsonb), public._inv_loc(jsonb), public._ju(jsonb), public._asset_baseline(), public._asset_scan(), public._recall_match(jsonb), public._recall_comp(jsonb, integer, integer, integer),
    public._comp_items(numeric, numeric, numeric), public._recall_gate(bigint),
    public.gm_assets(uuid), public.gm_asset_log(uuid, integer), public.gm_flags(text, integer, integer), public.gm_flag_set(bigint, text, text), public.gm_scan(), public.gm_econ(integer),
    public.gm_recall_preview(jsonb, jsonb), public.gm_recall_create(text, text, jsonb, jsonb, jsonb), public.gm_recall_list(), public.gm_recall_get(bigint), public.gm_recall_freeze(bigint, boolean),
    public.gm_recall_void(bigint), public.gm_recall_exec(bigint, text), public.gm_recall_return(bigint, bigint[]) from public, anon, authenticated;
grant execute on function public.gm_assets(uuid), public.gm_asset_log(uuid, integer), public.gm_flags(text, integer, integer), public.gm_flag_set(bigint, text, text), public.gm_scan(), public.gm_econ(integer),
    public.gm_recall_preview(jsonb, jsonb), public.gm_recall_create(text, text, jsonb, jsonb, jsonb), public.gm_recall_list(), public.gm_recall_get(bigint), public.gm_recall_freeze(bigint, boolean),
    public.gm_recall_void(bigint), public.gm_recall_exec(bigint, text), public.gm_recall_return(bigint, bigint[]) to authenticated;

-- 基準：既有裝備記成舊版資產（可重複執行）
-- 純計算的內部函式，用戶端不需要直接呼叫
revoke all on function public._elite_cap(jsonb, integer, numeric) from public, anon, authenticated;

select public._asset_baseline();

-- ───────────────────────── 舊版訪客進度移植（v1.0.6） ─────────────────────────
-- 舊版的「訪客」只把進度存在玩家自己的瀏覽器（本機結算，伺服器沒有任何紀錄）。v1.0.6 起訪客改成伺服器帳號，為了讓舊玩家不必重新開始：
--   1. 玩家用原本的瀏覽器開新版、登入（訪客或 Google）後按「申請移植」→ legacy_submit 把瀏覽器裡的舊存檔原文送上來。
--   2. 伺服器只記錄與審核摘要（_legacy_review），不會自動寫入任何資產。
--   3. GM 在「GM 管理 → 舊訪客移植」查看舊存檔、異常提示、目標帳號與移植預覽，核准或拒絕（gm_legacy_decide）。
--   4. 核准時先備份目標帳號的存檔（save_backups 與 legacy_claims.before），再寫入；不會減少目標帳號已有的任何東西。
-- 舊存檔來自玩家本機、不是可信的伺服器資料：不明道具不移入、強化等級與堆疊數量裁切到規則上限、異常只提示給 GM 判斷。
-- 同一份舊存檔（指紋 fp）只能移植一次；一個帳號只能接收一份舊存檔。移入的裝備在資產履歷記成「舊版訪客資料移植」（ev = 'migrate'），
-- 之後和其他裝備一樣受資產監控、異常掃描與回收（例如全服紫裝回收與補償）管理，不會另外補償。
-- 舊世代（資料重置前）的存檔不受理：重置是營運決策，所有玩家（含 Google 玩家）都重新開始了。
create table if not exists public.legacy_claims (
    id         bigint generated always as identity primary key,
    user_id    uuid not null,              -- 申請的帳號＝移植目標（沒有外鍵：帳號刪除後紀錄仍保留）
    fp         text not null,              -- 舊存檔指紋：同一份舊存檔不能移植兩次
    name       text,                       -- 舊存檔上的角色名稱
    data       jsonb not null,             -- 瀏覽器送來的舊存檔原文（永久保留，不修改）
    review     jsonb,                      -- 提交時的審核摘要 { sum, items, flags }
    state      text not null default 'pending' check (state in ('pending', 'approved', 'rejected')),
    mode       text,                       -- 核准方式：replace（以舊角色為主，加上新帳號既有的東西）／merge（以新帳號為主，加上舊角色的東西）
    note       text,                       -- GM 的說明（拒絕原因會顯示給玩家）
    gm         uuid,
    env        text,
    created_at timestamptz not null default now(),
    decided_at timestamptz,
    before     jsonb,                      -- 核准前目標帳號的完整存檔與版本 { rev, data }
    result     jsonb                       -- 核准後的摘要
);
create unique index if not exists legacy_claims_fp on public.legacy_claims (fp) where state in ('pending', 'approved');
create unique index if not exists legacy_claims_pending on public.legacy_claims (user_id) where state = 'pending';
create unique index if not exists legacy_claims_done on public.legacy_claims (user_id) where state = 'approved';
alter table public.legacy_claims enable row level security;
revoke all on public.legacy_claims from anon, authenticated;

-- 舊存檔的指紋：角色名稱、金幣、配號計數、討伐次數與每件道具（種類、識別碼、強化、數量）。原封不動複製到另一個瀏覽器也會得到同一個指紋。
create or replace function public._legacy_fp(p_d jsonb) returns text
language sql immutable set search_path = '' as $$
    select md5(coalesce(p_d ->> 'name', '') || '|' || coalesce(p_d ->> 'gold', '') || '|' || coalesce(p_d ->> 'uid', '') || '|' || coalesce(p_d ->> 'wins', '') || '|' ||
        coalesce((select string_agg(t.s, ',' order by t.s) from (select (l.x ->> 'k') || ':' || coalesce(l.x ->> 'u', '') || ':' || coalesce(l.x ->> 'e', '') || ':' || coalesce(l.x ->> 'n', '') s
                  from public._inv_loc(p_d) l) t), ''))
$$;

-- 審核摘要：{ sum: 角色概要, items: [{ loc, pos, k, u, e, n, q, gear, ok }], flags: [{ k, sev, n, d }] }。只讀，不寫任何東西。
create or replace function public._legacy_review(p_d jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    its  jsonb;
    fl   jsonb := '[]'::jsonb;
    gold numeric := case when jsonb_typeof(p_d -> 'gold') = 'number' then (p_d ->> 'gold')::numeric else 0 end;
    dia  numeric := case when jsonb_typeof(p_d -> 'dia') = 'number' then (p_d ->> 'dia')::numeric else 0 end;
    meta numeric := 0;
    n    integer;
    jx   integer := coalesce((c -> 'job' ->> 'xv')::integer, 0);
    jm   integer := coalesce((c -> 'job' ->> 'max')::integer, 50);
begin
    select coalesce(jsonb_agg(jsonb_build_object('loc', l.loc, 'pos', l.pos, 'k', l.x ->> 'k', 'u', public._ju(l.x),
               'e', coalesce(case when jsonb_typeof(l.x -> 'e') = 'number' then floor((l.x ->> 'e')::numeric) end, 0),
               'n', greatest(coalesce(case when jsonb_typeof(l.x -> 'n') = 'number' then floor((l.x ->> 'n')::numeric) end, 1), 1),
               'q', (c -> 'items' -> (l.x ->> 'k') ->> 'q')::integer,
               'gear', coalesce((c -> 'items' -> (l.x ->> 'k')) ? 'sell', false),
               'ok', (c -> 'items' -> (l.x ->> 'k')) is not null or coalesce((c -> 'val') ? (l.x ->> 'k'), false) or coalesce((c -> 'stack') ? (l.x ->> 'k'), false))
               order by l.loc, l.pos), '[]'::jsonb)
        into its from public._inv_loc(p_d) l;
    if jsonb_typeof(p_d -> 'meta') = 'object' then
        select coalesce(sum(40 * t.lv * (t.lv + 1) / 2), 0) into meta from (select greatest(coalesce(case when jsonb_typeof(m.x) = 'number' then floor((m.x #>> '{}')::numeric) end, 0), 0) lv from jsonb_each(p_d -> 'meta') m(k, x)) t;
    end if;
    -- 異常提示（只提示，GM 判斷；sev 1 低、2 中、3 高）
    select count(*) into n from jsonb_array_elements(its) x where not (x ->> 'ok')::boolean;
    if n > 0 then fl := fl || jsonb_build_object('k', 'unknown_item', 'sev', 2, 'n', n, 'd', '不明道具（不會移入）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (x ->> 'gear')::boolean and ((x ->> 'e')::numeric > 15 or (x ->> 'e')::numeric < 0);
    if n > 0 then fl := fl || jsonb_build_object('k', 'enh_bad', 'sev', 3, 'n', n, 'd', '強化等級超出 0～15（會裁切到 +15）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (x ->> 'gear')::boolean and (x ->> 'e')::numeric between 10 and 15;
    if n > 0 then fl := fl || jsonb_build_object('k', 'enh_high', 'sev', 1, 'n', n, 'd', '+10 以上的裝備'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (x ->> 'gear')::boolean and (x ->> 'q')::integer > coalesce((c ->> 'qmax')::integer, 4);
    if n > 0 then fl := fl || jsonb_build_object('k', 'locked_q', 'sev', 3, 'n', n, 'd', '尚未開放的品質'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (x ->> 'gear')::boolean and (x ->> 'q')::integer between 3 and coalesce((c ->> 'qmax')::integer, 4);
    if n > 0 then fl := fl || jsonb_build_object('k', 'high_q', 'sev', 1, 'n', n, 'd', '紫色以上的裝備（適用全服紫裝回收政策）'); end if;
    select count(*) into n from (select x ->> 'u' from jsonb_array_elements(its) x where x ->> 'u' is not null group by 1 having count(*) > 1) t;
    if n > 0 then fl := fl || jsonb_build_object('k', 'dup_uid', 'sev', 3, 'n', n, 'd', '同一個識別碼出現在兩件道具上（移植時會重新配號）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (c -> 'stack') ? (x ->> 'k') and (x ->> 'n')::numeric > (c -> 'stack' ->> (x ->> 'k'))::numeric;
    if n > 0 then fl := fl || jsonb_build_object('k', 'stack_bad', 'sev', 2, 'n', n, 'd', '堆疊數量超過上限（會裁切）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where x ->> 'loc' = 'eq' and (x ->> 'ok')::boolean and not public._legacy_slot_ok(x ->> 'k', x ->> 'pos');
    if n > 0 then fl := fl || jsonb_build_object('k', 'eq_slot', 'sev', 1, 'n', n, 'd', '穿戴欄位和道具種類不符（會改放暫存箱）'); end if;
    if gold > 1000000 then fl := fl || jsonb_build_object('k', 'gold_high', 'sev', case when gold > 5000000 then 3 else 2 end, 'n', gold, 'd', '金幣持有偏高'); end if;
    if dia > 0 then fl := fl || jsonb_build_object('k', 'dia', 'sev', 2, 'n', dia, 'd', '舊版訪客拿不到鑽石（鑽石只由伺服器郵件發放）'); end if;
    if meta > 0 then fl := fl || jsonb_build_object('k', 'meta', 'sev', 1, 'n', meta, 'd', '舊版王國強化還沒退款：移植時照遊戲規則換成金幣'); end if;
    select count(*) into n from jsonb_each(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end) j(k, x)
        where jsonb_typeof(j.x) = 'object' and (coalesce((j.x ->> 'xv')::integer, 0) <> jx or coalesce((j.x ->> 'lv')::numeric, 1) > jm);
    if n > 0 then fl := fl || jsonb_build_object('k', 'job_old', 'sev', 1, 'n', n, 'd', 'JOB 紀錄是舊格式（保留等級，這一級的經驗歸零）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where x ->> 'loc' = 'wh';
    if n > coalesce((c ->> 'wh')::integer, 96) then fl := fl || jsonb_build_object('k', 'wh_over', 'sev', 2, 'n', n, 'd', '倉庫超過容量'); end if;
    return jsonb_build_object('items', its, 'flags', fl, 'sum', jsonb_build_object(
        'name', p_d ->> 'name', 'cls', p_d ->> 'cls', 'gold', gold, 'dia', dia, 'meta', meta,
        'wins', coalesce(case when jsonb_typeof(p_d -> 'wins') = 'number' then (p_d ->> 'wins')::numeric end, 0),
        'best', coalesce(case when jsonb_typeof(p_d -> 'best') = 'number' then (p_d ->> 'best')::numeric end, 0),
        'items', jsonb_array_length(its),
        'gear', (select coalesce(jsonb_object_agg(t.q, t.c), '{}'::jsonb) from (select coalesce(x ->> 'q', '?') q, count(*) c from jsonb_array_elements(its) x where (x ->> 'gear')::boolean group by 1) t),
        'stone', (select coalesce(sum((x ->> 'n')::numeric), 0) from jsonb_array_elements(its) x where x ->> 'k' = 'stone'),
        'job', (select coalesce(jsonb_object_agg(j.k, coalesce((j.x ->> 'lv')::numeric, 1)), '{}'::jsonb) from jsonb_each(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end) j(k, x) where jsonb_typeof(j.x) = 'object'),
        'clears', (select coalesce(jsonb_object_agg(g.k, coalesce((g.x ->> 'clear')::numeric, 0)), '{}'::jsonb) from jsonb_each(case when jsonb_typeof(p_d -> 'dg') = 'object' then p_d -> 'dg' else '{}'::jsonb end) g(k, x) where jsonb_typeof(g.x) = 'object' and coalesce((g.x ->> 'clear')::numeric, 0) > 0)));
end $$;

-- 目標帳號是不是「還沒有進度」（沒有討伐、沒有裝備、JOB 都在 1 級沒有經驗）：只有這種帳號可以用 replace（以舊角色為主）
create or replace function public._legacy_blank(p_d jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(case when jsonb_typeof(p_d -> 'wins') = 'number' then (p_d ->> 'wins')::numeric end, 0) = 0
       and not exists (select 1 from public._inv_all(coalesce(p_d, '{}'::jsonb)) t(x) where ((select gc.v from public.game_config gc where gc.k = 'loot') -> 'items' -> (t.x ->> 'k')) ? 'sell')
       and not exists (select 1 from jsonb_each(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end) j(k, x)
                       where jsonb_typeof(j.x) = 'object' and (coalesce((j.x ->> 'lv')::numeric, 1) > 1 or coalesce((j.x ->> 'xp')::numeric, 0) > 0))
$$;

-- 組出移植後的存檔（只計算，不寫入）。p_t：目標帳號目前的存檔；p_l：舊存檔；p_base：新識別碼從多少之後開始配。
-- 回傳 { d: 新存檔, moved: [{ k, u, e, n, from, old }], dropped: [{ k, why }], over: 放不下的件數, gold, dia }
-- 兩種方式都不會減少目標帳號已有的東西：
--   replace：以舊角色為主（職業、穿戴、背包、暫存箱、倉庫），再加上目標帳號的金幣、鑽石與道具（放進暫存箱）
--   merge  ：以目標帳號為主，加上舊角色的金幣、鑽石；舊角色的所有道具放進倉庫，倉庫滿了放暫存箱
--   兩種方式的 JOB 都取較高者、副本紀錄取較好者、討伐次數相加
-- 穿戴欄位合不合理：欄位要是 10 個裝備欄之一，而且和道具種類相符（伺服器的掉落設定沒有欄位資料，依道具代號判斷：g_sword2 → 武器、c_ring3 → 戒指 ring1/ring2）。
-- 不合理的（例如舊存檔的 eq.ring、或把武器穿在頭上）不放進穿戴欄，改放暫存箱，避免用戶端看不到而遺失。
create or replace function public._legacy_slot_ok(p_k text, p_pos text) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_pos in ('head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2') and (
        case when t in ('sword', 'staff', 'bow', 'blade') then 'weapon' else t end = case when p_pos in ('ring1', 'ring2') then 'ring' else p_pos end), false)
    from (select substring(p_k from '^[a-z]+_([a-z]+)[0-9]') t) q
$$;

create or replace function public._legacy_build(p_t jsonb, p_l jsonb, p_mode text, p_base integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c     jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    jx    integer := coalesce((c -> 'job' ->> 'xv')::integer, 0);
    jm    integer := coalesce((c -> 'job' ->> 'max')::integer, 50);
    nb    integer := coalesce((c ->> 'bag')::integer, 48);
    nx    integer := coalesce((c ->> 'box')::integer, 60);
    nw    integer := coalesce((c ->> 'wh')::integer, 96);
    t     jsonb := case when jsonb_typeof(p_t) = 'object' then p_t else '{}'::jsonb end;
    l     jsonb := case when jsonb_typeof(p_l) = 'object' then p_l else '{}'::jsonb end;
    u     integer := coalesce(p_base, 0);
    r     record;
    x     jsonb;
    it    jsonb;
    moved jsonb := '[]'::jsonb;
    drp   jsonb := '[]'::jsonb;
    bag   jsonb;
    eq    jsonb := '{}'::jsonb;
    box   jsonb := '[]'::jsonb;
    wh    jsonb := '[]'::jsonb;
    extra jsonb := '[]'::jsonb;
    over  integer := 0;
    d     jsonb;
    lg    numeric := greatest(coalesce(case when jsonb_typeof(l -> 'gold') = 'number' then floor((l ->> 'gold')::numeric) end, 0), 0);
    ld    numeric := greatest(coalesce(case when jsonb_typeof(l -> 'dia') = 'number' then floor((l ->> 'dia')::numeric) end, 0), 0);
    tg    numeric := greatest(coalesce(case when jsonb_typeof(t -> 'gold') = 'number' then (t ->> 'gold')::numeric end, 0), 0);
    td    numeric := greatest(coalesce(case when jsonb_typeof(t -> 'dia') = 'number' then (t ->> 'dia')::numeric end, 0), 0);
    lw    numeric := coalesce(case when jsonb_typeof(l -> 'wins') = 'number' then floor((l ->> 'wins')::numeric) end, 0);
    tw    numeric := coalesce(case when jsonb_typeof(t -> 'wins') = 'number' then (t ->> 'wins')::numeric end, 0);
    meta  numeric := 0;
    job   jsonb;
    dg    jsonb;
    k     text;
    a     jsonb;
    b     jsonb;
    i     integer;
    gift  jsonb;
begin
    if jsonb_typeof(l -> 'meta') = 'object' then
        select coalesce(sum(40 * t2.lv * (t2.lv + 1) / 2), 0) into meta from (select greatest(coalesce(case when jsonb_typeof(m.x) = 'number' then floor((m.x #>> '{}')::numeric) end, 0), 0) lv from jsonb_each(l -> 'meta') m(k, x)) t2;
    end if;
    select coalesce(jsonb_agg('null'::jsonb), '[]'::jsonb) into bag from generate_series(1, nb);
    -- 舊存檔的每件道具：檢查、裁切、重新配識別碼
    for r in select q.loc, q.pos, q.x from public._inv_loc(l) q
             order by case q.loc when 'eq' then 0 when 'bag' then 1 when 'box' then 2 else 3 end, case when q.pos ~ '^[0-9]{1,6}$' then q.pos::integer end, q.pos loop
        k := r.x ->> 'k';
        if not ((c -> 'items' -> k) is not null or coalesce((c -> 'val') ? k, false) or coalesce((c -> 'stack') ? k, false)) then
            drp := drp || jsonb_build_object('k', k, 'why', 'unknown'); continue;
        end if;
        u := u + 1;
        it := jsonb_build_object('u', u, 'k', k);
        if (c -> 'items' -> k) ? 'sell' then
            i := least(greatest(coalesce(case when jsonb_typeof(r.x -> 'e') = 'number' then floor((r.x ->> 'e')::numeric) end, 0), 0), 15)::integer;
            if i > 0 then it := it || jsonb_build_object('e', i); end if;
        elsif (c -> 'stack') ? k then
            it := it || jsonb_build_object('n', least(greatest(coalesce(case when jsonb_typeof(r.x -> 'n') = 'number' then floor((r.x ->> 'n')::numeric) end, 1), 1), (c -> 'stack' ->> k)::numeric));
        end if;
        moved := moved || (it || jsonb_build_object('from', r.loc, 'old', public._ju(r.x)));
        if p_mode = 'replace' then
            if r.loc = 'eq' and not eq ? r.pos and public._legacy_slot_ok(k, r.pos) then eq := eq || jsonb_build_object(r.pos, it);
            elsif r.loc = 'bag' and r.pos ~ '^[0-9]{1,6}$' and r.pos::integer < nb and bag -> r.pos::integer = 'null'::jsonb then bag := jsonb_set(bag, array[r.pos], it);
            elsif r.loc = 'wh' and jsonb_array_length(wh) < nw then wh := wh || it;
            elsif r.loc = 'box' and jsonb_array_length(box) < nx then box := box || it;
            else extra := extra || it; end if;
        else extra := extra || it; end if;
    end loop;
    -- JOB：每個職業取等級較高（同級取經驗較多）的那一份；舊格式保留等級、經驗歸零
    job := case when jsonb_typeof(t -> 'job') = 'object' then t -> 'job' else '{}'::jsonb end;
    for k, a in select j.k, j.x from jsonb_each(case when jsonb_typeof(l -> 'job') = 'object' then l -> 'job' else '{}'::jsonb end) j(k, x) where jsonb_typeof(j.x) = 'object' loop
        a := a || jsonb_build_object('lv', least(greatest(coalesce(floor(case when jsonb_typeof(a -> 'lv') = 'number' then (a ->> 'lv')::numeric end), 1), 1), jm));
        if coalesce(case when jsonb_typeof(a -> 'xv') = 'number' then (a ->> 'xv')::integer end, 0) <> jx then a := a || jsonb_build_object('xp', 0, 'xv', jx); end if;
        b := job -> k;
        if b is null or jsonb_typeof(b) <> 'object' or (a ->> 'lv')::numeric > coalesce((b ->> 'lv')::numeric, 1)
           or ((a ->> 'lv')::numeric = coalesce((b ->> 'lv')::numeric, 1) and coalesce((a ->> 'xp')::numeric, 0) > coalesce((b ->> 'xp')::numeric, 0)) then
            job := job || jsonb_build_object(k, a);
        end if;
    end loop;
    -- 副本紀錄：每個副本・難度的通關次數、里程碑取較高者，最佳時間取較快者
    dg := case when jsonb_typeof(t -> 'dg') = 'object' then t -> 'dg' else '{}'::jsonb end;
    for k, a in select g.k, g.x from jsonb_each(case when jsonb_typeof(l -> 'dg') = 'object' then l -> 'dg' else '{}'::jsonb end) g(k, x) where jsonb_typeof(g.x) = 'object' loop
        b := case when jsonb_typeof(dg -> k) = 'object' then dg -> k else '{}'::jsonb end;
        dg := dg || jsonb_build_object(k, b || a || jsonb_build_object(
            'clear', greatest(coalesce((a ->> 'clear')::numeric, 0), coalesce((b ->> 'clear')::numeric, 0)),
            'best', (select coalesce(min(v), 0) from unnest(array[(a ->> 'best')::numeric, (b ->> 'best')::numeric]) v where v > 0),
            'm', (select coalesce(jsonb_agg(greatest(coalesce((a -> 'm' ->> (s - 1))::numeric, 0), coalesce((b -> 'm' ->> (s - 1))::numeric, 0)) order by s), '[]'::jsonb)
                  from generate_series(1, greatest(coalesce(jsonb_array_length(case when jsonb_typeof(a -> 'm') = 'array' then a -> 'm' end), 0), coalesce(jsonb_array_length(case when jsonb_typeof(b -> 'm') = 'array' then b -> 'm' end), 0))) s)));
    end loop;
    gift := coalesce(case when jsonb_typeof(l -> 'gift') = 'object' then l -> 'gift' end, '{}'::jsonb) || coalesce(case when jsonb_typeof(t -> 'gift') = 'object' then t -> 'gift' end, '{}'::jsonb);
    if p_mode = 'replace' then
        -- 以舊角色為主；目標帳號原本的道具全部放進暫存箱（重新配號）
        for x in select q.x from public._inv_all(t) q(x) loop
            u := u + 1; extra := extra || ((x - 'u') || jsonb_build_object('u', u)); moved := moved || jsonb_build_object('k', x ->> 'k', 'u', u, 'from', 'target', 'old', public._ju(x));
        end loop;
        d := (select coalesce(jsonb_object_agg(e.k, e.x), '{}'::jsonb) from jsonb_each(l) e(k, x) where e.k in ('name', 'cls', 'best', 'hatShow', 'dgSel', 'dfSel'))
            || (select coalesce(jsonb_object_agg(e.k, e.x), '{}'::jsonb) from jsonb_each(t) e(k, x) where e.k in ('set', 'mute', 'news', 'name'));
        for x in select e.x from jsonb_array_elements(extra) e(x) loop
            if jsonb_array_length(box) < nx then box := box || x; else over := over + 1; end if;
        end loop;
    else
        d := t;
        if jsonb_typeof(t -> 'wh') = 'array' then wh := t -> 'wh'; end if;
        if jsonb_typeof(t -> 'box') = 'array' then box := t -> 'box'; end if;
        for x in select e.x from jsonb_array_elements(extra) e(x) loop
            if jsonb_array_length(wh) < nw then wh := wh || x; elsif jsonb_array_length(box) < nx then box := box || x; else over := over + 1; end if;
        end loop;
        if jsonb_typeof(t -> 'bag') = 'array' then bag := t -> 'bag'; end if;
        eq := case when jsonb_typeof(t -> 'eq') = 'object' then t -> 'eq' else '{}'::jsonb end;
        d := d || jsonb_build_object('best', (select coalesce(min(v), 0) from unnest(array[(t ->> 'best')::numeric, (l ->> 'best')::numeric]) v where v > 0));
    end if;
    d := (d - 'meta' - 'tester' - 'role' - 'migrated' - 'skin') || jsonb_build_object('gold', tg + lg + meta, 'dia', td + ld, 'bag', bag, 'eq', eq, 'box', box, 'wh', wh, 'job', job, 'dg', dg,
        'uid', u, 'wins', tw + lw, 'gift', gift, 'ep', public._epoch(false), 'meta', '{}'::jsonb);
    return jsonb_build_object('d', d, 'moved', moved, 'dropped', drp, 'over', over, 'gold', lg + meta, 'dia', ld, 'base', p_base);
end $$;

-- 玩家：送出舊存檔移植申請（用原本的瀏覽器、登入新版帳號後）。回傳 { ok, id } 或 { ok: false, reason }
--   reason：epoch 舊世代（資料重置前）／empty 沒有進度／pending 已經有一份在審核／done 這個帳號已經移植過／dup 這份舊存檔已經申請或移植過／limit 申請次數太多
create or replace function public.legacy_submit(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    f   text;
    rv  jsonb;
    cid bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_data is null or jsonb_typeof(p_data) <> 'object' or octet_length(p_data::text) > 131072 then raise exception 'bad save' using errcode = '22023'; end if;
    if coalesce(case when jsonb_typeof(p_data -> 'ep') = 'number' then (p_data ->> 'ep')::integer end, 1) <> public._epoch(false) then return jsonb_build_object('ok', false, 'reason', 'epoch'); end if;
    if coalesce(case when jsonb_typeof(p_data -> 'wins') = 'number' then (p_data ->> 'wins')::numeric end, 0) = 0
       and coalesce(case when jsonb_typeof(p_data -> 'gold') = 'number' then (p_data ->> 'gold')::numeric end, 0) = 0
       and not exists (select 1 from public._inv_loc(p_data)) then return jsonb_build_object('ok', false, 'reason', 'empty'); end if;
    select id into cid from public.legacy_claims where user_id = uid and state = 'pending';
    if found then return jsonb_build_object('ok', false, 'reason', 'pending', 'id', cid); end if;
    if exists (select 1 from public.legacy_claims where user_id = uid and state = 'approved') then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    if (select count(*) from public.legacy_claims where user_id = uid) >= 5 then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
    f := public._legacy_fp(p_data);
    if exists (select 1 from public.legacy_claims where fp = f and state in ('pending', 'approved')) then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    rv := public._legacy_review(p_data);
    begin
        insert into public.legacy_claims (user_id, fp, name, data, review, env) values (uid, f, left(p_data ->> 'name', 40), p_data, rv, public._client() ->> 'ch') returning id into cid;
    exception when unique_violation then return jsonb_build_object('ok', false, 'reason', 'dup');
    end;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'legacy_submit', uid, jsonb_build_object('claim', cid, 'name', p_data ->> 'name', 'flags', jsonb_array_length(rv -> 'flags')));
    perform public._econ(uid, jsonb_build_object('legacy|submit', 1));
    return jsonb_build_object('ok', true, 'id', cid);
end $$;

-- GM：申請列表（p_state：pending／approved／rejected／all）
create or replace function public.gm_legacy_list(p_state text default 'pending') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'state', c.state, 'name', c.name, 'at', c.created_at, 'done', c.decided_at, 'mode', c.mode, 'note', c.note,
            'user', c.user_id, 'acct', pf.name, 'email', u.email, 'guest', public._is_guest(c.user_id), 'sum', c.review -> 'sum',
            'flags', jsonb_array_length(coalesce(c.review -> 'flags', '[]'::jsonb)), 'sev', (select coalesce(max((f ->> 'sev')::integer), 0) from jsonb_array_elements(coalesce(c.review -> 'flags', '[]'::jsonb)) f))
            order by c.id desc)
        from public.legacy_claims c left join public.profiles pf on pf.id = c.user_id left join auth.users u on u.id = c.user_id
        where coalesce(p_state, 'all') = 'all' or c.state = p_state), '[]'::jsonb);
end $$;

-- 目標帳號新識別碼的起點：存檔的配號計數、存檔裡最大的識別碼、資產履歷裡用過的識別碼，三者取最大
create or replace function public._legacy_base(p_user uuid, p_d jsonb) returns integer
language sql stable security definer set search_path = '' as $$
    select greatest(coalesce(case when jsonb_typeof(p_d -> 'uid') = 'number' then floor((p_d ->> 'uid')::numeric)::integer end, 0),
                    coalesce((select max(public._ju(t.x)) from public._inv_all(coalesce(p_d, '{}'::jsonb)) t(x)), 0),
                    coalesce((select max(a.u) from public.asset_log a where a.user_id = p_user), 0))
$$;

-- GM：一筆申請的完整內容：舊存檔審核摘要、目標帳號現況、相似的其他申請、兩種核准方式的預覽
create or replace function public.gm_legacy_get(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c   public.legacy_claims;
    sv  public.saves;
    pf  public.profiles;
    pv  jsonb := '{}'::jsonb;
    b   jsonb;
    m   text;
    bl  boolean;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into c from public.legacy_claims where id = p_id;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into sv from public.saves where user_id = c.user_id;
    select * into pf from public.profiles where id = c.user_id;
    bl := public._legacy_blank(sv.data);
    if c.state = 'pending' then
        foreach m in array array['replace', 'merge'] loop
            b := public._legacy_build(sv.data, c.data, m, public._legacy_base(c.user_id, sv.data));
            pv := pv || jsonb_build_object(m, jsonb_build_object('ok', (m = 'merge' or bl) and (b ->> 'over')::integer = 0,
                'over', b -> 'over', 'gold', b -> 'd' -> 'gold', 'dia', b -> 'd' -> 'dia', 'moved', jsonb_array_length(b -> 'moved'),
                'dropped', b -> 'dropped', 'cls', b -> 'd' ->> 'cls', 'wins', b -> 'd' -> 'wins', 'job', (select coalesce(jsonb_object_agg(j.k, j.x -> 'lv'), '{}'::jsonb) from jsonb_each(b -> 'd' -> 'job') j(k, x)),
                'eq', (select count(*) from jsonb_each(b -> 'd' -> 'eq') e(k, x) where jsonb_typeof(e.x) = 'object'),
                'bag', (select count(*) from jsonb_array_elements(b -> 'd' -> 'bag') e(x) where jsonb_typeof(e.x) = 'object'),
                'box', jsonb_array_length(b -> 'd' -> 'box'), 'wh', jsonb_array_length(b -> 'd' -> 'wh'),
                'clears', (select count(*) from jsonb_each(b -> 'd' -> 'dg') g(k, x) where coalesce((g.x ->> 'clear')::numeric, 0) > 0)));
        end loop;
    end if;
    return jsonb_build_object('ok', true, 'id', c.id, 'state', c.state, 'name', c.name, 'at', c.created_at, 'done', c.decided_at, 'mode', c.mode, 'note', c.note, 'env', c.env,
        'review', c.review, 'result', c.result,
        'target', jsonb_build_object('id', c.user_id, 'name', pf.name, 'role', pf.role, 'banned', pf.banned, 'guest', public._is_guest(c.user_id), 'email', (select u.email from auth.users u where u.id = c.user_id),
            'last', pf.last_seen, 'rev', sv.rev, 'blank', bl, 'gold', coalesce((sv.data ->> 'gold')::numeric, 0), 'dia', coalesce((sv.data ->> 'dia')::numeric, 0),
            'wins', coalesce((sv.data ->> 'wins')::numeric, 0), 'items', (select count(*) from public._inv_all(coalesce(sv.data, '{}'::jsonb)))),
        -- 舊名稱已被其他帳號使用（核准後名稱沿用不了，玩家要重新取名；那個帳號常常是同一位玩家先用 Google 登入建立的）
        'name_owner', (select jsonb_build_object('id', q.id, 'name', q.name, 'guest', public._is_guest(q.id), 'last', q.last_seen) from public.profiles q where lower(q.name) = lower(c.name) and q.id <> c.user_id),
        'similar', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'state', o.state, 'name', o.name, 'acct', (select q.name from public.profiles q where q.id = o.user_id)))
            from public.legacy_claims o where o.id <> c.id and o.state <> 'rejected' and (lower(o.name) = lower(c.name)
                or (select count(*) from public._inv_loc(o.data) a join public._inv_loc(c.data) z on a.x ->> 'k' = z.x ->> 'k' and a.x ->> 'u' = z.x ->> 'u') >= 3)), '[]'::jsonb),
        'preview', pv);
end $$;

-- GM：核准（p_ok = true，p_mode = replace／merge）或拒絕（p_ok = false，p_note 會顯示給玩家）。核准時：
--   備份目標存檔 → 組出新存檔寫入（版本 +1）→ 角色名稱（帳號還沒取名、舊名稱合規又沒人用時沿用舊名稱）→ 資產履歷（ev migrate）、每日彙總、營運紀錄
create or replace function public.gm_legacy_decide(p_id bigint, p_ok boolean, p_mode text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    me  uuid := auth.uid();
    c   public.legacy_claims;
    sv  public.saves;
    pf  public.profiles;
    bs  integer;
    b   jsonb;
    d   jsonb;
    nm  text;
    nmr text;
    c0  jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into c from public.legacy_claims where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if c.state <> 'pending' then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if not coalesce(p_ok, false) then
        update public.legacy_claims set state = 'rejected', note = left(nullif(btrim(coalesce(p_note, '')), ''), 300), gm = me, decided_at = now() where id = p_id;
        insert into public.audit_log (actor, action, target, detail) values (me, 'legacy_reject', c.user_id, jsonb_build_object('claim', p_id, 'note', p_note));
        perform public._econ(me, jsonb_build_object('legacy|reject', 1));
        return jsonb_build_object('ok', true, 'state', 'rejected');
    end if;
    if p_mode is null or p_mode not in ('replace', 'merge') then return jsonb_build_object('ok', false, 'reason', 'mode'); end if;
    select * into pf from public.profiles where id = c.user_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'noacct'); end if;
    if pf.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if exists (select 1 from public.legacy_claims where user_id = c.user_id and state = 'approved') then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    if exists (select 1 from public.legacy_claims where fp = c.fp and state = 'approved') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    select * into sv from public.saves where user_id = c.user_id for update;
    if not found then
        insert into public.saves (user_id, data, rev) values (c.user_id, jsonb_build_object('ep', public._epoch(false), 'gold', 0), 1) returning * into sv;
    end if;
    if p_mode = 'replace' and not public._legacy_blank(sv.data) then return jsonb_build_object('ok', false, 'reason', 'progress'); end if;
    bs := public._legacy_base(c.user_id, sv.data);
    b := public._legacy_build(sv.data, c.data, p_mode, bs);
    if (b ->> 'over')::integer > 0 then return jsonb_build_object('ok', false, 'reason', 'over', 'over', (b ->> 'over')::integer); end if;
    d := b -> 'd';
    -- 角色名稱：帳號已經有名字就保留（名稱只能由 claim_name／GM 改）；還沒有名字時沿用舊名稱（合規而且沒有人用）
    nm := pf.name;
    if nm is null then
        nmr := normalize(btrim(coalesce(c.data ->> 'name', '')), NFKC);
        if nmr <> '' and public.name_problem(nmr) is null and not exists (select 1 from public.profiles q where lower(q.name) = lower(nmr) and q.id <> c.user_id) then
            update public.profiles set name = nmr where id = c.user_id; nm := nmr;
        end if;
    end if;
    if nm is not null then d := d || jsonb_build_object('name', nm); end if; -- 沒有沿用成功：存檔留著舊名稱，玩家下次開遊戲時會照一般流程確認名稱
    perform public._backup_save(c.user_id, 'legacy_import');
    update public.saves set data = d, rev = sv.rev + 1, updated_at = now() where user_id = c.user_id;
    -- 資產監控：移入的每件裝備記一筆履歷（來源「舊版訪客資料移植」），金幣、鑽石、強化石、裝備件數記進每日彙總
    perform public._alog(c.user_id, (select coalesce(jsonb_agg(jsonb_build_object('ev', 'migrate', 'k', m.x ->> 'k', 'u', (m.x ->> 'u')::integer, 'e', coalesce((m.x ->> 'e')::integer, 0),
            'ref', jsonb_build_object('claim', p_id, 'old', m.x -> 'old', 'from', m.x ->> 'from'))), '[]'::jsonb)
        from jsonb_array_elements(b -> 'moved') m(x) where m.x ->> 'from' <> 'target' and (c0 -> 'items' -> (m.x ->> 'k')) ? 'sell'));
    perform public._econ(c.user_id, jsonb_build_object('legacy|approve', 1, 'legacy_in|gold', (b ->> 'gold')::numeric, 'legacy_in|dia', (b ->> 'dia')::numeric,
        'legacy_in|stone', (select coalesce(sum((m.x ->> 'n')::numeric), 0) from jsonb_array_elements(b -> 'moved') m(x) where m.x ->> 'k' = 'stone' and m.x ->> 'from' <> 'target'),
        'legacy_in|gear', (select count(*) from jsonb_array_elements(b -> 'moved') m(x) where m.x ->> 'from' <> 'target' and (c0 -> 'items' -> (m.x ->> 'k')) ? 'sell')));
    update public.legacy_claims set state = 'approved', mode = p_mode, note = left(nullif(btrim(coalesce(p_note, '')), ''), 300), gm = me, decided_at = now(),
        before = jsonb_build_object('rev', sv.rev, 'data', sv.data),
        result = jsonb_build_object('rev', sv.rev + 1, 'name', nm, 'gold', (b ->> 'gold')::numeric, 'dia', (b ->> 'dia')::numeric, 'moved', b -> 'moved', 'dropped', b -> 'dropped', 'base', bs)
        where id = p_id;
    insert into public.audit_log (actor, action, target, detail) values (me, 'legacy_import', c.user_id, jsonb_build_object('claim', p_id, 'mode', p_mode, 'rev', sv.rev + 1,
        'gold', (b ->> 'gold')::numeric, 'dia', (b ->> 'dia')::numeric, 'items', jsonb_array_length(b -> 'moved'), 'dropped', jsonb_array_length(b -> 'dropped')));
    return jsonb_build_object('ok', true, 'state', 'approved', 'rev', sv.rev + 1, 'name', nm, 'moved', jsonb_array_length(b -> 'moved'), 'dropped', b -> 'dropped');
end $$;

revoke execute on function public._legacy_fp(jsonb), public._legacy_review(jsonb), public._legacy_slot_ok(text, text), public._legacy_blank(jsonb), public._legacy_build(jsonb, jsonb, text, integer), public._legacy_base(uuid, jsonb),
    public.legacy_submit(jsonb), public.gm_legacy_list(text), public.gm_legacy_get(bigint), public.gm_legacy_decide(bigint, boolean, text, text) from public, anon, authenticated;
grant execute on function public.legacy_submit(jsonb), public.gm_legacy_list(text), public.gm_legacy_get(bigint), public.gm_legacy_decide(bigint, boolean, text, text) to authenticated;
