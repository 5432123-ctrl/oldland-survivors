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
    -- 每日登入紀錄（營運數據 v1，@opsdata）：每帳號每台灣日期每站一列，同一天再載入不寫入。只有測試帳號／GM 的 beta 標頭算 Beta（一般玩家一律算正式站）。
    -- 寫入失敗不影響登入（seen_day 還不存在的舊資料庫也照常登入）
    begin
        insert into public.seen_day (user_id, day, env)
            values (uid, (now() at time zone 'Asia/Taipei')::date, case when public._client() ->> 'ch' = 'beta' and p.role in ('tester', 'gm') then 'beta' else 'prod' end)
            on conflict do nothing;
    exception when others then null;
    end;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb),
        -- nbpack：新手階段禮包的狀態（T-I09；登入時一起回傳，不另外發請求）
        'nbpack', public._nbpack_view(uid, p.role, s.data));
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
    ef     jsonb;
    eqfix  boolean := false;
    kg     jsonb;
    kfix   boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'banned', true); end if;
    if public._ops_gate('save', null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護：不接受存檔（丟出錯誤，用戶端照網路錯誤退避重試、保留本機進度）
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
        -- 2026-12-16：停機維護中不建立新角色（第一份存檔）；GM 照常（維護中驗證）。已有存檔的玩家照常存檔（_ops_gate('save') 停機維護不擋）
        if public._ops_gate('newchar', null) is not null then raise exception 'ops maint' using errcode = 'P0001', hint = 'ops'; end if;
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
        perform public._econ(uid, jsonb_build_object('save_conflict', 1)); -- 資產守恆（patch-keep）：版本衝突的次數（每日彙總，多分頁／多裝置的線索）
        return jsonb_build_object('ok', false, 'conflict', true, 'rev', s.rev, 'data', s.data);
    end if;
    d := public._enh_clamp(d, s.data); -- 強化等級只能由 enhance_item 提高
    -- v1.18.3：道具識別碼的計數器（uid）只會增加：不能比雲端的計數器或雲端任何一件道具（含倉庫）的識別碼小。
    -- 調低計數器會讓伺服器之後發給的新裝備沿用既有的識別碼，裝備守恆再把舊裝備的屬性（強化等級）套到新裝備上。
    d := jsonb_set(d, '{uid}', to_jsonb(greatest(
        coalesce(case when jsonb_typeof(d -> 'uid') = 'number' and (d ->> 'uid')::numeric between 0 and 2000000000 then floor((d ->> 'uid')::numeric)::integer end, 0),
        coalesce(case when jsonb_typeof(s.data -> 'uid') = 'number' and (s.data ->> 'uid')::numeric between 0 and 2000000000 then floor((s.data ->> 'uid')::numeric)::integer end, 0),
        coalesce((select max(public._ju(t.x)) from public._inv_all(s.data) t(x)), 0))));
    -- 倉庫（v1.0.3）只能由 wh_move 存取：存檔上的倉庫一律以雲端為準（不分嚴格模式，覆蓋雲端時也一樣），用戶端送來的內容不採用
    d := case when s.data ? 'wh' then jsonb_set(d, '{wh}', s.data -> 'wh') else d - 'wh' end;
    -- 鑽石只能由伺服器發放（郵件附件）：存檔上的鑽石不能比雲端多（不分嚴格模式，覆蓋雲端時也一樣）
    if coalesce(case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric end, -1) not between 0 and
       coalesce(case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric end, 0) then
        diafix := (d ? 'dia') or (s.data ? 'dia');
        d := case when s.data ? 'dia' then jsonb_set(d, '{dia}', s.data -> 'dia') else d - 'dia' end;
    end if;
    -- v1.1.1：身上不能留著目前職業穿不上的裝備（舊版用戶端轉職時背包滿了會留在身上）。只搬到背包／暫存箱（道具總數不變），回傳修正後的存檔讓用戶端同步
    d := public._keep_new(d, s.data);
    -- v1.9.0：破碎精華與祝福強化石只能由伺服器減少（強化、合成、擺攤、倉庫）。存檔上少了就放回去（舊版用戶端不認得這兩種道具，載入時會丟掉）
    jg := public._bl_keep(uid, d, s.data);
    if (jg ->> 'fixed')::boolean then d := jg -> 'd'; eqfix := true; end if;
    ef := public._eq_fix(d, public._cfg());
    if (ef ->> 'n')::integer > 0 then d := ef -> 'd'; eqfix := true; end if;
    if is_strict and not force then
        if public._keep_on(p.role) then
        -- 資產守恆（patch-keep，2026-12-12）：有自己識別碼的裝備只能由伺服器函式移走（賣出、強化失敗、擺攤、倉庫、回收）。
        -- 存檔上少了的放回去、重複的與伺服器沒有的拿掉、屬性以伺服器為準；放不回去（背包與暫存箱都滿）就整份拒收，回傳雲端的進度。
        kg := public._gear_keep(d, s.data, public._cfg());
        if (kg ->> 'full')::boolean then
            perform public._gear_anom(uid, s.rev, p_rev, kg, p_data, 'reject');
            return jsonb_build_object('ok', false, 'conflict', true, 'keep', true, 'rev', s.rev, 'data', s.data);
        end if;
        if jsonb_array_length(kg -> 'miss') + jsonb_array_length(kg -> 'dup') + jsonb_array_length(kg -> 'fake') + jsonb_array_length(kg -> 'attr') > 0 then
            d := kg -> 'd'; kfix := true;
            perform public._gear_anom(uid, s.rev, p_rev, kg, p_data, 'fixed');
        end if;
        end if; -- 守恆只看 keep 開關；下面既有的金幣／道具數量與 JOB 檢查不受開關影響
        g := public._save_guard(d, s.data);
        jg := public._job_guard(g -> 'd', s.data, public._cfg()); -- JOB 等級／經驗以雲端為準
        if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix or kfix then
            d := case when coalesce((g ->> 'reset')::boolean, false) then g -> 'd' else jg -> 'd' end;
            if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix then -- 裝備守恆的修正另外記在 save_anoms／gear_keep（_gear_anom）
                insert into public.audit_log (actor, action, target, detail) values (uid, 'save_fix', uid, jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false)));
                -- 資產監控（v1.0.5）：存檔被伺服器修正記一筆異常；金幣／裝備的變動記進彙總與履歷
                perform public._flag(uid, 'save_fix', case when coalesce((g ->> 'reset')::boolean, false) then 3 else 2 end, public._today(), jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false), 'dia', diafix));
            end if;
            perform public._save_track(uid, s.data, d);
            perform public._bl_owe(uid, d, s.data); -- v1.18.3：放不回背包的強化材料，存檔確定寫入時才寄信
            perform public._nbpack_live(uid, s.data, d); -- T-I09：舊補給在這次存檔發放 → 記下實際份量（抵扣用）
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
    perform public._bl_owe(uid, d, s.data); -- v1.18.3：放不回背包的強化材料，存檔確定寫入時才寄信
    perform public._nbpack_live(uid, s.data, d); -- T-I09：舊補給在這次存檔發放 → 記下實際份量（抵扣用）
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    if diafix or eqfix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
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
    if public._ops_gate('name', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 2026-12-16：停機維護／緊急維護中不能建立角色（第一次取名；GM 照常），開服前不能先佔名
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
    if public._ops_gate('rename', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    ng  integer;
    rvs integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if p.id is null or p.banned then raise exception 'not allowed' using errcode = '42501'; end if;
    if public._ops_gate('settle', null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 or p_secs is null or p_secs not between 60 and 7200 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    -- v1.18.1：有「命危・死騎降臨」資格的場次（新手的第一次普通通關，runs.ng > 0）不進通關秒數紀錄（見 @ng 段落）
    -- 死亡復活（@revive）：同一場的復活次數（runs.revives）一起記進紀錄（clear_records.rv），用戶端無法指定
    select x.ng, x.revives into ng, rvs from public.runs x where x.user_id = uid and x.dungeon = p_dungeon and x.diff = p_diff and x.started_at > now() - make_interval(secs => p_secs + 900) order by x.started_at desc limit 1; -- 這個副本・難度最近的一場
    if coalesce(ng, 0) > 0 then
        return jsonb_build_object('ok', true, 'ng', true);
    end if;
    -- v1.12.0：紀錄依場次規則分開（pv：0 舊制／2 新節奏，和 run_start 同一個判斷），新舊時間軸的秒數不互相覆蓋
    insert into public.clear_records as r (dungeon, diff, user_id, secs, cls, pv, rv) values (p_dungeon, p_diff, uid, p_secs, left(coalesce(p_cls, ''), 12), public._pace_pv((select g.v from public.game_config g where g.k = 'loot') -> 'dg' -> p_dungeon), coalesce(rvs, 0))
        on conflict (dungeon, diff, user_id, pv) do update set secs = excluded.secs, cls = excluded.cls, rv = excluded.rv, at = now() where excluded.secs < r.secs;
    return jsonb_build_object('ok', true);
end $$;

-- v1.4.1：最速通關榜（dungeon_records）隨舊版勇者榜退場；submit_clear 仍記錄通關秒數給資產監控的「異常快速通關」檢查用。
revoke execute on function public.submit_clear(text, integer, integer, text) from public, anon;
grant execute on function public.submit_clear(text, integer, integer, text) to authenticated;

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
-- 比對範圍：背包、身上、暫存箱（v1.14.3 起含暫存箱：之前從暫存箱搬回背包的強化裝備會被當成新東西歸零；暫存箱裡的等級也照樣不能提高）。
-- 倉庫不在這裡：倉庫只由 wh_move 存取，save_put 一律以雲端的倉庫為準。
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
        union all
        select c.x from jsonb_array_elements(case when jsonb_typeof(p_old -> 'box') = 'array' then p_old -> 'box' else '[]'::jsonb end) c(x)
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
    if jsonb_typeof(p_new -> 'box') = 'array' then
        for i in 0 .. jsonb_array_length(p_new -> 'box') - 1 loop
            v := p_new -> 'box' -> i;
            continue when jsonb_typeof(v) <> 'object' or not v ? 'e';
            e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end;
            o := prev -> (v ->> 'u');
            ok := case when o is not null and o -> 'k' = v -> 'k' and not seen ? (v ->> 'u') then least(e, (o ->> 'e')::integer) else 0 end;
            if v ? 'u' then seen := seen || jsonb_build_object(v ->> 'u', true); end if;
            p_new := jsonb_set(p_new, array['box', i::text], case when ok > 0 then jsonb_set(v, '{e}', to_jsonb(ok)) else v - 'e' end);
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
    bc    bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._bl_real(p.role) then return public.enhance_bless(p_uid, p_rev, 'n'); end if; -- v1.9.0：祝福強化開放後，舊版用戶端的一般強化也照新規則（爆裝留下破碎精華）
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    -- 世界廣播（v1.4.1）：挑戰 +8 以上（不論成功或失敗）。失敗時裝備已在上面刪除（gone）
    if e + 1 >= 8 then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', tk, 'to', e + 1, 'ok', win, 'gone', not win));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'rev', r + 1, 'data', d, 'bc', bc);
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
alter table public.runs add column if not exists pots jsonb; -- 治癒藥水：這一場到目前為止回報用掉的數量 { 藥水: 瓶數 }（run_drop 順便帶上來；結算時和 run_settle 回報的取較大值）
alter table public.runs add column if not exists pdrop jsonb; -- 精英掉落的治癒藥水：伺服器擲出來的 { 藥水: 瓶數 }（_run_drop 寫入，用戶端改不了）
alter table public.runs add column if not exists pgot jsonb;  -- 用戶端回報撿到的 { 藥水: 瓶數 }（只會變多；結算時最多承認到 pdrop）
alter table public.runs add column if not exists pv smallint not null default 0; -- v1.12.0：這一場的時間軸規則（0 舊制／2 新節奏；run_start 寫入，見 _pace_pv）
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
language plpgsql stable security definer set search_path = '' as $$
declare
    g jsonb;
    b jsonb;
begin
    select x.v into g from public.game_config x where x.k = 'loot';
    if exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('tester', 'gm')) then
        select x.v into b from public.game_config x where x.k = 'loot_beta';
        if b is not null then
            -- 2026-12-13（第三章 Beta）起：在正式站時，魂魄（tf）照一般玩家的設定。測試中的新魂魄只在 Beta 站出現，
            --   測試帳號不會在正式站用金幣／鑽石招到、融合出或帶進副本（正式站的用戶端還不認得它們）
            if g ? 'tf' and public._soul_env() = 'prod' then b := b || jsonb_build_object('tf', g -> 'tf'); end if;
            return b;
        end if;
    end if;
    return g;
end $$;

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

-- 裝備穿戴用的職業：進階職業 → 它的一轉職業（沒有設定 = 自己；二轉見「二轉（進階職業）」）
create or replace function public._cls_base(p_cls text, p_cfg jsonb) returns text
language sql immutable set search_path = '' as $$
    select coalesce(p_cfg -> 'job' -> 'adv' -> p_cls ->> 'base', p_cfg -> 'job' -> 'base' ->> p_cls, p_cls)
$$;
-- 這個職業穿得上嗎（p_cls 空白 = 不限）：通用、自己職業的、或借穿的職業（game_config.loot 的 wear）。和 src/loot.js 的 wearOK 一樣
-- v1.1.1：借穿只限武器以外（items.w = 1 是武器）：弓手不能拿法杖、武士不能拿騎士劍
-- 第三章（2026-12-13）：items.c 可以是二轉職業本身（只有它能穿）；items.a = 1 的裝備只有二轉職業能穿（p_cls 是一轉職業時不行）
create or replace function public._wear_ok(p_k text, p_cls text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_cls, '') = '' or (p_cfg -> 'items' -> p_k ->> 'c') is null
        or (((p_cfg -> 'items' -> p_k ->> 'c') in (p_cls, public._cls_base(p_cls, p_cfg)) -- 進階職業（二轉）沿用一轉職業的裝備與武器
            or ((p_cfg -> 'items' -> p_k ->> 'c') = (p_cfg -> 'wear' ->> public._cls_base(p_cls, p_cfg)) and coalesce((p_cfg -> 'items' -> p_k ->> 'w')::integer, 0) <> 1))
           and (coalesce((p_cfg -> 'items' -> p_k ->> 'a')::integer, 0) = 0 or public._cls_base(p_cls, p_cfg) <> p_cls))
$$;

-- v1.1.1 測試中的新道具保護：只存在測試設定（loot_beta）、正式設定（loot）還沒有的道具，舊版用戶端讀檔時會當成「不認得的道具」丟掉。
-- 雲端存檔裡有、送來的存檔裡找不到同一個實體（u）的這類道具，放回暫存箱（暫存箱滿了放背包空格）。這類道具只能由伺服器函式移走（賣出、倉庫、強化失敗），不會誤擋正常操作。
create or replace function public._keep_new(p_d jsonb, p_old jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    d    jsonb := p_d;
    pg   jsonb := (select g.v from public.game_config g where g.k = 'loot');
    pub  jsonb := pg -> 'items';
    cur  jsonb := public._cfg() -> 'items';
    gnk  jsonb;
    have jsonb;
    v    jsonb;
    i    integer;
begin
    if pub is null or cur is null or jsonb_typeof(d) <> 'object' then return d; end if;
    select coalesce(jsonb_agg(t.x -> 'u'), '[]'::jsonb) into have from public._inv(d) t(x);
    -- v1.13.0：正式設定的 gn.k（這一版新增的裝備）對版本 < gn.cv 的舊版用戶端也一樣保護（舊版讀檔會把不認得的裝備丟掉）
    gnk := case when jsonb_typeof(pg -> 'gn' -> 'k') = 'array' and coalesce((public._client() ->> 'v')::integer, 0) < coalesce((pg -> 'gn' ->> 'cv')::integer, 0) then pg -> 'gn' -> 'k' else '[]'::jsonb end;
    for v in select t.x from public._inv(p_old) t(x) where (cur ? (t.x ->> 'k') and not pub ? (t.x ->> 'k')) or gnk ? (t.x ->> 'k') loop
        continue when have @> jsonb_build_array(v -> 'u');
        if jsonb_array_length(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end) < coalesce((public._cfg() ->> 'box')::integer, 60) then
            d := jsonb_set(d, '{box}', case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end || jsonb_build_array(v));
        else
            select min(t.i - 1)::integer into i from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            continue when i is null;
            d := jsonb_set(d, array['bag', i::text], v);
        end if;
    end loop;
    return d;
end $$;

-- v1.1.1 裝備合法性：身上穿著目前職業（存檔的 cls，沒有 = 騎士）穿不上的裝備時，收回背包第一個空格；背包滿了放暫存箱；
-- 暫存箱也滿了才留在身上（用戶端不計能力）。只搬位置、不增減道具（_inv 的總數不變）。回傳 { d, n: 搬了幾件 }
create or replace function public._eq_fix(p_d jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    d     jsonb := p_d;
    cls   text := coalesce(nullif(p_d ->> 'cls', ''), 'knight');
    bag   jsonb;
    box   jsonb;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    box_n integer := coalesce((p_cfg ->> 'box')::integer, 60);
    key   text;
    v     jsonb;
    i     integer;
    n     integer := 0;
begin
    if p_cfg is null or jsonb_typeof(d) <> 'object' or jsonb_typeof(d -> 'eq') <> 'object' then return jsonb_build_object('d', d, 'n', 0); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    box := case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end;
    for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) order by t.kk loop
        continue when jsonb_typeof(v) <> 'object' or public._wear_ok(v ->> 'k', cls, p_cfg);
        while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
        select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
        if i is not null then bag := jsonb_set(bag, array[i::text], v);
        elsif jsonb_array_length(box) < box_n then box := box || jsonb_build_array(v);
        else continue; end if;
        d := jsonb_set(d, array['eq', key], 'null'::jsonb); n := n + 1;
    end loop;
    if n > 0 then d := d || jsonb_build_object('bag', bag, 'box', box); end if;
    return jsonb_build_object('d', d, 'n', n);
end $$;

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

-- 把 p_n 個 p_k 放進存檔：先補滿堆疊、再放背包空格、放不下進暫存箱（box）、再放不下折成金幣。回傳 { d, boxed, sold, left: 放不下的數量 }
--   v1.4.6：副本結算傳 box = 0（不進暫存箱），放不下的 left 寄到信箱，不使用 sold（不再自動出售）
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
    return jsonb_build_object('d', d, 'boxed', boxed, 'sold', sold, 'left', n);
end $$;

-- 從背包拿掉 p_n 個 p_k（由前往後扣堆疊；不夠就有多少拿多少）。回傳 { d, n: 實際拿掉幾個 }
create or replace function public._bag_take(p_d jsonb, p_k text, p_n integer) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    bag  jsonb := case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end;
    n    integer := greatest(coalesce(p_n, 0), 0);
    took integer := 0;
    v    jsonb;
    have integer;
    a    integer;
    i    integer;
begin
    if n > 0 then
        for i in 0 .. jsonb_array_length(bag) - 1 loop
            exit when n <= 0;
            v := bag -> i;
            continue when jsonb_typeof(v) <> 'object' or v ->> 'k' is distinct from p_k;
            have := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            a := least(n, have); n := n - a; took := took + a;
            bag := jsonb_set(bag, array[i::text], case when have - a <= 0 then 'null'::jsonb else v || jsonb_build_object('n', have - a) end);
        end loop;
    end if;
    return jsonb_build_object('d', case when took > 0 then p_d || jsonb_build_object('bag', bag) else p_d end, 'n', took);
end $$;

-- 治癒藥水的使用回報 { 藥水: 瓶數 }：只留設定（pot.heal）裡有的藥水、整理成 0～100000 的整數，兩份回報逐項取較大值。沒有藥水設定回傳 {}
create or replace function public._pots_max(p_a jsonb, p_b jsonb, p_cfg jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce(jsonb_object_agg(t.k, greatest(
        case when jsonb_typeof(p_a) = 'object' and jsonb_typeof(p_a -> t.k) = 'number' then least(greatest(floor((p_a ->> t.k)::numeric), 0), 100000)::integer else 0 end,
        case when jsonb_typeof(p_b) = 'object' and jsonb_typeof(p_b -> t.k) = 'number' then least(greatest(floor((p_b ->> t.k)::numeric), 0), 100000)::integer else 0 end)), '{}'::jsonb)
    from jsonb_object_keys(case when jsonb_typeof(p_cfg -> 'pot' -> 'heal') = 'object' then p_cfg -> 'pot' -> 'heal' else '{}'::jsonb end) t(k)
$$;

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
    if public._ops_gate('dungeon', p_dungeon) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    -- 進階職業（二轉）：這份設定要有開放，而且雲端存檔的一轉職業已達等級上限
    if (c -> 'job' -> 'adv' -> p_cls is not null or c -> 'job' -> 'base' -> p_cls is not null)
       and not public._job_can((select s.data from public.saves s where s.user_id = uid), p_cls, c) then
        return jsonb_build_object('ok', false, 'reason', 'cls');
    end if;
    delete from public.runs where user_id = uid and started_at < now() - interval '3 days';
    -- v1.18.5 T-A25：開場次數上限（10 分鐘 12 場；正式服 60 天的實際最多 4 場）。超過的不開場（這場沒有戰利品）並記錄異常
    if (select count(*) from public.runs x where x.user_id = uid and x.started_at > now() - interval '10 minutes') >= 12 then
        perform public._flag(uid, 'run_rate', 1, public._today(), jsonb_build_object('dg', p_dungeon, 'diff', p_diff));
        return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
    -- v1.18.3：一個帳號同一時間只有一場在進行。開新的一場時，還沒結算的舊場次記下「被取代」的時間（runs.sup）：
    --   舊場次不能再擲掉落（_run_drop 拒絕），結算時的時間上限（金幣、擊殺）只算到被取代為止；已經擲到的戰利品照樣能結算或補領，正常玩家不受影響。
    --   原本同時開很多場、各自累積時間與掉落判定，可以把獎勵成倍放大。
    update public.runs set sup = now() where user_id = uid and settled_at is null and sup is null;
    insert into public.runs (user_id, dungeon, diff, cls, env, cv, pv, sg, cx) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12), coalesce(public._client() ->> 'ch', 'prod'), coalesce((public._client() ->> 'v')::integer, 0), public._pace_pv(dg),
        coalesce((select ps.gen from public.play_seats ps where ps.user_id = uid), 0), nullif(public._cctx() - 'src' - 'seq', '{}'::jsonb)) returning id into rid; -- sg／cx（T-A32）：開場時的操作權世代與用戶端工作階段，補領時用來分辨「還在打的別的分頁」與「已經結束的場次」 -- pv（v1.12.0）：這一場的時間軸規則，開場時決定、之後不變 -- env：這一場從哪一站開始（GM 傳奇事件只列出自己這一站的場次）
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

-- 內部：替某一場擲一次掉落並記錄。p_src = 怪物種類（菁英）／king／lord。
-- 一場最多可以有幾次精英掉落判定（v1.0.3）：依副本的出怪規則（dg.ef 固定精英、dg.ew 怪潮速度、dg.en／ep 難度的數量倍率與精英機率）
-- 算出「到經過 p_el 秒為止」正常遊玩最多可能出現的精英數。隨機精英近似卜瓦松分布（右尾較長），取 期望值 + 5 個標準差 + 10 的寬鬆上限（超過的機率低於千萬分之一），正常玩家不會碰到；
-- 實際經過時間一定 ≥ 遊戲內時間（暫停、升級選擇時遊戲時間不走），另外多給 15 秒網路延遲。沒有 ef 的舊設定照舊用 er（每秒幾隻）。
-- dg.es／dg.ee（選填）：隨機精英只在 es（預設 90）～ee 秒出現（用戶端同一個規則），之後不再增加上限。
create or replace function public._elite_cap(p_dg jsonb, p_diff integer, p_el numeric) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
    te  numeric := greatest(coalesce(p_el, 0), 0) + 15;
    tr  numeric;               -- 隨機精英的結束時間：dg.ee（沒有就是 te）
    ts  numeric;               -- 隨機精英的開始時間：dg.es（沒有就是 90）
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
    tr := least(te, coalesce((p_dg ->> 'ee')::numeric, te));
    ts := coalesce((p_dg ->> 'es')::numeric, 90); -- dg.es：隨機精英開始出現的秒數（v16 起 54；舊設定 90）
    if ep > 0 and tr > ts then
        n := jsonb_array_length(p_dg -> 'ew');
        for i in 0 .. n - 1 loop
            a := greatest((p_dg -> 'ew' -> i ->> 0)::numeric, ts);
            b := case when i < n - 1 then (p_dg -> 'ew' -> (i + 1) ->> 0)::numeric else tr end;
            b := least(b, tr); r := (p_dg -> 'ew' -> i ->> 1)::numeric;
            if b > a then
                lam := lam + r * (b - a);
                if i = n - 1 then -- 最後一段每秒再加 ewg
                    lam := lam + coalesce((p_dg ->> 'ewg')::numeric, 0) * ((b - (p_dg -> 'ew' -> i ->> 0)::numeric) ^ 2 - (a - (p_dg -> 'ew' -> i ->> 0)::numeric) ^ 2) / 2;
                end if;
            end if;
        end loop;
        lam := lam * coalesce(public._at(p_dg -> 'en', p_diff), 1) * ep;
        -- v1.18.5 T-A26：寬限從 +10 降到 +4（仍保留 5 個標準差）。正式服 60 天的實際通關：地獄最多 24 隻（上限 39 → 33）、困難最多 15 隻（30 → 24）
        return fx + floor(lam + 5 * sqrt(lam) + 4);
    end if;
    return fx;
end $$;

-- v1.13.0 裝備池擴充：這個請求的用戶端版本 ≥ 掉落設定的 gn.cv 時，副本設定換成新規則的掉落池（dg.g2 的 mobs／king／lord／wheel）。
--   舊版用戶端（不認得新裝備）一律用原本的池子；設定裡沒有 gn 或 g2 時原樣回傳。只換「抽中品質之後從哪些裝備抽」，品質機率不在 g2 裡。
create or replace function public._gear_g2(p_dg jsonb, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
begin
    if jsonb_typeof(p_dg -> 'g2') = 'object' and jsonb_typeof(p_cfg -> 'gn') = 'object'
       and coalesce((public._client() ->> 'v')::integer, 0) >= coalesce((p_cfg -> 'gn' ->> 'cv')::integer, 2147483647) then
        return p_dg || (p_dg -> 'g2');
    end if;
    return p_dg;
end $$;
revoke execute on function public._gear_g2(jsonb, jsonb) from public, anon, authenticated;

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
    pt    jsonb := null; -- 精英掉落的治癒藥水 [藥水, 瓶數]
    pr    numeric;
    pe    jsonb;
    bc    bigint;
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.sup is not null then -- v1.18.3：已經被同一個帳號的新場次取代（同時開好幾場）。不擲掉落；記異常，一天 3 次以上通知營運
        perform public._flag(p_uid, 'run_sup', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(p_src, 16), 'dg', r.dungeon, 'df', r.diff));
        update public.runs set supq = supq + 1 where id = p_run;
        -- T-A33：舊規則（同一天被拒 3 次就通報）會把「正常換裝置，舊裝置那一場還在打」誤判成多開。單一操作權開啟的站改成：
        --   同一天有 3 場以上「不同的」舊場次被取代後還在要求掉落才通報（換一次裝置只會有一場；被踢下線的裝置本來就會先被操作權擋下）
        if (public._seat_on() and (select count(*) from public.runs x where x.user_id = p_uid and x.sup >= (public._today()::timestamp at time zone 'Asia/Taipei') and (x.supq > 0 or x.id = p_run)) >= 3)
           or (not public._seat_on() and coalesce((select f.n from public.asset_flags f where f.user_id = p_uid and f.kind = 'run_sup' and f.dkey = public._today()), 0) >= 3) then
            perform public._sec_event('run_sup', p_uid, '同時進行多場副本並要求掉落', jsonb_build_object('msg', '已被新場次取代的副本仍在要求掉落（同一帳號同時開多場）；掉落已拒絕', 'dg', r.dungeon, 'df', r.diff), 3);
        end if;
        return jsonb_build_object('ok', false, 'reason', 'sup');
    end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    if r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg := dg || (dg -> 'p2'); end if; -- v1.12.0 新節奏的場次：王的出現時間與精英上限用 p2 的時間軸（舊制場次 pv 0 照舊用 6:00 的規則，不放寬）
    dg := public._gear_g2(dg, c); -- v1.13.0 裝備池擴充：新版用戶端（版本 ≥ gn.cv）的場次用新規則的掉落池 g2；舊版用戶端照舊（品質機率、判定次數都不變）
    el := extract(epoch from now() - r.started_at);
    if p_src = 'lord' then
        if r.lords >= 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb, 'stones', 0, 'wheel', r.wheel, 'board', r.board); end if; -- 同一場只擲一次
        if el < coalesce((dg ->> 'lt')::numeric, 600) - 10 then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.lt：終局王出現的秒數（v16 起 360；舊設定 600）
        b := dg -> 'lord';
    elsif p_src = 'king' then
        -- 一般王：kmax[難度] 次（普通・困難 1 次，地獄 2 次；沒有 kmax 的舊設定 2 次）。第二隻在終局（10:00）才出現
        if r.kings >= coalesce(public._at(dg -> 'kmax', r.diff)::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
        if el < coalesce((dg ->> 'kt')::numeric, 300) - 10 or (r.kings >= 1 and dg ? 'kmax' and el < coalesce((dg ->> 'lt')::numeric, 600) - 10) then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.kt：一般王出現的秒數
        b := dg -> 'king';
    else
        pool := dg -> 'mobs' -> p_src;
        if pool is null then return jsonb_build_object('ok', false, 'reason', 'src'); end if;
        if el < 60 or r.elites >= public._elite_cap(dg, r.diff, el) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if; -- 依出怪規則驗證精英數
    end if;
    -- 這個難度的掉落機率表（超過長度取最後一列）：精英用 pe，王・終局王用 pq。各擲一次，不保證掉裝備
    pq := case when b is null then coalesce(dg -> 'pe', c -> 'pe', c -> 'pq') when p_src = 'king' then coalesce(dg -> 'pk', c -> 'pk', c -> 'pq') else coalesce(dg -> 'pl', c -> 'pl', c -> 'pq') end; -- 精英 pe、王 pk、終局王 pl（舊設定：王與終局王共用 pq）；第三章起副本可以有自己的表（dg.pe／pk／pl）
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
    -- 精英：治癒藥水另外擲一次（設定 pot.drop = [[藥水, 機率, 瓶數], …]，剩下的機率不掉），和裝備、強化石互不影響
    if b is null and jsonb_typeof(c -> 'pot' -> 'drop') = 'array' then
        pr := random();
        for pe in select jsonb_array_elements(c -> 'pot' -> 'drop') loop
            if pr < (pe ->> 1)::numeric then pt := jsonb_build_array(pe ->> 0, (pe ->> 2)::integer); exit; end if;
            pr := pr - (pe ->> 1)::numeric;
        end loop;
    end if;
    if p_src = 'lord' then
        wl := public._board_make(dg, r.diff, r.cls, c); -- 討伐寶箱：每場重新產生盤面，再依每格的機率抽一格
        wh := public._loot_pick(wl, 2, '[]'::jsonb, '{}'::jsonb);
        add := add || jsonb_build_array(jsonb_build_array(wl -> wh ->> 0, (wl -> wh ->> 1)::integer, 1));
    end if;
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board), last_at = now(),
        pdrop = case when pt is null then pdrop else coalesce(pdrop, '{}'::jsonb) || jsonb_build_object(pt ->> 0, coalesce((pdrop ->> (pt ->> 0))::integer, 0) + (pt ->> 1)::integer) end,
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    -- 世界廣播（v1.4.1）：藍色以上的裝備掉落（討伐寶箱的格子等轉盤演出、結算時才公告，見 _run_finish）
    for i in 0 .. jsonb_array_length(res) - 1 loop
        if coalesce((its -> (res ->> i) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(p_uid, 'drop', 'd:' || p_run || ':' || (jsonb_array_length(r.loot) + i),
                jsonb_build_object('k', res ->> i, 'q', (its -> (res ->> i) ->> 'q')::integer, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end, 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
    end loop;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl, 'pot', pt, 'bc', bc, 'tc', '[]'::jsonb); -- tc：副本不再掉魂魄（2026-12-09 移除），欄位留給還沒更新的用戶端
end $$;

-- p_pots（治癒藥水，選填）：這一場到目前為止用掉的藥水 { 藥水: 瓶數 }。戰鬥中不為喝水另外送請求，只在既有的掉落請求順便回報，
--   記在 runs.pots（只會變多）；這一場最後沒有正常結算（關掉網頁、換裝置）時，補領（run_claim）照這份紀錄扣藥水。
-- p_pgot（選填）：這一場到目前為止撿到的精英掉落藥水 { 藥水: 瓶數 }，記在 runs.pgot（只會變多；結算時最多承認到伺服器擲出的 runs.pdrop）
drop function if exists public.run_drop(uuid, text);
drop function if exists public.run_drop(uuid, text, jsonb);
drop function if exists public.run_drop(uuid, text, jsonb, jsonb, jsonb);
create or replace function public.run_drop(p_run uuid, p_src text, p_pots jsonb default null, p_pgot jsonb default null, p_pr jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('play', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if exists (select 1 from public.runs where id = p_run and user_id = uid and is_test) then return jsonb_build_object('ok', false, 'reason', 'void'); end if; -- GM 的變身測試場次：不擲掉落（見「變身・絕境覺醒」）
    if p_pots is not null and jsonb_typeof(p_pots) = 'object' then
        update public.runs set pots = public._pots_max(pots, p_pots, public._cfg()) where id = p_run and user_id = uid and settled_at is null;
    end if;
    if p_pgot is not null and jsonb_typeof(p_pgot) = 'object' then
        update public.runs set pgot = public._pots_max(pgot, p_pgot, public._cfg()) where id = p_run and user_id = uid and settled_at is null;
    end if;
    if p_pr is not null and jsonb_typeof(p_pr) = 'object' then -- T-A32：進度只會變多；數值的上限在結算時（_run_finish 依實際經過時間）
        update public.runs set prog = jsonb_build_object(
                'g', greatest(coalesce((prog ->> 'g')::integer, 0), least(greatest(public._jnum(p_pr -> 'g'), 0), 10000000)::integer),
                't', greatest(coalesce((prog ->> 't')::integer, 0), least(greatest(public._jnum(p_pr -> 't'), 0), 7200)::integer),
                'k', greatest(coalesce((prog ->> 'k')::integer, 0), least(greatest(public._jnum(p_pr -> 'k'), 0), 1000000)::integer)),
            last_at = now()
            where id = p_run and user_id = uid and settled_at is null;
    end if;
    res := public._run_drop(uid, p_run, coalesce(p_src, ''));
    -- 資產監控（v1.0.5）：掉落判定被伺服器拒絕（次數超過出怪規則、時間還沒到）記一筆異常；正常遊玩不會發生，不影響這次回傳的結果
    if res ->> 'reason' in ('limit', 'early') then
        perform public._flag(uid, 'drop_reject', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(coalesce(p_src, ''), 16), 'reason', res ->> 'reason'));
    end if;
    -- GM 傳奇事件：這一場有等待觸發的事件時順便帶一個記號（沒收到中繼提示的用戶端靠它；不增加請求）
    if jsonb_typeof(res) = 'object' and exists (select 1 from public.legend_events e where e.run = p_run and e.user_id = uid and e.status = 'pending') then res := res || jsonb_build_object('lg', true); end if;
    return res;
end $$;

-- v1.4.6 戰利品放進背包：先補滿背包現有的堆疊、再放空格；放不下的（不進暫存箱、不折成金幣）加進寄存清單 p_mi。
--   裝備在這裡就配好實體編號 u（save.uid 遞增），寄到信箱的裝備帶著 u，領取時原樣放回背包，履歷前後是同一件。
--   回傳 { d, mi, left: 放不下的數量, us: 放進背包的裝備 u, mu: 寄到信箱的裝備 u }
create or replace function public._loot_put(p_d jsonb, p_k text, p_n integer, p_cfg jsonb, p_mi jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    u0  integer := case when jsonb_typeof(p_d -> 'uid') = 'number' then floor((p_d ->> 'uid')::numeric)::integer else 0 end;
    res jsonb := public._bag_add(p_d, p_k, p_n, p_cfg || '{"box": 0}'::jsonb);
    d   jsonb := res -> 'd';
    lft integer := coalesce((res ->> 'left')::integer, 0);
    mi  jsonb := coalesce(p_mi, '[]'::jsonb);
    u1  integer := case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end;
    us  jsonb := '[]'::jsonb;
    mu  jsonb := '[]'::jsonb;
    i   integer;
    hit integer;
begin
    if (p_cfg -> 'stack' ->> p_k) is null then
        for i in u0 + 1 .. u1 loop us := us || to_jsonb(i); end loop;
        for i in 1 .. lft loop
            u1 := u1 + 1; mu := mu || to_jsonb(u1);
            mi := mi || jsonb_build_array(jsonb_build_object('k', p_k, 'n', 1, 'u', u1));
        end loop;
        d := d || jsonb_build_object('uid', u1);
    elsif lft > 0 then
        hit := null;
        for i in 0 .. jsonb_array_length(mi) - 1 loop if mi -> i ->> 'k' = p_k and not (mi -> i ? 'u') then hit := i; end if; end loop;
        if hit is null then mi := mi || jsonb_build_array(jsonb_build_object('k', p_k, 'n', lft));
        else mi := jsonb_set(mi, array[hit::text, 'n'], to_jsonb((mi -> hit ->> 'n')::integer + lft)); end if;
    end if;
    return jsonb_build_object('d', d, 'mi', mi, 'left', lft, 'us', us, 'mu', mu);
end $$;

-- v1.4.6 寄出戰利品寄存信（kind = 'loot'，寄出後 48 小時內領取）。同一場結算放不下的戰利品合併成一封。回傳 { id, exp }
create or replace function public._loot_mail(p_uid uuid, p_run uuid, p_dg text, p_diff integer, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    mid bigint;
    ex  timestamptz;
begin
    insert into public.mails (user_id, to_name, sender, title, body, items, kind, expires_at)
        select p_uid, (select coalesce(p.name, s.data ->> 'name') from public.profiles p left join public.saves s on s.user_id = p.id where p.id = p_uid),
            '奧蘭德驛站', '戰利品寄存通知',
            E'勇者，你這趟遠征帶回的戰利品超過了背包能裝下的份量。驛站的信差已把放不下的物品替你收妥，隨這封信寄上。\n\n'
            || E'請在寄出後 48 小時內整理背包並領取附件；背包空間不夠時，領不下的附件會繼續留在信裡。\n'
            || '驛站只能代為保管 48 小時：逾期未領取的附件將會被清除，無法補發。',
            p_items, 'loot', now() + interval '48 hours'
        returning id, expires_at into mid, ex;
    insert into public.audit_log (actor, action, target, detail) values (p_uid, 'loot_mail', p_uid, jsonb_build_object('mail', mid, 'run', p_run, 'dg', p_dg, 'diff', p_diff, 'items', p_items, 'exp', ex));
    return jsonb_build_object('id', mid, 'exp', ex);
end $$;

-- 內部：把一場的獎勵寫進存檔 p_d 並把這場標成已結算。回傳 { d, sum }
-- @sfirst-begin
-- ───────────────────────── 全服首殺（第四章起，2026-12-22 Beta） ─────────────────────────
-- 每個站（prod／beta）× 副本 × 難度只有一筆「第一個通關的勇者」，由伺服器在通關結算（_run_finish）的同一筆交易裡寫入，並寫一則世界廣播（kind = sfirst）。
--   * 只記設定裡有 dg.<副本>.sf1 = 1 的副本（第四章起；前三章早就有人通關，不補記）。
--   * 資料只取伺服器的紀錄：通關與否＝伺服器的結算判定（won，要有終局王的擊殺紀錄 runs.lords >= 1）；
--     秒數＝伺服器的時鐘：開場（runs.started_at）到伺服器記錄終局王倒下（runs.lord_at，由觸發器在 lords 從 0 變 1 時寫入）——不用用戶端回報的 p_t，
--     改過的用戶端回報再短的秒數也沒用，而且終局王的擊殺本來就要在 dg.lt（終局王出現的秒數）之後才會被伺服器承認。
--     名稱＝profiles.name、職業＝runs.cls、站別＝runs.env（開場的站）。用戶端沒有寫入這張表的權限，也沒有任何可以指定首殺內容的參數（T-A05 的教訓：不採信用戶端的通關資料）。
--   * 殘餘風險（戰鬥在用戶端計算）：改過的用戶端可以在終局王出現後不久就宣稱擊殺。dg.sfm（秒）設定首殺秒數的下限：比這個快的不記錄（預設 0；依真實數據再調）。
--   * 正式站只有一般玩家（role = player、沒有停權）會拿到首殺；GM 與測試帳號不算。Beta 站（全部是測試帳號）照樣記錄，給測試驗收用。兩站的紀錄互不顯示。
--   * 主鍵 (env, dungeon, diff) + on conflict do nothing：同時通關、網路重送都只會有一筆、一則廣播。寫入失敗一律吞掉，不影響結算本身。
create table if not exists public.dg_sfirst (
    env     text not null,
    dungeon text not null,
    diff    integer not null,
    user_id uuid not null,
    name    text not null,
    cls     text not null default '',
    secs    integer not null,
    run     uuid not null,
    at      timestamptz not null default now(),
    primary key (env, dungeon, diff)
);
alter table public.dg_sfirst enable row level security;
revoke all on public.dg_sfirst from anon, authenticated;
-- 終局王倒下的伺服器時間：_run_drop 把 lords 從 0 加到 1 的那一次更新（含結算時的補擲）。用觸發器寫，不改 _run_drop
alter table public.runs add column if not exists lord_at timestamptz;
create or replace function public._runs_lord_at() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.lord_at := now();
    return new;
end $$;
drop trigger if exists runs_lord_at on public.runs;
create trigger runs_lord_at before update of lords on public.runs for each row when (old.lords = 0 and new.lords > 0) execute function public._runs_lord_at();
revoke execute on function public._runs_lord_at() from public, anon, authenticated;

create or replace function public._sfirst(p_run public.runs, p_min integer) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    pr public.profiles;
    ev text := case when coalesce(p_run.env, 'prod') = 'beta' then 'beta' else 'prod' end;
    sc integer;
    n  integer;
    i  bigint;
begin
    begin
        if p_run.lord_at is null or p_run.started_at is null then return null; end if;
        sc := floor(extract(epoch from p_run.lord_at - p_run.started_at))::integer;
        if sc < greatest(coalesce(p_min, 0), 1) then return null; end if;
        select * into pr from public.profiles where id = p_run.user_id;
        if not found or pr.banned or (pr.role <> 'player' and ev <> 'beta') then return null; end if;
        insert into public.dg_sfirst (env, dungeon, diff, user_id, name, cls, secs, run, rv)
            values (ev, p_run.dungeon, p_run.diff, p_run.user_id, coalesce(pr.name, '勇者'), coalesce(p_run.cls, ''), sc, p_run.id, coalesce(p_run.revives, 0)) -- rv：那一場的死亡復活次數（見 @revive）
            on conflict do nothing;
        get diagnostics n = row_count;
        if n = 0 then return null; end if;
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (ev, 'sfirst', 'sf:' || ev || ':' || p_run.dungeon || ':' || p_run.diff, p_run.user_id,
                jsonb_build_object('dg', p_run.dungeon, 'df', p_run.diff, 't', sc, 'c', coalesce(p_run.cls, ''), 'n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
        return i;
    exception when others then return null;
    end;
end $$;
revoke execute on function public._sfirst(public.runs, integer) from public, anon, authenticated;

-- 讀首殺紀錄（討伐委託打開時才讀，戰鬥中不讀）：呼叫者所在站的全部紀錄 { rows: { '<副本>@<難度>': { n 名稱, c 職業, t 秒數, at 毫秒 } } }
create or replace function public.dg_sfirst_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if auth.uid() is null then return jsonb_build_object('rows', '{}'::jsonb); end if;
    return jsonb_build_object('rows', coalesce((select jsonb_object_agg(s.dungeon || '@' || s.diff,
        jsonb_build_object('n', s.name, 'c', s.cls, 't', s.secs, 'at', floor(extract(epoch from s.at) * 1000)::bigint))
        from public.dg_sfirst s where s.env = case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end), '{}'::jsonb));
end $$;
revoke execute on function public.dg_sfirst_get() from public, anon;
grant execute on function public.dg_sfirst_get() to authenticated;
-- @sfirst-end

-- @runfin-begin
drop function if exists public._run_finish(uuid, jsonb, integer, integer, boolean, boolean);
drop function if exists public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer);
drop function if exists public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer, jsonb);
-- p_kills = 用戶端回報的總擊殺數（JOB 經驗用：扣掉伺服器記錄的精英／王／終局王就是一般怪，會再裁切）
-- p_pots = 用戶端回報這一場用掉的治癒藥水 { 藥水: 瓶數 }（和 run_drop 途中回報的 runs.pots 逐項取較大值）：從背包扣掉，最多扣到背包裡有的數量。
--   陣亡、撤退、通關都走這裡，同一場只會結算一次（settled_at），所以不會重複扣，也不會因為重新整理而復原。
-- p_pgot = 用戶端回報撿到的精英掉落藥水（和 runs.pgot 取較大值，每種最多承認到伺服器擲出的 runs.pdrop）。
--   撿到的先抵這場用掉的：用掉比撿到多 → 差額從背包扣；撿到比用掉多 → 差額放進背包（沒撿到的不算）
create or replace function public._run_finish(p_run uuid, p_d jsonb, p_gold integer, p_t integer, p_won boolean, p_first boolean, p_kills integer, p_pots jsonb default null, p_pgot jsonb default null) returns jsonb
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
    pu    jsonb;                -- 治癒藥水：這場要扣的數量
    pk    text;
    pn    integer;
    psum  jsonb := '{}'::jsonb; -- 實際扣掉的 { 藥水: 瓶數 }
    pecon jsonb := '{}'::jsonb;
    pgold numeric := 0;         -- 從背包扣掉的藥水值多少金幣（商店價）
    pg    jsonb;                -- 治癒藥水：這場撿到的（已裁到 pdrop 以內）
    gn    integer;
    pgsum jsonb := '{}'::jsonb; -- 承認撿到的 { 藥水: 瓶數 }
    pkeep jsonb := '{}'::jsonb; -- 撿到沒喝完、放進背包的 { 藥水: 瓶數 }
    ei    bigint;
    bc    bigint;
    mi    jsonb := '[]'::jsonb; -- v1.4.6：背包放不下、寄到信箱的戰利品 [{ k, n, u? }]
    malog jsonb := '[]'::jsonb; -- 寄到信箱的裝備履歷（寄出後補上信件編號）
    mres  jsonb := null;
    eu    jsonb;
    sfb   bigint;               -- 全服首殺的廣播編號（第四章起，見 _sfirst）
begin
    select * into r from public.runs where id = p_run for update;
    dg := c -> 'dg' -> r.dungeon;
    dim := '|' || r.dungeon || '@' || r.diff;
    -- 治癒藥水：先扣掉這一場用掉的（之後戰利品才放進背包）
    pu := public._pots_max(r.pots, p_pots, c);
    pg := public._pots_max(r.pgot, p_pgot, c);
    for pk, pn in select t.key, (t.value #>> '{}')::integer from jsonb_each(pu) t order by t.key loop
        gn := least(coalesce((pg ->> pk)::integer, 0), case when jsonb_typeof(r.pdrop -> pk) = 'number' then (r.pdrop ->> pk)::integer else 0 end);
        if gn > 0 then pgsum := pgsum || jsonb_build_object(pk, gn); pecon := pecon || jsonb_build_object('pot_got:' || pk || dim, gn); end if;
        if gn > pn then -- 撿到的比用掉的多：多的放進背包（放不下的寄到信箱）
            res := public._loot_put(d, pk, gn - pn, c, mi);
            d := res -> 'd'; mi := res -> 'mi';
            pkeep := pkeep || jsonb_build_object(pk, gn - pn);
            continue;
        end if;
        pn := pn - gn;
        continue when pn <= 0;
        res := public._bag_take(d, pk, pn);
        d := res -> 'd'; pn := (res ->> 'n')::integer;
        continue when pn <= 0;
        psum := psum || jsonb_build_object(pk, pn);
        pecon := pecon || jsonb_build_object('pot_use:' || pk || dim, pn);
        pgold := pgold + pn * coalesce((c -> 'pot' -> 'buy' ->> pk)::numeric, 0);
    end loop;
    el := extract(epoch from coalesce(r.sup, now()) - r.started_at); -- v1.18.3：被新場次取代的舊場次只算到被取代為止
    -- 戰鬥時間不會比實際經過的時間長（v1.18.5 T-A25：寬限最多 15 秒且不超過經過時間的一成；固定額度 100 隨經過時間在前 300 秒內長滿）。
    --   正式服 60 天的實際場次：撿到的金幣最多只到舊上限的 32%，新上限不會裁到任何正常場次；開場立刻結算不再有收入。
    tt := least(greatest(coalesce(p_t, 0), 0), 7200, el + least(15, el * 0.1));
    cap := floor(public._at(dg -> 'coin', r.diff) * (100 * least(1, el / 300) + 2.0 * tt)); -- 這段時間最多撿得到的金幣
    g := least(greatest(coalesce(p_gold, 0), 0), cap);
    won := coalesce(p_won, false) and r.lords >= 1;
    st := r.stones;
    if won then
        clr := public._at(dg -> 'clear', r.diff);
        insert into public.run_firsts (user_id, dungeon, diff) values (r.user_id, r.dungeon, r.diff) on conflict do nothing;
        get diagnostics isnew = row_count;
        if isnew = 1 and coalesce(p_first, false) then fst := public._at(dg -> 'first', r.diff); st := st + (dg ->> 'sf')::integer; end if;
        st := st + public._at(dg -> 'sc', r.diff)::integer;
        -- 全服首殺（dg.sf1 的副本）：通關判定與秒數都是伺服器的（won、開場到 lord_at），用戶端無法指定（見「全服首殺」）
        if coalesce((dg ->> 'sf1')::integer, 0) = 1 and not coalesce(r.is_test, false) then sfb := public._sfirst(r, coalesce((dg ->> 'sfm')::integer, 0)); end if;
    end if;
    -- 副本不再產出魂魄（2026-12-09 移除狩獵魂魄）：更新當下還在進行的場次如果已經記了 tc_<魂魄>，這裡直接丟掉——不進背包、不寄信、不入庫
    if exists (select 1 from jsonb_array_elements(r.loot) t(x) where (t.x ->> 0) like 'tc\_%') then
        r.loot := coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(r.loot) with ordinality t(x, i) where (t.x ->> 0) not like 'tc\_%'), '[]'::jsonb);
    end if;
    for e, ei in select t2.x, t2.i from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
        -- v1.4.6：放進背包，放不下的寄到信箱（不進暫存箱、不自動出售）
        res := public._loot_put(d, e ->> 0, (e ->> 1)::integer, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
        -- 世界廣播（v1.4.1）：小瑪莉（討伐寶箱與再轉）轉到的藍色以上裝備。放進背包或寄到信箱都算取得，只在結算時公告這一次（領信不公告）
        if (e ->> 2)::integer > 0 and (c -> 'items' -> (e ->> 0)) ? 'sell' and coalesce((c -> 'items' -> (e ->> 0) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(r.user_id, 'wheel', 'w:' || r.id || ':' || ei, jsonb_build_object('k', e ->> 0, 'q', (c -> 'items' -> (e ->> 0) ->> 'q')::integer, 'src', 'wheel', 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
        if (c -> 'items' -> (e ->> 0)) ? 'sell' then -- 裝備：記下入帳的識別碼（寄到信箱的另外標 ref.mail = 信件編號）
            for eu in select jsonb_array_elements(res -> 'us') loop
                alog := alog || jsonb_build_array(jsonb_build_object('k', e ->> 0, 'ev', case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end, 'u', eu,
                    'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
            end loop;
            for eu in select jsonb_array_elements(res -> 'mu') loop
                malog := malog || jsonb_build_array(jsonb_build_object('k', e ->> 0, 'ev', case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end, 'u', eu,
                    'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
            end loop;
        end if;
    end loop;
    if st > 0 then
        res := public._loot_put(d, 'stone', st, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
    end if;
    -- v1.4.6：背包放不下的戰利品合併成一封寄存信（48 小時內領取），和結算在同一個交易裡
    if jsonb_array_length(mi) > 0 then
        mres := public._loot_mail(r.user_id, r.id, r.dungeon, r.diff, mi);
        alog := alog || coalesce((select jsonb_agg(x.v || jsonb_build_object('ref', (x.v -> 'ref') || jsonb_build_object('mail', mres -> 'id')) order by x.i)
            from jsonb_array_elements(malog) with ordinality x(v, i)), '[]'::jsonb);
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('gold', gold + g + clr + fst + sold);
    if jsonb_array_length(r.loot) > 0 or st > 0 or pkeep <> '{}'::jsonb then d := d || jsonb_build_object('bagNew', true); end if;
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
    mobs := coalesce(p_kills, 0) - r.elites - r.kings - r.lords;
    perform public._econ(r.user_id, pecon || jsonb_build_object('pot_gold' || dim, pgold, 'runs' || dim, 1, 'clears' || dim, case when won then 1 else 0 end, 'gold_in:pickup' || dim, g, 'gold_in:clear' || dim, clr + fst,
            'loot_mail' || dim, case when mres is null then 0 else 1 end, 'stone_in' || dim, st, 'jobxp' || dim, jx, 'secs' || dim, round(tt))
        || coalesce((select jsonb_object_agg(z.kk, z.amt) from (
            select case when (c -> 'items' -> (x.v ->> 0)) ? 'sell' then 'gear:q' || coalesce(c -> 'items' -> (x.v ->> 0) ->> 'q', '0') || ':' || (x.v ->> 2)
                        else case when (x.v ->> 2)::integer > 0 then 'wheel_out:' else 'drop_out:' end || (x.v ->> 0) end || dim as kk, sum((x.v ->> 1)::numeric) as amt
            from jsonb_array_elements(r.loot) x(v) group by 1) z), '{}'::jsonb));
    if coalesce(p_gold, 0) > cap then perform public._flag(r.user_id, 'gold_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt));
    elsif cap > 0 and g >= cap * 0.6 then -- v1.18.5：貼著上限回報（正常場次最多 32%）只記錄，不裁、不處分
        perform public._flag(r.user_id, 'gold_hi', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt, 'el', round(el)));
    end if;
    -- v1.18.5 T-A26：精英判定數貼著上限（正常通關遠低於此：地獄最多 24／上限 33）只記錄，給 GM 查核
    declare ec numeric := public._elite_cap(case when r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg || (dg -> 'p2') else dg end, r.diff, el);
    begin
        if ec >= 10 and r.elites >= ec - 3 then
            perform public._flag(r.user_id, 'elite_hi', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'elites', r.elites, 'cap', ec, 'el', round(el), 'won', won));
        end if;
    end;
    if mobs > least(public._at(c -> 'job' -> 'cap', r.diff), floor(tt * public._at(c -> 'job' -> 'mps', r.diff))) then
        perform public._flag(r.user_id, 'kills_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'kills', mobs, 't', tt));
    end if;
    if coalesce(p_gold, 0) > cap or exists (select 1 from jsonb_array_elements(r.loot) x(v) where coalesce((c -> 'items' -> (x.v ->> 0) ->> 'q')::integer, 0) >= 4) then
        insert into public.audit_log (actor, action, target, detail) values (r.user_id, 'run_settle', r.user_id,
            jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 't', tt, 'el', round(el), 'gold', p_gold, 'cap', cap, 'won', won, 'loot', r.loot));
    end if;
    return jsonb_build_object('d', d, 'sum', jsonb_build_object('gold', g, 'clear', clr, 'first', fst, 'stones', st, 'items', r.loot, 'boxed', boxed, 'sold', sold,
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'secs', round(tt), 'mobs', mobs, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc, 'sf', sfb,
        'mail', case when mres is null then null else mres || jsonb_build_object('items', mi) end));
end $$;
-- @runfin-end

-- 結算。p_rev 必須是用戶端目前的存檔版本（先把待上傳的進度送出再呼叫）。
-- 回傳 { ok: true, rev, data, sum } 或 { ok: false, reason: banned | stale | norun | done }
-- p_pots（選填）：這一場用掉的治癒藥水 { 藥水: 瓶數 }，由 _run_finish 從背包扣掉（舊版用戶端不帶這個參數）
-- p_pgot（選填）：這一場撿到的精英掉落藥水 { 藥水: 瓶數 }（見 _run_finish）
drop function if exists public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean);
drop function if exists public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb);
drop function if exists public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb); -- 2026-12-08：多了 p_end（舊版用戶端的呼叫照樣對應到新函式）
drop function if exists public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb, text); -- 2026-12-09（v1.11.0）：多了 p_sg（營運觀察摘要；舊版用戶端不帶）
create or replace function public.run_settle(p_run uuid, p_rev integer, p_t integer, p_gold integer, p_kills integer, p_won boolean, p_hp50 boolean, p_king boolean, p_first boolean, p_pots jsonb default null, p_pgot jsonb default null, p_end text default null, p_sg jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    d   jsonb;
    rv  integer;
    res jsonb;
    won boolean := coalesce(p_won, false);
    oc  text;
    emg timestamptz;
    g   integer := p_gold;
    kl  integer := p_kills;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('settle', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不結算（場次保留，恢復營運後照下面的規則結算）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.settled_at is not null then
        -- 資產監控（v1.0.5）：同一場重複要求結算（多半是網路重送；已擋下）。單一操作權（T-A33）：比目前操作權世代舊的場次＝換過裝置，
        -- 被取代的那一台之後回來補送中斷戰鬥的結算是正常的（新的裝置已經補領過）→ 不記異常
        if not (public._seat_on() and r.sg < public._seat_gen(uid)) then
            perform public._flag(uid, 'dup_settle', 1, public._today(), jsonb_build_object('run', p_run));
        end if;
        return jsonb_build_object('ok', false, 'reason', 'done');
    end if;
    if r.is_test then -- GM 的變身測試場次：直接結案，不發戰利品、金幣、經驗，不記遊玩摘要（見「變身・絕境覺醒」）
        update public.runs set settled_at = now(), outcome = 'void' where id = p_run;
        return jsonb_build_object('ok', false, 'reason', 'void');
    end if;
    oc := case when won then 'win' when p_end in ('dead', 'retreat', 'restart') then p_end else 'end' end; -- 結束方式（2026-12-08 起；舊版用戶端不帶 = end）
    -- 通關了但終局王的掉落沒送到伺服器（當下斷線）：時間夠就在這裡補擲，討伐寶箱不會因此消失
    -- 全服重啟後才送來的結算（還沒重新載入的分頁、斷線後補結算）：已記錄的戰利品、金幣與經驗照常發放；
    -- 終局王沒有在重啟前倒下（伺服器沒有紀錄）就不算通關——不補擲終局王掉落、不發通關獎勵
    if won and r.lords = 0 and public._rs_stale() then won := false; oc := 'restart'; end if;
    -- 全服緊急維護前就開始的場次（緊急維護期間沒有結算、恢復後才送來）：只承認伺服器已經記錄的戰利品與終局王，
    -- 用戶端回報的金幣與擊殺數不採用（時間跨過維護期間，無法驗證）、不補擲終局王掉落
    emg := public._ops_emg_at();
    if emg is not null and r.started_at < emg then g := 0; kl := 0; won := r.lords >= 1; oc := 'emg'; end if;
    if won and r.lords = 0 then perform public._run_drop(uid, p_run, 'lord'); end if;
    res := public._run_finish(p_run, d, g, p_t, won, p_first, kl, p_pots, p_pgot);
    update public.saves set data = res -> 'd', rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._play_note(uid, r, oc, coalesce((res -> 'sum' ->> 'secs')::integer, 0), res -> 'sum');
    perform public._run_obs(uid, p_run, p_sg, res -> 'sum'); -- v1.11.0 營運觀察：逐場摘要（寫入失敗不影響結算）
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
    ml  integer := 0; -- v1.4.6：放不下、寄到信箱的場次
    son boolean := false; -- 這一站開啟了單一操作權（T-A32）
    sgn bigint := 0;      -- 目前的操作權世代
    mtab text;            -- 這個分頁
    live integer := 0;    -- 別的分頁還在打、這次沒補領的場次
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不補領（場次保留）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    son := public._seat_on();
    if son then sgn := coalesce((select ps.gen from public.play_seats ps where ps.user_id = uid), 0); mtab := public._cctx() ->> 'tab'; end if;
    for r in select * from public.runs where user_id = uid and settled_at is null order by started_at loop
        -- T-A32（單一操作權開啟的站）：別的分頁開的、還沒被取代、15 分鐘內還有動靜、而且是在目前操作權底下開的場次 = 還在打，這次不補領。
        --   被另一台裝置登入取代（開場時的操作權世代比現在舊）、被新場次取代、同一個分頁留下的（重新整理、閃退）、或 15 分鐘沒有動靜的才補領。
        if son and r.sup is null and r.cx is not null and coalesce(r.cx ->> 'tab', '') <> coalesce(mtab, '') and r.sg >= sgn
           and coalesce(r.last_at, r.started_at) > now() - interval '15 minutes' then
            live := live + 1;
            continue;
        end if;
        if r.is_test or jsonb_array_length(r.loot) = 0 and r.stones = 0 and r.lords = 0 and r.elites = 0 and r.kings = 0 and r.pots is null and r.pgot is null then
            update public.runs set settled_at = now(), outcome = coalesce(outcome, 'void') where id = r.id; -- 沒有任何紀錄就結束的場次（開場就斷線）
        else
            res := case when son then public._run_finish(r.id, d, coalesce((r.prog ->> 'g')::integer, 0), coalesce((r.prog ->> 't')::integer, 0), r.lords >= 1, true, coalesce((r.prog ->> 'k')::integer, 0), null, null) -- 途中回報過的進度（run_drop 的 p_pr），一樣受經過時間的上限
                else public._run_finish(r.id, d, 0, 0, r.lords >= 1, true, 0, null, null) end;
            perform public._play_note(uid, r, 'claim', 0, res -> 'sum'); -- 補領：一般怪的擊殺數不明，只算精英／王／終局王與通關；途中回報過的藥水消耗（runs.pots）與撿到的藥水（runs.pgot）照算
            perform public._run_obs(uid, r.id, null, res -> 'sum');
            d := res -> 'd'; n := n + 1;
            if jsonb_typeof(res -> 'sum' -> 'mail') = 'object' then ml := ml + 1; end if;
        end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', true, 'n', 0, 'live', live); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d, 'mailed', ml, 'live', live);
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
    if public._ops_gate('play', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    -- 營運管理中心（2026-12-08）：測試補給只在 Beta 站發放、每個帳號 20 小時一次。正式站一律拒絕（開發測試資源不進入正式營運）。
    -- 注意：Beta 與正式站共用存檔，測試帳號與 GM 的資產本身是共用的；防止測試資源流入玩家經濟靠的是「正式市集不開放給測試帳號與 GM 交易」（_stall_staff）。
    if (public._client() ->> 'ch') <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'tester_supply' and a.at > now() - interval '20 hours') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('test', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
--   3. 初心者禮包（gift.novice）：第一次領的那次存檔，另外允許多 pot.gift 的治癒藥水（數字＝紅水瓶數；物件＝{ 藥水: 瓶數 }）；
--      領過之後這個標記不能被用戶端清掉（清掉再領就能重複拿）。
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
    nov0   boolean := coalesce(p_old -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null'); -- 雲端：已經領過初心者禮包
    nov1   boolean;
begin
    if c is null or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    its := c -> 'items'; val := c -> 'val';
    if nov0 and coalesce(d -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null') then -- 領過的標記不能清掉
        d := d || jsonb_build_object('gift', case when jsonb_typeof(d -> 'gift') = 'object' then d -> 'gift' else '{}'::jsonb end || jsonb_build_object('novice', p_old -> 'gift' -> 'novice'));
        fixed := true;
    end if;
    nov1 := not nov0 and coalesce(d -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null'); -- 這次存檔才領
    for v in select t.x from public._inv(p_old) t(x) loop
        k := v ->> 'k';
        rem := rem || jsonb_build_object(k, coalesce((rem ->> k)::integer, 0) + greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1));
    end loop;
    if nov1 and jsonb_typeof(c -> 'pot' -> 'gift') = 'number' then -- 初心者禮包的紅水（舊格式：數字＝紅水瓶數）
        rem := rem || jsonb_build_object('pot_r', coalesce((rem ->> 'pot_r')::integer, 0) + least(greatest((c -> 'pot' ->> 'gift')::integer, 0), 99999));
    elsif nov1 and jsonb_typeof(c -> 'pot' -> 'gift') = 'object' then -- v1.18.1：{ 藥水: 瓶數 }，只認設定裡的治癒藥水
        for key in select x from jsonb_array_elements_text(coalesce(c -> 'pot' -> 'list', '[]'::jsonb)) t(x) loop
            continue when jsonb_typeof(c -> 'pot' -> 'gift' -> key) <> 'number';
            rem := rem || jsonb_build_object(key, coalesce((rem ->> key)::integer, 0) + least(greatest((c -> 'pot' -> 'gift' ->> key)::integer, 0), 99999));
        end loop;
    end if;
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
    -- T-I09：舊補給停發後（設定沒有 pot.gift），舊版用戶端自己放進來的補給箱拿掉：不放行它的 ◉200，也不會因為多出的價值讓整份存檔被拒收
    if nov1 and not (c -> 'pot') ? 'gift' then
        have := (select count(*)::integer from public._inv(p_old) t(x) where t.x ->> 'k' = 'nb_box');
        if jsonb_typeof(d -> 'bag') = 'array' then
            for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
                continue when (d -> 'bag' -> i ->> 'k') is distinct from 'nb_box';
                if have > 0 then have := have - 1; else d := jsonb_set(d, array['bag', i::text], 'null'::jsonb); fixed := true; end if;
            end loop;
        end if;
        if jsonb_typeof(d -> 'box') = 'array' then
            box := '[]'::jsonb;
            for v in select t.x from jsonb_array_elements(d -> 'box') with ordinality t(x, o) order by t.o loop
                if (v ->> 'k') is not distinct from 'nb_box' then
                    if have > 0 then have := have - 1; else fixed := true; continue; end if;
                end if;
                box := box || jsonb_build_array(v);
            end loop;
            d := jsonb_set(d, '{box}', box);
        end if;
    end if;
    -- 總值
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_old from public._inv(p_old) t(x);
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_new from public._inv(d) t(x);
    v_old := v_old + case when jsonb_typeof(p_old -> 'gold') = 'number' then (p_old ->> 'gold')::numeric else 0 end;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    v_new := v_new + gold;
    if nov1 and (c -> 'pot') ? 'gift' then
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
revoke execute on function public._cfg(), public._at(jsonb, integer), public._loot_pick(jsonb, integer, jsonb, jsonb), public._gear_pick(jsonb, jsonb, jsonb, jsonb, text), public._wear_ok(text, text, jsonb), public._keep_new(jsonb, jsonb), public._eq_fix(jsonb, jsonb), public._board_make(jsonb, integer, text, jsonb), public._bag_add(jsonb, text, integer, jsonb), public._bag_take(jsonb, text, integer), public._pots_max(jsonb, jsonb, jsonb),
    public._run_drop(uuid, uuid, text), public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer, jsonb, jsonb), public._save_guard(jsonb, jsonb), public._inv(jsonb), public._inv_all(jsonb), public._meta_refund(jsonb),
    public.run_start(text, integer, text), public.run_drop(uuid, text, jsonb, jsonb, jsonb), public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb, text, jsonb),
    public.run_claim(integer), public.run_respin(uuid, integer, text), public.tester_supply(integer) from public, anon, authenticated;
grant execute on function public.run_start(text, integer, text), public.run_drop(uuid, text, jsonb, jsonb, jsonb), public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb, text, jsonb),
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
    select ((round(((p_curve ->> 0)::numeric + (p_curve ->> 1)::numeric * (p_lv - 1) + (p_curve ->> 2)::numeric * (p_lv - 1)::numeric ^ 2) / 10) * 10)
        * coalesce((p_curve ->> 3)::numeric, 1))::integer -- 第 4 個數字（沒有 = 1）：整條曲線的倍率（二轉職業，見 _job_j）
$$;
-- ── 二轉（進階職業，v1.15.0）：設定在 job.adv = { 進階職業: { base 一轉職業, max 等級上限, mul 升級需求倍率 } }，
--    只存在「開放二轉的那份設定」裡（測試期間只有 loot_beta：一般玩家的設定沒有 adv，伺服器就不承認任何二轉職業的經驗、技能點與出征）。
--    job.base = { 進階職業: 一轉職業 } 兩份設定都有：只用來判斷裝備穿戴（二轉沿用一轉職業的裝備），不代表開放。
--    進階職業有自己的 save.job[職業] 紀錄（等級、經驗、技能樹、攜帶技能），一轉的紀錄完全不動；資格 = 一轉職業達到 job.max。
-- 這個職業實際使用的 JOB 設定（等級上限與升級曲線換成該職業的）
create or replace function public._job_j(p_j jsonb, p_cls text) returns jsonb
language sql immutable set search_path = '' as $$
    select case when p_j -> 'adv' -> p_cls is null then p_j else p_j || jsonb_build_object(
        'max', coalesce((p_j -> 'adv' -> p_cls ->> 'max')::integer, (p_j ->> 'max')::integer, 50),
        'curve', jsonb_build_array(p_j -> 'curve' -> 0, p_j -> 'curve' -> 1, p_j -> 'curve' -> 2, coalesce((p_j -> 'adv' -> p_cls ->> 'mul')::numeric, 1))) end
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

-- 存檔 p_d 可以使用職業 p_cls 嗎：一轉職業一律可以；進階職業要這份設定有開放（job.adv），而且它的一轉職業已達等級上限
create or replace function public._job_can(p_d jsonb, p_cls text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select case
        when p_cfg -> 'job' -> 'adv' -> p_cls is not null then
            (public._job_lvxp(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' -> (p_cfg -> 'job' -> 'adv' -> p_cls ->> 'base') end, p_cfg -> 'job') ->> 'lv')::integer
                >= coalesce((p_cfg -> 'job' ->> 'max')::integer, 50)
        when p_cfg -> 'job' -> 'base' -> p_cls is not null then false
        else true end
$$;

-- 內部：替存檔 p_d 的職業 p_cls 加 p_xp 經驗（會升級）。回傳 { d, lv0, lv1, xp }
--   v1.13.1：經驗真的增加時記下 at = 伺服器時間（毫秒）＝「達到目前等級與經驗的時間」，勇者榜同分時先達到的在前。
--   at 只由伺服器寫入（_job_guard 擋下用戶端的改動）；已滿級、沒加到經驗時不變。
create or replace function public._job_add(p_d jsonb, p_cls text, p_xp integer, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    j   jsonb := public._job_j(p_cfg -> 'job', p_cls);
    mx  integer := coalesce((j ->> 'max')::integer, 50);
    r   jsonb;
    s   jsonb;
    lv  integer;
    lv0 integer;
    xp  numeric;
    jb  jsonb;
begin
    if j is null or p_cls is null or not coalesce(j -> 'nodes' ? p_cls, false) or coalesce(p_xp, 0) <= 0 or not public._job_can(p_d, p_cls, p_cfg) then
        return jsonb_build_object('d', p_d, 'lv0', null, 'lv1', null, 'xp', 0); -- 進階職業沒有資格（或這份設定沒開放）：不給經驗
    end if;
    jb := case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end;
    r := case when jsonb_typeof(jb -> p_cls) = 'object' then jb -> p_cls else '{}'::jsonb end;
    s := public._job_lvxp(r, j);
    lv := (s ->> 'lv')::integer; lv0 := lv; xp := (s ->> 'xp')::numeric;
    if lv < mx then
        xp := xp + p_xp;
        while lv < mx and xp >= public._job_need(j -> 'curve', lv) loop xp := xp - public._job_need(j -> 'curve', lv); lv := lv + 1; end loop;
        if lv >= mx then xp := 0; end if;
        r := r || jsonb_build_object('at', floor(extract(epoch from now()) * 1000)::bigint);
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

-- 內部（save_put 用）：用戶端送來的 JOB 資料只能改技能樹配點與攜帶技能；等級、經驗以雲端為準。回傳 { d, fixed }
-- 二轉技能樹的結構檢查（v1.15.0 深化）：節點規則帶有 8 個欄位時
--   [最高等級, 每級點數, 需要 JOB 等級, 互斥節點或 '', 前置 [[節點, 等級]], 擇一前置 [[節點, 等級]], 需要先投入的被動點數, 是不是被動 0/1]
--   （來源 src/jobadv.js 的 rules()，和用戶端的 jobWhy 同一份資料）逐一檢查已學的節點；只有兩個欄位的節點（一轉）不檢查。
create or replace function public._job_nl(p_n jsonb, p_nd jsonb, p_id text) returns numeric
language sql immutable set search_path = '' as $$
    select case when p_nd ? p_id and jsonb_typeof(p_n -> p_id) = 'number'
        then least(greatest(floor((p_n ->> p_id)::numeric), 0), (p_nd -> p_id ->> 0)::numeric) else 0 end
$$;
create or replace function public._job_tree_ok(p_nd jsonb, p_n jsonb, p_lv integer) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
    id  text;
    d   jsonb;
    q   jsonb;
    lv  numeric;
    pas numeric := 0;
begin
    if p_nd is null or jsonb_typeof(p_n) <> 'object' then return true; end if;
    for id in select t.k from jsonb_object_keys(p_n) t(k) loop
        d := p_nd -> id;
        if d is not null and jsonb_array_length(d) >= 8 and (d ->> 7)::integer = 1 then pas := pas + public._job_nl(p_n, p_nd, id) * (d ->> 1)::numeric; end if;
    end loop;
    for id in select t.k from jsonb_object_keys(p_n) t(k) loop
        d := p_nd -> id;
        continue when d is null or jsonb_array_length(d) < 8;
        lv := public._job_nl(p_n, p_nd, id);
        continue when lv < 1;
        if p_lv < (d ->> 2)::integer then return false; end if;                                              -- JOB 等級不足
        if (d ->> 3) <> '' and public._job_nl(p_n, p_nd, d ->> 3) >= 1 then return false; end if;             -- 互斥的分歧兩邊都學了
        for q in select t.x from jsonb_array_elements(d -> 4) t(x) loop
            if public._job_nl(p_n, p_nd, q ->> 0) < (q ->> 1)::numeric then return false; end if;             -- 前置節點
        end loop;
        if jsonb_array_length(d -> 5) > 0 and not exists (select 1 from jsonb_array_elements(d -> 5) t(x)
            where public._job_nl(p_n, p_nd, t.x ->> 0) >= (t.x ->> 1)::numeric) then return false; end if;      -- 擇一前置
        if (d ->> 6)::numeric > 0 and pas - lv * (d ->> 1)::numeric < (d ->> 6)::numeric then return false; end if; -- 被動投入點數（不含這個節點自己）
    end loop;
    return true;
end $$;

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
        s := public._job_lvxp(o, public._job_j(j, cls)); -- 雲端的等級與經驗（沒有紀錄 = Lv 1、0 經驗）；進階職業用自己的上限與曲線
        if (r -> 'lv') is distinct from (s -> 'lv') or (r -> 'xp') is distinct from (s -> 'xp') or (r -> 'xv') is distinct from (s -> 'xv') then
            -- 數字寫法不同（1 和 1.0）不算改動
            if not (jsonb_typeof(r -> 'lv') = 'number' and jsonb_typeof(r -> 'xp') = 'number' and jsonb_typeof(r -> 'xv') = 'number'
                    and (r ->> 'lv')::numeric = (s ->> 'lv')::numeric and (r ->> 'xp')::numeric = (s ->> 'xp')::numeric and (r ->> 'xv')::numeric = (s ->> 'xv')::numeric) then
                fixed := true;
            end if;
            r := r || s;
        end if;
        -- v1.13.1：達到目前等級與經驗的時間（at，勇者榜同分排序用）只由伺服器寫入
        if (r -> 'at') is distinct from (o -> 'at') then
            r := case when o -> 'at' is not null then r || jsonb_build_object('at', o -> 'at') else r - 'at' end; fixed := true;
        end if;
        -- 洗點次數只能增加（洗點的收費看次數）
        if jsonb_typeof(o -> 'rs') = 'number' and coalesce(case when jsonb_typeof(r -> 'rs') = 'number' then (r ->> 'rs')::numeric end, -1) < (o ->> 'rs')::numeric then
            r := r || jsonb_build_object('rs', o -> 'rs'); fixed := true;
        end if;
        -- 技能點：花掉的點數（節點等級 × 每級點數，超過最高等級的部分照最高等級算）不能超過等級可得的點數
        nd := j -> 'nodes' -> cls; spent := 0;
        if nd is not null and jsonb_typeof(r -> 'n') = 'object' then
            for id, v in select t.k, t.x from jsonb_each(r -> 'n') t(k, x) loop
                continue when not (nd ? id) or jsonb_typeof(v) <> 'number';
                spent := spent + least(greatest(floor((v #>> '{}')::numeric), 0), (nd -> id ->> 0)::numeric) * (nd -> id ->> 1)::numeric;
            end loop;
            if spent > public._job_sp((s ->> 'lv')::integer) then
                r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
            elsif not public._job_tree_ok(nd, r -> 'n', (s ->> 'lv')::integer) then -- 二轉：等級門檻、前置、互斥分歧（配點退回，等級與經驗不變）
                r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
            end if;
        end if;
        -- 進階職業：沒有資格（一轉未滿級，或這份設定沒開放）時不能配點（資格看雲端的一轉等級，用戶端改不了）
        if spent > 0 and (j -> 'adv' -> cls is not null or j -> 'base' -> cls is not null) and not public._job_can(p_old, cls, p_cfg) then
            r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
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
    if public._ops_gate('job', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    if not public._job_can(d, p_cls, c) then return jsonb_build_object('ok', false, 'reason', 'cls'); end if; -- 進階職業：要有資格
    if (public._job_lvxp(d -> 'job' -> p_cls, public._job_j(j, p_cls)) ->> 'lv')::integer >= coalesce((public._job_j(j, p_cls) ->> 'max')::integer, 50) then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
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

revoke execute on function public._job_j(jsonb, text), public._cls_base(text, jsonb), public._job_can(jsonb, text, jsonb) from public, anon, authenticated;
revoke execute on function public._job_need(jsonb, integer), public._job_sp(integer), public._job_lvxp(jsonb, jsonb), public._job_add(jsonb, text, integer, jsonb),
    public._job_run(public.runs, integer, numeric, boolean, jsonb), public._job_guard(jsonb, jsonb, jsonb), public._job_nl(jsonb, jsonb, text), public._job_tree_ok(jsonb, jsonb, integer), public._fresh_save(jsonb), public.use_jobbook(text, integer) from public, anon, authenticated;
grant execute on function public.use_jobbook(text, integer) to authenticated;

-- ───────────────────────── 回溯沙漏：全職業 JOB 重置（v1.4.0） ─────────────────────────
-- 道具 jobreset（回溯沙漏）：把帳號裡「所有職業」的 JOB 養成重置回 Lv 1，累積的 JOB 經驗換成勇者手記（每本 = job.book 經驗，四捨五入一次）。
--   * 累積經驗 = 每個職業「升到目前等級用掉的經驗（照目前的升級曲線）＋目前這一級的經驗」，四個職業先加總，再 round(總和 ÷ book) 一次。
--   * 重置：每個職業的 lv 1、xp 0、技能樹 n 清空、攜帶 load 清空（用戶端 jobRec 會補回 Lv 1 的三招基礎技能）；洗點次數 rs 保留。
--     職業精通、二轉資格等「依 JOB 等級」的能力都由 lv 即時算出，所以跟著回到 Lv 1，不必另外處理。
--   * 其他資產（裝備、金幣、鑽石、藥水、強化石、背包／倉庫／暫存箱、既有的手記、信件、通關與首通紀錄、名稱、目前職業）一律不動。
--   * 存檔鎖住後在同一個交易裡完成：驗證 → 扣 1 個沙漏 → 放手記（背包放不下的進暫存箱；還放不下就整筆拒絕、不扣沙漏）→ 重置 JOB → rev + 1 → 稽核紀錄。
--     p_rev 必須是目前的存檔版本、p_books 必須和伺服器算出來的返還數量相同（確認視窗顯示的數字），否則不執行，回傳最新的預覽讓玩家重新確認。
--     重送同一個請求、兩個視窗同時按、舊分頁的存檔都會因為 rev 不符而被擋下；舊版用戶端在全服重啟後一律被 _rs_stale 擋下。
--   * 只在城鎮使用：用戶端只在城鎮開放；伺服器另外拒絕「20 分鐘內開始、還沒結算」的副本場次（戰鬥中或結算中）。

-- 內部：帳號裡每個職業的 JOB 等級與累積經驗。回傳 { cls: { 職業: { lv, xp, cum } }, total, books, book }
create or replace function public._job_sum(p_d jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    j    jsonb := p_cfg -> 'job';
    bk   integer := greatest(coalesce((p_cfg -> 'job' ->> 'book')::integer, 300), 1);
    cls  text;
    s    jsonb;
    lv   integer;
    cum  bigint;
    l    integer;
    tot  bigint := 0;
    o    jsonb := '{}'::jsonb;
begin
    if j is null then return jsonb_build_object('cls', o, 'total', 0, 'books', 0, 'book', bk); end if;
    for cls in select t.k from jsonb_object_keys(coalesce(j -> 'nodes', '{}'::jsonb)) t(k) order by array_position(array['knight', 'mage', 'archer', 'swordsman'], t.k), t.k loop
        s := public._job_lvxp(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' -> cls end, public._job_j(j, cls));
        lv := (s ->> 'lv')::integer; cum := (s ->> 'xp')::bigint;
        for l in 1 .. lv - 1 loop cum := cum + public._job_need(public._job_j(j, cls) -> 'curve', l); end loop; -- 進階職業照自己的曲線算（回溯沙漏返還的手記也照實際累積的經驗）
        tot := tot + cum;
        o := o || jsonb_build_object(cls, jsonb_build_object('lv', lv, 'xp', (s ->> 'xp')::bigint, 'cum', cum));
    end loop;
    return jsonb_build_object('cls', o, 'total', tot, 'books', round(tot::numeric / bk)::bigint, 'book', bk);
end $$;

-- 內部：存檔的背包＋暫存箱裡有幾個 p_k
create or replace function public._bag_cnt(p_d jsonb, p_k text) returns bigint
language sql immutable set search_path = '' as $$
    select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0)::bigint from (
        select a.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) a(x)
        union all
        select b.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'box') = 'array' then p_d -> 'box' else '[]'::jsonb end) b(x)
    ) t(x) where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k
$$;

-- 內部：試算「拿掉 1 個沙漏、放進 n 本手記」：回傳 { d, ok, boxed }（ok = 全部放得下）
create or replace function public._jobreset_put(p_d jsonb, p_n bigint, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    d   jsonb := public._bag_take(p_d, 'jobreset', 1) -> 'd';
    b0  bigint;
    box integer := case when jsonb_typeof(p_d -> 'box') = 'array' then jsonb_array_length(p_d -> 'box') else 0 end;
    res jsonb;
begin
    if p_n <= 0 then return jsonb_build_object('d', d, 'ok', true, 'boxed', 0); end if;
    if p_n > 100000 then return jsonb_build_object('d', p_d, 'ok', false, 'boxed', 0); end if;
    b0 := public._bag_cnt(d, 'jobbook');
    res := public._bag_add(d, 'jobbook', p_n::integer, p_cfg);
    if public._bag_cnt(res -> 'd', 'jobbook') - b0 <> p_n then return jsonb_build_object('d', p_d, 'ok', false, 'boxed', 0); end if;
    return jsonb_build_object('d', (res -> 'd') || jsonb_build_object('bagNew', true), 'ok', true,
        'boxed', (case when jsonb_typeof(res -> 'd' -> 'box') = 'array' then jsonb_array_length(res -> 'd' -> 'box') else 0 end) - box);
end $$;

-- 確認視窗用的預覽（唯讀，伺服器資料）。回傳 { ok: true, rev, have, cls, total, books, book, room, busy } 或 { ok: false, reason }
--   have = 背包裡的沙漏數　room = 手記放得下（背包＋暫存箱）　busy = 有戰鬥進行中或結算中
create or replace function public.jobreset_preview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := public._cfg();
    d   jsonb;
    rv  integer;
    sm  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if c -> 'job' is null then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    sm := public._job_sum(d, c);
    return sm || jsonb_build_object('ok', true, 'rev', rv,
        'have', (select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0)
                 from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = 'jobreset'),
        'room', (public._jobreset_put(d, (sm ->> 'books')::bigint, c) ->> 'ok')::boolean,
        'busy', exists (select 1 from public.runs r where r.user_id = uid and r.settled_at is null and r.started_at > now() - interval '20 minutes'));
end $$;

-- 使用回溯沙漏。p_rev = 用戶端目前的存檔版本，p_books = 確認視窗上顯示的返還數量。
-- 回傳 { ok: true, rev, data, tx, total, books, boxed, before } 或 { ok: false, reason, …最新預覽 }
--   reason：banned | restart | off | nosave | stale（版本不符）| noitem | nojob（沒有任何 JOB 經驗）| changed（返還數量變了）| room（放不下）| busy（戰鬥中／結算中）
create or replace function public.use_jobreset(p_rev integer, p_books bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    j    jsonb := c -> 'job';
    d    jsonb;
    rv   integer;
    sm   jsonb;
    put  jsonb;
    nj   jsonb := '{}'::jsonb;
    oj   jsonb;
    cls  text;
    tx   uuid := gen_random_uuid();
    bks  bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端
    if public._ops_gate('job', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if j is null then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if exists (select 1 from public.runs r where r.user_id = uid and r.settled_at is null and r.started_at > now() - interval '20 minutes') then
        return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
    if not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x)
                   where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = 'jobreset') then
        return jsonb_build_object('ok', false, 'reason', 'noitem');
    end if;
    sm := public._job_sum(d, c); bks := (sm ->> 'books')::bigint;
    if (sm ->> 'total')::bigint <= 0 then return jsonb_build_object('ok', false, 'reason', 'nojob'); end if;
    if p_books is distinct from bks then return sm || jsonb_build_object('ok', false, 'reason', 'changed', 'rev', rv); end if;
    put := public._jobreset_put(d, bks, c);
    if not (put ->> 'ok')::boolean then return sm || jsonb_build_object('ok', false, 'reason', 'room', 'rev', rv); end if;
    d := put -> 'd';
    oj := case when jsonb_typeof(d -> 'job') = 'object' then d -> 'job' else '{}'::jsonb end;
    for cls in select t.k from jsonb_object_keys(sm -> 'cls') t(k) loop
        nj := nj || jsonb_build_object(cls, (case when jsonb_typeof(oj -> cls) = 'object' then oj -> cls else '{}'::jsonb end)
            || jsonb_build_object('lv', 1, 'xp', 0, 'xv', coalesce((j ->> 'xv')::integer, 2), 'n', '{}'::jsonb, 'load', 'null'::jsonb));
    end loop;
    d := d || jsonb_build_object('job', oj || nj);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'job_reset', uid, jsonb_build_object(
        'tx', tx, 'rev', rv + 1, 'env', public._client() ->> 'ch', 'before', sm -> 'cls', 'total', sm -> 'total', 'books', bks, 'book', sm -> 'book',
        'boxed', put -> 'boxed', 'after', (select jsonb_object_agg(t.k, 1) from jsonb_object_keys(nj) t(k))));
    perform public._econ(uid, jsonb_build_object('job_reset', 1, 'jobbook_in:reset', bks));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'tx', tx, 'total', sm -> 'total', 'books', bks, 'boxed', put -> 'boxed', 'before', sm -> 'cls');
end $$;

revoke execute on function public._job_sum(jsonb, jsonb), public._bag_cnt(jsonb, text), public._jobreset_put(jsonb, bigint, jsonb),
    public.jobreset_preview(), public.use_jobreset(integer, bigint) from public, anon, authenticated;
grant execute on function public.jobreset_preview(), public.use_jobreset(integer, bigint) to authenticated;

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
    delete from public.stall_sales where true;
    delete from public.stall_items where true; -- 擺攤：保管中的商品與攤位也屬於舊世代
    delete from public.stalls where true;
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
-- v1.4.6 戰利品寄存信：結算時背包放不下的戰利品寄到信箱（kind = 'loot'），寄出後 48 小時內領取（expires_at）。
--   逾期的附件由 _mail_expire 清除：items 清空、原本的附件搬到 lost、記下 expired_at。其他信件 kind／expires_at 都是 null，規則不變。
alter table public.mails add column if not exists kind text;
alter table public.mails add column if not exists expires_at timestamptz;
alter table public.mails add column if not exists expired_at timestamptz;
alter table public.mails add column if not exists lost jsonb;
create index if not exists mails_exp on public.mails (expires_at) where expires_at is not null and claimed_at is null and expired_at is null;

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
            if (p_cfg -> 'items' -> k) ? 'tc' then raise exception 'souls cannot be mailed: %', k using errcode = '22023'; end if; -- 魂魄不是道具（見「招魂・魂魄・融合・收藏」）：不能當信件附件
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
        || case when m.kind is null and m.expires_at is null then '{}'::jsonb -- v1.4.6：戰利品寄存信的種類、領取期限、逾期清除的附件
           else jsonb_build_object('kind', m.kind, 'exp', m.expires_at, 'expired_at', m.expired_at, 'lost', coalesce(m.lost, '[]'::jsonb)) end
$$;

-- v1.4.6：清除逾期的寄存信附件（p_uid = null：所有玩家）。不為每封信設計時器：在玩家開信箱、領取，以及 GM 掃描時順便處理；
--   還沒清除的逾期附件也一律不能領（mail_claim 先呼叫這裡，再檢查 expires_at）。
--   附件搬到 lost、items 清空、記下 expired_at；裝備寫履歷 expire，整封寫 audit_log mail_expire。回傳清了幾封。
create or replace function public._mail_expire(p_uid uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
    m public.mails;
    n integer := 0;
    c jsonb;
    h timestamptz := public._ops_hold('mail', 'prod'); -- v1.18.2：信件領取被擋住（緊急維護、停機維護、暫停領信）的期間，之後才到期的先不清（恢復時補回時間）
begin
    for m in select * from public.mails where (p_uid is null or user_id = p_uid) and expires_at is not null and expires_at <= now() and (h is null or expires_at <= h)
             and claimed_at is null and expired_at is null and deleted_at is null order by id for update skip locked loop
        if c is null then c := public._cfg(); end if;
        update public.mails set lost = items, items = '[]'::jsonb, expired_at = now() where id = m.id;
        perform public._alog(m.user_id, coalesce((select jsonb_agg(jsonb_build_object('ev', 'expire', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'ref', jsonb_build_object('mail', m.id))) from jsonb_array_elements(m.items) t(x)
            where (c -> 'items' -> (t.x ->> 'k')) ? 'sell'), '[]'::jsonb));
        insert into public.audit_log (actor, action, target, detail) values (m.user_id, 'mail_expire', m.user_id, jsonb_build_object('mail', m.id, 'items', m.items, 'exp', m.expires_at));
        perform public._econ(m.user_id, jsonb_build_object('mail_expire', 1));
        n := n + 1;
    end loop;
    return n;
end $$;

-- v1.4.6：寄存信的附件一件一件放進背包（裝備帶著原本的實體編號 u）。放不下的留在信裡，不會消耗或遺失。
--   回傳 { d, got: 放進去的 [{ k, n, u? }], left: 留在信裡的, need: 還差幾格 }
create or replace function public._mail_give_loot(p_d jsonb, p_items jsonb, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    d     jsonb := p_d;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    bag   jsonb;
    e     jsonb;
    res   jsonb;
    i     integer;
    n     integer;
    lft   integer;
    stk   integer;
    got   jsonb := '[]'::jsonb;
    left_ jsonb := '[]'::jsonb;
    need  integer := 0;
begin
    for e in select t.x from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality t(x, i) order by t.i loop
        n := greatest(coalesce(floor((e ->> 'n')::numeric)::integer, 1), 1);
        if e ->> 'k' in ('gold', 'dia') then
            d := jsonb_set(d, array[e ->> 'k'], to_jsonb(coalesce(case when jsonb_typeof(d -> (e ->> 'k')) = 'number' then (d ->> (e ->> 'k'))::numeric end, 0) + n));
            got := got || jsonb_build_array(e);
        elsif jsonb_typeof(e -> 'u') = 'number' then -- 裝備：原樣放回一個空格
            bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
            while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
            select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            if i is null then left_ := left_ || jsonb_build_array(e); need := need + 1; continue; end if;
            d := d || jsonb_build_object('bag', jsonb_set(bag, array[i::text], jsonb_build_object('u', (e ->> 'u')::integer, 'k', e ->> 'k')
                || case when jsonb_typeof(e -> 'e') = 'number' and (e ->> 'e')::numeric > 0 then jsonb_build_object('e', least(15, floor((e ->> 'e')::numeric)::integer)) else '{}'::jsonb end), -- 擺攤返還：強化等級照舊
                'uid', greatest(coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer end, 0), (e ->> 'u')::integer));
            got := got || jsonb_build_array(e);
        else -- 可堆疊的：先補滿背包現有的堆疊再放空格，放不下的數量留在信裡
            res := public._bag_add(d, e ->> 'k', n, p_cfg || '{"box": 0}'::jsonb);
            d := res -> 'd'; lft := coalesce((res ->> 'left')::integer, 0);
            if lft < n then got := got || jsonb_build_array(jsonb_build_object('k', e ->> 'k', 'n', n - lft)); end if;
            if lft > 0 then
                left_ := left_ || jsonb_build_array(jsonb_build_object('k', e ->> 'k', 'n', lft));
                stk := greatest(coalesce((p_cfg -> 'stack' ->> (e ->> 'k'))::integer, 1), 1);
                need := need + ceil(lft::numeric / stk)::integer;
            end if;
        end if;
    end loop;
    if exists (select 1 from jsonb_array_elements(got) t(x) where t.x ->> 'k' not in ('gold', 'dia')) then d := d || jsonb_build_object('bagNew', true); end if;
    return jsonb_build_object('d', d, 'got', got, 'left', left_, 'need', need);
end $$;

-- 紅點用：未讀幾封、附件沒領的有幾封
create or replace function public.mail_count() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('unread', count(*) filter (where read_at is null), 'unclaimed', count(*) filter (where claimed_at is null and jsonb_array_length(items) > 0 and (expires_at is null or expires_at > now())))
    from public.mails where user_id = auth.uid() and deleted_at is null
$$;

-- 信箱：最新的 100 封（沒刪除的）。v1.4.6：先清除這位玩家逾期的寄存信附件
create or replace function public.mail_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if auth.uid() is not null then perform public._mail_expire(auth.uid()); end if;
    return (select coalesce(jsonb_agg(public._mail_row(m) order by m.created_at desc, m.id desc), '[]'::jsonb) from (
        select * from public.mails where user_id = auth.uid() and deleted_at is null order by created_at desc, id desc limit 100) m);
end $$;

create or replace function public.mail_read(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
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
    nloot integer := 0;
    sgold numeric := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('mail', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 先鎖存檔、再鎖信（順序固定，不會互卡）
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    perform public._mail_expire(uid); -- v1.4.6：逾期的寄存信附件先清除，不能領
    for m in select * from public.mails where user_id = uid and id = any(coalesce(p_ids, '{}')) and deleted_at is null and claimed_at is null
             and jsonb_array_length(items) > 0 and expired_at is null and (expires_at is null or expires_at > now()) order by created_at, id for update loop
        tried := tried + 1;
        if m.kind in ('loot', 'stall') then
            -- v1.4.6 寄存信：放得下的先領，放不下的留在信裡（期限不變）；全部領完才算已領取
            res := public._mail_give_loot(d, m.items, c);
            need := greatest(need, (res ->> 'need')::integer);
            continue when jsonb_array_length(res -> 'got') = 0;
            if m.kind = 'stall' then sgold := sgold + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(res -> 'got') t(x) where t.x ->> 'k' = 'gold'), 0); end if; -- 擺攤成交所得
            alog := alog || coalesce((select jsonb_agg(jsonb_build_object('ev', 'mail', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', coalesce(t.x -> 'e', '0'::jsonb), 'ref', jsonb_build_object('mail', m.id, m.kind, true)))
                from jsonb_array_elements(res -> 'got') t(x) where (c -> 'items' -> (t.x ->> 'k')) ? 'sell'), '[]'::jsonb);
            d := res -> 'd'; nloot := nloot + 1;
            update public.mails set items = res -> 'left', read_at = coalesce(read_at, now()),
                claimed_at = case when jsonb_array_length(res -> 'left') = 0 then now() end where id = m.id;
            got := got || jsonb_build_array(jsonb_build_object('id', m.id, 'items', res -> 'got', 'left', res -> 'left'));
            continue;
        end if;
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
    perform public._econ(uid, jsonb_build_object('gold_in:mail', mgold, 'gold_in:stall', sgold, 'dia_in:mail', mdia, 'mail_claims', jsonb_array_length(got) - nloot, 'loot_mail_claims', nloot));
    return jsonb_build_object('ok', true, 'got', got, 'need', need, 'rev', rv + 1, 'data', d);
end $$;

-- 刪除（隱藏）信件。附件還沒領的不會被刪。回傳 { ok, n: 刪了幾封, kept: 因為附件沒領而保留的封數 }
create or replace function public.mail_delete(p_ids bigint[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n integer; k integer;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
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
    -- v1.13.0：只存在測試設定（loot_beta）、正式設定還沒有的裝備＝Beta 測試資產，只能寄給單一測試帳號或 GM（不會流到一般玩家）
    if exists (select 1 from jsonb_array_elements(its) t(x) where (public._cfg() -> 'items') ? (t.x ->> 'k') and not coalesce((select g.v -> 'items' from public.game_config g where g.k = 'loot'), '{}'::jsonb) ? (t.x ->> 'k'))
       and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'beta items locked' using errcode = '22023';
    end if;
    -- v1.9.0：破碎精華、祝福強化石只有在玩家資產開放（bless.on.prod）時才能寄；只開放測試帳號（tester）時只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('shard', 'bstone')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'off'
           or (coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'tester'
               and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm')))) then
            raise exception 'bless items locked' using errcode = '22023';
        end if;
    end if;
    -- 冒險者月卡（自動狩獵）：兩站都沒開放時不能寄；還沒對正式站所有玩家開放（hunt.on.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('mcard', 'mcard7')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'hunt'), 'off') <> 'all'
           and ((coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'hunt'), 'off') = 'off' and coalesce((select g.v -> 'on' ->> 'beta' from public.game_config g where g.k = 'hunt'), 'off') = 'off')
               or p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
            raise exception 'mcard locked' using errcode = '22023';
        end if;
    end if;
    -- 血月古龍狩獵寶箱（2026-12-21）：正式站還沒對所有玩家開放開箱（wb.chest.on.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' = 'wbchest')
       and public._wb_chest_mode('prod') <> 'all' and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'wbchest locked' using errcode = '22023';
    end if;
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
revoke execute on function public._loot_put(jsonb, text, integer, jsonb, jsonb), public._loot_mail(uuid, uuid, text, integer, jsonb), public._mail_expire(uuid), public._mail_give_loot(jsonb, jsonb, jsonb) from public, anon, authenticated; -- v1.4.6 戰利品寄存信（內部）
grant execute on function public.mail_count(), public.mail_list(), public.mail_read(bigint), public.mail_claim(bigint[], integer), public.mail_delete(bigint[]),
    public.gm_mail_scope(text, uuid), public.gm_mail_send(text, uuid, text, text, text, jsonb), public.gm_mail_log(integer, integer) to authenticated;

-- ───────────────────────── 倉庫・裝備商店（v1.0.3） ─────────────────────────
-- 城鎮的兩個 NPC：倉庫管理員（酷酷虎）與裝備商人（班洛）。倉庫存取、買賣裝備與金幣異動全部在這裡完成：
--   wh_move    背包 ⇄ 倉庫。倉庫是存檔裡的 wh 陣列（緊密排列，沒有空格），同一個帳號的所有職業共用，最多 game_config.loot 的 wh 格。
--              可堆疊的道具會先補滿對面現有的堆疊；放不下的部分留在原處（不會消失、不會折成金幣）。身上穿著的裝備要先卸下才能存。
--   shop_buy   用金幣買一件商店販售的裝備（loot 的 shop.buy：道具 → 價格，只有白色基礎裝備），直接放進背包空格；背包滿了不能買。
--              同一個函式也賣道具商店的治癒藥水（pot.buy，金幣）與用鑽石賣的道具（shop.dia，2026-12-18 起 更名卷軸）。
--   shop_sell  把背包裡的裝備賣掉，每件得到 loot 的 shop.sell[k]（班洛的收購價；沒有列的照 items[k].sell）。強化過或紫色以上的會留營運紀錄。
-- 防複製／重複交易：每個函式都先鎖住存檔那一列，而且 p_rev 必須等於目前的存檔版本（成功後版本 +1）——
--   同一個請求重送、兩台裝置同時操作，第二個都會拿到 stale，不會重複扣款或複製道具。
-- 道具是「搬移」不是「複製再刪除」：同一個交易裡從來源拿掉、放進目的地，任何一步失敗整個交易復原。
-- save_put 不採用用戶端送來的 wh（見 save_put），所以改用戶端或改存檔都動不到倉庫。
-- 開放對象：loot 的 town.on = 'tester'（只有測試玩家／GM）或 'all'（所有玩家）；沒有設定 = 不開放。

-- v1.1.1 整理（合併堆疊）：p_list 是緊密排列的道具陣列（倉庫）。可堆疊的道具（p_cfg.stack）依種類加總後重新分成每格最多 stack 個，
-- 沿用原本最小的幾個實體編號 u；不可堆疊的原樣保留。排序：不可堆疊（裝備）在前、依代碼與編號；可堆疊在後、依代碼。和 src/game.js 的 stackMerge 同一套規則
create or replace function public._stack_tidy(p_list jsonb, p_cfg jsonb, p_uid integer) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    out   jsonb := '[]'::jsonb;
    r     record;
    st    integer;
    n     integer;
    a     integer;
    j     integer;
    uid   integer := coalesce(p_uid, 0);
begin
    select coalesce(jsonb_agg(t.x order by t.x ->> 'k', (t.x ->> 'u')::numeric), '[]'::jsonb) into out
        from jsonb_array_elements(p_list) t(x)
        where jsonb_typeof(t.x) = 'object' and t.x ? 'k' and (p_cfg -> 'stack' ->> (t.x ->> 'k')) is null;
    for r in select t.x ->> 'k' as k,
                    sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1))::integer as tot,
                    array_agg((t.x ->> 'u')::numeric order by (t.x ->> 'u')::numeric) as us,
                    (array_agg(t.x order by (t.x ->> 'u')::numeric))[1] as first
             from jsonb_array_elements(p_list) t(x)
             where jsonb_typeof(t.x) = 'object' and t.x ? 'k' and (p_cfg -> 'stack' ->> (t.x ->> 'k')) is not null
             group by t.x ->> 'k' order by t.x ->> 'k' loop
        st := greatest((p_cfg -> 'stack' ->> r.k)::integer, 1); n := r.tot; j := 1;
        while n > 0 loop
            a := least(n, st); n := n - a;
            -- 原本每格都不超過上限時，拆出來的格數不會比原本多，沿用原本的編號；超過上限的舊資料才需要新編號
            if j > coalesce(array_length(r.us, 1), 0) then uid := uid + 1; end if;
            out := out || jsonb_build_array(r.first || jsonb_build_object('u', case when j <= coalesce(array_length(r.us, 1), 0) then r.us[j] else uid end, 'n', a));
            j := j + 1;
        end loop;
    end loop;
    return jsonb_build_object('l', out, 'uid', uid);
end $$;

create or replace function public._town_on(p_role text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce((p_cfg -> 'town' ->> 'on') = 'all' or ((p_cfg -> 'town' ->> 'on') = 'tester' and p_role in ('tester', 'gm')), false)
$$;

-- p_dir：'in' 背包 → 倉庫、'out' 倉庫 → 背包。p_uids：要搬的道具實體（u），依序處理，一次最多 200 個。
--   'tidy'（v1.1.1）：整理倉庫。同一種可堆疊的道具（loot 的 stack）合併成最少的格數（每格最多 stack 個，沿用原本的實體編號），
--   不可堆疊的道具（裝備）原樣保留；排序：裝備在前（依道具代碼、實體編號），可堆疊的道具在後。數量總和不變。p_uids 不使用。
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
    if public._ops_gate('wh', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_dir is null or p_dir not in ('in', 'out', 'tidy') or (p_dir <> 'tidy' and coalesce(array_length(p_uids, 1), 0) not between 1 and 200) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if p_dir = 'tidy' then
        w := public._stack_tidy(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end, c,
            case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end);
        d := d || jsonb_build_object('wh', w -> 'l', 'uid', w -> 'uid');
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        return jsonb_build_object('ok', true, 'moved', 0, 'full', false, 'rev', rv + 1, 'data', d);
    end if;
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

-- 買商店的東西。回傳 { ok: true, u: 新道具的實體編號, price: 總價, n, rev, data } 或 { ok: false, reason: banned | off | stale | noitem | bad | gold | full }
--   裝備（loot 的 shop.buy）：一次一件（p_n 只能是 1），放進背包空格。
--   治癒藥水（loot 的 pot.buy；莉娜的道具商店）：一次買 p_n 瓶（1～pot.max），總價 = 單價 × 瓶數；先補滿背包裡現有的堆疊再用空格，
--     背包放不下全部就整筆不成立（不會只買一部分，也不會放進暫存箱）。藥水只能從這裡增加（save_put 不能憑空變多）。
drop function if exists public.shop_buy(text, integer);
create or replace function public.shop_buy(p_k text, p_rev integer, p_n integer default 1) returns jsonb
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
    n     integer := coalesce(p_n, 1);
    stack integer;
    room  integer;
    dia   numeric;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    -- 治癒藥水
    price := case when p_k is not null and jsonb_typeof(c -> 'pot' -> 'buy' -> p_k) = 'number' then (c -> 'pot' -> 'buy' ->> p_k)::numeric end;
    if price is not null then
        stack := (c -> 'stack' ->> p_k)::integer;
        if price <= 0 or stack is null or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        if n < 1 or n > coalesce((c -> 'pot' ->> 'max')::integer, 999) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if gold < price * n then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        select coalesce(sum(case when jsonb_typeof(t.x) = 'null' then stack
                                 when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k then greatest(stack - greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1), 0)
                                 else 0 end), 0)::integer into room from jsonb_array_elements(bag) t(x);
        if room < n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := public._bag_add(d || jsonb_build_object('bag', bag), p_k, n, c) -> 'd';
        d := d || jsonb_build_object('gold', gold - price * n, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._econ(uid, jsonb_build_object('gold_out:potion', price * n, 'pot_buy:' || p_k, n)); -- 資產監控：藥水購買量與金幣支出
        return jsonb_build_object('ok', true, 'price', price * n, 'n', n, 'rev', rv + 1, 'data', d);
    end if;
    -- 用鑽石賣的道具（loot 的 shop.dia：道具 → 單價；2026-12-18 起 更名卷軸 ◆ 500）。鑽石只由伺服器扣，用戶端的存檔不能改鑽石
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'dia' -> p_k) = 'number' then (c -> 'shop' -> 'dia' ->> p_k)::numeric end;
    if price is not null then
        stack := (c -> 'stack' ->> p_k)::integer;
        if price <= 0 or stack is null or (c -> 'val') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if; -- 有金幣價值（val）的道具用戶端可以自己換，不能同時用鑽石賣
        if n < 1 or n > stack then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        dia := case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end;
        if dia < price * n then return jsonb_build_object('ok', false, 'reason', 'dia'); end if;
        select coalesce(sum(case when jsonb_typeof(t.x) = 'null' then stack
                                 when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k then greatest(stack - greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1), 0)
                                 else 0 end), 0)::integer into room from jsonb_array_elements(bag) t(x);
        if room < n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := public._bag_add(d || jsonb_build_object('bag', bag), p_k, n, c) -> 'd';
        d := d || jsonb_build_object('dia', dia - price * n, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'ref', jsonb_build_object('dia', price * n, 'n', n))));
        perform public._econ(uid, jsonb_build_object('dia_out:shop_buy', price * n, 'shop_dia|' || p_k, n)); -- 資產監控：鑽石支出與購買量
        return jsonb_build_object('ok', true, 'price', price * n, 'cur', 'dia', 'n', n, 'rev', rv + 1, 'data', d);
    end if;
    -- 裝備
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'buy' -> p_k) = 'number' then (c -> 'shop' -> 'buy' ->> p_k)::numeric end;
    if price is null or price <= 0 or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if n <> 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if gold < price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    u := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', u, 'k', p_k));
    d := d || jsonb_build_object('bag', bag, 'uid', u, 'gold', gold - price);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    -- 資產監控（v1.0.5）
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'u', u, 'ref', jsonb_build_object('gold', price))));
    perform public._econ(uid, jsonb_build_object('gold_out:shop_buy', price, 'shop_buy_n', 1));
    return jsonb_build_object('ok', true, 'u', u, 'price', price, 'n', 1, 'rev', rv + 1, 'data', d);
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
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
        price := case when v ? 'nb' and coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 then 1 -- T-I09：新手禮包裝備（綁定）只值 ◉1
            when coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 -- 本來就能賣的裝備，才用班洛的收購價（shop.sell）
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

revoke execute on function public._town_on(text, jsonb), public._stack_tidy(jsonb, jsonb, integer), public.wh_move(text, integer[], integer), public.shop_buy(text, integer, integer), public.shop_sell(integer[], integer) from public, anon, authenticated;
grant execute on function public.wh_move(text, integer[], integer), public.shop_buy(text, integer, integer), public.shop_sell(integer[], integer) to authenticated;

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
-- 停止入場（v1.2.1 起由 GM 每次排定時設定）：重啟前 lock_s 秒起 run_start 回 rslock，不再開新副本。0 = 倒數期間不提前限制（歸零時仍然強制重新載入，
--   舊世代／舊版本的用戶端照樣被 _rs_stale 擋下）；不能比重啟倒數長。lock_s 是 null 的舊紀錄才用 game_config 'restart' 的 lock（預設 720）。
--   涉及不相容的伺服器規則、掉落表或資料庫設定時，停止入場要至少涵蓋一場討伐，並在鎖定期間套用伺服器變更（見 LAUNCH 紀錄的發布流程）。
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
alter table public.restarts add column if not exists lock_s integer; -- v1.2.1：重啟前幾秒停止副本入場（GM 每次設定；null = 舊紀錄，用 game_config 'restart' 的 lock）
-- @maint-ddl-begin
-- v1.18.2 停機維護：排定的重啟可以是「停機維護」——倒數歸零時照常重新載入（世代＋1），之後一直維護中，直到 GM 結束維護。
--   maint_eta：預計恢復時間（給玩家看；時間到了不會自動結束，由 GM 驗證後結束或延長）。null = 一般重啟。
--   ended_at／ended_by／end_why：GM 結束維護的時間、操作者與說明。維護中 = maint_eta 有值、時間已到、沒有結束也沒有取消。
alter table public.restarts add column if not exists maint_eta timestamptz;
alter table public.restarts add column if not exists ended_at timestamptz;
alter table public.restarts add column if not exists ended_by uuid;
alter table public.restarts add column if not exists end_why text;
create index if not exists restarts_maint on public.restarts (ch, at) where maint_eta is not null and cancelled_at is null and ended_at is null;
drop function if exists public.gm_restart_set(text, integer, text, text, integer, integer); -- v1.18.2：多了 p_maint（舊的 6 個參數呼叫照樣對應到新函式）
-- @maint-ddl-end
create index if not exists restarts_live on public.restarts (ch, at) where cancelled_at is null;
alter table public.restarts enable row level security;
revoke all on public.restarts from anon, authenticated;
insert into public.game_config (k, v) values ('restart', '{"lock": 720, "prod": true}'::jsonb) on conflict (k) do nothing;
update public.game_config set v = v || '{"prod": true}'::jsonb where k = 'restart' and coalesce((v ->> 'prod')::boolean, false) = false; -- v1.0.4（2026-12-06）正式公開：開放正式服的重啟

-- 這個請求的用戶端：{ ch, v, gen }（來自請求標頭 x-ol-client；沒有或格式不對 = 舊版用戶端 prod.0.0）
-- 三套環境（2026-12-16）：沒有 Beta 開發服的資料庫（公開測試服 play.oldland.tw）設定 game_config 'site' = '"single"'：
--   這套資料庫的所有請求一律當正式站，beta 標頭無效（版本與世代照常讀）。只認 beta 頻道的東西——測試補給、Beta 專屬功能與測試錢包、
--   Beta 的開放設定（on.beta）、Beta 市集——在這套資料庫因此完全用不到，GM 與測試帳號也一樣。沒有這個設定（內測服／Beta 開發服共用的資料庫）行為不變。
--   security definer：讀設定表不看呼叫者的權限（這個函式不對用戶端開放，只被其他伺服器函式呼叫）。
create or replace function public._client() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
    if m[1] = 'beta' and exists (select 1 from public.game_config gc where gc.k = 'site' and gc.v = '"single"'::jsonb) then m[1] := 'prod'; end if;
    return jsonb_build_object('ch', m[1], 'v', m[2]::integer, 'gen', m[3]::bigint);
end $$;

-- 頻道目前的世代與最低版本：世代＝最後一筆已執行（時間已到、沒被取消）的重啟。還沒重啟過 = { gen: 0, min_v: 0 }
--   最低版本（v1.18.3，T-B24）＝這個頻道所有已執行重啟的 min_v 最大值：只會提高、不會因為新的重啟或停機維護沒填版本而降回 0。
--   ?v= 永遠只遞增（撤回也是加一部署），所以不需要「降低最低版本」；真的填錯（太大）時由經營者在 SQL Editor 修正 restarts.min_v。
create or replace function public._rs_now(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_build_object('gen', r.id, 'min_v', (select coalesce(max(x.min_v), 0) from public.restarts x
                where x.ch = p_ch and x.cancelled_at is null and x.at <= now())) from public.restarts r
        where r.ch = p_ch and r.cancelled_at is null and r.at <= now() order by r.at desc, r.id desc limit 1),
        jsonb_build_object('gen', 0, 'min_v', 0))
$$;

-- 這個請求是不是來自「重啟後還沒重新載入」或「版本過舊」的用戶端
-- v1.18.3：這個請求是不是測試帳號或 GM（Beta 站的合法使用者）
create or replace function public._staff() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('tester', 'gm'))
$$;
create or replace function public._rs_stale() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
    c jsonb := public._client();
    g jsonb := public._rs_now(c ->> 'ch');
begin
    -- v1.18.3：Beta 站只給測試帳號與 GM。一般玩家送 beta 標頭時，正式站的最低版本照樣要遵守（不能用 Beta 標頭讓舊版用戶端繼續玩）
    if c ->> 'ch' = 'beta' and not public._staff() and (c ->> 'v')::integer < (public._rs_now('prod') ->> 'min_v')::integer then return true; end if;
    return (c ->> 'gen')::bigint < (g ->> 'gen')::bigint or (c ->> 'v')::integer < (g ->> 'min_v')::integer;
end $$;

-- 這個請求的頻道是不是已經進入「重啟前不再開新副本」的時段：回傳重啟時間（毫秒），不是就回 null
create or replace function public._rs_lock() returns bigint
language sql stable security definer set search_path = '' as $$
    select floor(extract(epoch from min(r.at)) * 1000)::bigint from public.restarts r
    where (r.ch = public._client() ->> 'ch' or (r.ch = 'prod' and not public._staff())) and r.cancelled_at is null and r.at > now() -- v1.18.3：一般玩家送 beta 標頭也照正式站的停止入場
      and r.at <= now() + make_interval(secs => coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720)::double precision)
$$;

-- 用戶端查詢重啟狀態（不用登入也能查：訪客同樣要看到公告與倒數）。
-- 回傳 { now, gen, min_v, lock, next: { id, at, set, reason, msg, lock } | null }（時間都是伺服器時間的毫秒；用戶端用 now 校正自己的時鐘）
--   lock：下一次重啟的停止入場秒數（和 _rs_lock 同一個值）；沒有排程時是預設值。
create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now() order by x.at limit 1;
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen',
        'min_v', greatest((g ->> 'min_v')::integer, public._seat_minv(c0)), -- 單一操作權開啟時要求的版本（只提示舊版用戶端更新，不影響結算：見 _seat_minv）
        'flow', public._flow_now(), -- 全遊戲共用的尖峰流量等級（0 正常／1 繁忙／2 過載；見 @flow）：舊版用戶端忽略
        'ops', public._ops_now(c0), -- 營運狀態（2026-12-08，見「營運管理中心」）：舊版用戶端忽略這個欄位；v1.18.2 起含進行中的停機維護（maint）
        'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg,
            'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
            'eta', case when r.maint_eta is not null then floor(extract(epoch from r.maint_eta) * 1000)::bigint end) end); -- eta：這次是停機維護（預計恢復時間）；一般重啟沒有
end $$;

-- GM：排定重啟。p_ch = 'beta' | 'prod'；p_minutes = 幾分鐘後（1～1440）；p_min_v = 重啟後要求的最低用戶端版本（0 = 沿用目前的限制；v1.18.3 起最低版本只會提高，見 _rs_now）；
--   p_lock = 重啟前幾分鐘停止副本入場（0～p_minutes；0 = 不提前限制；沒給 = 5 或整段倒數，v1.2.1 之前的 GM 介面）。
--   p_maint（v1.18.2）= 停機維護的預計時長（分鐘，5～2880）：歸零後進入維護（一般玩家不能進行任何遊戲操作，存檔與結算照常），直到 GM 結束維護；
--     停機維護可以 p_minutes = 0（立即停機：馬上重新載入、進入維護，不倒數）。null = 一般重啟（歸零後重新載入就恢復）。
--     同一站已經在維護中時不能再排停機維護（reason busy：請延長或結束目前的維護）。
-- 同一個頻道原本等待中的重啟會被取代。回傳 { ok: true, id, at, lock, eta } 或 { ok: false, reason: bad | prod_off | busy }
create or replace function public.gm_restart_set(p_ch text, p_minutes integer, p_reason text, p_msg text, p_min_v integer default 0, p_lock integer default null, p_maint integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    cfg jsonb;
    rs  text := btrim(coalesce(p_reason, ''));
    ms  text := btrim(coalesce(p_msg, ''));
    mv  integer := greatest(coalesce(p_min_v, 0), 0);
    lk  integer := coalesce(p_lock, least(5, p_minutes)); -- 沒給 = 5 分鐘（倒數比 5 分鐘短就是整段倒數）
    t   timestamptz;
    eta timestamptz;
    rid bigint;
    old bigint[];
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_ch is null or p_ch not in ('prod', 'beta') or p_minutes is null or p_minutes < (case when p_maint is null then 1 else 0 end) or p_minutes > 1440
       or rs = '' or char_length(rs) > 80 or char_length(ms) > 500 or mv > 999999 or lk < 0 or lk > p_minutes
       or (p_maint is not null and (p_maint < 5 or p_maint > 2880)) then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    select v into cfg from public.game_config where k = 'restart' for update; -- 排程一次一個：同時按下的兩個 GM 依序處理
    if p_ch = 'prod' and not coalesce((cfg ->> 'prod')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'prod_off'); end if;
    if p_maint is not null and exists (select 1 from public.restarts x where x.ch = p_ch and x.maint_eta is not null and x.cancelled_at is null and x.ended_at is null and x.at <= now()) then
        return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
    with x as (update public.restarts set cancelled_at = now(), cancelled_by = uid, cancel_why = 'replaced'
        where ch = p_ch and cancelled_at is null and at > now() returning id)
    select array_agg(id) into old from x;
    t := now() + make_interval(mins => p_minutes);
    if p_maint is not null then eta := t + make_interval(mins => p_maint); end if;
    insert into public.restarts (ch, at, reason, msg, min_v, lock_s, created_by, maint_eta) values (p_ch, t, rs, ms, mv, lk * 60, uid, eta) returning id into rid;
    insert into public.audit_log (actor, action, detail) values (uid, case when eta is null then 'restart_set' else 'maint_set' end,
        jsonb_build_object('id', rid, 'ch', p_ch, 'minutes', p_minutes, 'lock_min', lk, 'at', t, 'reason', rs, 'msg', ms, 'min_v', mv, 'eta', eta, 'replaced', coalesce(to_jsonb(old), '[]'::jsonb)));
    if eta is not null then
        perform public._event('maint', 3, '停機維護排定（' || case p_ch when 'prod' then '正式站' else 'Beta' end || '）：' || rs,
            jsonb_build_object('id', rid, 'ch', p_ch, 'at', t, 'eta', eta, 'lock_min', lk, 'min_v', mv, 'msg', ms), null, 'digest', p_ch, 'gm');
    end if;
    return jsonb_build_object('ok', true, 'id', rid, 'at', floor(extract(epoch from t) * 1000)::bigint, 'lock', lk * 60, 'eta', floor(extract(epoch from eta) * 1000)::bigint);
end $$;

-- @maint-begin
-- ── 停機維護（v1.18.2）
-- 進行中的停機維護：p_ch = 這個請求的頻道。正式站的維護套用到所有請求（共用資料庫，站別標頭可以偽造）；Beta 的維護只另外加在 Beta 的請求上。
--   回傳 { id, site, since, eta, reason, msg }（時間是毫秒）或 null
create or replace function public._maint_now(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'site', r.ch, 'since', floor(extract(epoch from r.at) * 1000)::bigint, 'eta', floor(extract(epoch from r.maint_eta) * 1000)::bigint,
        'reason', r.reason, 'msg', r.msg)
    from public.restarts r
    where r.maint_eta is not null and r.cancelled_at is null and r.ended_at is null and r.at <= now() and (r.ch = 'prod' or (r.ch = 'beta' and p_ch = 'beta'))
    order by (r.ch = 'prod') desc, r.at desc limit 1
$$;

-- 這項功能（mail 信件領取／market 市場）在這一站從什麼時候開始被擋住（全服緊急維護、停機維護、局部暫停取最早的）；沒有被擋 = null。
--   用途：被擋住的期間，戰利品寄存信不逾期、攤位不到期（_mail_expire、_stall_sweep 不處理這之後才到期的）；恢復時由 _ops_shift 把這段時間補回去。
--   p_env = 'prod'：只看正式站的狀態（信件不分站：Beta 的停機不影響正式站的玩家領信）；'beta'：正式站或 Beta 的狀態都算（Beta 的攤位）。
create or replace function public._ops_hold(p_feat text, p_env text) returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare
    o jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'ops'), '{}'::jsonb);
    s text;
    h timestamptz;
    t timestamptz;
begin
    foreach s in array case when p_env = 'beta' then array['prod', 'beta'] else array['prod'] end loop
        if coalesce(o -> s ->> 'mode', '') = 'emergency' then t := coalesce((o -> s ->> 'since')::timestamptz, now()); h := least(coalesce(h, t), t); end if;
        if jsonb_typeof(o -> s -> 'pause') = 'array' and (o -> s -> 'pause') ? p_feat then t := coalesce((o -> s -> 'pause_at' ->> p_feat)::timestamptz, now()); h := least(coalesce(h, t), t); end if;
        select min(r.at) into t from public.restarts r where r.ch = s and r.maint_eta is not null and r.cancelled_at is null and r.ended_at is null and r.at <= now();
        if t is not null then h := least(coalesce(h, t), t); end if;
    end loop;
    return h;
end $$;

-- 恢復時補回被擋住的時間（不補發任何東西）：p_site 的 p_what（mail：戰利品寄存信的領取期限；market：攤位的營業時間）在 p_from 之後還沒到期的，延長 now() - p_from。
--   信件不分站：只有正式站（套用到所有人）的恢復才延長；攤位依站別（正式站的停機也擋了 Beta 的市集）。回傳 { mail: 封數, market: 攤數, secs }
create or replace function public._ops_shift(p_site text, p_from timestamptz, p_what text[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    d  interval := now() - p_from;
    nm integer := 0;
    ns integer := 0;
begin
    if p_from is null or d <= interval '0' then return jsonb_build_object('mail', 0, 'market', 0, 'secs', 0); end if;
    if 'mail' = any(p_what) and p_site = 'prod' and public._ops_hold('mail', 'prod') is null then -- 還有其他原因擋著領信（例如緊急維護中結束了停機維護）：等最後一個解除時再補
        update public.mails m set expires_at = m.expires_at + (now() - greatest(p_from, m.created_at)) -- 停機中才寄出的（例如維護開始時的中斷結算）只補寄出之後被擋住的時間
            where m.expires_at is not null and m.expires_at > p_from and m.claimed_at is null and m.expired_at is null and m.deleted_at is null;
        get diagnostics nm = row_count;
    end if;
    if 'market' = any(p_what) and public._ops_hold('market', case when p_site = 'beta' then 'beta' else 'prod' end) is null then
        update public.stalls t set expires_at = t.expires_at + d
            where t.closed_at is null and t.expires_at > p_from and (p_site = 'prod' or t.env = 'beta')
              and (p_site = 'beta' or public._ops_hold('market', t.env) is null);
        get diagnostics ns = row_count;
    end if;
    return jsonb_build_object('mail', nm, 'market', ns, 'secs', floor(extract(epoch from d))::integer);
end $$;

-- 這一站的停機維護（GM 介面用）：進行中的，或還沒開始的下一次。回傳 { id, ch, st: wait | maint, at, eta, reason, msg, min_v, lock, by } 或 null
create or replace function public._maint_row(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'ch', r.ch, 'st', case when r.at > now() then 'wait' else 'maint' end,
        'at', floor(extract(epoch from r.at) * 1000)::bigint, 'eta', floor(extract(epoch from r.maint_eta) * 1000)::bigint, 'set', floor(extract(epoch from r.created_at) * 1000)::bigint,
        'reason', r.reason, 'msg', r.msg, 'min_v', r.min_v, 'lock', r.lock_s, 'by', coalesce(p.name, 'GM'))
    from public.restarts r left join public.profiles p on p.id = r.created_by
    where r.ch = p_ch and r.maint_eta is not null and r.cancelled_at is null and r.ended_at is null
    order by (r.at <= now()) desc, r.at limit 1
$$;

-- GM：延長或縮短停機維護（改預計恢復時間，可以同時改給玩家的說明）。p_eta = 從現在起幾分鐘後恢復（1～2880）；還沒開始的維護不能早於開始時間。
--   p_msg = null 不改說明。回傳 { ok, eta } 或 { ok: false, reason: bad | gone }
create or replace function public.gm_maint_set(p_id bigint, p_eta integer, p_msg text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.restarts;
    e   timestamptz;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_eta is null or p_eta < 1 or p_eta > 2880 or char_length(coalesce(p_msg, '')) > 500 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into r from public.restarts x where x.id = p_id and x.maint_eta is not null and x.cancelled_at is null and x.ended_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    e := now() + make_interval(mins => p_eta);
    if e <= r.at then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    update public.restarts x set maint_eta = e, msg = coalesce(btrim(p_msg), x.msg) where x.id = r.id;
    insert into public.audit_log (actor, action, detail) values (uid, 'maint_eta', jsonb_build_object('id', r.id, 'ch', r.ch, 'from', r.maint_eta, 'to', e, 'msg', p_msg));
    perform public._event('maint', 3, '停機維護時間調整（' || case r.ch when 'prod' then '正式站' else 'Beta' end || '）：' || r.reason,
        jsonb_build_object('id', r.id, 'ch', r.ch, 'from', r.maint_eta, 'to', e, 'msg', p_msg), null, 'digest', r.ch, 'gm');
    return jsonb_build_object('ok', true, 'eta', floor(extract(epoch from e) * 1000)::bigint);
end $$;

-- GM：結束停機維護（提前結束也是這個）。p_reason = 說明（2～200 字，例如「驗證完成」）；p_min_v = 結束後要求的最低用戶端版本（0 = 不變；只能提高）。
--   結束後一般玩家立即可以進行遊戲；維護期間被擋住的時間補回戰利品寄存信的領取期限與攤位營業時間（_ops_shift）。
--   還沒開始的維護請用 gm_restart_cancel 取消。回傳 { ok, shift } 或 { ok: false, reason: bad | gone | wait }
create or replace function public.gm_maint_end(p_id bigint, p_reason text, p_min_v integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.restarts;
    g   bigint;
    sh  jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 or coalesce(p_min_v, 0) < 0 or coalesce(p_min_v, 0) > 999999 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    perform pg_advisory_xact_lock(7742001); -- 和營運狀態切換同一把鎖：進行中的請求做完才結束，之後的請求都看到新的狀態
    select * into r from public.restarts x where x.id = p_id and x.maint_eta is not null and x.cancelled_at is null and x.ended_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if r.at > now() then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
    update public.restarts x set ended_at = now(), ended_by = uid, end_why = btrim(p_reason) where x.id = r.id;
    if coalesce(p_min_v, 0) > 0 then -- 要求新版本：寫在這個頻道目前的世代（最後一筆已執行的重啟）上
        g := (public._rs_now(r.ch) ->> 'gen')::bigint;
        update public.restarts x set min_v = greatest(x.min_v, p_min_v) where x.id = g;
    end if;
    sh := public._ops_shift(r.ch, r.at, array['mail', 'market']);
    insert into public.audit_log (actor, action, detail) values (uid, 'maint_end', jsonb_build_object('id', r.id, 'ch', r.ch, 'since', r.at, 'eta', r.maint_eta, 'reason', btrim(p_reason), 'min_v', p_min_v, 'shift', sh));
    perform public._event('resume', 2, '停機維護結束（' || case r.ch when 'prod' then '正式站' else 'Beta' end || '）：' || r.reason,
        jsonb_build_object('id', r.id, 'ch', r.ch, 'since', r.at, 'eta', r.maint_eta, 'reason', btrim(p_reason), 'min_v', p_min_v, 'shift', sh,
            'open_runs', (select count(*) from public.runs x where x.settled_at is null and x.started_at > now() - interval '2 hours')), null, 'digest', r.ch, 'gm');
    return jsonb_build_object('ok', true, 'shift', sh);
end $$;
revoke execute on function public._maint_now(text), public._ops_hold(text, text), public._ops_shift(text, timestamptz, text[]), public._maint_row(text),
    public.gm_maint_set(bigint, integer, text), public.gm_maint_end(bigint, text, integer) from public, anon, authenticated;
grant execute on function public.gm_maint_set(bigint, integer, text), public.gm_maint_end(bigint, text, integer) to authenticated;
-- @maint-end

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
-- 回傳 { now, lock, prod: 正式站是否開放, gen: { prod, beta }, rows: [{ id, ch, at, set, reason, msg, min_v, lock, by, st: wait | done | maint | cancel, cat, cby, why, eta, eat, eby, ewhy }] }（rows.lock：停止入場秒數）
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
                'lock', coalesce(r.lock_s, (cfg ->> 'lock')::integer, 720), 'by', coalesce(p1.name, 'GM'),
                'st', case when r.cancelled_at is not null then 'cancel' when r.at > now() then 'wait' when r.maint_eta is not null and r.ended_at is null then 'maint' else 'done' end,
                'cat', floor(extract(epoch from r.cancelled_at) * 1000)::bigint, 'cby', p2.name, 'why', r.cancel_why,
                'eta', floor(extract(epoch from r.maint_eta) * 1000)::bigint, 'eat', floor(extract(epoch from r.ended_at) * 1000)::bigint, 'eby', p3.name, 'ewhy', r.end_why) j -- v1.18.2 停機維護：eta 預計恢復、eat 結束時間、eby 結束的 GM、ewhy 說明；st = maint 維護中
            from public.restarts r left join public.profiles p1 on p1.id = r.created_by left join public.profiles p2 on p2.id = r.cancelled_by left join public.profiles p3 on p3.id = r.ended_by
            order by r.id desc limit 40) t), '[]'::jsonb));
end $$;

revoke execute on function public._client(), public._staff(), public._rs_now(text), public._rs_stale(), public._rs_lock(), public.restart_state(text),
    public.gm_restart_set(text, integer, text, text, integer, integer, integer), public.gm_restart_cancel(bigint), public.gm_restart_list() from public, anon, authenticated;
grant execute on function public.restart_state(text) to anon, authenticated;
grant execute on function public.gm_restart_set(text, integer, text, text, integer, integer, integer), public.gm_restart_cancel(bigint), public.gm_restart_list() to authenticated;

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
            select jsonb_agg(jsonb_build_object('ev', 'gone', 'k', o.x ->> 'k', 'u', o.x -> 'u', 'e', coalesce(o.x -> 'e', '0'::jsonb),
                    'ref', public._client() || public._cctx())) into gone -- patch-keep：記下是哪個版本、哪台裝置／分頁、什麼時機送來的存檔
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

-- ── 異常判定（2026-12-08 營運管理中心：拆成三件事）
--   _asset_check()：唯讀判定，回傳目前所有符合條件的項目（不寫任何資料）。GM「唯讀檢查」與 AI 營運檢查用。
--   _asset_scan()：把判定結果記進 asset_flags（同帳號・種類・dkey 合併累加），不刪除任何紀錄。
--   _asset_prune()：保留期限清理（白／綠裝履歷、已確認的低風險異常、每日遊玩摘要），只由 GM 明確執行。
-- 判定分兩類：固定的系統安全規則（識別碼重複、超過配號、不明道具、未開放品質、強化等級、堆疊、倉庫格數、鑽石來源）不因營運經驗放寬；
-- 可演進的營運監控門檻（gear_count、gold_high、lucky…）放在 game_config 'assets'，修改走 _rule_set（保留修改前後、原因、操作者）。
create or replace function public._asset_check() returns table (user_id uuid, kind text, sev integer, dkey text, detail jsonb)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    a    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    j    jsonb := c -> 'job';
begin
    if c is null then return; end if;
    return query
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
        union all -- 鑽石比「郵件領到的＋月卡每日鑽石」還多（鑽石只有這兩個來源）
        select s.user_id, 'dia_mismatch', 3, '', jsonb_build_object('dia', s.data -> 'dia', 'mailed', coalesce(md.d, 0), 'mcard', coalesce((select sum(l.n) from public.mcard_log l where l.user_id = s.user_id and l.ev = 'daily'), 0)) from public.saves s
            left join (select ml.user_id, sum((me.x ->> 'n')::numeric) as d from public.mails ml cross join lateral jsonb_array_elements(ml.items) me(x) where ml.claimed_at is not null and me.x ->> 'k' = 'dia' group by 1) md on md.user_id = s.user_id
            where jsonb_typeof(s.data -> 'dia') = 'number' and (s.data ->> 'dia')::numeric > coalesce(md.d, 0) + coalesce((select sum(l.n) from public.mcard_log l where l.user_id = s.user_id and l.ev = 'daily'), 0)
        union all -- 通關時間比終局王出場還早
        select cr.user_id, 'fast_clear', 2, cr.dungeon || '@' || cr.diff, jsonb_build_object('dg', cr.dungeon, 'diff', cr.diff, 'secs', cr.secs, 'at', cr.at) from public.clear_records cr where cr.secs < coalesce((case when cr.pv = 2 then c -> 'dg' -> cr.dungeon -> 'p2' ->> 'lt' else c -> 'dg' -> cr.dungeon ->> 'lt' end)::numeric, 600) -- 終局王出現的秒數（掉落設定 dg.lt；v1.12.0 新節奏的紀錄用 dg.p2.lt）
        union all -- JOB 經驗超過帳號存在時間內可能取得的上限（每小時 2 萬）
        select s.user_id, 'job_fast', 2, t.cls, jsonb_build_object('cls', t.cls, 'lv', t.lv, 'hours', round((extract(epoch from now() - p.created_at) / 3600)::numeric, 1)) from public.saves s
            join public.profiles p on p.id = s.user_id
            cross join lateral (select jj.k as cls, (public._job_lvxp(jj.v, j) ->> 'lv')::integer as lv from jsonb_each(case when jsonb_typeof(s.data -> 'job') = 'object' then s.data -> 'job' else '{}'::jsonb end) jj(k, v)) t
            where j is not null and t.lv > 1
              and (select coalesce(sum(public._job_need(j -> 'curve', g.i)), 0) from generate_series(1, t.lv - 1) g(i)) > 20000 * (extract(epoch from now() - p.created_at) / 3600 + 1)
        union all -- 24 小時內取得紫裝以上的件數偏高（統計註記：運氣好不代表作弊）
        select l.user_id, 'lucky', 1, public._today(), jsonb_build_object('n', count(*), 'items', jsonb_agg(jsonb_build_object('k', l.k, 'ev', l.ev, 'at', l.at))) from public.asset_log l
            where l.at > now() - interval '24 hours' and l.q >= 3 and l.ev in ('drop', 'wheel', 'spin') group by l.user_id
            having count(*) >= coalesce((a ->> 'lucky')::integer, 4);
end $$;

-- ── 異常掃描：把 _asset_check 的結果寫進 asset_flags。只由 GM 介面觸發（gm_scan），不在任何玩家的請求裡執行。回傳 { found, pruned: 0 }
create or replace function public._asset_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r    record;
    cnt  integer := 0;
begin
    for r in select * from public._asset_check() loop
        perform public._flag(r.user_id, r.kind, r.sev, r.dkey, r.detail); cnt := cnt + 1;
    end loop;
    update public.game_config gc set v = gc.v || jsonb_build_object('scan_at', now(), 'scan_n', cnt), updated_at = now() where gc.k = 'assets';
    return jsonb_build_object('found', cnt, 'pruned', 0);
end $$;

-- 保留期限清理：白／綠裝的履歷超過 keep_days 天（藍裝以上、回收／返還永久保留）、已確認沒問題的低風險異常 180 天、每日遊玩摘要 400 天、已結案的一般營運事件 365 天
create or replace function public._asset_prune() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    a   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    n1  integer; n2 integer; n3 integer := 0; n4 integer := 0; n5 integer := 0;
begin
    delete from public.asset_log al where al.at < now() - make_interval(days => coalesce((a ->> 'keep_days')::integer, 90)) and coalesce(al.q, 0) <= 1 and al.ev not in ('recall', 'return');
    get diagnostics n1 = row_count;
    delete from public.asset_flags af where af.state = 'ok' and af.sev = 1 and af.last_at < now() - interval '180 days';
    get diagnostics n2 = row_count;
    if to_regclass('public.play_day') is not null then delete from public.play_day pd where pd.day < (now() at time zone 'Asia/Taipei')::date - 400; get diagnostics n3 = row_count; end if;
    if to_regclass('public.ops_events') is not null then delete from public.ops_events oe where oe.state = 'closed' and oe.sev <= 1 and oe.last_at < now() - interval '365 days'; get diagnostics n4 = row_count; end if;
    if to_regclass('public.seen_day') is not null then delete from public.seen_day sd where sd.day < (now() at time zone 'Asia/Taipei')::date - 400; get diagnostics n5 = row_count; end if; -- 每日登入紀錄（@opsdata）
    return jsonb_build_object('asset_log', n1, 'flags', n2, 'play_day', n3, 'events', n4, 'seen_day', n5);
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
            from pr join public.mails m on m.user_id = pr.id and m.claimed_at is null and m.deleted_at is null and (m.expires_at is null or m.expires_at > now()) cross join lateral jsonb_array_elements(m.items) me(x)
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
               where l.user_id = it.id and l.u = it.u and l.k = it.k and l.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate', 'stall_buy', 'quest', 'nbpack') order by l.id limit 1) a on true)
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
        'job', (select jsonb_object_agg(jb.k, public._job_lvxp(jb.v, public._job_j(c -> 'job', jb.k))) from jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) jb(k, v)),
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = p_user), '[]'::jsonb),
        'items', coalesce((select jsonb_agg(jsonb_build_object('loc', l.loc, 'pos', l.pos, 'k', l.x ->> 'k', 'u', l.x -> 'u', 'e', coalesce(l.x -> 'e', '0'::jsonb), 'n', coalesce(l.x -> 'n', '1'::jsonb),
                'q', c -> 'items' -> (l.x ->> 'k') -> 'q', 'gear', (c -> 'items' -> (l.x ->> 'k')) ? 'sell',
                'src', o.ev, 'at', o.at, 'ref', o.ref, 'frozen', public._frozen(p_user, public._ju(l.x))) order by l.loc, l.pos)
            from public._inv_loc(coalesce(sv.data, '{}'::jsonb)) l left join lateral (select a.ev, coalesce((a.ref ->> 'at')::timestamptz, case when a.ev = 'legacy' then null else a.at end) as at, a.ref from public.asset_log a
                where a.user_id = p_user and a.u = public._ju(l.x) and a.k = l.x ->> 'k' and a.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate', 'stall_buy', 'quest', 'nbpack') order by a.id limit 1) o on true), '[]'::jsonb),
        'mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'at', m.created_at, 'items', m.items, 'kind', m.kind, 'exp', m.expires_at) order by m.id) from public.mails m
            where m.user_id = p_user and m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0), '[]'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'dg', r.dungeon, 'diff', r.diff, 'at', r.started_at, 'loot', r.loot, 'stones', r.stones) order by r.started_at) from public.runs r
            where r.user_id = p_user and r.settled_at is null and (jsonb_array_length(r.loot) > 0 or r.stones > 0)), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.ref from public.asset_log a where a.user_id = p_user order by a.id desc limit 80) x), '[]'::jsonb),
        'flags', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc) from (select f.id, f.at, f.last_at, f.kind, f.sev, f.n, f.detail, f.state, f.note from public.asset_flags f where f.user_id = p_user order by f.last_at desc limit 40) x), '[]'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('case', i.case_id, 'title', rc.title, 'k', i.k, 'u', i.u, 'e', i.e, 'state', i.state, 'at', i.at, 'comp', i.comp) order by i.id desc)
            from public.recall_items i join public.recall_cases rc on rc.id = i.case_id where i.user_id = p_user), '[]'::jsonb),
        -- 擺攤：這位玩家攤位上由伺服器保管中的商品
        'stall', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'stall', i.stall_id, 'env', i.env, 'k', i.k, 'u', i.u, 'e', i.e, 'q', i.q, 'price', i.price, 'at', i.at) order by i.id)
            from public.stall_items i where i.seller = p_user and i.state = 'on' and i.qty is null), '[]'::jsonb),
        -- v1.4.0：回溯沙漏（全職業 JOB 重置）的紀錄
        'resets', coalesce((select jsonb_agg(jsonb_build_object('at', a.at, 'd', a.detail) order by a.id desc) from public.audit_log a where a.action = 'job_reset' and a.target = p_user), '[]'::jsonb));
end $$;

-- 一件裝備的完整履歷（帳號 + u）
create or replace function public.gm_asset_log(p_user uuid, p_u integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    out  jsonb := '[]'::jsonb;
    part jsonb;
    w    uuid := p_user;
    wu   integer := p_u;
    nx   jsonb;
    hop  integer := 0;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    -- 擺攤買來的裝備：這個帳號的履歷從 stall_buy 開始，前一手在賣家的帳號（ref.from／ref.from_u）。往回接，每一段標上持有人（who／hop）
    loop
        select coalesce(jsonb_agg(to_jsonb(x) || jsonb_build_object('hop', hop, 'who', w, 'wn', (select p.name from public.profiles p where p.id = w)) order by x.id), '[]'::jsonb) into part
            from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.role, a.ref from public.asset_log a where a.user_id = w and a.u = wu order by a.id limit 200) x;
        out := part || out;
        select t.x -> 'ref' into nx from jsonb_array_elements(part) t(x) where t.x ->> 'ev' = 'stall_buy' limit 1;
        hop := hop + 1;
        exit when nx is null or hop > 6 or (nx ->> 'from') is null or (nx ->> 'from_u') is null;
        w := (nx ->> 'from')::uuid; wu := (nx ->> 'from_u')::integer; nx := null;
    end loop;
    return out;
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

-- 立刻掃描一次異常：把判定結果記進異常紀錄（2026-12-08 起不再順便清理或刪除任何紀錄；到期信件與攤位的整理、保留期限清理改由 gm_upkeep）
create or replace function public.gm_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare res jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    res := public._asset_scan();
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_scan', null, res);
    return res || jsonb_build_object('ok', true);
end $$;

-- 全服經濟（唯讀）：最近一份持有量快照（gm_econ_snap 更新）＋最近 p_days 天的每日彙總＋異常與回收摘要
create or replace function public.gm_econ(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    d0   date := (now() at time zone 'Asia/Taipei')::date;
    nd   integer := least(greatest(coalesce(p_days, 7), 1), 60);
    sn   public.econ_snap;
    hold jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into sn from public.econ_snap es where es.day = d0;
    if not found then select * into sn from public.econ_snap es order by es.day desc limit 1; end if; -- 今天還沒有快照：用最近一份（介面標示時間）
    return jsonb_build_object('now', now(), 'day', d0, 'hold', sn.v, 'hold_at', sn.at,
        'snaps', coalesce((select jsonb_agg(jsonb_build_object('day', es.day, 'v', es.v) order by es.day) from public.econ_snap es where es.day > d0 - nd), '[]'::jsonb),
        'daily', coalesce((select jsonb_agg(jsonb_build_array(ed.day, ed.env, ed.role, ed.m, ed.dim, ed.v) order by ed.day desc, ed.m, ed.dim, ed.env, ed.role) from public.econ_daily ed where ed.day > d0 - nd), '[]'::jsonb),
        'pending', (select jsonb_build_object('mails', count(*),
            'gold', coalesce(sum((select sum((me.x ->> 'n')::numeric) from jsonb_array_elements(m.items) me(x) where me.x ->> 'k' = 'gold')), 0),
            'dia', coalesce(sum((select sum((me.x ->> 'n')::numeric) from jsonb_array_elements(m.items) me(x) where me.x ->> 'k' = 'dia')), 0))
            from public.mails m where m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0),
        'flags', coalesce((select jsonb_object_agg(z.kk, z.cnt) from (select f.state || ':' || f.sev as kk, count(*) as cnt from public.asset_flags f group by 1) z), '{}'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'state', r.state, 'at', coalesce(r.done_at, r.created_at), 'sum', r.sum) order by r.id desc) from public.recall_cases r), '[]'::jsonb),
        'kinds', coalesce((select jsonb_object_agg(z.m, public._econ_kind(z.m)) from (select distinct ed.m from public.econ_daily ed where ed.day > d0 - nd) z), '{}'::jsonb),
        'exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester'));
end $$;

-- 更新今天的全服持有量快照（掃過所有存檔；GM 在經濟頁按下才執行，10 分鐘內重複按用同一份）
create or replace function public.gm_econ_snap() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    d0   date := (now() at time zone 'Asia/Taipei')::date;
    sn   public.econ_snap;
    hold jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into sn from public.econ_snap es where es.day = d0;
    if found and sn.at > now() - interval '10 minutes' then return jsonb_build_object('ok', true, 'at', sn.at, 'fresh', false); end if;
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
    return jsonb_build_object('ok', true, 'at', now(), 'fresh', true);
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
    public._save_track(uuid, jsonb, jsonb), public._inv_loc(jsonb), public._ju(jsonb), public._asset_baseline(), public._asset_check(), public._asset_scan(), public._asset_prune(), public._recall_match(jsonb), public._recall_comp(jsonb, integer, integer, integer),
    public._comp_items(numeric, numeric, numeric), public._recall_gate(bigint),
    public.gm_assets(uuid), public.gm_asset_log(uuid, integer), public.gm_flags(text, integer, integer), public.gm_flag_set(bigint, text, text), public.gm_scan(), public.gm_econ(integer), public.gm_econ_snap(),
    public.gm_recall_preview(jsonb, jsonb), public.gm_recall_create(text, text, jsonb, jsonb, jsonb), public.gm_recall_list(), public.gm_recall_get(bigint), public.gm_recall_freeze(bigint, boolean),
    public.gm_recall_void(bigint), public.gm_recall_exec(bigint, text), public.gm_recall_return(bigint, bigint[]) from public, anon, authenticated;
grant execute on function public.gm_assets(uuid), public.gm_asset_log(uuid, integer), public.gm_flags(text, integer, integer), public.gm_flag_set(bigint, text, text), public.gm_scan(), public.gm_econ(integer), public.gm_econ_snap(),
    public.gm_recall_preview(jsonb, jsonb), public.gm_recall_create(text, text, jsonb, jsonb, jsonb), public.gm_recall_list(), public.gm_recall_get(bigint), public.gm_recall_freeze(bigint, boolean),
    public.gm_recall_void(bigint), public.gm_recall_exec(bigint, text), public.gm_recall_return(bigint, bigint[]) to authenticated;

-- 基準：既有裝備記成舊版資產（可重複執行）
-- 純計算的內部函式，用戶端不需要直接呼叫
revoke all on function public._elite_cap(jsonb, integer, numeric) from public, anon, authenticated;

select public._asset_baseline();

-- ───────────────────────── BUG 回報（v1.1.1） ─────────────────────────
-- 玩家在信箱的「BUG 回報」分頁送出問題（標題、說明、最多 2 張截圖）；GM 在 GM 面板查看、標記狀態、回覆，獎勵用既有的 GM 郵件寄送（不自動發放）。
-- 玩家只看得到自己的回報與截圖；GM 看得到全部。截圖在用戶端先縮小、壓縮（最長邊 1280px、WebP／JPEG），伺服器再擋大小與格式。
-- 防洗：每個帳號 24 小時內最多 3 筆、同時處理中最多 5 筆、7 天內同一個標題不能重複送出；標題 2～40 字、說明 5～1000 字。
-- 自動附帶的資訊（info）只收固定幾個欄位：v 版本、cls 職業、scene 場景／最近的副本、dev 裝置類型；伺服器另外記帳號與角色名稱、時間。
create table if not exists public.bug_reports (
    id         bigint generated always as identity primary key,
    user_id    uuid not null references auth.users (id) on delete cascade,
    name       text,                        -- 回報當下的角色名稱
    title      text not null,
    body       text not null,
    info       jsonb not null default '{}'::jsonb,
    shots      integer not null default 0,
    state      text not null default 'open' check (state in ('open', 'ack', 'fixed', 'dup', 'invalid')),
    reply      text,
    replied_at timestamptz,
    seen       boolean not null default true, -- 玩家看過最新的回覆了沒
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index if not exists bug_reports_user on public.bug_reports (user_id, created_at desc);
create index if not exists bug_reports_state on public.bug_reports (state, created_at desc);
create table if not exists public.bug_shots (
    report_id  bigint not null references public.bug_reports (id) on delete cascade,
    idx        smallint not null,
    mime       text not null,
    data       text not null,               -- base64
    bytes      integer not null,
    primary key (report_id, idx)
);
alter table public.bug_reports enable row level security;
alter table public.bug_shots enable row level security;
revoke all on public.bug_reports, public.bug_shots from anon, authenticated;

-- 送出回報。p_shots = [{ mime: 'image/webp' | 'image/jpeg' | 'image/png', data: base64 }, …]（最多 2 張，每張解碼後 ≤ 300 KB）
-- 回傳 { ok: true, id } 或 { ok: false, reason: banned | noname | title | body | shot | many | open | dup }
create or replace function public.bug_submit(p_title text, p_body text, p_info jsonb, p_shots jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    t     text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
    b     text := btrim(coalesce(p_body, ''));
    inf   jsonb := '{}'::jsonb;
    k     text;
    sh    jsonb;
    i     integer := 0;
    raw   bytea;
    rid   bigint;
    shfull boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p.name is null then return jsonb_build_object('ok', false, 'reason', 'noname'); end if; -- v1.18.3：照註解的規則，要先有角色名稱（所有登入方式都一樣）
    if char_length(t) not between 2 and 40 then return jsonb_build_object('ok', false, 'reason', 'title'); end if;
    if char_length(b) not between 5 and 1000 then return jsonb_build_object('ok', false, 'reason', 'body'); end if;
    if p_shots is not null and (jsonb_typeof(p_shots) <> 'array' or jsonb_array_length(p_shots) > 2) then return jsonb_build_object('ok', false, 'reason', 'shot'); end if;
    perform pg_advisory_xact_lock(hashtextextended('bug:' || uid::text, 0)); -- 同一個帳號同時送兩筆時排隊，計數才準
    if (select count(*) from public.bug_reports r where r.user_id = uid and r.created_at > now() - interval '24 hours') >= 3 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    if (select count(*) from public.bug_reports r where r.user_id = uid and r.state = 'open') >= 5 then return jsonb_build_object('ok', false, 'reason', 'open'); end if;
    if exists (select 1 from public.bug_reports r where r.user_id = uid and lower(r.title) = lower(t) and r.created_at > now() - interval '7 days') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if jsonb_typeof(p_info) = 'object' then
        foreach k in array array['v', 'cls', 'scene', 'dev'] loop
            if jsonb_typeof(p_info -> k) = 'string' then inf := inf || jsonb_build_object(k, left(p_info ->> k, 80)); end if;
        end loop;
    end if;
    -- 先檢查每一張截圖，全部合格才寫入
    for sh in select t2.x from jsonb_array_elements(coalesce(p_shots, '[]'::jsonb)) t2(x) loop
        if jsonb_typeof(sh) <> 'object' or coalesce(sh ->> 'mime', '') not in ('image/webp', 'image/jpeg', 'image/png') or jsonb_typeof(sh -> 'data') <> 'string' then
            return jsonb_build_object('ok', false, 'reason', 'shot');
        end if;
        begin raw := decode(sh ->> 'data', 'base64'); exception when others then return jsonb_build_object('ok', false, 'reason', 'shot'); end;
        if octet_length(raw) < 100 or octet_length(raw) > 307200 then return jsonb_build_object('ok', false, 'reason', 'shot'); end if;
        -- 檔頭要和格式相符（擋掉改副檔名的其他檔案）
        if not ((sh ->> 'mime' = 'image/jpeg' and substring(raw from 1 for 3) = '\xffd8ff'::bytea)
             or (sh ->> 'mime' = 'image/png' and substring(raw from 1 for 8) = '\x89504e470d0a1a0a'::bytea)
             or (sh ->> 'mime' = 'image/webp' and substring(raw from 1 for 4) = '\x52494646'::bytea and substring(raw from 9 for 4) = '\x57454250'::bytea)) then
            return jsonb_build_object('ok', false, 'reason', 'shot');
        end if;
    end loop;
    -- v1.18.3：全服 24 小時內的截圖總量上限 50 MB（資料庫容量有限；大量建立帳號灌截圖會讓整個資料庫變成唯讀）。
    --   超過時文字回報照收、截圖不存，並通知營運（安全事件）。
    shfull := p_shots is not null and jsonb_array_length(p_shots) > 0 and coalesce((select sum(x.bytes) from public.bug_shots x join public.bug_reports r on r.id = x.report_id
        where r.created_at > now() - interval '24 hours'), 0) > 52428800;
    if shfull then
        perform public._sec_event('bug_flood', null, '問題回報截圖量異常', jsonb_build_object('msg', '24 小時內的回報截圖超過 50 MB，之後的截圖暫不保存（文字照收）'), 2);
        p_shots := '[]'::jsonb;
    end if;
    insert into public.bug_reports (user_id, name, title, body, info, shots)
        values (uid, p.name, t, b, inf, coalesce(jsonb_array_length(p_shots), 0)) returning id into rid;
    for sh in select t2.x from jsonb_array_elements(coalesce(p_shots, '[]'::jsonb)) t2(x) loop
        insert into public.bug_shots (report_id, idx, mime, data, bytes) values (rid, i, sh ->> 'mime', sh ->> 'data', octet_length(decode(sh ->> 'data', 'base64')));
        i := i + 1;
    end loop;
    return jsonb_build_object('ok', true, 'id', rid);
end $$;

-- 自己的回報（不含截圖內容）。順便把「有新回覆」標成看過
create or replace function public.bug_mine() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'body', r.body, 'info', r.info, 'shots', r.shots, 'state', r.state,
        'reply', r.reply, 'replied_at', r.replied_at, 'new', not r.seen, 'at', r.created_at) order by r.created_at desc), '[]'::jsonb)
        into res from (select * from public.bug_reports b where b.user_id = uid order by b.created_at desc limit 50) r;
    update public.bug_reports set seen = true where user_id = uid and not seen;
    return res;
end $$;

-- 有幾筆回報有新的 GM 回覆（信箱紅點用）
create or replace function public.bug_unseen() returns integer
language sql stable security definer set search_path = '' as $$
    select count(*)::integer from public.bug_reports r where r.user_id = auth.uid() and not r.seen
$$;

-- 一張截圖：回報者本人或 GM 才拿得到。回傳 { mime, data } 或 null
create or replace function public.bug_shot(p_id bigint, p_idx integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select jsonb_build_object('mime', s.mime, 'data', s.data) into res
        from public.bug_shots s join public.bug_reports r on r.id = s.report_id
        where s.report_id = p_id and s.idx = p_idx and (r.user_id = uid or public.is_gm());
    return res;
end $$;

-- GM：回報列表。p_state：'open' | 'ack' | 'fixed' | 'dup' | 'invalid' | 'all'
create or replace function public.gm_bug_list(p_state text default 'open', p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'forbidden' using errcode = '42501'; end if;
    return (select jsonb_build_object(
        'rows', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'user', r.user_id, 'name', coalesce(pr.name, r.name), 'role', pr.role, 'title', r.title, 'body', r.body, 'info', r.info,
            'shots', r.shots, 'state', r.state, 'reply', r.reply, 'replied_at', r.replied_at, 'at', r.created_at,
            'n7', (select count(*) from public.bug_reports x where x.user_id = r.user_id and x.created_at > now() - interval '7 days')) order by r.created_at desc), '[]'::jsonb),
        'counts', (select coalesce(jsonb_object_agg(c.state, c.n), '{}'::jsonb) from (select b.state, count(*) as n from public.bug_reports b group by b.state) c))
        from (select * from public.bug_reports b where coalesce(p_state, 'all') = 'all' or b.state = p_state
              order by b.created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) r
        left join public.profiles pr on pr.id = r.user_id);
end $$;

-- GM：標記狀態、回覆玩家（回覆有變動時玩家會看到「新回覆」）。操作記進 audit_log
create or replace function public.gm_bug_set(p_id bigint, p_state text, p_reply text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r  public.bug_reports;
    rp text := nullif(btrim(coalesce(p_reply, '')), '');
begin
    if not public.is_gm() then raise exception 'forbidden' using errcode = '42501'; end if;
    if p_state not in ('open', 'ack', 'fixed', 'dup', 'invalid') or char_length(coalesce(rp, '')) > 1000 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into r from public.bug_reports where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    update public.bug_reports set state = p_state, reply = rp,
        replied_at = case when rp is distinct from r.reply then now() else r.replied_at end,
        seen = case when rp is distinct from r.reply and rp is not null then false else seen end,
        updated_at = now()
        where id = p_id;
    insert into public.audit_log (actor, action, target, detail)
        values (auth.uid(), 'bug_set', r.user_id, jsonb_build_object('id', p_id, 'state', p_state, 'from', r.state, 'reply', rp is distinct from r.reply));
    return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.bug_submit(text, text, jsonb, jsonb), public.bug_mine(), public.bug_unseen(), public.bug_shot(bigint, integer),
    public.gm_bug_list(text, integer, integer), public.gm_bug_set(bigint, text, text) from public, anon;
grant execute on function public.bug_submit(text, text, jsonb, jsonb), public.bug_mine(), public.bug_unseen(), public.bug_shot(bigint, integer),
    public.gm_bug_list(text, integer, integer), public.gm_bug_set(bigint, text, text) to authenticated;

-- ───────────────────────── 社群：世界廣播・JOB 勇者榜・觀戰金鑰（v1.4.1） ─────────────────────────
-- 世界廣播（world_bc）：伺服器在「掉寶／小瑪莉／+8 以上強化」的同一筆交易裡寫一列，玩家只能讀，不能寫，所以偽造不了系統公告。
--   * 觸發點：_run_drop（怪物、王、終局王掉的藍色以上裝備，擲出並記進這場戰利品的當下）、_run_finish（小瑪莉轉到的藍色以上裝備，
--     轉盤演出結束後結算時才公告，不會劇透）、enhance_item（目標 +8 以上，成功與失敗都公告；失敗 = 裝備已被刪除）。
--   * 只有一般玩家（role = 'player'、沒有停權）會觸發；GM 與測試帳號不觸發。env = 請求來自正式服或 Beta（_client），兩邊互不顯示。
--   * ukey 唯一：同一件事（同一場的第幾件戰利品、同一次強化的存檔版本）只會有一列，網路重送不會重複廣播。
--   * 寫入失敗（任何錯誤）一律吞掉、回傳 null：廣播不能影響掉寶、強化與結算本身。
--   * 送達：用戶端拿到回傳的 bc 編號後，在既有的大廳中繼發一個只有編號的提示，其他人收到提示才呼叫 bc_list 讀內容（內容只以伺服器為準）。
create table if not exists public.world_bc (
    id      bigserial primary key,
    at      timestamptz not null default now(),
    env     text not null,
    kind    text not null,     -- drop | wheel | enh
    ukey    text not null unique,
    user_id uuid,
    data    jsonb not null     -- { n 名稱, k 道具, q 品質, … }
);
create index if not exists world_bc_at on public.world_bc (at);
alter table public.world_bc enable row level security;
revoke all on public.world_bc from anon, authenticated;

create or replace function public._bc_add(p_uid uuid, p_kind text, p_key text, p_data jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    p public.profiles;
    i bigint;
begin
    if p_uid is null or p_key is null then return null; end if;
    begin
        select * into p from public.profiles where id = p_uid;
        if not found or p.role <> 'player' or p.banned then return null; end if;
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (coalesce(public._client() ->> 'ch', 'prod'), p_kind, p_key, p_uid, coalesce(p_data, '{}'::jsonb) || jsonb_build_object('n', coalesce(p.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
        if i is not null and i % 200 = 0 then delete from public.world_bc where at < now() - interval '3 days'; end if; -- 偶爾清掉舊的（只是顯示用的短期資料）
        return i;
    exception when others then return null;
    end;
end $$;

-- 讀廣播：p_after 之後、2 分鐘內、和呼叫者同一個環境（正式服／Beta）的最多 8 則。回傳 { max, rows: [{ id, at 毫秒, kind, d }] }
create or replace function public.bc_list(p_after bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
        'max', (select coalesce(max(b.id), 0) from public.world_bc b),
        'rows', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'at', floor(extract(epoch from x.at) * 1000)::bigint, 'kind', x.kind, 'd', x.data) order by x.id) from (
            select b.* from public.world_bc b
            where b.id > coalesce(p_after, 0) and b.at > now() - interval '2 minutes' and b.env = coalesce(public._client() ->> 'ch', 'prod')
            order by b.id limit 8) x), '[]'::jsonb))
$$;

-- 二轉達成的全服廣播（Beta v180）：用戶端在「第一次踏上某條職業線的二轉」（轉職儀式）時呼叫一次，回傳 { ok, bc 廣播編號 }。
--   * 伺服器自己檢查資格：設定裡有這個二轉（正式設定 loot 沒有 job.adv → 一律不廣播）、存檔裡一轉已達等級上限（_job_can）。
--   * 一般玩家走 _bc_add（role = player、沒有停權）；測試帳號／GM 只在 Beta 環境廣播（二轉公開前只有測試玩家能轉職，兩邊互不顯示）。
--   * ukey = adv:<帳號>:<一轉職業>：每個帳號每條職業線最多一則——第二個分支、之後換來換去都不會再廣播，網路重送也不會重複。
--   * 不改存檔、不給任何東西；任何錯誤都回 ok = false，不影響轉職本身（轉職只是存檔裡的職業，照舊由 save_put／_job_guard 檢查）。
create or replace function public.job_adv_bc(p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    cfg jsonb;
    d   jsonb;
    pr  public.profiles;
    b   text;
    env text;
    i   bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    cfg := public._cfg();
    if uid is null or p_cls is null or cfg -> 'job' -> 'adv' -> p_cls is null then return jsonb_build_object('ok', false); end if;
    b := cfg -> 'job' -> 'adv' -> p_cls ->> 'base';
    select s.data into d from public.saves s where s.user_id = uid;
    if d is null or b is null or not public._job_can(d, p_cls, cfg) then return jsonb_build_object('ok', false); end if;
    select * into pr from public.profiles where id = uid;
    if not found or pr.banned then return jsonb_build_object('ok', false); end if;
    env := coalesce(public._client() ->> 'ch', 'prod');
    if pr.role = 'player' then
        i := public._bc_add(uid, 'adv', 'adv:' || uid || ':' || b, jsonb_build_object('c', p_cls));
    elsif env = 'beta' then
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (env, 'adv', 'adv:' || uid || ':' || b, uid, jsonb_build_object('c', p_cls, 'n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
    end if;
    return jsonb_build_object('ok', i is not null, 'bc', i);
exception when others then return jsonb_build_object('ok', false);
end $$;
revoke execute on function public.job_adv_bc(text) from public, anon;
grant execute on function public.job_adv_bc(text) to authenticated;

-- JOB 勇者榜：所有人共用同一份快照（job_rank），每小時最多重算一次（整點後第一個開榜的人觸發；沒人開就不算）。
--   * 分榜 b：all（全職業：每人只取累積經驗最高的職業）、knight、mage、archer、swordsman。
--   * 排序：JOB 等級高到低 → 實際累積 JOB 經驗（升級用掉的＋目前經驗，同 _job_sum）高到低
--     → 達到目前等級與經驗的時間早到晚（v1.13.1；存檔 job.<職業>.at，由 _job_add 寫入；重新登入、存檔、重算都不會改變）。
--     v1.13.1 之前就達到的（沒有 at）：用這個職業最後一場拿到 JOB 經驗的場次時間（run_obs），再沒有就用最後一場結算的時間（runs）。
--     三項都相同才並列（rk 相同），列表順序再用帳號編號固定（ord），前 10 筆公開。累積經驗 0 的職業不上榜。
--   * 只有一般玩家（role = 'player'、沒有停權）；GM 與測試帳號不上榜。未使用的勇者手記不算；回溯沙漏後下次重算就是重置後的資料。
--   * 公開的只有名稱、職業、JOB 等級與名次（不公開經驗數字與其他存檔內容）。
--   * 重算失敗：保留上一份快照（重算在子交易裡，失敗就整個回滾），10 分鐘後才會再試。
create table if not exists public.job_rank (
    b       text not null,
    user_id uuid not null,
    rk      integer not null,
    ord     integer not null,
    name    text,
    cls     text,
    lv      integer,
    cum     bigint,
    primary key (b, user_id)
);
create index if not exists job_rank_ord on public.job_rank (b, ord);
alter table public.job_rank enable row level security;
revoke all on public.job_rank from anon, authenticated;
create table if not exists public.job_rank_meta (
    id    smallint primary key default 1 check (id = 1),
    at    timestamptz,        -- 目前這份快照的計算時間
    tried timestamptz,        -- 最後一次嘗試重算
    n     integer,
    err   text
);
alter table public.job_rank_meta enable row level security;
revoke all on public.job_rank_meta from anon, authenticated;

create or replace function public._job_rank_build() returns integer
language plpgsql security definer set search_path = '' as $$
declare
    c jsonb := (select g.v from public.game_config g where g.k = 'loot');
    n integer;
begin
    delete from public.job_rank where true; -- Supabase 的 pg_safeupdate 不接受沒有 where 的 delete
    with s as (
        select sv.user_id, coalesce(p.name, sv.data ->> 'name', '勇者') as name, public._job_sum(sv.data, c) as js,
               case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end as jd
        from public.saves sv join public.profiles p on p.id = sv.user_id
        where p.role = 'player' and not p.banned),
    x0 as (
        select s.user_id, s.name, e.key as cls, (e.value ->> 'lv')::integer as lv, (e.value ->> 'cum')::bigint as cum,
               case when jsonb_typeof(s.jd -> e.key -> 'at') = 'number' then (s.jd -> e.key ->> 'at')::numeric end as at
        from s, jsonb_each(s.js -> 'cls') e where (e.value ->> 'cum')::bigint > 0),
    x as (
        select x0.user_id, x0.name, x0.cls, x0.lv, x0.cum, coalesce(x0.at,
            (select floor(extract(epoch from max(o.at)) * 1000) from public.run_obs o where o.user_id = x0.user_id and o.cls = x0.cls and o.jobxp > 0),
            (select floor(extract(epoch from max(r.settled_at)) * 1000) from public.runs r where r.user_id = x0.user_id and r.cls = x0.cls and r.settled_at is not null)) as at
        from x0),
    a as (
        select distinct on (x.user_id) x.* from x
        order by x.user_id, x.cum desc, x.lv desc, array_position(array['knight', 'mage', 'archer', 'swordsman'], x.cls)),
    u as (select 'all' as b, a.* from a union all select x.cls as b, x.* from x)
    insert into public.job_rank (b, user_id, rk, ord, name, cls, lv, cum)
        select u.b, u.user_id, rank() over (partition by u.b order by u.lv desc, u.cum desc, u.at asc nulls last),
               row_number() over (partition by u.b order by u.lv desc, u.cum desc, u.at asc nulls last, u.user_id), left(u.name, 20), u.cls, u.lv, u.cum
        from u;
    get diagnostics n = row_count;
    return n;
end $$;

create or replace function public._job_rank_refresh() returns void
language plpgsql security definer set search_path = '' as $$
declare
    m public.job_rank_meta;
    n integer;
begin
    select * into m from public.job_rank_meta where id = 1;
    if m.at is not null and m.at >= date_trunc('hour', now()) then return; end if;   -- 這個整點已經算過
    if m.tried is not null and m.tried > now() - interval '10 minutes' and (m.at is null or m.tried > m.at) then return; end if; -- 剛失敗過，晚點再試
    if not pg_try_advisory_xact_lock(hashtext('oldland_job_rank')) then return; end if; -- 別人正在算：用舊快照
    begin
        n := public._job_rank_build();
        insert into public.job_rank_meta (id, at, tried, n, err) values (1, now(), now(), n, null)
            on conflict (id) do update set at = excluded.at, tried = excluded.tried, n = excluded.n, err = null;
    exception when others then
        insert into public.job_rank_meta (id, tried, err) values (1, now(), left(sqlerrm, 200))
            on conflict (id) do update set tried = excluded.tried, err = excluded.err;
    end;
end $$;

-- 開勇者榜：回傳 { at 快照時間毫秒, top: { all: [{ r 名次, n 名稱, c 職業, lv }…10], knight…, … }, me: { 分榜: { r, c, lv } }, ex: 是否為不列入排名的帳號 }
create or replace function public.job_rank_get() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    perform public._job_rank_refresh();
    return jsonb_build_object(
        'at', (select floor(extract(epoch from m.at) * 1000)::bigint from public.job_rank_meta m where m.id = 1),
        'top', coalesce((select jsonb_object_agg(t.b, t.l) from (
            select j.b, jsonb_agg(jsonb_build_object('r', j.rk, 'n', j.name, 'c', j.cls, 'lv', j.lv) order by j.ord) as l
            from public.job_rank j where j.ord <= 10 group by j.b) t), '{}'::jsonb),
        'me', coalesce((select jsonb_object_agg(j.b, jsonb_build_object('r', j.rk, 'c', j.cls, 'lv', j.lv)) from public.job_rank j where j.user_id = uid), '{}'::jsonb),
        'ex', p.role <> 'player' or p.banned);
end $$;

-- 觀戰金鑰：讓被觀看的玩家確認「觀眾是誰、是不是真的拿到這一場的觀戰資格」（互動彈幕不能冒用別人的名字）。
--   * 每場的場次密鑰 = sha256(伺服器密鑰 : run 編號)，只在 run_start 回給開這場的玩家（sk）。
--   * spec_join(場次)：觀眾登入後向伺服器要自己的觀眾金鑰 = sha256(場次密鑰 | 觀眾帳號 | 觀眾名稱)。
--     被觀看的玩家用場次密鑰自己算得出同一把，觀眾的報到與彈幕用這把金鑰簽名（HMAC），對不上的一律丟掉。
--   * 場次已結束、超過 40 分鐘、或對方關閉「允許其他玩家觀戰」時拒絕。
insert into public.game_config (k, v) values ('spec', jsonb_build_object('key', encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex')))
    on conflict (k) do nothing;
create or replace function public._spec_rs(p_run uuid) returns text
language sql stable security definer set search_path = '' as $$
    select encode(sha256(convert_to(coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') || ':' || p_run::text, 'UTF8')), 'hex')
$$;
create or replace function public.spec_join(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    nm  text;
    vu  text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select * into r from public.runs where id = p_run;
    if not found or r.settled_at is not null or r.started_at < now() - interval '40 minutes' then return jsonb_build_object('ok', false, 'reason', 'end'); end if;
    if r.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    if exists (select 1 from public.saves s where s.user_id = r.user_id and jsonb_typeof(s.data -> 'set') = 'object' and s.data -> 'set' -> 'spec' = 'false'::jsonb) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    nm := left(coalesce(p.name, (select s.data ->> 'name' from public.saves s where s.user_id = uid), '勇者'), 20);
    -- v1.18.3：觀眾身分 u 不再是帳號編號（觀眾的報到每 2 秒發在公開頻道上，任何人都收得到）：改成這一場專用的代號（同一場同一人固定、不同場不同，推不回帳號）。格式一樣是 36 字
    vu := (md5(public._spec_rs(p_run) || ':viewer:' || uid::text))::uuid::text;
    return jsonb_build_object('ok', true, 'u', vu, 'n', nm, 'k', encode(sha256(convert_to(public._spec_rs(p_run) || '|' || vu || '|' || nm, 'UTF8')), 'hex'));
end $$;

-- 舊版勇者榜退場（v1.4.1）：最速通關榜的公開查詢不再使用。clear_records 與 submit_clear 保留（資產監控的「異常快速通關」檢查仍在用）。
drop function if exists public.dungeon_records();

revoke execute on function public._bc_add(uuid, text, text, jsonb), public._job_rank_build(), public._job_rank_refresh(), public._spec_rs(uuid) from public, anon, authenticated;
revoke execute on function public.bc_list(bigint), public.job_rank_get(), public.spec_join(uuid) from public, anon;
grant execute on function public.bc_list(bigint), public.job_rank_get(), public.spec_join(uuid) to authenticated;

-- ───────────────────────── 副本競速紀錄（v1.4.6） ─────────────────────────
-- 討伐委託視窗顯示每個副本・難度的全服最快通關者與時間（獨立紀錄，不發任何獎勵；勇者榜仍只排 JOB）。
-- 資料來源：既有的 clear_records（每個帳號每個副本・難度只留自己最快的一筆，submit_clear 寫入）。只讀、不新增資料表、不改任何既有函式。
-- 只採計合法的紀錄：一般玩家（不含 GM／測試帳號）、沒有停權、伺服器確認過這個副本・難度的通關（run_firsts，由結算時伺服器記錄的終局王判定）、
-- 秒數不早於終局王出現的時間（掉落設定 dg.lt；早於這個時間就是資產監控的「異常快速通關」）。同秒數以先達成的為準。
-- 回傳 { top: { '副本@難度': { n 名稱, s 秒數, c 職業 } }, me: { '副本@難度': 秒數 } }（me 是自己在伺服器上的紀錄，不論是否合法都照實回傳）
create or replace function public.dg_fast_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := (select g.v from public.game_config g where g.k = 'loot');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    return jsonb_build_object(
        'top', coalesce((select jsonb_object_agg(t.dungeon || '@' || t.diff, jsonb_build_object('n', t.name, 's', t.secs, 'c', t.cls)) from (
            select distinct on (r.dungeon, r.diff) r.dungeon, r.diff, r.secs, r.cls,
                   left(coalesce(p.name, (select s.data ->> 'name' from public.saves s where s.user_id = r.user_id), '勇者'), 20) as name
            from public.clear_records r join public.profiles p on p.id = r.user_id
            where p.role = 'player' and not p.banned
              and r.pv = case when (c -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end -- v1.12.0：有新節奏的副本只排新節奏的紀錄（舊制 6:00 的紀錄留在資料表裡，不和新制比較）
              and r.secs >= coalesce((case when r.pv = 2 then c -> 'dg' -> r.dungeon -> 'p2' ->> 'lt' else c -> 'dg' -> r.dungeon ->> 'lt' end)::numeric, 0)
              and exists (select 1 from public.run_firsts f where f.user_id = r.user_id and f.dungeon = r.dungeon and f.diff = r.diff)
            order by r.dungeon, r.diff, r.secs, r.at) t), '{}'::jsonb),
        'me', coalesce((select jsonb_object_agg(r.dungeon || '@' || r.diff, r.secs) from public.clear_records r where r.user_id = uid and r.pv = case when (c -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end), '{}'::jsonb));
end $$;
revoke execute on function public.dg_fast_get() from public, anon;
grant execute on function public.dg_fast_get() to authenticated;

-- ───────────────────────── 玩家擺攤（Beta） ─────────────────────────
-- 玩家在中央村的空地擺一個「靜態代理攤位」：攤位是有交易功能的場景物件，不是另一個玩家角色；開張後玩家可以離開、出征或離線，攤位照常營業。
--   stall_list   進城時拿攤位的基本資料（位置、名稱、布棚顏色、剩幾件）；完整商品在點開攤位時才讀（stall_view）。
--   stall_open   開張：扣租金、把背包裡選的裝備交給伺服器保管（從存檔拿掉，寫進 stall_items），同一個交易完成。
--   stall_buy    購買：鎖買家存檔 → 鎖攤位 → 鎖商品；扣金幣、裝備放進買家背包（配買家自己的新實體編號 u，強化等級不變）、
--                賣家所得（售價 − 手續費）用信件寄出，全部在同一個交易。同一件商品只會成交一次；重送的請求因為存檔版本不符拿到 stale。
--   stall_close  收攤：沒賣掉的商品用一封信寄回（帶原本的實體編號 u 與強化等級）；到期的攤位由 _stall_sweep 做同一件事。
-- 不為每個攤位設計時器：到期的攤位在 stall_list／stall_open（自己的）與 GM 掃描時順便收攤；過期但還沒收的攤位一律不能成交。
-- 攤位信件 kind = 'stall'：沒有領取期限（成交所得與未售商品是玩家原本的資產，不適用戰利品寄存信的 48 小時規則）。
-- 環境隔離：攤位記下開張的站（env = prod／beta，來自 x-ol-client），只在同一個站看得到、買得到；
--   設定 on = 'tester' 時只有測試玩家／GM 能用，env 清單以外的站一律關閉——測試期間的攤位、商品與金幣只在測試帳號之間流動。
--   v1.5.0 正式開放：on = {prod: all, beta: tester}——正式站所有玩家（訪客與 Google 登入相同）都能用；Beta 站仍只給測試玩家，Beta 的攤位只在 Beta 看得到、買得到。
-- 設定 game_config 'stall'（營運參數集中在這裡，改這一列就生效，不必改程式）：
--   on 開放對象（off／tester／all，或依站別 {prod, beta}）、env 開放的站、rent 租金、fee 手續費 %、hours 營業時數、max 最多幾件、name_min／name_max 店名長度、
--   pmin／pmax 單價範圍、gap 攤位間距、tints 布棚顏色數、hi_min／hi_x 高價交易的監控門檻（售價 ≥ hi_min 且 ≥ 商人收購價 × hi_x）、
--   area 可擺攤範圍、no 禁止圓（建築、樹、NPC、傳送點、出生點；和玩家碰撞同一種橢圓距離）、ell 禁止橢圓（中央廣場）、road／road_w 村道。
insert into public.game_config (k, v) values ('stall', '{"on":"tester","env":["beta"],"rent":500,"fee":5,"hours":24,"max":8,"name_min":2,"name_max":12,"pmin":1,"pmax":99999999,"gap":112,"hi_min":100000,"hi_x":30,"tints":6,"area":[70,120,1740,1320],"no":[[262,190,138],[1690,215,118],[1060,415,66],[900,432,62],[170,900,122],[1590,540,102],[560,480,92],[1300,900,76],[700,175,116],[1240,175,108],[1050,1080,116],[1440,1110,108],[810,1205,116],[480,110,62],[930,120,80],[1460,130,80],[70,420,80],[60,700,62],[80,1200,80],[240,1310,62],[620,1330,80],[910,1300,62],[1230,1330,90],[1560,1330,62],[1740,1250,80],[1750,1040,64],[1770,700,62],[1770,420,62],[1260,520,64],[1380,560,62],[470,400,64],[900,980,62],[380,620,62],[640,960,64],[832,522,56],[1068,522,56],[548,300,56],[1450,280,56],[250,660,56],[1440,820,56],[330,1150,56],[960,1112,56],[1108,706,120],[1632,308,120],[306,300,120],[632,516,120],[1236,318,120],[792,706,120],[425,1232,170],[1060,432,120],[900,436,110],[950,750,150],[425,1160,120]],"ell":[[950,588,300,150]],"road_w":66,"road":[[[288,188],[500,250],[700,312],[750,412],[800,475]],[[1725,219],[1500,288],[1475,362],[1312,425],[1162,475]],[[0,538],[175,600],[250,700],[500,712],[700,662]],[[1200,675],[1500,775],[1810,862]],[[875,738],[700,812],[500,900],[388,1038],[438,1357]]]}'::jsonb) on conflict (k) do nothing;

create table if not exists public.stalls (
    id         bigint generated always as identity primary key,
    env        text not null check (env in ('prod', 'beta')),
    user_id    uuid not null,
    owner      text not null default '',        -- 開張當下的角色名稱
    name       text not null,
    x          integer not null,
    y          integer not null,
    tint       smallint not null default 0,
    rent       numeric not null default 0,
    left_n     smallint not null default 0,     -- 還在賣的件數
    opened_at  timestamptz not null default now(),
    expires_at timestamptz not null,
    closed_at  timestamptz,
    close_why  text,                            -- owner 主動收攤／expire 到期／sold 全部賣完／gm
    back_mail  bigint,                          -- 返還未售商品的信
    kind       text not null default 'player' check (kind in ('player', 'gm')), -- 第二版：gm = GM 供應攤（成交金幣全額回收）
    map        text not null default 'central'  -- 第二版：哪一張地圖（目前只有中央村；經濟仍是全世界同一套）
);
alter table public.stalls add column if not exists kind text not null default 'player' check (kind in ('player', 'gm'));
alter table public.stalls add column if not exists map text not null default 'central';
drop index if exists public.stalls_one;
create unique index if not exists stalls_one_player on public.stalls (user_id, env) where closed_at is null and kind = 'player'; -- 每人每站同時只有一個營業中的攤位（GM 供應攤不算）
create index if not exists stalls_live on public.stalls (env, expires_at) where closed_at is null;
-- 攤位上的每一件商品。state：on 販售中（伺服器保管）／sold 已成交／back 已返還（收攤或到期，隨信寄回）
create table if not exists public.stall_items (
    id       bigint generated always as identity primary key,
    stall_id bigint not null references public.stalls (id),
    env      text not null,
    seller   uuid not null,
    k        text not null,
    u        integer not null,                  -- 賣家存檔裡原本的實體編號
    e        smallint not null default 0,
    q        smallint,
    price    numeric not null check (price > 0),
    state    text not null default 'on' check (state in ('on', 'sold', 'back')),
    at       timestamptz not null default now(),
    buyer    uuid,
    buyer_u  integer,                           -- 買家存檔裡的新實體編號
    sold_at  timestamptz,
    fee      numeric,
    net      numeric,
    mail_id  bigint                             -- 成交所得／返還的信
);
create index if not exists stall_items_stall on public.stall_items (stall_id);
create index if not exists stall_items_seller on public.stall_items (seller, at desc);
create index if not exists stall_items_buyer on public.stall_items (buyer, sold_at desc) where buyer is not null;
-- 第二版：GM 供應攤的商品沒有原本的實體編號（u = null），n = 每次買到幾個、qty = 剩餘庫存、sold_n = 已經賣出幾次（一般攤位的商品 qty = null）
alter table public.stall_items alter column u drop not null;
alter table public.stall_items add column if not exists n integer not null default 1;
alter table public.stall_items add column if not exists qty integer;
alter table public.stall_items add column if not exists sold_n integer not null default 0;
-- GM 供應攤的每一筆成交（一件商品可以賣很多次）：買家、買到的新實體編號、數量、價格（全額回收）
create table if not exists public.stall_sales (
    id       bigint generated always as identity primary key,
    item_id  bigint not null references public.stall_items (id),
    stall_id bigint not null references public.stalls (id),
    env      text not null,
    buyer    uuid not null,
    buyer_u  integer,
    k        text not null,
    e        smallint not null default 0,
    n        integer not null default 1,
    price    numeric not null,
    at       timestamptz not null default now()
);
create index if not exists stall_sales_item on public.stall_sales (item_id);
create index if not exists stall_sales_buyer on public.stall_sales (buyer, at desc);
create index if not exists stall_sales_at on public.stall_sales (at desc);
alter table public.stall_sales enable row level security;
revoke all on public.stall_sales from anon, authenticated;
alter table public.stalls enable row level security;
alter table public.stall_items enable row level security;
revoke all on public.stalls, public.stall_items from anon, authenticated;
-- 第二版位置規則（geo = 2）：左右 gx／上下 gy 的矩形間距、攤位可視範圍 sv 不能和固定設施 box 重疊、布棚下緣的幾個點也要離開村道；
--   GM 供應攤的上限 gm_max（品項）、gm_qty（每項庫存）、gm_hours（營業時數）。只更新幾何與上限，租金、手續費、時數等營運參數不動；已經是 geo 2 以上就不覆寫
update public.game_config set v = (v - 'gap') || '{"geo":2,"gx":176,"gy":156,"sv":[52,112,52,14],"box":[[823,475,1071,663],[122,55,398,262],[1588,92,1792,272],[986,325,1132,466],[850,325,950,466],[312,1095,542,1281],[65,699,266,955],[1443,327,1675,587],[479,379,646,530],[1241,801,1352,934],[594,35,793,230],[1156,49,1336,225],[957,940,1156,1135],[1356,984,1536,1160],[704,1065,903,1260],[411,-95,554,115],[822,-74,1030,126],[1347,-57,1575,136],[-43,233,185,426],[-8,578,126,706],[-28,1006,180,1206],[171,1105,314,1315],[507,1143,735,1336],[835,1165,983,1306],[1096,1088,1354,1335],[1491,1125,1634,1335],[1632,1056,1840,1256],[1657,844,1866,1046],[1701,495,1844,705],[1702,298,1836,426],[1167,324,1376,526],[1305,425,1453,566],[377,204,586,406],[832,858,966,986],[305,485,453,626],[547,764,756,966],[809,418,857,543],[1045,418,1093,543],[526,199,574,324],[1428,179,1476,304],[228,559,276,684],[1418,719,1466,844],[308,1049,356,1174],[938,1011,986,1136],[1034,558,1182,756],[1558,160,1706,358],[232,152,380,350],[558,368,706,566],[1162,170,1310,368],[718,558,866,756],[365,1018,485,1052]],"no":[[950,750,110],[425,1232,170],[425,1160,120]],"road":[],"rg":{"c":24,"w":80,"h":60,"b":"000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000060000000000000000000f0030000000000000000e03f0000000000c00f00c0ff0100000000f0070000fe0f00000000fc030000c03f00000000ff00000000fe010000001f00000000f0030000800f00000000c0070000800f0000000080070000e00700000000c0070080ff0300000000c00700e0ff0100000000800f00fc0f000000000000ffffff01000000000000feff3f00000000000000feff1f0000000f0000801f801f0000003f0000c00f003e000000ff0100c007003e000000f80700c007003e000000c00f00c007003e000000000f00c01f003f000000003ff8f1fff07f00000000ffffffffffff03000000fcff7ff8fff31f000000f00300e00f80ff000000000000f00300fe070000000000f80100f01f0000000000ff000080ff1f000000fc7f000000feff000000ff0f000000f0ff0000c0ff0000000000e00000e0070000000000800000f0030000000000000000f8010000000000000000fc0000000000000000007e0000000000000000003f0000000000000000801f0000000000000000801f0000000000000000c01f0000000000000000801f0000000000000000803f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f00000000000000"},"road_pts":[[-44,10],[0,10],[44,10],[-44,-30],[0,-30],[44,-30],[-44,-70],[0,-70],[44,-70],[-44,-84],[0,-84],[44,-84]],"gm_max":16,"gm_qty":9999,"gm_hours":720}'::jsonb where k = 'stall' and coalesce((v ->> 'geo')::integer, 1) < 2;
-- 擺攤位置規則第三版（geo = 3）：攤位用底部占地 fp 判斷（布棚可以自然遮擋），固定設施只保護實際占地、出入口與互動空間；
--   道路格改成和遊戲畫面一致的 1810×1357 世界座標，一格超過一半是石板路才算道路；中央村拿掉三棟裝飾房屋與部分樹木（box 跟著新配置）。
--   只更新幾何（fp、box、ell、no、area、road、rg、road_pts、geo），間距 gx／gy、租金、手續費、時數等營運參數不動；已經是 geo 3 以上就不覆寫
update public.game_config set v = v || '{"geo":3,"fp":[48,16,48,14],"box":[[831,483,1063,655],[140,67,380,250],[222,180,302,266],[1606,104,1774,260],[1650,205,1730,291],[1006,353,1112,502],[870,353,930,498],[319,1181,367,1229],[483,1181,531,1229],[1461,339,1657,575],[1550,530,1630,616],[495,395,630,514],[1251,811,1342,924],[612,47,775,218],[660,165,740,251],[1174,61,1318,213],[1200,165,1280,251],[450,84,510,122],[882,94,978,132],[1412,104,1508,142],[22,394,118,432],[30,674,90,712],[32,1174,128,1212],[210,1284,270,1322],[572,1304,668,1342],[880,1274,940,1312],[1172,1304,1288,1342],[1530,1304,1590,1342],[1692,1224,1788,1262],[1718,1014,1782,1052],[1740,674,1800,712],[1740,394,1800,432],[1228,494,1292,532],[438,374,502,412],[1030,1214,1090,1252],[608,934,672,972],[818,506,846,532],[1054,506,1082,532],[534,284,562,310],[1436,264,1464,290],[236,644,264,670],[1426,804,1454,830],[316,1134,344,1160],[365,1018,485,1052],[922,690,978,856],[1044,662,1172,802],[1568,264,1696,404],[242,256,370,396],[568,472,696,612],[1172,274,1300,414],[728,662,856,802],[75,800,265,972],[174,918,302,1058]],"ell":[],"no":[[950,750,110],[425,1232,140],[425,1150,100]],"area":[60,150,1750,1330],"road":[],"rg":{"c":24,"w":76,"h":57,"b":"0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000070000000000000000f0030000000000100000fe0700000000e0070080ff01000000803f000000ff00000000fe000000803f000000f003000000c00f0000000f00000000f0010000f000000000001e0000c00700000000e00100e03f00000000001e00c0ff0100000000e00380ff000000000000f8ffff01000000000000ffff07000000000000fc813f0000000f0000e003e0030000f00700001e007c000000fc0300f00180070000007e00001f0078000000800f00e003c007000000f80080ff007f00000000ffffffffff3f000000e0ffffe1fff71f000000f00100f803f00f0000000000c00700fc0300000000007e0000fe0100000000fc030080ff1f000000fe0f0000c0ff0f0000fc3f000000e0fc0000e00f00000000000e00001f0000000000000000fc0000000000000000e00700000000000000003f0000000000000000f00100000000000000800f0000000000000000fc0000000000000000c0070000000000000000fc0000000000000000c01f0000000000000000f80100000000000000801f0000000000000000f80100000000000000801f0000000000000000f80300000000000000803f0000000000000000f80300000000000000803f0000000000000000f80300000000000000803f00000000000000"},"road_pts":[[-44,12],[0,12],[44,12],[-44,-14],[0,-14],[44,-14]]}'::jsonb where k = 'stall' and coalesce((v ->> 'geo')::integer, 1) < 3;
-- v1.5.0 玩家市集正式開放（2026-12-08）：正式站開放所有玩家、Beta 站維持只有測試玩家；租金、手續費、時數、件數、位置規則等營運參數不動。已經是依站別設定就不覆寫
update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"env":["prod","beta"]}'::jsonb where k = 'stall' and jsonb_typeof(v -> 'on') = 'string';

create or replace function public._stall_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'stall'), '{}'::jsonb)
$$;
-- 這個請求能不能用擺攤（角色＋來自哪個站）
create or replace function public._stall_on(p_role text, p_s jsonb) returns boolean
language sql stable set search_path = '' as $$
    -- v1.5.0：on 可以依站別分開設定 {"prod": "all", "beta": "tester"}（舊的單一字串照舊適用所有站）
    with c as (select coalesce(case when jsonb_typeof(p_s -> 'on') = 'object' then p_s -> 'on' ->> (public._client() ->> 'ch') else p_s ->> 'on' end, 'off') as o)
    select coalesce((c.o = 'all' or (c.o = 'tester' and p_role in ('tester', 'gm')))
        and (jsonb_typeof(p_s -> 'env') is distinct from 'array' or (p_s -> 'env') ? (public._client() ->> 'ch')), false) from c
$$;
-- 這個位置能不能擺攤：null = 可以；area 超出範圍／blocked 出生點、出征之門的接近空間／
--   view 攤位的底部占地碰到固定設施的保護範圍／road 攤位底部占地的幾個點踩到村道或廣場
-- 第三版（geo 3）：fp = 攤位的底部占地 [左, 上, 右, 下]（以攤位腳底為原點；沒有 fp 時用整個外觀 sv），
--   box = 固定設施的實際占地、出入口與互動空間 [x0, y0, x1, y1]（樹只算樹幹、路燈只算燈座），兩個矩形重疊就不行；布棚、樹冠的自然遮擋不算
create or replace function public._stall_spot(p_x integer, p_y integer, p_s jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare
    a   jsonb := p_s -> 'area';
    sv  jsonb := coalesce(p_s -> 'fp', p_s -> 'sv', '[52, 114, 52, 14]'::jsonb);
    w   numeric := coalesce((p_s ->> 'road_w')::numeric, 66);
    pts jsonb := coalesce(p_s -> 'road_pts', '[[0, 0]]'::jsonb);
    rg  jsonb := p_s -> 'rg';
    rb  bytea;
    rc  integer; rw integer; rh integer; cx integer; cy integer;
    ln  jsonb;
    pt  jsonb;
    i   integer;
    px  numeric; py numeric;
    x1  numeric; y1 numeric; x2 numeric; y2 numeric; t numeric; l2 numeric;
begin
    if p_x is null or p_y is null then return 'area'; end if;
    if jsonb_typeof(a) = 'array' and (p_x < (a ->> 0)::numeric or p_y < (a ->> 1)::numeric or p_x > (a ->> 2)::numeric or p_y > (a ->> 3)::numeric) then return 'area'; end if;
    if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_s -> 'no') = 'array' then p_s -> 'no' else '[]'::jsonb end) n(c)
               where sqrt(power(p_x - (n.c ->> 0)::numeric, 2) + power((p_y - (n.c ->> 1)::numeric) * 1.6, 2)) < (n.c ->> 2)::numeric) then return 'blocked'; end if;
    if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_s -> 'box') = 'array' then p_s -> 'box' else '[]'::jsonb end) n(c)
               where p_x - (sv ->> 0)::numeric < (n.c ->> 2)::numeric and p_x + (sv ->> 2)::numeric > (n.c ->> 0)::numeric
                 and p_y - (sv ->> 1)::numeric < (n.c ->> 3)::numeric and p_y + (sv ->> 3)::numeric > (n.c ->> 1)::numeric) then return 'view'; end if;
    if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_s -> 'ell') = 'array' then p_s -> 'ell' else '[]'::jsonb end) n(c)
               where power((p_x - (n.c ->> 0)::numeric) / (n.c ->> 2)::numeric, 2) + power((p_y - (n.c ->> 1)::numeric) / (n.c ->> 3)::numeric, 2) < 1) then return 'road'; end if;
    -- 第二版：道路格 rg = { c: 格子大小, w, h, b: 每格一個位元（16 進位；第 i 格 = 第 i/8 個位元組的第 i%8 位，和 get_bit 相同）}，
    --   由村莊地面圖的石板路算出；攤位腳底與布棚下緣的幾個點（road_pts）都不能落在道路格上
    if jsonb_typeof(rg) = 'object' then
        rb := decode(rg ->> 'b', 'hex'); rc := (rg ->> 'c')::integer; rw := (rg ->> 'w')::integer; rh := (rg ->> 'h')::integer;
        for pt in select n.c from jsonb_array_elements(pts) n(c) loop
            cx := floor((p_x + (pt ->> 0)::numeric) / rc)::integer; cy := floor((p_y + (pt ->> 1)::numeric) / rc)::integer;
            if cx >= 0 and cy >= 0 and cx < rw and cy < rh and get_bit(rb, cy * rw + cx) = 1 then return 'road'; end if;
        end loop;
    end if;
    for pt in select n.c from jsonb_array_elements(pts) n(c) loop
        px := p_x + (pt ->> 0)::numeric; py := p_y + (pt ->> 1)::numeric;
        for ln in select n.c from jsonb_array_elements(case when jsonb_typeof(p_s -> 'road') = 'array' then p_s -> 'road' else '[]'::jsonb end) n(c) loop
            for i in 0 .. jsonb_array_length(ln) - 2 loop
                x1 := (ln -> i ->> 0)::numeric; y1 := (ln -> i ->> 1)::numeric; x2 := (ln -> (i + 1) ->> 0)::numeric; y2 := (ln -> (i + 1) ->> 1)::numeric;
                l2 := power(x2 - x1, 2) + power(y2 - y1, 2);
                t := case when l2 = 0 then 0 else greatest(0, least(1, ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2)) end;
                if sqrt(power(px - (x1 + t * (x2 - x1)), 2) + power(py - (y1 + t * (y2 - y1)), 2)) < w then return 'road'; end if;
            end loop;
        end loop;
    end loop;
    return null;
end $$;

-- 內部：收攤。一般攤位：沒賣掉的商品改成 back，用一封沒有期限的信寄回給攤主（裝備帶原本的 u 與強化等級）。
-- GM 供應攤：沒賣掉的庫存直接作廢（不寄給任何人、不進 GM 的資產），只留紀錄。已經收過的攤位不會再做一次。回傳 { n: 寄回幾件, mail }
create or replace function public._stall_shut(p_id bigint, p_why text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    st  public.stalls;
    its jsonb;
    cnt integer;
    mid bigint;
begin
    select * into st from public.stalls where id = p_id for update;
    if not found or st.closed_at is not null then return jsonb_build_object('n', 0, 'done', true); end if;
    if st.kind = 'gm' then
        with up as (update public.stall_items set state = 'back' where stall_id = p_id and state = 'on' returning id, k, e, n, qty)
            select coalesce(jsonb_agg(jsonb_build_object('item', up.id, 'k', up.k, 'e', up.e, 'n', up.n, 'qty', up.qty) order by up.id), '[]'::jsonb) into its from up;
        update public.stalls set closed_at = now(), close_why = p_why, left_n = 0 where id = p_id;
        insert into public.audit_log (actor, action, target, detail) values (p_actor, 'gm_stall_close', st.user_id, jsonb_build_object('stall', p_id, 'why', p_why, 'void', its));
        perform public._econ(st.user_id, jsonb_build_object('gm_stall_close|' || p_why, 1));
        return jsonb_build_object('n', 0, 'void', jsonb_array_length(its));
    end if;
    with up as (update public.stall_items set state = 'back' where stall_id = p_id and state = 'on' returning id, k, u, e, n)
        select coalesce(jsonb_agg(case when up.u is null then jsonb_build_object('k', up.k, 'n', up.n) -- v1.9.0 整包上架的堆疊道具：原數量寄回
            else jsonb_build_object('k', up.k, 'n', 1, 'u', up.u) || case when up.e > 0 then jsonb_build_object('e', up.e) else '{}'::jsonb end end order by up.id), '[]'::jsonb) into its from up;
    cnt := jsonb_array_length(its);
    if cnt > 0 then
        insert into public.mails (user_id, to_name, sender, title, body, items, kind)
            select st.user_id, (select coalesce(p.name, s.data ->> 'name') from public.profiles p left join public.saves s on s.user_id = p.id where p.id = st.user_id),
                '奧蘭德市集', '攤位商品返還',
                '你的攤位「' || st.name || '」' || case p_why when 'expire' then '營業時間已經結束' when 'gm' then '已由營運團隊收攤' else '已經收攤' end
                || E'。\n還沒賣出的 ' || cnt || E' 件商品隨這封信寄回，強化等級與能力都和上架時相同。\n\n這些是你原本的資產，沒有領取期限；背包放不下時，放得下的先領，其餘繼續留在信裡。',
                its, 'stall'
            returning id into mid;
        update public.stall_items set mail_id = mid where stall_id = p_id and state = 'back';
        perform public._alog(st.user_id, (select jsonb_agg(jsonb_build_object('ev', 'stall_back', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', coalesce(t.x -> 'e', '0'::jsonb), 'ref', jsonb_build_object('stall', p_id, 'mail', mid, 'why', p_why))) from jsonb_array_elements(its) t(x)));
    end if;
    update public.stalls set closed_at = now(), close_why = p_why, back_mail = mid, left_n = 0 where id = p_id;
    insert into public.audit_log (actor, action, target, detail) values (p_actor, 'stall_close', st.user_id, jsonb_build_object('stall', p_id, 'why', p_why, 'back', its, 'mail', mid));
    perform public._econ(st.user_id, jsonb_build_object('stall_close|' || p_why, 1, 'stall_back_n', cnt));
    return jsonb_build_object('n', cnt, 'mail', mid);
end $$;

-- 內部：把到期的攤位收掉（p_uid = null：所有人的，最多 p_n 個；被別的交易鎖住的跳過）。回傳收了幾個
create or replace function public._stall_sweep(p_uid uuid, p_n integer) returns integer
language plpgsql security definer set search_path = '' as $$
declare
    r record;
    n integer := 0;
    hp timestamptz := public._ops_hold('market', 'prod'); -- v1.18.2：市場被擋住的期間，之後才到期的攤位先不收（恢復時補回營業時間）
    hb timestamptz := public._ops_hold('market', 'beta');
begin
    for r in select t.id from public.stalls t where t.closed_at is null and t.expires_at <= now() and (p_uid is null or t.user_id = p_uid)
             and (case when t.env = 'beta' then hb else hp end is null or t.expires_at <= case when t.env = 'beta' then hb else hp end)
             order by t.expires_at limit greatest(coalesce(p_n, 1), 1) for update skip locked loop
        perform public._stall_shut(r.id, 'expire', null); n := n + 1;
    end loop;
    return n;
end $$;

-- 進城：這個站營業中的攤位基本資料。rows = [[id, x, y, 布棚款式, 店名, 是不是自己的, 到期（epoch 秒）, 還剩幾件], …]
--   p_cfg = true 時附上營運參數與可擺攤範圍（用戶端每次開頁只要一次）。沒開放 = { on: false }。GM 供應攤和一般攤位看起來完全一樣
create or replace function public.stall_list(p_cfg boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    s   jsonb := public._stall_cfg();
    p   public.profiles;
    ch  text := public._client() ->> 'ch';
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._stall_on(p.role, s) then return jsonb_build_object('ok', true, 'on', false, 'rows', '[]'::jsonb); end if;
    perform public._stall_sweep(uid, 1);
    perform public._stall_sweep(null, 2);
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from now()) * 1000)::bigint,
        'rows', coalesce((select jsonb_agg(jsonb_build_array(t.id, t.x, t.y, t.tint, t.name, case when t.user_id = uid and t.kind = 'player' then 1 else 0 end, floor(extract(epoch from t.expires_at))::bigint, t.left_n) order by t.y, t.id)
            from public.stalls t where t.env = ch and t.closed_at is null and t.expires_at > now()), '[]'::jsonb))
        || case when coalesce(p_cfg, false) then jsonb_build_object('cfg', s - 'on' - 'env' - 'hi_min' - 'hi_x' - 'gm_max' - 'gm_qty' - 'gm_hours') else '{}'::jsonb end;
end $$;

-- 開張。p_items = [{ u: 背包裡的實體編號, price: 單價 }, …]（1～max 件）。任何一件不合格就整筆不成立，不扣任何東西。
-- 回傳 { ok: true, stall, exp, rev, data } 或 { ok: false, reason: banned | restart | off | bad | name | name_bad | spot（why）| near | have | stale | gold | price | noitem | cannot | frozen }
create or replace function public.stall_open(p_name text, p_x integer, p_y integer, p_tint integer, p_items jsonb, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    s     jsonb := public._stall_cfg();
    ch    text := public._client() ->> 'ch';
    p     public.profiles;
    d     jsonb;
    rv    integer;
    nm    text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
    bag   jsonb;
    e     jsonb;
    v     jsonb;
    k     text;
    idx   integer;
    u     integer;
    pr    numeric;
    gold  numeric;
    rent  numeric := greatest(coalesce((s ->> 'rent')::numeric, 500), 0);
    why   text;
    sid   bigint;
    ex    timestamptz;
    seen  integer[] := '{}';
    rows  jsonb := '[]'::jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._stall_staff(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'staff'); end if; -- 正式市集不開放測試帳號與 GM 交易（見「營運管理中心」）
    if char_length(nm) not between coalesce((s ->> 'name_min')::integer, 2) and coalesce((s ->> 'name_max')::integer, 12) or nm ~ '[[:cntrl:]<>&"\\]' then return jsonb_build_object('ok', false, 'reason', 'name'); end if;
    if exists (select 1 from public.banned_words b where position(b.word in lower(nm)) > 0) then return jsonb_build_object('ok', false, 'reason', 'name_bad'); end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and coalesce((s ->> 'max')::integer, 8) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    why := public._stall_spot(p_x, p_y, s);
    if why is not null then return jsonb_build_object('ok', false, 'reason', 'spot', 'why', why); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    perform public._stall_sweep(uid, 1); -- 自己上一個到期的攤位先收掉
    if exists (select 1 from public.stalls t where t.user_id = uid and t.env = ch and t.closed_at is null and t.kind = 'player') then return jsonb_build_object('ok', false, 'reason', 'have'); end if;
    perform pg_advisory_xact_lock(hashtext('ol_stall_' || ch)); -- 同一個站的開張排隊：兩個人同時搶同一塊空地只有一個成功
    if public._stall_near(p_x, p_y, ch, s) then return jsonb_build_object('ok', false, 'reason', 'near'); end if; -- 第二版：左右 gx、上下 gy 的矩形間距
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < rent then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    for e in select t.x from jsonb_array_elements(p_items) with ordinality t(x, i) order by t.i loop
        -- v1.9.0：破碎精華、祝福強化石可以整包上架 { k, n: 數量, price: 整包售價 }（祝福強化系統對這個帳號開放時；從背包前面的堆疊開始扣）
        if jsonb_typeof(e) = 'object' and jsonb_typeof(e -> 'k') = 'string' and not e ? 'u' then
            k := e ->> 'k';
            if k not in ('shard', 'bstone') or not (c -> 'stack') ? k or not public._bl_real(p.role) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
            if jsonb_typeof(e -> 'n') is distinct from 'number' or (e ->> 'n') !~ '^[0-9]{1,4}$' or (e ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
            if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
            pr := (e ->> 'price')::numeric;
            if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
            v := public._bag_take(d || jsonb_build_object('bag', bag), k, (e ->> 'n')::integer);
            if (v ->> 'n')::integer <> (e ->> 'n')::integer then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
            bag := v -> 'd' -> 'bag';
            rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'u', null, 'n', (e ->> 'n')::integer, 'e', 0, 'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0), 'price', pr));
            continue;
        end if;
        if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'u') is distinct from 'number' or (e ->> 'u') !~ '^[0-9]{1,9}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if; -- 負數、小數都不收
        u := (e ->> 'u')::integer; pr := (e ->> 'price')::numeric;
        if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if; -- 零與超過上限的價格不收
        if u = any(seen) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        seen := seen || u;
        idx := null;
        select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
            where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = u::text order by t.i limit 1; -- 只找背包：穿在身上、放在倉庫的不能直接上架
        if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        k := v ->> 'k';
        if v ? 'nb' then return jsonb_build_object('ok', false, 'reason', 'bound'); end if; -- T-I09：新手禮包裝備（綁定）不能上架
        -- 第一版只開放裝備（有收購價、不可堆疊、品質已開放）；強化石、手記、藥水、沙漏等道具一律不能上架
        if coalesce((c -> 'items' -> k ->> 'sell')::numeric, 0) <= 0 or (c -> 'stack') ? k or (c -> 'val') ? k
           or coalesce((c -> 'items' -> k ->> 'q')::integer, 0) > coalesce((c ->> 'qmax')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        if public._frozen(uid, u) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if;
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'u', u, 'e', case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end,
            'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0), 'price', pr));
    end loop;
    ex := now() + make_interval(mins => round(greatest(coalesce((s ->> 'hours')::numeric, 24), 0.01) * 60)::integer);
    insert into public.stalls (env, user_id, owner, name, x, y, tint, rent, left_n, expires_at)
        values (ch, uid, coalesce(p.name, d ->> 'name', '勇者'), nm, p_x, p_y,
            case when coalesce(p_tint, 0) between 0 and coalesce((s ->> 'tints')::integer, 6) - 1 then coalesce(p_tint, 0) else 0 end, rent, jsonb_array_length(rows), ex)
        returning id into sid;
    insert into public.stall_items (stall_id, env, seller, k, u, e, q, price, n)
        select sid, ch, uid, t.x ->> 'k', (t.x ->> 'u')::integer, (t.x ->> 'e')::smallint, (t.x ->> 'q')::smallint, (t.x ->> 'price')::numeric, coalesce((t.x ->> 'n')::integer, 1)
        from jsonb_array_elements(rows) with ordinality t(x, i) order by t.i;
    d := d || jsonb_build_object('bag', bag, 'gold', gold - rent);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'stall_on', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', t.x -> 'e', 'ref', jsonb_build_object('stall', sid, 'price', t.x -> 'price', 'n', t.x -> 'n'))) from jsonb_array_elements(rows) t(x)));
    perform public._econ(uid, jsonb_build_object('gold_out:stall_rent', rent, 'stall_open', 1, 'stall_list_n', jsonb_array_length(rows)));
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_open', uid, jsonb_build_object('stall', sid, 'env', ch, 'name', nm, 'x', p_x, 'y', p_y, 'rent', rent, 'rev', rv + 1, 'items', rows));
    return jsonb_build_object('ok', true, 'stall', sid, 'exp', floor(extract(epoch from ex))::bigint, 'rev', rv + 1, 'data', d);
end $$;

-- 點開攤位：完整商品。items = [{ id, k, e, n（每次買到幾個）, qty（GM 供應攤的剩餘庫存）, price, st }]；自己的攤位另外帶成交實得與時間
create or replace function public.stall_view(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    s    jsonb := public._stall_cfg();
    ch   text := public._client() ->> 'ch';
    p    public.profiles;
    st   public.stalls;
    mine boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into st from public.stalls where id = p_id;
    if not found or st.env <> ch then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if st.closed_at is not null or st.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'closed'); end if;
    mine := st.user_id = uid and st.kind = 'player';
    return jsonb_build_object('ok', true, 'id', st.id, 'name', st.name, 'owner', st.owner, 'mine', mine, 'tint', st.tint, 'rent', st.rent,
        'exp', floor(extract(epoch from st.expires_at))::bigint, 'now', floor(extract(epoch from now()) * 1000)::bigint, 'fee', coalesce((s ->> 'fee')::numeric, 5),
        'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'k', i.k, 'e', i.e, 'price', i.price, 'st', i.state)
                || case when i.qty is not null then jsonb_build_object('n', i.n, 'qty', i.qty) when i.u is null then jsonb_build_object('n', i.n) else '{}'::jsonb end
                || case when mine and i.state = 'sold' then jsonb_build_object('net', i.net, 'at', i.sold_at) else '{}'::jsonb end order by i.id)
            from public.stall_items i where i.stall_id = st.id and (i.qty is null or i.state = 'on')), '[]'::jsonb));
end $$;

-- 購買一件商品。p_price = 買家在確認畫面看到的售價（和伺服器的不一樣就不成交）。
-- 回傳 { ok: true, k, e, u, price, rev, data } 或 { ok: false, reason: banned | restart | off | stale | gone | sold | closed | own | price | gold | full | cannot }
create or replace function public.stall_buy(p_item bigint, p_price numeric, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    s     jsonb := public._stall_cfg();
    ch    text := public._client() ->> 'ch';
    p     public.profiles;
    d     jsonb;
    rv    integer;
    sid   bigint;
    st    public.stalls;
    it    public.stall_items;
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    gold  numeric;
    i     integer;
    nu    integer;
    v_fee numeric;
    v_net numeric;
    mid   bigint;
    ref   numeric;
    lft   integer;
    stk   integer;
    room  integer;
    sale  bigint;
    r2    jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._stall_staff(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'staff'); end if; -- 正式市集不開放測試帳號與 GM 交易（見「營運管理中心」）
    -- 鎖的順序固定：買家存檔 → 攤位 → 商品（收攤是 攤位 → 商品，不會互卡）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select i2.stall_id into sid from public.stall_items i2 where i2.id = p_item;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into st from public.stalls where id = sid for update;
    if not found or st.env <> ch then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into it from public.stall_items where id = p_item for update;
    if it.state = 'sold' then return jsonb_build_object('ok', false, 'reason', 'sold'); end if;
    if it.state <> 'on' or st.closed_at is not null or st.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'closed'); end if; -- 到期但還沒收的攤位也不能成交
    if st.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'own'); end if;
    if p_price is null or p_price <> it.price then return jsonb_build_object('ok', false, 'reason', 'price', 'price', it.price); end if;
    if not (c -> 'items') ? it.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    if st.kind = 'gm' then
        -- GM 供應攤：庫存由伺服器建立（不來自任何玩家）；成交金幣全額由系統回收，不進 GM 的資產、不寄所得信、沒有手續費
        if coalesce(it.qty, 0) <= 0 then return jsonb_build_object('ok', false, 'reason', 'sold'); end if;
        gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
        if gold < it.price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
        while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
        stk := (c -> 'stack' ->> it.k)::integer;
        if stk is null then
            select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
            bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
            d := d || jsonb_build_object('bag', bag, 'uid', nu);
        else
            -- 可堆疊的道具：先確認背包放得下全部數量（不放進暫存箱、不折成金幣），放不下就不成交
            room := coalesce((select sum(greatest(stk - case when jsonb_typeof(t.x -> 'n') = 'number' then (t.x ->> 'n')::integer else 1 end, 0)) from jsonb_array_elements(bag) t(x)
                              where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = it.k), 0)
                  + stk * (select count(*) from jsonb_array_elements(bag) t(x) where jsonb_typeof(t.x) = 'null')::integer;
            if room < it.n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            r2 := public._bag_add(d || jsonb_build_object('bag', bag), it.k, it.n, c);
            if coalesce((r2 ->> 'left')::integer, 0) > 0 or coalesce((r2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            d := r2 -> 'd'; nu := null;
        end if;
        d := d || jsonb_build_object('gold', gold - it.price, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        update public.stall_items set qty = qty - 1, sold_n = sold_n + 1, sold_at = now(), state = case when qty - 1 <= 0 then 'sold' else 'on' end where id = it.id;
        insert into public.stall_sales (item_id, stall_id, env, buyer, buyer_u, k, e, n, price) values (it.id, st.id, ch, uid, nu, it.k, it.e, it.n, it.price) returning id into sale;
        if it.qty - 1 <= 0 then
            lft := greatest(st.left_n - 1, 0);
            update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id;
        end if;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'sale', sale, 'price', it.price, 'n', it.n, 'gm', true))));
        perform public._econ(uid, jsonb_build_object('gold_out:gm_stall', it.price, 'gm_stall_n', 1, 'gm_stall|' || it.k, it.n));
        insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_buy', st.user_id,
            jsonb_build_object('stall', st.id, 'item', it.id, 'sale', sale, 'env', ch, 'k', it.k, 'e', it.e, 'n', it.n, 'to_u', nu, 'price', it.price, 'left', it.qty - 1, 'rev', rv + 1));
        return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'n', it.n, 'u', nu, 'price', it.price, 'left', it.qty - 1, 'rev', rv + 1, 'data', d);
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < it.price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    if it.u is null then
        -- v1.9.0 整包的堆疊道具（破碎精華、祝福強化石）：整包都放得進背包才成交（不放暫存箱、不折金幣）
        if not (c -> 'stack') ? it.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        r2 := public._bag_add(d, it.k, it.n, c || '{"box": 0}'::jsonb);
        if coalesce((r2 ->> 'left')::integer, 0) > 0 or coalesce((r2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        nu := null;
        d := (r2 -> 'd') || jsonb_build_object('gold', gold - it.price, 'bagNew', true);
    else
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if; -- 背包沒有空格：不成交、不扣金幣
    -- 買家：扣金幣、裝備進背包（買家自己的新編號，強化等級照舊）
    nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
    d := d || jsonb_build_object('bag', bag, 'uid', nu, 'gold', gold - it.price, 'bagNew', true);
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    if st.sink then
        -- 經營者授權的經濟調控（GM 的一般攤位轉成 GM 供應，見 gm_stall_sink）：成交金幣全額由系統回收，不寄所得給 GM、沒有手續費；
        -- 商品是 GM 原本保管在這裡的那一件（保留原本的識別碼與履歷，不另外生成），買家拿到自己帳號的新識別碼，兩邊的履歷互相指向
        update public.stall_items set state = 'sold', buyer = uid, buyer_u = nu, sold_at = now(), fee = it.price, net = 0 where id = it.id;
        lft := greatest(st.left_n - 1, 0);
        update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id;
        perform public._alog(st.user_id, jsonb_build_array(jsonb_build_object('ev', 'stall_sold', 'k', it.k, 'u', it.u, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'sink', true, 'to', uid, 'to_u', nu))));
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'from', st.user_id, 'from_u', it.u, 'gm', true))));
        perform public._econ(uid, jsonb_build_object('gold_out:gm_stall', it.price, 'gm_stall_n', 1, 'gm_stall|' || it.k, 1));
        insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_buy', st.user_id,
            jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'to_u', nu, 'price', it.price, 'sink', true, 'rev', rv + 1));
        return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'u', nu, 'price', it.price, 'rev', rv + 1, 'data', d);
    end if;
    -- 賣家：售價 − 手續費，用沒有期限的信寄出
    v_fee := floor(it.price * greatest(least(coalesce((s ->> 'fee')::numeric, 5), 100), 0) / 100);
    v_net := it.price - v_fee;
    insert into public.mails (user_id, to_name, sender, title, body, items, kind)
        select st.user_id, (select coalesce(pp.name, sv.data ->> 'name') from public.profiles pp left join public.saves sv on sv.user_id = pp.id where pp.id = st.user_id),
            '奧蘭德市集', '攤位成交通知',
            '你的攤位「' || st.name || '」賣出了 {{item:' || it.k || ':' || it.e || '}}' || case when it.u is null and it.n > 1 then ' ×' || it.n else '' end || E'。\n\n售價　　　　◉ ' || to_char(it.price, 'FM999,999,999,990')
            || E'\n市集手續費　◉ ' || to_char(v_fee, 'FM999,999,999,990') || '（' || coalesce(s ->> 'fee', '5') || E'%）\n實得　　　　◉ ' || to_char(v_net, 'FM999,999,999,990')
            || E'\n\n所得隨這封信寄上，沒有領取期限。',
            case when v_net > 0 then jsonb_build_array(jsonb_build_object('k', 'gold', 'n', v_net)) else '[]'::jsonb end, 'stall'
        returning id into mid;
    update public.stall_items set state = 'sold', buyer = uid, buyer_u = nu, sold_at = now(), fee = v_fee, net = v_net, mail_id = mid where id = it.id;
    lft := greatest(st.left_n - 1, 0);
    update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id; -- 全部賣完就自動收攤，把空地讓出來
    -- 履歷：賣家與買家各一筆，互相指向對方（帳號＋實體編號），GM 可以一路追到最初的取得來源
    perform public._alog(st.user_id, jsonb_build_array(jsonb_build_object('ev', 'stall_sold', 'k', it.k, 'u', it.u, 'e', it.e,
        'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'fee', v_fee, 'net', v_net, 'to', uid, 'to_u', nu, 'mail', mid))));
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
        'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'from', st.user_id, 'from_u', it.u))));
    perform public._econ(uid, jsonb_build_object('gold_out:stall_buy', it.price, 'stall_buy_n', 1, 'stall_fee', v_fee)
        || case when it.u is null then jsonb_build_object('stall_stack|' || it.k, it.n, 'stall_stack_gold|' || it.k, it.price) else jsonb_build_object('stall_sold|q' || coalesce(it.q, 0), 1) end);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_buy', st.user_id,
        jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'n', it.n, 'to_u', nu, 'price', it.price, 'fee', v_fee, 'net', v_net, 'mail', mid, 'rev', rv + 1));
    -- 監控（只記錄，不擋交易、不自動處分）：異常高價、高階裝備低於商人收購價、同一對買賣雙方 24 小時內多次交易
    ref := coalesce((c -> 'shop' -> 'sell' ->> it.k)::numeric, (c -> 'items' -> it.k ->> 'sell')::numeric, 0);
    if it.price >= greatest(coalesce((s ->> 'hi_min')::numeric, 100000), ref * coalesce((s ->> 'hi_x')::numeric, 30)) then
        perform public._flag(uid, 'stall_price', 2, 'i' || it.id, jsonb_build_object('item', it.id, 'stall', st.id, 'seller', st.user_id, 'buyer', uid, 'k', it.k, 'e', it.e, 'price', it.price, 'ref', ref));
    elsif (coalesce(it.q, 0) >= 3 or it.e >= 7) and it.price < ref then
        perform public._flag(st.user_id, 'stall_cheap', 1, 'i' || it.id, jsonb_build_object('item', it.id, 'stall', st.id, 'seller', st.user_id, 'buyer', uid, 'k', it.k, 'e', it.e, 'price', it.price, 'ref', ref));
    end if;
    if (select count(*) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours') >= 5 then
        perform public._flag(uid, 'stall_pair', 1, st.user_id::text || '@' || public._today(), jsonb_build_object('seller', st.user_id, 'buyer', uid,
            'n', (select count(*) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours'),
            'gold', (select sum(x.price) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours')));
    end if;
    return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'u', nu, 'price', it.price, 'rev', rv + 1, 'data', d);
end $$;

-- 主動收攤：沒賣掉的商品用信寄回。回傳 { ok: true, n: 寄回幾件, mail } 或 { ok: false, reason: banned | off | none }
create or replace function public.stall_close() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    s   jsonb := public._stall_cfg();
    ch  text := public._client() ->> 'ch';
    p   public.profiles;
    sid bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態（見「營運管理中心」）
    select t.id into sid from public.stalls t where t.user_id = uid and t.env = ch and t.closed_at is null and t.kind = 'player' for update;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    return jsonb_build_object('ok', true) || public._stall_shut(sid, 'owner', uid);
end $$;

-- ── GM：擺攤交易追蹤。p_user = 只看這位玩家（賣家或買家）；p_env：prod／beta／all
-- 回傳 { cfg, open: 營業中的攤位, rows: 商品與成交紀錄（新的在前）, sales: GM 供應攤的每一筆成交, sum: 最近 7 天的玩家成交與 GM 回收 }
create or replace function public.gm_stalls(p_user uuid default null, p_env text default 'all', p_limit integer default 60, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('cfg', public._stall_cfg() - 'no' - 'road' - 'ell' - 'area' - 'box' - 'road_pts' - 'rg',
        'open', coalesce((select jsonb_agg(x.j order by x.id desc) from (
            select t.id, jsonb_build_object('id', t.id, 'env', t.env, 'kind', t.kind, 'user', t.user_id, 'owner', case when t.kind = 'gm' then t.owner else coalesce(p.name, t.owner) end,
                'by', case when t.kind = 'gm' then p.name end, 'name', t.name, 'x', t.x, 'y', t.y, 'left', t.left_n, 'at', t.opened_at, 'exp', t.expires_at, 'late', t.expires_at <= now(),
                'role', p.role, 'sink', t.sink) as j
            from public.stalls t left join public.profiles p on p.id = t.user_id
            where t.closed_at is null and (p_user is null or t.user_id = p_user) and (coalesce(p_env, 'all') = 'all' or t.env = p_env) order by t.id desc limit 200) x), '[]'::jsonb),
        'rows', coalesce((select jsonb_agg(x.j order by x.ord desc, x.id desc) from (
            select i.id, coalesce(i.sold_at, i.at) as ord, jsonb_build_object('id', i.id, 'stall', i.stall_id, 'sname', t.name, 'kind', t.kind, 'env', i.env, 'st', i.state, 'k', i.k, 'e', i.e, 'q', i.q, 'u', i.u, 'bu', i.buyer_u,
                'n', i.n, 'qty', i.qty, 'sold_n', i.sold_n, 'price', i.price, 'fee', i.fee, 'net', i.net, 'at', i.at, 'sold', i.sold_at, 'why', t.close_why,
                'seller', i.seller, 'sn', case when t.kind = 'gm' then t.owner || '（GM：' || coalesce(ps.name, '?') || '）' else coalesce(ps.name, t.owner) end, 'buyer', i.buyer, 'bn', pb.name, 'mail', i.mail_id,
                'claimed', (select m.claimed_at from public.mails m where m.id = i.mail_id),
                'flag', exists (select 1 from public.asset_flags f where f.kind in ('stall_price', 'stall_cheap') and f.dkey = 'i' || i.id)) as j
            from public.stall_items i join public.stalls t on t.id = i.stall_id left join public.profiles ps on ps.id = i.seller left join public.profiles pb on pb.id = i.buyer
            where (p_user is null or i.seller = p_user or i.buyer = p_user or exists (select 1 from public.stall_sales z where z.item_id = i.id and z.buyer = p_user)) and (coalesce(p_env, 'all') = 'all' or i.env = p_env)
            order by coalesce(i.sold_at, i.at) desc, i.id desc limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb),
        'sales', coalesce((select jsonb_agg(x.j order by x.id desc) from (
            select z.id, jsonb_build_object('id', z.id, 'at', z.at, 'env', z.env, 'stall', z.stall_id, 'item', z.item_id, 'k', z.k, 'e', z.e, 'n', z.n, 'price', z.price,
                'buyer', z.buyer, 'bn', pb.name, 'bu', z.buyer_u) as j
            from public.stall_sales z left join public.profiles pb on pb.id = z.buyer
            where (p_user is null or z.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or z.env = p_env) order by z.id desc limit 200) x), '[]'::jsonb),
        'sum', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(i.price), 0), 'fee', coalesce(sum(i.fee), 0), 'max', coalesce(max(i.price), 0))
            from public.stall_items i where i.state = 'sold' and i.qty is null and i.sold_at > now() - interval '7 days' and (p_user is null or i.seller = p_user or i.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or i.env = p_env))
            || (select jsonb_build_object('gm_n', count(*), 'gm_gold', coalesce(sum(z.price), 0)) from public.stall_sales z
                where z.at > now() - interval '7 days' and (p_user is null or z.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or z.env = p_env)));
end $$;

-- GM 強制收攤（未售商品照常用信寄回攤主；之後要回收就走既有的回收流程——信件與背包都在回收範圍內）
create or replace function public.gm_stall_close(p_id bigint, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    r := public._stall_shut(p_id, 'gm', auth.uid());
    if coalesce((r ->> 'done')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_stall_close', (select t.user_id from public.stalls t where t.id = p_id), jsonb_build_object('stall', p_id, 'note', left(coalesce(p_note, ''), 300)));
    return jsonb_build_object('ok', true) || r;
end $$;

-- 內部（第二版）：附近有沒有營業中的攤位。攤位之間的保留空間是矩形：左右 gx、上下 gy（腳底到腳底），
-- 只限制「別的攤位放在哪」，不擋玩家走路（玩家只和攤位本體碰撞）
create or replace function public._stall_near(p_x integer, p_y integer, p_env text, p_s jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.stalls t where t.env = p_env and t.closed_at is null and t.expires_at > now()
        and abs(t.x - p_x) < coalesce((p_s ->> 'gx')::numeric, 176) and abs(t.y - p_y) < coalesce((p_s ->> 'gy')::numeric, 156))
$$;

-- GM 供應攤（第二版）：GM 用管理權限建立販售庫存（不經過 GM 自己的背包），用來在需要時釋出寶物、回收金幣。
-- 外觀、位置規則、購買介面都和一般攤位相同；成交金幣 100% 由系統回收（不進 GM 的資產、不寄所得信、不收租金與手續費）；
-- 沒賣完的庫存在收攤或到期時作廢，不轉給任何人。販售什麼、多少、什麼價格由營運決定，這裡不預設任何商品。
--   p_owner：攤主顯示名稱（不能和任何玩家的角色名稱相同，避免冒用）；p_hours：營業時數；
--   p_items = [{ k, e（裝備的強化等級）, n（每次買到幾個；可堆疊的道具）, price, qty（庫存：可以賣幾次） }]
-- 回傳 { ok: true, stall, exp } 或 { ok: false, reason: off | name | name_bad | owner | hours | bad | item（k）| price | spot（why）| near }
create or replace function public.gm_stall_open(p_name text, p_owner text, p_x integer, p_y integer, p_tint integer, p_hours numeric, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    s    jsonb := public._stall_cfg();
    ch   text := public._client() ->> 'ch';
    p    public.profiles;
    nm   text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
    ow   text := btrim(regexp_replace(coalesce(nullif(btrim(p_owner), ''), '旅行商人'), '\s+', ' ', 'g'));
    e    jsonb;
    k    text;
    stk  integer;
    en   integer;
    nn   integer;
    qt   integer;
    pr   numeric;
    why  text;
    sid  bigint;
    ex   timestamptz;
    rows jsonb := '[]'::jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into p from public.profiles where id = uid;
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if char_length(nm) not between coalesce((s ->> 'name_min')::integer, 2) and coalesce((s ->> 'name_max')::integer, 12) or nm ~ '[[:cntrl:]<>&"\\]' then return jsonb_build_object('ok', false, 'reason', 'name'); end if;
    if exists (select 1 from public.banned_words b where position(b.word in lower(nm)) > 0 or position(b.word in lower(ow)) > 0) then return jsonb_build_object('ok', false, 'reason', 'name_bad'); end if;
    if char_length(ow) not between 2 and 12 or ow ~ '[[:cntrl:]<>&"\\]'
       or exists (select 1 from public.profiles x where lower(x.name) = lower(ow)) then return jsonb_build_object('ok', false, 'reason', 'owner'); end if; -- 不能冒用任何玩家的角色名稱
    if p_hours is null or p_hours < 0.1 or p_hours > coalesce((s ->> 'gm_hours')::numeric, 720) then return jsonb_build_object('ok', false, 'reason', 'hours'); end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and coalesce((s ->> 'gm_max')::integer, 16) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    for e in select t.x from jsonb_array_elements(p_items) with ordinality t(x, i) order by t.i loop
        if jsonb_typeof(e) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        k := e ->> 'k';
        if k is null or k in ('gold', 'dia') or not (c -> 'items') ? k then return jsonb_build_object('ok', false, 'reason', 'item', 'k', k); end if;
        stk := (c -> 'stack' ->> k)::integer;
        if (e ->> 'price') !~ '^[0-9]{1,12}$' or (e ->> 'qty') !~ '^[0-9]{1,9}$' or coalesce(e ->> 'e', '0') !~ '^[0-9]{1,2}$' or coalesce(e ->> 'n', '1') !~ '^[0-9]{1,9}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        pr := (e ->> 'price')::numeric; qt := (e ->> 'qty')::integer; en := coalesce((e ->> 'e')::integer, 0); nn := coalesce((e ->> 'n')::integer, 1);
        if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
        if qt < 1 or qt > coalesce((s ->> 'gm_qty')::integer, 9999) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if stk is null then -- 裝備：一次一件，可以指定強化等級
            if nn <> 1 or en > 15 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        else -- 可堆疊的道具：一次 n 個（不超過一格的堆疊上限），沒有強化等級
            if en <> 0 or nn < 1 or nn > stk then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        end if;
        rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'e', en, 'n', nn, 'qty', qt, 'price', pr, 'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0)));
    end loop;
    why := public._stall_spot(p_x, p_y, s);
    if why is not null then return jsonb_build_object('ok', false, 'reason', 'spot', 'why', why); end if;
    perform pg_advisory_xact_lock(hashtext('ol_stall_' || ch)); -- 和玩家開張同一個排隊
    if public._stall_near(p_x, p_y, ch, s) then return jsonb_build_object('ok', false, 'reason', 'near'); end if;
    ex := now() + make_interval(mins => round(p_hours * 60)::integer);
    insert into public.stalls (env, user_id, owner, name, x, y, tint, rent, left_n, expires_at, kind)
        values (ch, uid, ow, nm, p_x, p_y, case when coalesce(p_tint, 0) between 0 and coalesce((s ->> 'tints')::integer, 6) - 1 then coalesce(p_tint, 0) else 0 end, 0, jsonb_array_length(rows), ex, 'gm')
        returning id into sid;
    insert into public.stall_items (stall_id, env, seller, k, u, e, q, price, n, qty)
        select sid, ch, uid, t.x ->> 'k', null, (t.x ->> 'e')::smallint, (t.x ->> 'q')::smallint, (t.x ->> 'price')::numeric, (t.x ->> 'n')::integer, (t.x ->> 'qty')::integer
        from jsonb_array_elements(rows) with ordinality t(x, i) order by t.i;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_open', null,
        jsonb_build_object('stall', sid, 'env', ch, 'name', nm, 'owner', ow, 'x', p_x, 'y', p_y, 'exp', ex, 'items', rows));
    perform public._econ(uid, jsonb_build_object('gm_stall_open', 1));
    return jsonb_build_object('ok', true, 'stall', sid, 'exp', floor(extract(epoch from ex))::bigint);
end $$;

revoke execute on function public._stall_cfg(), public._stall_on(text, jsonb), public._stall_spot(integer, integer, jsonb), public._stall_shut(bigint, text, uuid), public._stall_sweep(uuid, integer), public._stall_near(integer, integer, text, jsonb),
    public.stall_list(boolean), public.stall_open(text, integer, integer, integer, jsonb, integer), public.stall_view(bigint), public.stall_buy(bigint, numeric, integer), public.stall_close(),
    public.gm_stalls(uuid, text, integer, integer), public.gm_stall_close(bigint, text), public.gm_stall_open(text, text, integer, integer, integer, numeric, jsonb) from public, anon, authenticated;
grant execute on function public.stall_list(boolean), public.stall_open(text, integer, integer, integer, jsonb, integer), public.stall_view(bigint), public.stall_buy(bigint, numeric, integer), public.stall_close(),
    public.gm_stalls(uuid, text, integer, integer), public.gm_stall_close(bigint, text), public.gm_stall_open(text, text, integer, integer, integer, numeric, jsonb) to authenticated;

-- ═══════════════════════════ 營運管理中心（2026-12-08，GM 營運管理優化） ═══════════════════════════
-- 盤點與規劃：AI自我開發/GM管理優化/GM管理盤點與規劃報告-2026-12-08.md；日常營運流程：AI自我開發/營運管理Skill/SKILL.md
-- 1. 營運狀態（game_config 'ops'）：正常營運／局部功能暫停／全服緊急維護。由伺服器強制執行（_ops_gate），不是只隱藏用戶端按鈕。
--    { prod: { mode: normal|emergency, pause: [功能…], msg, since, emg_at, by, at, reason }, beta: { … } }
--    功能：dungeon 新副本入場／market 玩家市場（開攤、購買、收攤）／enhance 強化／mail 信件領取／shop 商店買賣／dg:<副本> 指定副本入場
--    正式站的狀態套用到所有請求（共用資料庫，而且用戶端的站別標頭可以偽造）；Beta 的狀態只另外加在 Beta 的請求上——在 Beta 測試緊急功能不會影響正式站。
--    全服緊急維護：一般玩家與 GM 的遊戲操作（存檔、出征、掉落、結算、補領、強化、信件、商店、倉庫、市場…）一律拒絕；GM 管理函式（gm_*）照常可用。
--    切換與交易、結算不會交錯：受管制的請求先取得共用的交易鎖，切換時取得獨占鎖——切換會等進行中的請求完成，之後的請求都看到新的狀態。
insert into public.game_config (k, v) values ('ops', '{"prod":{"mode":"normal","pause":[]},"beta":{"mode":"normal","pause":[]}}'::jsonb) on conflict (k) do nothing;

-- 2. 重大營運事件與通知佇列。異常（asset_flags）是「某位玩家的資產或行為」，營運事件是「整個遊戲的營運」：緊急維護、功能暫停、經濟調控、設定變更、重大事故、需要經營者決策的事。
--    notify：none 不通知／digest 納入營運摘要／decide 需要經營者決策（主動通知）／urgent 重大事故或緊急止損（立即通知）
--    nstate：none／pending 等待送出／sent 已送達（外部通道回報成功才算）／failed 送出失敗（會重試）。目前尚未串接外部通道：pending 不代表經營者已經知道。
create table if not exists public.ops_events (
    id         bigint generated always as identity primary key,
    at         timestamptz not null default now(),
    last_at    timestamptz not null default now(),
    site       text not null default 'all',
    kind       text not null,
    sev        smallint not null default 1,        -- 1 一般 2 注意 3 重大 4 緊急
    title      text not null,
    detail     jsonb,
    dkey       text,                               -- 去重：同一個 dkey 只有一列，重複發生累加 n
    n          integer not null default 1,
    actor      uuid,
    actor_kind text not null default 'gm',         -- gm／ai／tool／system
    state      text not null default 'open' check (state in ('open', 'watch', 'closed')),
    note       text,
    handled_by uuid,
    handled_at timestamptz,
    notify     text not null default 'none' check (notify in ('none', 'digest', 'decide', 'urgent')),
    nstate     text not null default 'none' check (nstate in ('none', 'pending', 'sent', 'failed')),
    ntries     smallint not null default 0,
    nsent_at   timestamptz,
    nerr       text
);
create unique index if not exists ops_events_dkey on public.ops_events (dkey) where dkey is not null;
create index if not exists ops_events_open on public.ops_events (state, sev desc, last_at desc);
create index if not exists ops_events_notify on public.ops_events (nstate, at) where nstate in ('pending', 'failed');
alter table public.ops_events enable row level security;
revoke all on public.ops_events from anon, authenticated;

-- 3. 設定變更紀錄：game_config 的每一次變更（掉寶表、經濟設定、市場、營運狀態、監控門檻…）都留下修改前後、操作者、原因、站別。
--    原因與操作者類別由呼叫的函式用 set_config('ol.reason' / 'ol.actor', …, true) 帶進來；SQL Editor 直接改的記為 tool。觀戰密鑰（spec）不記錄內容。
create table if not exists public.config_log (
    id         bigint generated always as identity primary key,
    at         timestamptz not null default now(),
    k          text not null,
    old_v      jsonb,
    new_v      jsonb,
    actor      uuid,
    actor_kind text,
    reason     text,
    site       text
);
create index if not exists config_log_k on public.config_log (k, at desc);
alter table public.config_log enable row level security;
revoke all on public.config_log from anon, authenticated;
create or replace function public._cfg_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare k text := coalesce(new.k, old.k);
begin
    if k = 'spec' then return null; end if;
    if tg_op = 'UPDATE' and (case when jsonb_typeof(old.v) = 'object' then old.v - 'scan_at' - 'scan_n' else old.v end) is not distinct from (case when jsonb_typeof(new.v) = 'object' then new.v - 'scan_at' - 'scan_n' else new.v end) then return null; end if; -- 掃描時間不算設定變更
    begin
        insert into public.config_log (k, old_v, new_v, actor, actor_kind, reason, site)
            values (k, case when tg_op <> 'INSERT' then old.v end, case when tg_op <> 'DELETE' then new.v end, auth.uid(),
                    coalesce(nullif(current_setting('ol.actor', true), ''), case when auth.uid() is null then 'tool' else 'gm' end),
                    nullif(current_setting('ol.reason', true), ''), public._client() ->> 'ch');
    exception when others then null;
    end;
    return null;
end $$;
drop trigger if exists game_config_log on public.game_config;
create trigger game_config_log after insert or update or delete on public.game_config for each row execute function public._cfg_log();

-- 4. 每場的結束方式與每位玩家每天的遊玩摘要（在既有的結算請求裡順手寫，不增加網路請求）
--    runs.outcome：win 通關／dead 陣亡／retreat 撤退／restart 重啟中斷／emg 緊急維護中斷（只承認伺服器紀錄）／claim 斷線或關閉網頁後補領／void 沒有任何紀錄就結束／end 舊版用戶端（沒有回報結束方式）
--    沒有結算的場次（settled_at null）超過 2 小時，在報表裡算「未回來結算」：戰利品留著，玩家下次登入時補領（run_claim），不發未達成的通關獎勵。
--    play_day：一位玩家一天（台灣時間）一列；play_s 是伺服器採用的遊玩秒數（不超過開場到結算的實際時間）；oc = 各結束方式的場數；dg = { 副本@難度: [場數, 通關, 秒數, 金幣] }；cls = { 職業: 場數 }
alter table public.runs add column if not exists outcome text;
alter table public.runs add column if not exists play_s integer;
create index if not exists runs_open on public.runs (started_at) where settled_at is null;
create table if not exists public.play_day (
    day     date not null,
    user_id uuid not null,
    env     text not null default 'prod',
    role    text,
    runs    integer not null default 0,
    wins    integer not null default 0,
    play_s  integer not null default 0,
    gold    numeric not null default 0,
    kills   integer not null default 0,
    oc      jsonb not null default '{}'::jsonb,
    dg      jsonb not null default '{}'::jsonb,
    cls     jsonb not null default '{}'::jsonb,
    primary key (day, user_id, env)
);
create index if not exists play_day_user on public.play_day (user_id, day desc);
alter table public.play_day enable row level security;
revoke all on public.play_day from anon, authenticated;

-- 5. GM 的一般攤位轉成 GM 供應（經營者授權的經濟調控）：成交金幣全額回收（stall_buy 的 sink 分支）
alter table public.stalls add column if not exists sink boolean not null default false;
create index if not exists audit_log_act on public.audit_log (action, at desc);
create index if not exists audit_log_target on public.audit_log (target, at desc);

-- ── 營運狀態
create or replace function public._ops_now(p_ch text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    o  jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'ops'), '{}'::jsonb);
    ch text := coalesce(p_ch, public._client() ->> 'ch');
    p  jsonb;
    b  jsonb;
    pe boolean;
    be boolean;
    mt jsonb;
begin
    p := coalesce(o -> 'prod', '{}'::jsonb);
    b := case when ch = 'beta' then coalesce(o -> 'beta', '{}'::jsonb) else '{}'::jsonb end;
    pe := coalesce(p ->> 'mode', '') = 'emergency'; be := coalesce(b ->> 'mode', '') = 'emergency';
    mt := public._maint_now(ch);
    -- v1.18.2：emg = 全服緊急維護；maint = 進行中的停機維護（{ id, site, since, eta, reason, msg }）。
    --   停機維護時 mode 也回 emergency：v1.18.2 之前的舊版用戶端因此顯示維護畫面（新版用戶端看 emg／maint 分辨兩者）。伺服器的判斷看 emg 與 maint（_ops_gate），不看 mode。
    return jsonb_build_object('mode', case when pe or be or mt is not null then 'emergency' else 'normal' end, 'emg', pe or be, 'maint', mt,
        'pause', coalesce((select jsonb_agg(z.x order by z.x) from (
            select jsonb_array_elements_text(case when jsonb_typeof(p -> 'pause') = 'array' then p -> 'pause' else '[]'::jsonb end) x
            union select jsonb_array_elements_text(case when jsonb_typeof(b -> 'pause') = 'array' then b -> 'pause' else '[]'::jsonb end)) z), '[]'::jsonb),
        'msg', case when pe then p ->> 'msg' when be then b ->> 'msg' when mt is not null then coalesce(nullif(mt ->> 'msg', ''), mt ->> 'reason') else coalesce(nullif(p ->> 'msg', ''), b ->> 'msg') end,
        'since', case when pe then p -> 'since' when be then b -> 'since' when mt is not null then to_jsonb(to_timestamp((mt ->> 'since')::bigint / 1000.0)) end,
        'site', case when pe then 'prod' when be then 'beta' else mt ->> 'site' end);
end $$;
-- 最近一次全服緊急維護開始的時間（正式站；Beta 的請求另外看 Beta 的）。之前開始、之後才結算的場次只承認伺服器紀錄（run_settle）
create or replace function public._ops_emg_at() returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare o jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'ops'), '{}'::jsonb);
begin
    return nullif(greatest(coalesce((o -> 'prod' ->> 'emg_at')::timestamptz, '-infinity'::timestamptz),
        case when public._client() ->> 'ch' = 'beta' then coalesce((o -> 'beta' ->> 'emg_at')::timestamptz, '-infinity'::timestamptz) else '-infinity'::timestamptz end), '-infinity'::timestamptz);
end $$;
-- 受管制的操作先呼叫這個：回傳 null = 可以；emergency = 全服緊急維護；maint = 停機維護中（v1.18.2）；paused = 這項功能（或這個副本）暫停中。
-- 先取得共用的交易鎖（和 gm_ops_set、gm_maint_end 的獨占鎖互斥），再讀狀態：切換進行中送來的請求會等切換完成，用新的狀態判斷。
-- p_feat（v1.18.2 起每個呼叫的地方都有名字，可以個別暫停）：
--   dungeon 出征／raid 團本入場／market 市場／enhance 強化（含祝福強化與合成）／shop 商店／mail 領信／soul 招魂（招魂、融合、招魂幡）／wh 倉庫／job 轉職書與回溯
--   ／voice 語音／chat 聊天／rename 改名／quest 任務獎勵／play 戰鬥中的掉落與轉盤／test 測試補給
--   ／name 第一次取名、newchar 第一份存檔（2026-12-16：停機維護中一般玩家不能建立角色）
--   save 存檔／settle 結算（一般副本、團本）／claim 補領：停機維護中照常（玩家被擋在維護畫面外，這三種只是把維護開始前的進度與戰利品收好）；全服緊急維護一律擋。
-- 停機維護擋一般玩家，不擋 GM（GM 在維護期間進遊戲驗證）；全服緊急維護連 GM 的遊戲操作也擋（GM 管理函式 gm_* 不經過這裡）。
create or replace function public._ops_gate(p_feat text, p_dg text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare o jsonb;
begin
    perform public._seat_chk(p_feat); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段 → 例外 'moved'（見「單一操作權」）
    perform pg_advisory_xact_lock_shared(7742001);
    o := public._ops_now(null);
    if coalesce((o ->> 'emg')::boolean, false) then return 'emergency'; end if;
    if jsonb_typeof(o -> 'maint') = 'object' and coalesce(p_feat, '') not in ('save', 'settle', 'claim') and not public.is_gm() then return 'maint'; end if;
    if p_feat is not null and (o -> 'pause') ? p_feat then return 'paused'; end if;
    if p_dg is not null and (o -> 'pause') ? ('dg:' || p_dg) then return 'paused'; end if;
    return null;
end $$;
-- 這項功能現在被擋住了嗎（唯讀查詢用，不取交易鎖；和 _ops_gate 同一套規則）
create or replace function public._ops_off(p_feat text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare o jsonb := public._ops_now(null);
begin
    return coalesce((o ->> 'emg')::boolean, false) or (jsonb_typeof(o -> 'maint') = 'object' and not public.is_gm()) or (p_feat is not null and (o -> 'pause') ? p_feat);
end $$;
-- 正式市集不開放給測試帳號與 GM 交易（開一般攤位、購買）：測試補給與 GM 帳號裡的測試資源不能透過市場流進玩家經濟。
-- GM 的寶物供應走 GM 供應攤（gm_stall_open）或經營者授權轉換的攤位（gm_stall_sink），成交金幣全額回收。設定 stall.staff = true 可以開放（由經營者決定）。
create or replace function public._stall_staff(p_role text, p_s jsonb) returns boolean
language sql stable set search_path = '' as $$
    select (public._client() ->> 'ch') = 'prod' and coalesce(p_role, 'player') in ('gm', 'tester') and not coalesce((p_s ->> 'staff')::boolean, false)
$$;

-- 用戶端查詢營運狀態（不用登入；restart_state 也會帶著，平常不必另外呼叫）
create or replace function public.ops_state() returns jsonb
language sql stable security definer set search_path = '' as $$ select public._ops_now(null) $$;

-- ── 經濟統計口徑（GM 經濟頁、營運總覽、經濟健康檢查共用同一份；改口徑只改這裡）
--   faucet 產出（副本、商人收購、用戶端回報…）／sink 回收（強化、商店、藥水、轉盤、擺攤租金、成交手續費、GM 供應成交）
--   xfer 玩家之間的流通（擺攤成交本金：買家付出、賣家領到所得，不是產出也不是消耗）／gm 經營者發放（GM 郵件：補償、贈送、活動）
--   test 開發測試資源（測試補給，只有 Beta）／other 不是金幣的指標
create or replace function public._econ_kind(p_m text) returns text
language sql immutable set search_path = '' as $$
    select case
        when p_m in ('gold_out:stall_buy', 'gold_in:stall') then 'xfer'
        when p_m = 'gold_in:supply' then 'test'
        when p_m = 'gold_in:mail' then 'gm'
        when p_m in ('stall_fee', 'wheel_in:gold') then 'sink'
        when p_m like 'gold_in:%' then 'faucet'
        when p_m like 'nbpack_out:%' then 'faucet' -- T-I09：新手階段禮包發出的道具
        when p_m like 'gold_out:%' then 'sink'
        else 'other' end
$$;

-- ── 每場的結束方式＋每日遊玩摘要（run_settle、run_claim 呼叫；寫入失敗不影響結算）
create or replace function public._play_note(p_uid uuid, p_r public.runs, p_oc text, p_secs integer, p_sum jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    k  text := p_r.dungeon || '@' || p_r.diff;
    cl text := coalesce(nullif(p_r.cls, ''), '?');
    w  integer := case when p_oc = 'win' then 1 else 0 end;
    s  integer := greatest(least(coalesce(p_secs, 0), floor(extract(epoch from now() - p_r.started_at))::integer + 60), 0);
    g  numeric := coalesce((p_sum ->> 'gold')::numeric, 0) + coalesce((p_sum ->> 'clear')::numeric, 0) + coalesce((p_sum ->> 'first')::numeric, 0);
    kl integer := greatest(coalesce((p_sum ->> 'mobs')::integer, 0), 0);
begin
    begin
        update public.runs set outcome = coalesce(outcome, p_oc), play_s = s where id = p_r.id;
        insert into public.play_day as x (day, user_id, env, role, runs, wins, play_s, gold, kills, oc, dg, cls)
            values ((now() at time zone 'Asia/Taipei')::date, p_uid, public._client() ->> 'ch', (select pp.role from public.profiles pp where pp.id = p_uid), 1, w, s, g, kl,
                    jsonb_build_object(p_oc, 1), jsonb_build_object(k, jsonb_build_array(1, w, s, g)), jsonb_build_object(cl, 1))
            on conflict (day, user_id, env) do update set runs = x.runs + 1, wins = x.wins + excluded.wins, play_s = x.play_s + excluded.play_s, gold = x.gold + excluded.gold, kills = x.kills + excluded.kills,
                oc = x.oc || jsonb_build_object(p_oc, coalesce((x.oc ->> p_oc)::integer, 0) + 1),
                dg = x.dg || jsonb_build_object(k, jsonb_build_array(coalesce((x.dg -> k ->> 0)::integer, 0) + 1, coalesce((x.dg -> k ->> 1)::integer, 0) + excluded.wins,
                    coalesce((x.dg -> k ->> 2)::integer, 0) + excluded.play_s, coalesce((x.dg -> k ->> 3)::numeric, 0) + excluded.gold)),
                cls = x.cls || jsonb_build_object(cl, coalesce((x.cls ->> cl)::integer, 0) + 1);
    exception when others then null;
    end;
end $$;

-- ── 營運事件（內部）：同一個 dkey 合併（累加 n、重新打開、提高嚴重度）；需要通知的進入通知佇列（同一事件 6 小時內已送達就不重送）
create or replace function public._event(p_kind text, p_sev integer, p_title text, p_detail jsonb, p_dkey text, p_notify text, p_site text, p_actor_kind text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    nt  text := case when p_notify in ('digest', 'decide', 'urgent') then p_notify else 'none' end;
    eid bigint;
begin
    insert into public.ops_events as x (site, kind, sev, title, detail, dkey, actor, actor_kind, notify, nstate)
        values (coalesce(p_site, 'all'), p_kind, least(greatest(coalesce(p_sev, 1), 1), 4), left(p_title, 120), p_detail, p_dkey, auth.uid(), coalesce(p_actor_kind, 'gm'), nt,
                case when nt in ('decide', 'urgent') then 'pending' else 'none' end)
        on conflict (dkey) where dkey is not null do update set n = x.n + 1, last_at = now(), detail = excluded.detail, sev = greatest(x.sev, excluded.sev), title = excluded.title,
            state = case when x.state = 'closed' then 'open' else x.state end,
            notify = case when excluded.notify = 'urgent' or x.notify = 'urgent' then 'urgent' when excluded.notify = 'decide' or x.notify = 'decide' then 'decide' else excluded.notify end,
            nstate = case when excluded.nstate = 'none' then x.nstate when x.nstate = 'sent' and x.nsent_at > now() - interval '6 hours' then 'sent' else 'pending' end
        returning id into eid;
    return eid;
end $$;

-- ── GM：營運狀態
create or replace function public.gm_ops_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('now', now(), 'ops', (select gc.v from public.game_config gc where gc.k = 'ops'),
        'feats', '["dungeon","raid","market","enhance","shop","mail","soul","wh","job","voice","chat","hunt"]'::jsonb, -- v1.18.2：可以個別暫停的功能（順序＝畫面上的順序）
        'maint', jsonb_build_object('prod', public._maint_row('prod'), 'beta', public._maint_row('beta')), -- v1.18.2：進行中或下一次的停機維護
        'rs_prod', coalesce((select (gc.v ->> 'prod')::boolean from public.game_config gc where gc.k = 'restart'), false),
        'rules', jsonb_build_object('assets', (select jsonb_build_object('lucky', gc.v -> 'lucky', 'q3_hi', gc.v -> 'q3_hi', 'q4_hi', gc.v -> 'q4_hi', 'gold_hi', gc.v -> 'gold_hi', 'keep_days', gc.v -> 'keep_days', 'rule_ver', coalesce(gc.v -> 'rule_ver', '1'::jsonb)) from public.game_config gc where gc.k = 'assets'),
            'stall', (select jsonb_build_object('hi_min', gc.v -> 'hi_min', 'hi_x', gc.v -> 'hi_x') from public.game_config gc where gc.k = 'stall')),
        'dgs', coalesce((select jsonb_agg(x.k order by x.k) from jsonb_object_keys(coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb)) x(k)), '[]'::jsonb),
        'runs', (select jsonb_build_object('open', count(*), 'live', count(*) filter (where r.started_at > now() - interval '2 hours')) from public.runs r where r.settled_at is null),
        'events', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (select e.id, e.at, e.site, e.kind, e.sev, e.title, e.detail, e.nstate, coalesce(p.name, e.actor_kind) as by
            from public.ops_events e left join public.profiles p on p.id = e.actor where e.kind in ('emergency', 'resume', 'pause', 'maint') order by e.id desc limit 20) z), '[]'::jsonb));
end $$;

-- GM：切換營運狀態。p_site = prod／beta／all；p_mode = normal／emergency；p_pause = 暫停的功能 ["market", "dg:goblin", …]；p_msg = 給玩家的說明（300 字內）；p_reason = 原因（必填，留在事件與設定變更紀錄）
--   解除全服緊急維護：p_check = { cause: 原因已排除或受影響功能保持暫停, consistency: 已完成資產一致性檢查, versions: 受影響版本已處理, settle: 待處理結算有安全處理方式 } 都要是 true。
--   v1.18.2：每項暫停記下開始時間（pause_at）；恢復領信／市場、解除緊急維護時，把被擋住的時間補回戰利品寄存信的領取期限與攤位營業時間（_ops_shift）；
--     開始暫停語音或進入緊急維護時，把該站的語音房間關掉（已經在房間裡的人也離開；之後拿不到進房憑證）。
--   回傳 { ok, ops, event, safety: 解除時當下的高風險系統安全項目數（只提供判斷，不阻擋）, shift } 或 { ok: false, reason: bad | reason | pause | check }
--   目前只有 GM（人類）能呼叫；未來 AI 的緊急止損權限另外授權，不經過這個函式擴張。
create or replace function public.gm_ops_set(p_site text, p_mode text, p_pause jsonb, p_msg text, p_reason text, p_check jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    o     jsonb;
    o0    jsonb;
    sites text[];
    s     text;
    ps    jsonb := '[]'::jsonb;
    pa    jsonb;
    x     text;
    leave boolean := false;
    enter boolean := false;
    nw    jsonb;
    sf    integer;
    eid   bigint;
    kd    text;
    sh    jsonb := '{}'::jsonb;
    vc    jsonb := '[]'::jsonb;
    rk    text;
    dgs   jsonb := coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_site not in ('prod', 'beta', 'all') or p_mode is null or p_mode not in ('normal', 'emergency') or char_length(coalesce(p_msg, '')) > 300 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    if p_pause is not null and jsonb_typeof(p_pause) <> 'array' then return jsonb_build_object('ok', false, 'reason', 'pause'); end if;
    for x in select distinct t.v from jsonb_array_elements_text(coalesce(p_pause, '[]'::jsonb)) t(v) order by 1 loop
        if not (x in ('dungeon', 'raid', 'market', 'enhance', 'shop', 'mail', 'soul', 'wh', 'job', 'voice', 'chat') or (x like 'dg:%' and dgs ? substr(x, 4))) then return jsonb_build_object('ok', false, 'reason', 'pause', 'k', x); end if;
        ps := ps || to_jsonb(x);
    end loop;
    sites := case p_site when 'all' then array['prod', 'beta'] else array[p_site] end;
    perform pg_advisory_xact_lock(7742001); -- 等進行中的受管制請求（共用鎖）都完成；切換之後的請求都用新的狀態判斷
    select gc.v into o from public.game_config gc where gc.k = 'ops' for update;
    o := coalesce(o, '{}'::jsonb); o0 := o;
    foreach s in array sites loop
        if coalesce(o -> s ->> 'mode', 'normal') = 'emergency' and p_mode = 'normal' then leave := true; end if;
        if coalesce(o -> s ->> 'mode', 'normal') <> 'emergency' and p_mode = 'emergency' then enter := true; end if;
    end loop;
    if leave and not (coalesce((p_check ->> 'cause')::boolean, false) and coalesce((p_check ->> 'consistency')::boolean, false)
                      and coalesce((p_check ->> 'versions')::boolean, false) and coalesce((p_check ->> 'settle')::boolean, false)) then
        return jsonb_build_object('ok', false, 'reason', 'check');
    end if;
    if leave then select count(*) into sf from public._asset_check() a where a.sev >= 3; end if;
    foreach s in array sites loop
        -- 每項暫停的開始時間：原本就暫停的保留原來的時間，新暫停的記現在
        pa := coalesce((select jsonb_object_agg(t.v, coalesce(o -> s -> 'pause_at' -> t.v, to_jsonb(now()))) from jsonb_array_elements_text(ps) t(v)), '{}'::jsonb);
        nw := jsonb_build_object('mode', p_mode, 'pause', ps, 'pause_at', pa, 'msg', btrim(coalesce(p_msg, '')), 'by', uid, 'at', now(), 'reason', btrim(p_reason));
        if p_mode = 'emergency' then
            nw := nw || jsonb_build_object('since', coalesce(case when o -> s ->> 'mode' = 'emergency' then o -> s -> 'since' end, to_jsonb(now())),
                                           'emg_at', coalesce(case when o -> s ->> 'mode' = 'emergency' then o -> s -> 'emg_at' end, to_jsonb(now())));
        elsif o -> s ? 'emg_at' then nw := nw || jsonb_build_object('emg_at', o -> s -> 'emg_at');
        end if;
        o := jsonb_set(o, array[s], nw, true);
    end loop;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    update public.game_config set v = o, updated_at = now() where k = 'ops';
    -- 恢復：補回被擋住的時間（設定已經更新，_ops_shift 看得到「現在還有沒有其他原因擋著」）
    foreach s in array sites loop
        if coalesce(o0 -> s ->> 'mode', 'normal') = 'emergency' and p_mode = 'normal' then
            sh := sh || jsonb_build_object(s || ':emg', public._ops_shift(s, (o0 -> s ->> 'since')::timestamptz, array['mail', 'market']));
        end if;
        foreach x in array array['mail', 'market'] loop
            if jsonb_typeof(o0 -> s -> 'pause') = 'array' and (o0 -> s -> 'pause') ? x and not ps ? x then
                sh := sh || jsonb_build_object(s || ':' || x, public._ops_shift(s, coalesce((o0 -> s -> 'pause_at' ->> x)::timestamptz, (o0 -> s ->> 'at')::timestamptz), array[x]));
            end if;
        end loop;
        -- 語音：開始暫停或進入緊急維護時關掉房間（正式站的狀態也擋 Beta 的請求，所以兩站的房間都關）
        if (ps ? 'voice' and not coalesce((o0 -> s -> 'pause') ? 'voice', false)) or (p_mode = 'emergency' and coalesce(o0 -> s ->> 'mode', 'normal') <> 'emergency') then
            for x in select unnest(case when s = 'prod' then array['prod', 'beta'] else array['beta'] end) loop
                for rk in select jsonb_object_keys(coalesce(public._voice_cfg() -> 'rooms', '{}'::jsonb)) loop
                    vc := vc || to_jsonb(public._voice_lk(x, rk) || ':' || coalesce(public._voice_api('DeleteRoom', public._voice_lk(x, rk), jsonb_build_object('room', public._voice_lk(x, rk)))::text, 'nokey'));
                    update public.voice_rooms vr set n = 0, ps = '[]'::jsonb, at = now(), rq = null, rq_at = null where vr.env = x and vr.room = rk;
                end loop;
            end loop;
        end if;
    end loop;
    kd := case when enter then 'emergency' when leave then 'resume' else 'pause' end;
    eid := public._event(kd, case kd when 'emergency' then 4 when 'resume' then 2 else 3 end,
        case kd when 'emergency' then '全服緊急維護' when 'resume' then '解除全服緊急維護' else case when jsonb_array_length(ps) > 0 then '局部功能暫停：' || (select string_agg(t.v, '、') from jsonb_array_elements_text(ps) t(v)) else '局部功能恢復' end end
            || '（' || case p_site when 'all' then '正式＋Beta' when 'prod' then '正式站' else 'Beta' end || '）',
        jsonb_build_object('site', p_site, 'mode', p_mode, 'pause', ps, 'msg', p_msg, 'reason', btrim(p_reason), 'before', (select jsonb_object_agg(t, o0 -> t) from unnest(sites) t), 'check', p_check, 'safety_high', sf,
            'open_runs', (select count(*) from public.runs r where r.settled_at is null and r.started_at > now() - interval '2 hours'), 'shift', sh, 'voice', vc),
        null, case kd when 'resume' then 'digest' else 'urgent' end, p_site, 'gm');
    insert into public.audit_log (actor, action, target, detail) values (uid, 'ops_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'pause', ps, 'reason', btrim(p_reason), 'event', eid, 'check', p_check, 'shift', sh, 'voice', vc));
    return jsonb_build_object('ok', true, 'ops', o, 'event', eid, 'safety', sf, 'shift', sh);
end $$;

-- ── GM：營運總覽（唯讀；不寫快照、不清理任何資料）
--   玩家活躍的定義（伺服器沒有即時在線資料：大廳連線走公開的 MQTT 中繼，不經過資料庫）：
--     login_*：profiles.last_seen（開啟遊戲、載入帳號的時間；之後遊玩不會更新）／save_*：saves.updated_at（最後一次有進度寫入）／runs.live：2 小時內開始、還沒結算的場次
create or replace function public.gm_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    d0 date := (now() at time zone 'Asia/Taipei')::date;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('now', now(), 'day', d0,
        'ops', (select gc.v from public.game_config gc where gc.k = 'ops'),
        'players', (select jsonb_build_object('total', count(*), 'player', count(*) filter (where p.role = 'player'), 'guest', count(*) filter (where p.guest), 'banned', count(*) filter (where p.banned),
                'new_24h', count(*) filter (where p.created_at > now() - interval '24 hours'), 'new_7d', count(*) filter (where p.created_at > now() - interval '7 days'),
                'login_1h', count(*) filter (where p.last_seen > now() - interval '1 hour'), 'login_24h', count(*) filter (where p.last_seen > now() - interval '24 hours'), 'login_7d', count(*) filter (where p.last_seen > now() - interval '7 days'))
            from public.profiles p),
        'saves', (select jsonb_build_object('save_15m', count(*) filter (where s.updated_at > now() - interval '15 minutes'), 'save_24h', count(*) filter (where s.updated_at > now() - interval '24 hours')) from public.saves s),
        'runs', (select jsonb_build_object('live', count(*) filter (where r.settled_at is null and r.started_at > now() - interval '2 hours'), 'stuck', count(*) filter (where r.settled_at is null and r.started_at <= now() - interval '2 hours'),
                'start_1h', count(*) filter (where r.started_at > now() - interval '1 hour'), 'start_24h', count(*) filter (where r.started_at > now() - interval '24 hours'),
                'oc_24h', (select coalesce(jsonb_object_agg(z.oc, z.n), '{}'::jsonb) from (select coalesce(r2.outcome, '（未記錄）') oc, count(*) n from public.runs r2 where r2.settled_at > now() - interval '24 hours' group by 1) z))
            from public.runs r),
        'econ', coalesce((select jsonb_agg(to_jsonb(z) order by z.day desc) from (
            select ed.day, sum(ed.v) filter (where public._econ_kind(ed.m) = 'faucet') as faucet, sum(ed.v) filter (where public._econ_kind(ed.m) = 'sink') as sink,
                   sum(ed.v) filter (where ed.m = 'gold_out:stall_buy') as trade, sum(ed.v) filter (where public._econ_kind(ed.m) = 'gm') as gm,
                   sum(ed.v) filter (where ed.m = 'gold_out:gm_stall') as gm_supply, sum(ed.v) filter (where ed.m = 'runs') as runs
            from public.econ_daily ed where ed.day > d0 - 3 and ed.env = 'prod' and ed.role = 'player' group by ed.day) z), '[]'::jsonb),
        'hold', (select jsonb_build_object('day', es.day, 'at', es.at, 'gold', es.v -> 'player' -> 'gold', 'n', es.v -> 'player' -> 'n') from public.econ_snap es order by es.day desc limit 1),
        'market', jsonb_build_object(
            'open', coalesce((select jsonb_object_agg(z.k, z.n) from (select st.env || ':' || case when st.kind = 'gm' then 'gm' when st.sink then 'sink' else 'player' end as k, count(*) n
                from public.stalls st where st.closed_at is null and st.expires_at > now() group by 1) z), '{}'::jsonb),
            'sold_24h', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(i.price), 0)) from public.stall_items i where i.env = 'prod' and i.state = 'sold' and i.qty is null and i.sold_at > now() - interval '24 hours'),
            'gm_24h', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(x.price), 0)) from public.stall_sales x where x.env = 'prod' and x.at > now() - interval '24 hours')),
        'bugs', jsonb_build_object('open', (select count(*) from public.bug_reports b where b.state = 'open'),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'title', b.title, 'name', b.name, 'at', b.created_at) order by b.id desc) from (select * from public.bug_reports b2 where b2.state = 'open' order by b2.id desc limit 5) b), '[]'::jsonb)),
        'flags', jsonb_build_object('open', coalesce((select jsonb_object_agg(z.sev, z.n) from (select f.sev, count(*) n from public.asset_flags f where f.state = 'open' group by 1) z), '{}'::jsonb),
            'watch', (select count(*) from public.asset_flags f where f.state = 'watch'),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind, 'sev', f.sev, 'n', f.n, 'name', p.name, 'last', f.last_at) order by f.sev desc, f.last_at desc)
                from (select * from public.asset_flags f2 where f2.state = 'open' order by f2.sev desc, f2.last_at desc limit 6) f left join public.profiles p on p.id = f.user_id), '[]'::jsonb)),
        'events', jsonb_build_object('open', (select count(*) from public.ops_events e where e.state <> 'closed'),
            'unsent', (select count(*) from public.ops_events e where e.nstate in ('pending', 'failed')),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'at', e.last_at, 'kind', e.kind, 'sev', e.sev, 'title', e.title, 'notify', e.notify, 'nstate', e.nstate, 'state', e.state) order by e.sev desc, e.last_at desc)
                from (select * from public.ops_events e2 where e2.state <> 'closed' order by e2.sev desc, e2.last_at desc limit 8) e), '[]'::jsonb)),
        'restart', coalesce((select jsonb_agg(jsonb_build_object('ch', r.ch, 'at', r.at, 'reason', r.reason) order by r.at) from public.restarts r where r.cancelled_at is null and r.at > now()), '[]'::jsonb),
        'scan', (select jsonb_build_object('at', gc.v -> 'scan_at', 'n', gc.v -> 'scan_n') from public.game_config gc where gc.k = 'assets'),
        'upkeep', (select max(a.at) from public.audit_log a where a.action = 'gm_upkeep'),
        'db_mb', pg_database_size(current_database()) / 1048576);
end $$;

-- ── GM：異常的唯讀檢查／例行整理
-- 唯讀檢查：目前所有符合判定的項目（不寫任何資料）。new = 還沒有記在異常紀錄裡的
create or replace function public.gm_check() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return (with a as (select * from public._asset_check()),
        b as (select a.*, not exists (select 1 from public.asset_flags f where f.user_id is not distinct from a.user_id and f.kind = a.kind and f.dkey = a.dkey) as fresh,
                     (select f.state from public.asset_flags f where f.user_id is not distinct from a.user_id and f.kind = a.kind and f.dkey = a.dkey) as st from a)
        select jsonb_build_object('now', now(),
            'kinds', coalesce((select jsonb_object_agg(z.kind, jsonb_build_object('sev', z.sev, 'n', z.n, 'new', z.nw)) from (select b.kind, max(b.sev) sev, count(*) n, count(*) filter (where b.fresh) nw from b group by b.kind) z), '{}'::jsonb),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('user', y.user_id, 'name', p.name, 'role', p.role, 'kind', y.kind, 'sev', y.sev, 'dkey', y.dkey, 'detail', y.detail, 'new', y.fresh, 'state', y.st) order by y.sev desc, y.fresh desc)
                from (select * from b order by b.sev desc, b.fresh desc limit 200) y left join public.profiles p on p.id = y.user_id), '[]'::jsonb)));
end $$;
-- 例行整理：逾期寄存信的附件、到期攤位收攤（這兩件在玩家打開信箱／市場時也會順便做）；p_prune = true 時另外執行保留期限清理（_asset_prune）
create or replace function public.gm_upkeep(p_prune boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare res jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    res := jsonb_build_object('expired', public._mail_expire(null), 'stalls', public._stall_sweep(null, 500));
    if coalesce(p_prune, false) then res := res || jsonb_build_object('pruned', public._asset_prune()); end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_upkeep', null, res);
    return res || jsonb_build_object('ok', true);
end $$;

-- ── GM：營運事件
create or replace function public.gm_events(p_state text default 'open', p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return coalesce((select jsonb_agg(to_jsonb(z) order by z.sev desc, z.last_at desc) from (
        select e.id, e.at, e.last_at, e.site, e.kind, e.sev, e.title, e.detail, e.n, e.state, e.note, e.notify, e.nstate, e.ntries, e.nsent_at, e.nerr, e.actor_kind, coalesce(p.name, e.actor_kind) as by, h.name as hby, e.handled_at
        from public.ops_events e left join public.profiles p on p.id = e.actor left join public.profiles h on h.id = e.handled_by
        where coalesce(p_state, 'open') = 'all' or (coalesce(p_state, 'open') = 'open' and e.state <> 'closed') or e.state = p_state
        order by e.sev desc, e.last_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) z), '[]'::jsonb);
end $$;
create or replace function public.gm_event_set(p_id bigint, p_state text, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.ops_events;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_state is null or p_state not in ('open', 'watch', 'closed') or char_length(coalesce(p_note, '')) > 500 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    update public.ops_events set state = p_state, note = nullif(btrim(coalesce(p_note, '')), ''), handled_by = auth.uid(), handled_at = now() where id = p_id returning * into e;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'event_set', null, jsonb_build_object('id', p_id, 'state', p_state, 'note', e.note));
    return jsonb_build_object('ok', true);
end $$;
-- GM 手動記錄營運事件（例：經營者授權的經濟調控、需要決策的事、事故紀錄）。p_kind = econ_control／incident／decision／note
create or replace function public.gm_event_add(p_kind text, p_sev integer, p_title text, p_detail jsonb, p_notify text default 'none', p_dkey text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare eid bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_kind is null or p_kind not in ('econ_control', 'incident', 'decision', 'note') or char_length(btrim(coalesce(p_title, ''))) not between 2 and 120
       or (p_detail is not null and jsonb_typeof(p_detail) <> 'object') or coalesce(p_notify, 'none') not in ('none', 'digest', 'decide', 'urgent') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    eid := public._event(p_kind, p_sev, btrim(p_title), p_detail, nullif(btrim(coalesce(p_dkey, '')), ''), p_notify, 'all', 'gm');
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'event_add', null, jsonb_build_object('id', eid, 'kind', p_kind, 'title', btrim(p_title)));
    return jsonb_build_object('ok', true, 'id', eid);
end $$;

-- ── GM：操作履歷（audit_log）與設定變更紀錄（config_log）
create or replace function public.gm_audit(p_action text default null, p_user uuid default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object(
        'actions', coalesce((select jsonb_object_agg(z.action, z.n) from (select a.action, count(*) n from public.audit_log a group by 1) z), '{}'::jsonb),
        'rows', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (
            select a.id, a.at, a.action, a.actor, coalesce(pa.name, case when a.actor is null then '（工具／SQL）' end) as actor_name, pa.role as actor_role, a.target, pt.name as target_name, a.detail
            from public.audit_log a left join public.profiles pa on pa.id = a.actor left join public.profiles pt on pt.id = a.target
            where (p_action is null or p_action = '' or a.action = p_action) and (p_user is null or a.actor = p_user or a.target = p_user)
            order by a.id desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) z), '[]'::jsonb));
end $$;
-- 設定變更：每一筆列出改了哪些鍵（小的值附上前後內容；大的值只給大小，例如掉寶表）
create or replace function public.gm_cfg_log(p_k text default null, p_limit integer default 30, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (
        select l.id, l.at, l.k, l.actor_kind, coalesce(p.name, l.actor_kind) as by, l.reason, l.site,
            (select jsonb_object_agg(kk.key, jsonb_build_object('old', case when length(coalesce(l.old_v -> kk.key, 'null'::jsonb)::text) <= 300 then l.old_v -> kk.key else to_jsonb('（' || length((l.old_v -> kk.key)::text) || ' 字元）') end,
                                                               'new', case when length(coalesce(l.new_v -> kk.key, 'null'::jsonb)::text) <= 300 then l.new_v -> kk.key else to_jsonb('（' || length((l.new_v -> kk.key)::text) || ' 字元）') end))
             from (select key from jsonb_each(case when jsonb_typeof(l.old_v) = 'object' then l.old_v else '{}'::jsonb end) union select key from jsonb_each(case when jsonb_typeof(l.new_v) = 'object' then l.new_v else '{}'::jsonb end)) kk
             where (l.old_v -> kk.key) is distinct from (l.new_v -> kk.key)) as diff,
            case when jsonb_typeof(l.new_v) is distinct from 'object' or jsonb_typeof(l.old_v) is distinct from 'object' then jsonb_build_object('old', case when length(coalesce(l.old_v, 'null'::jsonb)::text) <= 300 then l.old_v end, 'new', case when length(coalesce(l.new_v, 'null'::jsonb)::text) <= 300 then l.new_v end) end as raw
        from public.config_log l left join public.profiles p on p.id = l.actor
        where p_k is null or p_k = '' or l.k = p_k
        order by l.id desc limit least(greatest(coalesce(p_limit, 30), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) z), '[]'::jsonb);
end $$;

-- ── GM：玩家檔案（資產、裝備來源、未領信件、攤位保管等用 gm_assets；這裡補場次、遊玩摘要、交易、BUG 回報、GM 郵件、管理履歷）
create or replace function public.gm_player(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if not exists (select 1 from public.profiles where id = p_user) then raise exception 'no such player' using errcode = '22023'; end if;
    return jsonb_build_object(
        'email', (select u.email from auth.users u where u.id = p_user),
        'runs', coalesce((select jsonb_agg(to_jsonb(z) order by z.at desc) from (select r.id, r.dungeon dg, r.diff, r.cls, r.started_at as at, r.settled_at, r.outcome, r.play_s, r.lords, r.elites, jsonb_array_length(r.loot) loot
            from public.runs r where r.user_id = p_user order by r.started_at desc limit 20) z), '[]'::jsonb),
        'days', coalesce((select jsonb_agg(to_jsonb(z) order by z.day desc) from (select pd.day, pd.env, pd.runs, pd.wins, pd.play_s, pd.gold, pd.kills, pd.oc, pd.dg, pd.cls from public.play_day pd where pd.user_id = p_user order by pd.day desc limit 21) z), '[]'::jsonb),
        'trades', coalesce((select jsonb_agg(to_jsonb(z) order by z.at desc) from (
            select coalesce(i.sold_at, i.at) as at, case when i.seller = p_user then 'sell' else 'buy' end side, i.state, i.env, i.k, i.u, i.e, i.q, i.price, i.fee, i.net, i.stall_id stall,
                   (select pp.name from public.profiles pp where pp.id = case when i.seller = p_user then i.buyer else i.seller end) as other
            from public.stall_items i where (i.seller = p_user or i.buyer = p_user) and i.qty is null
            union all
            select x.at, 'buy_gm', 'sold', x.env, x.k, x.buyer_u, x.e, null, x.price, null, null, x.stall_id, 'GM 供應' from public.stall_sales x where x.buyer = p_user
            order by 1 desc limit 40) z), '[]'::jsonb),
        'bugs', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'title', b.title, 'state', b.state, 'at', b.created_at, 'reply', b.reply) order by b.id desc) from public.bug_reports b where b.user_id = p_user), '[]'::jsonb),
        'gm_mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'at', m.created_at, 'title', m.title, 'items', m.items, 'claimed', m.claimed_at, 'batch', m.batch_id) order by m.id desc)
            from (select * from public.mails m2 where m2.user_id = p_user and m2.batch_id is not null order by m2.id desc limit 30) m), '[]'::jsonb),
        'audit', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (select a.id, a.at, a.action, coalesce(pa.name, '（工具／SQL）') actor, a.detail from public.audit_log a left join public.profiles pa on pa.id = a.actor
            where a.target = p_user and a.actor is distinct from p_user order by a.id desc limit 30) z), '[]'::jsonb));
end $$;

-- ── GM：把 GM 帳號自己的一般攤位轉成 GM 供應（經營者授權的經濟調控）
--   商品不動（同一件、原本的識別碼、強化等級、履歷），只改成交後的金幣去向：之後的成交全額由系統回收，不寄所得給 GM。
--   已經成交、GM 還沒領的所得信：p_sink_mails = true 時一起作廢（金幣不進 GM 的資產，記為 GM 供應回收）；已領的不動。已完成的交易本身不撤銷。
--   只能轉換 GM 自己（角色 gm）的攤位；同時記一筆營運事件（經濟調控）。回傳 { ok, stall, on, sold, mails } 或 { ok: false, reason: gone | owner | done | reason }
create or replace function public.gm_stall_sink(p_id bigint, p_reason text, p_sink_mails boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    st  public.stalls;
    non integer;
    nsd integer;
    nm  integer := 0;
    gm  numeric := 0;
    r   record;
    eid bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    select * into st from public.stalls where id = p_id for update; -- 和購買同一個鎖（攤位），轉換前後的成交不會交錯
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if st.kind <> 'player' or not exists (select 1 from public.profiles pf where pf.id = st.user_id and pf.role = 'gm') then return jsonb_build_object('ok', false, 'reason', 'owner'); end if;
    if st.sink then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    update public.stalls set sink = true where id = p_id;
    select count(*) filter (where i.state = 'on'), count(*) filter (where i.state = 'sold') into non, nsd from public.stall_items i where i.stall_id = p_id;
    if coalesce(p_sink_mails, true) then
        for r in select i.id, i.buyer, i.net, m.id as mid from public.stall_items i join public.mails m on m.id = i.mail_id
                 where i.stall_id = p_id and i.state = 'sold' and m.claimed_at is null and m.deleted_at is null for update of m loop
            update public.mails set deleted_at = now(), body = body || E'\n\n（經營者授權的經濟調控：這筆所得由系統回收）' where id = r.mid;
            perform public._econ(r.buyer, jsonb_build_object('gold_out:gm_stall', coalesce(r.net, 0)));
            nm := nm + 1; gm := gm + coalesce(r.net, 0);
        end loop;
    end if;
    eid := public._event('econ_control', 2, '經營者授權的經濟調控：攤位 #' || p_id || ' 轉為 GM 供應（成交金幣全額回收）',
        jsonb_build_object('stall', p_id, 'env', st.env, 'name', st.name, 'on', non, 'sold', nsd, 'mails', nm, 'mail_gold', gm, 'reason', btrim(p_reason),
            'items', (select jsonb_agg(jsonb_build_object('item', i.id, 'k', i.k, 'u', i.u, 'e', i.e, 'q', i.q, 'price', i.price, 'state', i.state) order by i.id) from public.stall_items i where i.stall_id = p_id)),
        'stall_sink:' || p_id, 'digest', st.env, 'gm');
    insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_sink', st.user_id, jsonb_build_object('stall', p_id, 'env', st.env, 'on', non, 'sold', nsd, 'mails', nm, 'mail_gold', gm, 'reason', btrim(p_reason), 'event', eid));
    return jsonb_build_object('ok', true, 'stall', p_id, 'on', non, 'sold', nsd, 'mails', nm, 'mail_gold', gm, 'event', eid);
end $$;

-- ── 可演進的營運監控門檻（不是固定的系統安全規則）：只能改白名單裡的監控門檻，不能碰經濟數值、掉寶、權限或安全規則。
--   每次修改：版本 +1、修改前後與原因寫進 config_log（觸發器）與營運事件。AI 從 SQL Editor／服務端呼叫 _rule_set(…, 'ai')；GM 從介面呼叫 gm_rule_set。
--   assets：lucky（24 小時紫裝以上件數）、q3_hi／q4_hi（持有紫／紅裝件數）、gold_hi（持有金幣）、keep_days（白綠裝履歷保留天數，最少 30）
--   stall：hi_min／hi_x（成交價異常高：不低於 hi_min，且是商人收購價的 hi_x 倍以上）
create or replace function public._rule_set(p_k text, p_patch jsonb, p_reason text, p_actor text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    allow text[] := case p_k when 'assets' then array['lucky', 'q3_hi', 'q4_hi', 'gold_hi', 'keep_days'] when 'stall' then array['hi_min', 'hi_x'] end;
    o     jsonb;
    n     jsonb;
    x     record;
begin
    if allow is null or p_patch is null or jsonb_typeof(p_patch) <> 'object' or (select count(*) from jsonb_object_keys(p_patch)) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    for x in select * from jsonb_each(p_patch) loop
        if not (x.key = any(allow)) or jsonb_typeof(x.value) <> 'number' or (x.value #>> '{}')::numeric <= 0 or (x.key = 'keep_days' and (x.value #>> '{}')::numeric < 30) then
            return jsonb_build_object('ok', false, 'reason', 'field', 'k', x.key);
        end if;
    end loop;
    select gc.v into o from public.game_config gc where gc.k = p_k for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    n := o || p_patch || case when p_k = 'assets' then jsonb_build_object('rule_ver', coalesce((o ->> 'rule_ver')::integer, 1) + 1) else '{}'::jsonb end;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', coalesce(p_actor, 'gm'), true);
    update public.game_config set v = n, updated_at = now() where k = p_k;
    perform public._event('config', 1, '監控門檻調整：' || p_k || ' ' || (select string_agg(kk || ' ' || coalesce(o ->> kk, '—') || '→' || (p_patch ->> kk), '、') from jsonb_object_keys(p_patch) kk),
        jsonb_build_object('k', p_k, 'before', (select jsonb_object_agg(kk, o -> kk) from jsonb_object_keys(p_patch) kk), 'after', p_patch, 'reason', btrim(p_reason)), null, 'digest', 'all', coalesce(p_actor, 'gm'));
    return jsonb_build_object('ok', true, 'before', (select jsonb_object_agg(kk, o -> kk) from jsonb_object_keys(p_patch) kk), 'after', p_patch, 'ver', n -> 'rule_ver');
end $$;
create or replace function public.gm_rule_set(p_k text, p_patch jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return public._rule_set(p_k, p_patch, p_reason, 'gm');
end $$;

-- ── 通知佇列（給未來的外部通知程式，用 service_role 呼叫；一般帳號與 GM 都不能呼叫）。
--   取出待送的通知（pending／failed 且重試次數 < 8），送出後回報結果：成功才記 sent；失敗記錯誤、累加次數。目前還沒有串接任何外部通道。
create or replace function public.ops_notify_pending(p_limit integer default 20) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_agg(to_jsonb(z) order by z.sev desc, z.at), '[]'::jsonb) from (
        select e.id, e.at, e.last_at, e.site, e.kind, e.sev, e.title, e.detail, e.n, e.notify, e.nstate, e.ntries from public.ops_events e
        where e.nstate in ('pending', 'failed') and e.ntries < 8 order by e.sev desc, e.at limit least(greatest(coalesce(p_limit, 20), 1), 100)) z
$$;
create or replace function public.ops_notify_mark(p_id bigint, p_ok boolean, p_err text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    update public.ops_events set nstate = case when p_ok then 'sent' else 'failed' end, ntries = ntries + 1, nsent_at = case when p_ok then now() else nsent_at end, nerr = case when p_ok then null else left(p_err, 300) end where id = p_id;
    return jsonb_build_object('ok', found);
end $$;

revoke execute on function public._cfg_log(), public._ops_now(text), public._ops_emg_at(), public._ops_gate(text, text), public._ops_off(text), public._stall_staff(text, jsonb), public._econ_kind(text),
    public._play_note(uuid, public.runs, text, integer, jsonb), public._event(text, integer, text, jsonb, text, text, text, text), public._rule_set(text, jsonb, text, text),
    public.ops_notify_pending(integer), public.ops_notify_mark(bigint, boolean, text),
    public.ops_state(), public.gm_ops_get(), public.gm_ops_set(text, text, jsonb, text, text, jsonb), public.gm_overview(), public.gm_check(), public.gm_upkeep(boolean),
    public.gm_events(text, integer, integer), public.gm_event_set(bigint, text, text), public.gm_event_add(text, integer, text, jsonb, text, text),
    public.gm_audit(text, uuid, integer, integer), public.gm_cfg_log(text, integer, integer), public.gm_player(uuid), public.gm_stall_sink(bigint, text, boolean), public.gm_rule_set(text, jsonb, text)
    from public, anon, authenticated;
grant execute on function public.ops_state() to anon, authenticated;
grant execute on function public.gm_ops_get(), public.gm_ops_set(text, text, jsonb, text, text, jsonb), public.gm_overview(), public.gm_check(), public.gm_upkeep(boolean),
    public.gm_events(text, integer, integer), public.gm_event_set(bigint, text, text), public.gm_event_add(text, integer, text, jsonb, text, text),
    public.gm_audit(text, uuid, integer, integer), public.gm_cfg_log(text, integer, integer), public.gm_player(uuid), public.gm_stall_sink(bigint, text, boolean), public.gm_rule_set(text, jsonb, text) to authenticated;
grant execute on function public.ops_notify_pending(integer), public.ops_notify_mark(bigint, boolean, text) to service_role;

-- ───────────────────────── 任務（新手冒險引導「冒險者的第一步」） ─────────────────────────
-- 任務的流程、對白與教學進度都在用戶端（src/quest.js；進度記在存檔的 q 欄位，跟著帳號走，換裝置、訪客綁定 Google 都還在）。
-- 伺服器只管「一次性獎勵」：quest_claim 驗證條件、發放、記下 quest_log，每個帳號每個任務只發一次（主鍵擋重複）。
-- 新手教學是一次性的：沒有重新體驗。quest_log 是永久紀錄（領過的獎勵、主動跳過 q = 'skip'），換職業、綁定 Google、換裝置、清快取、重新登入、重複呼叫都領不到第二次；
-- 跳過之後不能再領任何任務獎勵；功能開放之前就存在的帳號（since）不補發。
--   設定 game_config 'quest'：
--     on   開放對象，依站別 {"prod": "off", "beta": "tester"}（正式公開時把 prod 改成 "all"）
--     since 各站開放的時間 {"beta": "…"}：帳號建立時間早於它的是既有玩家，不補發（reason old）。沒有設定的站別一律不發——正式公開時要同時寫入 since.prod。
--     q    { 任務代號: { pre 前置任務（要先領過）, need 伺服器驗證的條件（run 有一場已結算且打了 secs 秒以上的副本／enh 身上或背包有強化 +1 以上的裝備）,
--                        gold 金幣, give [[道具, 數量], …]（"@weapon" = 目前職業的白色基礎武器，見 wp） } }
--     wp   各職業的基礎武器
--   獎勵由經營者決定；改數量只改這份設定，不必改程式。背包放不下就不發（reason full），不寄信、不折金幣。
--   quest_log 同時是新手里程碑（營運分析、之後的邀請碼「有效遊玩」判定）：nb3 = 打完第一場副本、nb5 = 完成基礎教學。
create table if not exists public.quest_log (
    user_id uuid not null references auth.users (id) on delete cascade,
    q       text not null,
    env     text not null default 'prod',
    at      timestamptz not null default now(),
    got     jsonb,
    primary key (user_id, q)
);
create index if not exists quest_log_at on public.quest_log (at);
alter table public.quest_log enable row level security;
revoke all on public.quest_log from anon, authenticated;
insert into public.game_config (k, v) values ('quest', '{"on":{"prod":"off","beta":"tester"},"since":{"beta":"2026-12-08T10:47:00+00:00"},"wp":{"knight":"w_sword1","mage":"w_staff1","archer":"w_bow1","swordsman":"w_blade1"},"q":{"nb1":{"gold":200,"nov0":true},"nb3":{"pre":"nb1","need":"run","secs":20,"gold":300},"nb4":{"pre":"nb3","give":[["jobbook",1]]},"nb5":{"pre":"nb4","need":"enh","gold":500}}}'::jsonb)
    on conflict (k) do nothing;
update public.game_config set v = v || '{"since":{"beta":"2026-12-08T10:47:00+00:00"}}'::jsonb where k = 'quest' and not v ? 'since'; -- 第一版（有重新體驗）已經建立的設定補上 since

-- 這個請求能不能領任務獎勵（角色＋來自哪個站）
create or replace function public._quest_on(p_role text, p_q jsonb) returns boolean
language sql stable set search_path = '' as $$
    with c as (select coalesce(case when jsonb_typeof(p_q -> 'on') = 'object' then p_q -> 'on' ->> (public._client() ->> 'ch') else p_q ->> 'on' end, 'off') as o)
    select coalesce(c.o = 'all' or (c.o = 'tester' and p_role in ('tester', 'gm')), false) from c
$$;

-- 領取任務獎勵。p_rev = 用戶端手上的存檔版本（先把待上傳的進度送出再呼叫）。
-- 回傳 { ok: true, rev, data, gold, got: [[道具, 數量], …] } 或 { ok: false, reason: banned | restart | ops | off | old | noquest | stale | done | pre | need | full }
create or replace function public.quest_claim(p_q text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    qc   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'quest'), '{}'::jsonb);
    qd   jsonb;
    d    jsonb;
    rv   integer;
    it   jsonb;
    k    text;
    n    integer;
    res  jsonb;
    gold numeric;
    got  jsonb := '[]'::jsonb;
    alog jsonb := '[]'::jsonb;
    econ jsonb := '{}'::jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('quest', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if c is null or not public._quest_on(p.role, qc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 功能開放之前就存在的帳號是既有玩家：不補發新手獎勵（since 沒設定的站別一律不發）
    if p.created_at < coalesce((qc -> 'since' ->> (public._client() ->> 'ch'))::timestamptz, 'infinity'::timestamptz) then return jsonb_build_object('ok', false, 'reason', 'old'); end if;
    qd := coalesce(case when public._client() ->> 'ch' = 'beta' and public._nbpack_on(uid, p.role, coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb)) then qc -> 'qbeta' -> p_q end, qc -> 'q' -> p_q); -- T-I09：Beta 上看得到新手禮包的帳號才用新的任務獎勵（qbeta），其他帳號照舊（新手武器＋補給箱），正式上線時併回 q
    if p_q is null or jsonb_typeof(qd) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'noquest'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if exists (select 1 from public.quest_log l where l.user_id = uid and l.q in (p_q, 'skip')) then return jsonb_build_object('ok', false, 'reason', 'done'); end if; -- 領過了，或已經主動跳過教學（永久結束）
    if qd ? 'pre' and not exists (select 1 from public.quest_log l where l.user_id = uid and l.q = qd ->> 'pre') then return jsonb_build_object('ok', false, 'reason', 'pre'); end if;
    -- 伺服器驗證的條件：run = 真的打過一場（場次紀錄只留幾天，所以每日遊玩摘要也算）；enh = 目前擁有強化過的裝備
    if qd ->> 'need' = 'run' and not exists (select 1 from public.runs r where r.user_id = uid and r.settled_at is not null
            and coalesce(r.play_s, floor(extract(epoch from r.settled_at - r.started_at))::integer) >= coalesce((qd ->> 'secs')::integer, 0))
        and not exists (select 1 from public.play_day pd where pd.user_id = uid and pd.runs > 0 and pd.play_s >= coalesce((qd ->> 'secs')::integer, 0)) then
        return jsonb_build_object('ok', false, 'reason', 'need');
    end if;
    if qd ->> 'need' = 'enh' and not exists (select 1 from public._inv_all(d) t(x) where jsonb_typeof(t.x -> 'e') = 'number' and (t.x ->> 'e')::numeric >= 1) then
        return jsonb_build_object('ok', false, 'reason', 'need');
    end if;
    -- 發放：全部放得進背包才發（不進暫存箱、不寄信、不折金幣）
    for it in select t.x from jsonb_array_elements(case when jsonb_typeof(qd -> 'give') = 'array' then qd -> 'give' else '[]'::jsonb end) with ordinality t(x, i) order by t.i loop
        k := it ->> 0; n := greatest(coalesce((it ->> 1)::integer, 1), 1);
        if k = '@weapon' then k := coalesce(qc -> 'wp' ->> coalesce(d ->> 'cls', 'knight'), qc -> 'wp' ->> 'knight'); end if;
        continue when k is null or not ((c -> 'items') ? k or (c -> 'stack') ? k);
        res := public._bag_add(d, k, n, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := res -> 'd';
        got := got || jsonb_build_array(jsonb_build_array(k, n));
        if (c -> 'items' -> k) ? 'sell' then alog := alog || jsonb_build_array(jsonb_build_object('k', k, 'ev', 'quest', 'u', d -> 'uid', 'ref', jsonb_build_object('q', p_q))); end if; -- 裝備一次發一件：識別碼就是剛配出來的 uid
        econ := econ || jsonb_build_object(case when k = 'stone' then 'stone_in|quest' else 'quest_out:' || k || '|' || p_q end, n);
    end loop;
    gold := greatest(coalesce((qd ->> 'gold')::numeric, 0), 0);
    if qd ? 'nov0' and exists (select 1 from public.nbpack_credit nr where nr.user_id = uid and nr.box) then gold := 0; end if; -- T-I09：領過舊補給箱（◉200）的帳號，nb1 不再發 ◉200
    if gold > 0 then
        d := d || jsonb_build_object('gold', (case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end) + gold);
        econ := econ || jsonb_build_object('gold_in:quest|' || p_q, gold);
    end if;
    if jsonb_array_length(got) > 0 then d := d || jsonb_build_object('bagNew', true); end if;
    insert into public.quest_log (user_id, q, env, got) values (uid, p_q, public._client() ->> 'ch', jsonb_build_object('gold', gold, 'items', got));
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, alog);
    perform public._econ(uid, econ || jsonb_build_object('quest|' || p_q, 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'gold', gold, 'got', got);
end $$;

-- 主動跳過新手教學：留下永久紀錄，之後不能再領任何新手任務獎勵（已經領到的留著）。不動存檔；可重複呼叫。
create or replace function public.quest_skip() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    qc  jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'quest'), '{}'::jsonb);
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._quest_on(p.role, qc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    insert into public.quest_log (user_id, q, env) values (uid, 'skip', public._client() ->> 'ch') on conflict (user_id, q) do nothing;
    return jsonb_build_object('ok', true);
end $$;

revoke execute on function public._quest_on(text, jsonb), public.quest_claim(text, integer), public.quest_skip() from public, anon, authenticated;
grant execute on function public.quest_claim(text, integer), public.quest_skip() to authenticated;

-- ───────────────────────── 新手階段禮包（T-I09，2026-12-18） ─────────────────────────
-- 取代一次性的「初心者補給箱＋治癒藥水」：一轉 JOB 等級（四個一轉職業取最高）到 1／5／10／15／20 各領一次，錯過可以補領、可以跳著領。
-- 每個帳號每一階一筆 nbpack_log（主鍵擋重複）；換職業、二轉、回溯沙漏、換裝置、訪客綁定 Google 都不會讓已領的階段重新可領。
-- 等級只看雲端存檔的 job.*.lv（由伺服器結算，_job_guard 擋用戶端改動）。內容與自選候選只在設定 game_config 'nbpack'：
--   on  開放對象，依站別 {"prod": "off"|"all", "beta": "tester"}　st { 階: { give [[道具, 數量], …], pick [可自選的裝備代號] } }
--   credit_at 既有帳號的「舊補給額度」快照完成的時間（_nbpack_credit_fill 只跑一次）
-- 禮包裝備帶實體標記 nb: 1（新手綁定）：不能擺攤（stall_open）、賣給商人只值 ◉1（shop_sell）、強化碎裂不留破碎精華（enhance_bless／bless_t_enh），
--   存檔上拿掉 nb 會被裝備守恆以雲端為準補回（_gear_sig 含 nb）。強化、祝福強化、覺醒、穿戴、倉庫照常。
-- 既有玩家：已經從舊制度拿到的治癒藥水（nbpack_credit，只用伺服器紀錄判定）與任務強化石（quest_log 實際紀錄）從 Lv.1 起依序抵扣，扣到 0 為止。
create table if not exists public.nbpack_log (
    user_id uuid not null references auth.users (id) on delete cascade,
    stage   integer not null,
    env     text not null default 'prod',
    at      timestamptz not null default now(),
    lv      integer not null,
    pick    text,
    got     jsonb not null,  -- { items: [[道具, 數量], …], u: [裝備識別碼], ded: { 道具: 抵扣數量 } }
    primary key (user_id, stage)
);
create index if not exists nbpack_log_at on public.nbpack_log (at);
alter table public.nbpack_log enable row level security;
revoke all on public.nbpack_log from anon, authenticated;
-- 舊「初心者補給」實際拿到的份量（抵扣用）。src：證據來源
--   v110 = 2026-12-06 v1.1.0 之前領的（備份 bak_v110 已有領取標記；那時補給箱沒有附藥水）
--   backup = 存檔備份與存檔時間把領取時間夾在同一個版本內　potions = 領取前後的藥水增量判定　unknown = 證據不足，按較少的份量（對玩家有利）
--   live = 補給發放當下由 save_put 記錄（設定 pot.gift 的實際值）
create table if not exists public.nbpack_credit (
    user_id uuid primary key references auth.users (id) on delete cascade,
    pot     jsonb not null default '{}'::jsonb, -- { pot_r: n, pot_o: n, pot_w: n }
    box     boolean not null default true,      -- 拿過補給箱（◉200）：nb1 的 ◉200 不再發
    src     text not null,
    at      timestamptz not null default now()
);
alter table public.nbpack_credit enable row level security;
revoke all on public.nbpack_credit from anon, authenticated;
insert into public.game_config (k, v) values ('nbpack', '{"on":{"prod":"off","beta":"tester"},"st":{
  "1":{"give":[["pot_r",1000],["pot_o",50],["pot_w",10],["stone",10],["tfscroll",10]],"pick":["w_sword2","w_staff2","w_bow2","w_blade2"]},
  "5":{"give":[["pot_r",800],["pot_o",75],["pot_w",20],["stone",10],["tfscroll",10],["w_body2",1]]},
  "10":{"give":[["pot_r",600],["pot_o",100],["pot_w",30],["stone",10],["tfscroll",10]],"pick":["g_sword1","c_sword1","g_sword1b","g_staff1","c_staff1","c_staff1b","g_bow1","c_bow1","c_bow1b","g_blade1","c_blade1","g_blade1b"]},
  "15":{"give":[["pot_r",400],["pot_o",125],["pot_w",50],["stone",10],["tfscroll",10],["c_legs1",1]]},
  "20":{"give":[["pot_r",200],["pot_o",150],["pot_w",90],["stone",10],["tfscroll",10]],"pick":["g_sword2","c_sword2","g_staff2","c_staff2","g_bow2","c_bow2","g_blade2","c_blade2"]}},
  "oldgift":{"e1":{"pot_r":200},"e2":{"pot_r":3000,"pot_o":500,"pot_w":200}}}'::jsonb)
    on conflict (k) do nothing;

-- 一轉 JOB 最高等級（雲端存檔）
create or replace function public._nbpack_lv(p_d jsonb) returns integer
language sql immutable set search_path = '' as $$
    select greatest(1, coalesce(max(floor((p_d -> 'job' -> c ->> 'lv')::numeric)::integer), 1))
    from unnest(array['knight', 'mage', 'archer', 'swordsman']) c
    where jsonb_typeof(p_d -> 'job' -> c -> 'lv') = 'number'
$$;

-- 這個帳號還沒抵扣完的舊額度 { 道具: 數量 }（舊補給藥水＋任務強化石 − 已抵扣），每次重新計算
create or replace function public._nbpack_left(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    with cr as (
        select t.k, sum(t.n)::integer as n from (
            select e.key as k, case when jsonb_typeof(e.value) = 'number' then greatest(floor((e.value #>> '{}')::numeric)::integer, 0) else 0 end as n
                from public.nbpack_credit c, jsonb_each(c.pot) e where c.user_id = p_uid
            union all
            select 'stone', coalesce((it ->> 1)::integer, 0) from public.quest_log l, jsonb_array_elements(case when jsonb_typeof(l.got -> 'items') = 'array' then l.got -> 'items' else '[]'::jsonb end) it
                where l.user_id = p_uid and it ->> 0 = 'stone'
            union all
            select e.key, -coalesce((e.value #>> '{}')::integer, 0) from public.nbpack_log g, jsonb_each(case when jsonb_typeof(g.got -> 'ded') = 'object' then g.got -> 'ded' else '{}'::jsonb end) e
                where g.user_id = p_uid
        ) t group by t.k)
    select coalesce(jsonb_object_agg(k, n) filter (where n > 0), '{}'::jsonb) from cr
$$;

-- 用戶端顯示用（account_bootstrap 一起回傳，不另外發請求）：{ on, lv, st, got: { 階: { at, pick, items, ded } }, left }
-- 開放對象：game_config 'nbpack' 的 on（all／tester／off，依站別）；另外可以設 only = [帳號 id, …]：有設定時只有清單裡的帳號看得到、領得到
-- （Beta 驗收用專用測試帳號，避免既有的測試玩家在共用存檔上提前領到真的道具；沒有 only 時行為不變）
-- fresh = 時間：這個時間之後建立的帳號也算在 only 裡（Beta 新建的角色一律走新的新手流程；之前就在的測試帳號不受影響）
-- 新手任務的 Beta 獎勵（qbeta）也照這個判斷：任務獎勵和禮包永遠同一套，不會出現「任務改發禮包、禮包卻看不到」的帳號
create or replace function public._nbpack_on(p_uid uuid, p_role text, p_c jsonb) returns boolean
language sql stable set search_path = '' as $$
    select public._quest_on(p_role, p_c) and (jsonb_typeof(p_c -> 'only') is distinct from 'array' or (p_c -> 'only') ? p_uid::text
        or (jsonb_typeof(p_c -> 'fresh') = 'string' and exists (select 1 from public.profiles pf where pf.id = p_uid and pf.created_at >= (p_c ->> 'fresh')::timestamptz)))
$$;

create or replace function public._nbpack_view(p_uid uuid, p_role text, p_d jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    with nc as (select coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb) as v)
    select jsonb_build_object(
        'on', public._nbpack_on(p_uid, p_role, nc.v),
        'lv', public._nbpack_lv(p_d),
        'st', nc.v -> 'st',
        'got', coalesce((select jsonb_object_agg(g.stage::text, jsonb_build_object('at', g.at, 'pick', g.pick, 'items', g.got -> 'items', 'ded', g.got -> 'ded')) from public.nbpack_log g where g.user_id = p_uid), '{}'::jsonb),
        'left', public._nbpack_left(p_uid))
    from nc
$$;

create or replace function public.nbpack_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('on', false); end if;
    return public._nbpack_view(uid, p.role, (select s.data from public.saves s where s.user_id = uid));
end $$;

-- 領取一個階段。p_pick：有自選的階段要給候選清單裡的裝備代號；p_rev：用戶端手上的存檔版本（先把待上傳的進度送出再呼叫）。
-- 回傳 { ok: true, rev, data, stage, got: { items, u, ded } }
--   或 { ok: false, reason: banned | restart | ops | off | nostage | stale | done（附 got） | lv（附 lv） | bad | full（附 need：需要幾格空位、free：目前空位） }
-- 一個交易：鎖存檔列、檢查、抵扣、全部放得進背包才發（不進暫存箱、不寄信、不折金幣）、寫紀錄。
create or replace function public.nbpack_claim(p_stage integer, p_pick text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    c     jsonb := public._cfg();
    nc    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb);
    sd    jsonb;
    d     jsonb;
    rv    integer;
    lv    integer;
    lft   jsonb;
    it    jsonb;
    k     text;
    n     integer;
    dd    integer;
    res   jsonb;
    give  jsonb := '[]'::jsonb;
    items jsonb := '[]'::jsonb;
    ded   jsonb := '{}'::jsonb;
    us    jsonb := '[]'::jsonb;
    alog  jsonb := '[]'::jsonb;
    econ  jsonb;
    got   jsonb;
    i     integer;
    sim   jsonb;
    free  integer;
    used  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('quest', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if c is null or not public._nbpack_on(uid, p.role, nc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    sd := nc -> 'st' -> (p_stage::text);
    if p_stage is null or jsonb_typeof(sd) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'nostage'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select g.got into got from public.nbpack_log g where g.user_id = uid and g.stage = p_stage;
    if found then return jsonb_build_object('ok', false, 'reason', 'done', 'got', got); end if;
    lv := public._nbpack_lv(d);
    if lv < p_stage then return jsonb_build_object('ok', false, 'reason', 'lv', 'lv', lv); end if;
    -- 自選：候選清單內、而且是真的裝備；沒有自選的階段不接受 p_pick
    if jsonb_typeof(sd -> 'pick') = 'array' then
        if p_pick is null or not (sd -> 'pick') ? p_pick or not (c -> 'items' -> p_pick) ? 'sell' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    elsif p_pick is not null then return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    -- 抵扣（舊額度從低階開始用掉）
    lft := public._nbpack_left(uid);
    for it in select t.x from jsonb_array_elements(case when jsonb_typeof(sd -> 'give') = 'array' then sd -> 'give' else '[]'::jsonb end) with ordinality t(x, o) order by t.o loop
        k := it ->> 0; n := greatest(coalesce((it ->> 1)::integer, 0), 0);
        continue when k is null or n <= 0 or not ((c -> 'items') ? k or (c -> 'stack') ? k);
        dd := least(n, coalesce((lft ->> k)::integer, 0));
        if dd > 0 then ded := ded || jsonb_build_object(k, dd); lft := lft || jsonb_build_object(k, (lft ->> k)::integer - dd); n := n - dd; end if;
        if n > 0 then give := give || jsonb_build_array(jsonb_build_array(k, n)); end if;
    end loop;
    if jsonb_typeof(sd -> 'pick') = 'array' then give := give || jsonb_build_array(jsonb_build_array(p_pick, 1)); end if;
    -- 背包：照順序放（先補同類堆疊、再用空格），任何一樣放不下就整份不發，回傳需要幾格
    sim := d;
    for it in select t.x from jsonb_array_elements(give) t(x) loop
        res := public._bag_add(sim, it ->> 0, (it ->> 1)::integer, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then
            select count(*) into free from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) <> 'object';
            free := free + greatest(coalesce((c ->> 'bag')::integer, 48) - jsonb_array_length(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end), 0);
            sim := d;
            for i in 0 .. jsonb_array_length(give) - 1 loop sim := public._bag_add(sim, give -> i ->> 0, (give -> i ->> 1)::integer, c || '{"box":0,"bag":120}'::jsonb) -> 'd'; end loop;
            select count(*) into used from jsonb_array_elements(sim -> 'bag') t(x) where jsonb_typeof(t.x) = 'object';
            select used - count(*) into used from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) = 'object';
            return jsonb_build_object('ok', false, 'reason', 'full', 'need', used, 'free', free);
        end if;
        sim := res -> 'd';
        if (c -> 'items' -> (it ->> 0)) ? 'sell' then -- 裝備：一次一件，識別碼就是剛配出來的 uid；寫上新手綁定
            select (t.o - 1)::integer into i from jsonb_array_elements(sim -> 'bag') with ordinality t(x, o) where t.x ->> 'u' = sim ->> 'uid' and t.x ->> 'k' = it ->> 0 limit 1;
            sim := jsonb_set(sim, array['bag', i::text, 'nb'], '1'::jsonb);
            us := us || jsonb_build_array((sim ->> 'uid')::integer);
            alog := alog || jsonb_build_array(jsonb_build_object('k', it ->> 0, 'ev', 'nbpack', 'u', (sim ->> 'uid')::integer, 'ref', jsonb_build_object('stage', p_stage)));
        end if;
        items := items || jsonb_build_array(it);
    end loop;
    d := sim || jsonb_build_object('bagNew', true);
    got := jsonb_build_object('items', items, 'u', us, 'ded', ded);
    insert into public.nbpack_log (user_id, stage, env, lv, pick, got) values (uid, p_stage, coalesce(public._client() ->> 'ch', 'prod'), lv, case when jsonb_typeof(sd -> 'pick') = 'array' then p_pick end, got);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, alog);
    econ := jsonb_build_object('nbpack|' || p_stage, 1);
    for it in select t.x from jsonb_array_elements(items) t(x) loop
        econ := econ || jsonb_build_object(case when it ->> 0 = 'stone' then 'stone_in|nbpack' else 'nbpack_out:' || (it ->> 0) end, (it ->> 1)::integer);
    end loop;
    perform public._econ(uid, econ);
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'stage', p_stage, 'got', got);
end $$;

-- 既有帳號的舊補給額度快照（更新檔執行一次；之後由 save_put 在發放當下記錄 live）。只用伺服器紀錄判定，不用帳號建立時間推定。
-- 版本切換點：e1 → e2 = 設定變更紀錄中 loot.pot.gift 第一次變成 { 藥水: 瓶數 } 的時間（內測服 2026-12-14 11:55:57 UTC）。
-- 回傳各證據來源的筆數；已經做過（credit_at 有值）就不再做。
create or replace function public._nbpack_credit_fill() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    nc   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb);
    e1   jsonb := coalesce(nc -> 'oldgift' -> 'e1', '{"pot_r":200}'::jsonb);
    e2   jsonb := coalesce(nc -> 'oldgift' -> 'e2', '{"pot_r":3000,"pot_o":500,"pot_w":200}'::jsonb);
    cut  timestamptz := (select min(l.at) from public.config_log l where l.k = 'loot' and jsonb_typeof(l.new_v -> 'pot' -> 'gift') = 'object');
    v110 uuid[] := '{}';
    a    record;
    t_no timestamptz;
    t_ys timestamptz;
    d0   jsonb;
    d1   jsonb;
    lo   timestamptz;
    hi   timestamptz;
    src  text;
    pot  jsonb;
    out  jsonb := '{}'::jsonb;
begin
    if nc ? 'credit_at' then return jsonb_build_object('skip', nc -> 'credit_at'); end if;
    if to_regclass('bak_v110.saves') is not null then
        execute $q$select coalesce(array_agg(b.user_id), '{}') from bak_v110.saves b where coalesce(b.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null')$q$ into v110;
    end if;
    for a in select pr.id, pr.created_at, s.data, s.updated_at from public.profiles pr join public.saves s on s.user_id = pr.id
             where coalesce(s.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null')
               and not exists (select 1 from public.nbpack_credit c where c.user_id = pr.id) loop
        select max(b.created_at) into t_no from public.save_backups b where b.user_id = a.id and coalesce(b.data -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null');
        select min(b.created_at) into t_ys from public.save_backups b where b.user_id = a.id and coalesce(b.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null');
        lo := greatest(a.created_at, coalesce(t_no, a.created_at));
        hi := coalesce(t_ys, a.updated_at); -- 領取標記最晚在這個時間就已經在存檔裡
        if a.id = any(v110) then src := 'v110'; pot := '{}'::jsonb;
        elsif cut is null or hi < cut then src := 'backup'; pot := e1;
        elsif lo >= cut then src := 'backup'; pot := e2;
        else
            d0 := (select b.data from public.save_backups b where b.user_id = a.id and b.created_at = t_no limit 1);
            d1 := coalesce((select b.data from public.save_backups b where b.user_id = a.id and b.created_at = t_ys limit 1), a.data);
            if (select coalesce(sum(case when x ->> 'k' = 'pot_o' then 1 when x ->> 'k' = 'pot_w' then 3 else 0 end * coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(d1) x)
             - (select coalesce(sum(case when x ->> 'k' = 'pot_o' then 1 when x ->> 'k' = 'pot_w' then 3 else 0 end * coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(coalesce(d0, '{}'::jsonb)) x) >= 300 then
                src := 'potions'; pot := e2;
            else src := 'unknown'; pot := e1; end if;
        end if;
        insert into public.nbpack_credit (user_id, pot, box, src) values (a.id, pot, true, src) on conflict (user_id) do nothing;
        out := out || jsonb_build_object(src, coalesce((out ->> src)::integer, 0) + 1);
    end loop;
    update public.game_config set v = v || jsonb_build_object('credit_at', now(), 'credit_n', out) where k = 'nbpack';
    return out;
end $$;

-- 舊補給還在發放的期間（設定有 pot.gift）：save_put 在「這次存檔第一次出現領取標記」時記下實際份量（伺服器設定值，不看用戶端）
create or replace function public._nbpack_live(p_uid uuid, p_old jsonb, p_new jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    g jsonb;
begin
    if coalesce(p_old -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null') or coalesce(p_new -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null') then return; end if;
    g := public._cfg() -> 'pot' -> 'gift';
    if g is null then return; end if; -- 已經停發：舊版用戶端寫的標記不代表真的拿到（補給箱與藥水都被 _save_guard 拿掉）
    begin
        insert into public.nbpack_credit (user_id, pot, box, src)
            values (p_uid, case jsonb_typeof(g) when 'number' then jsonb_build_object('pot_r', g) when 'object' then g else '{}'::jsonb end, true, 'live')
            on conflict (user_id) do nothing;
    exception when others then null;
    end;
end $$;

revoke execute on function public._nbpack_lv(jsonb), public._nbpack_on(uuid, text, jsonb), public._nbpack_left(uuid), public._nbpack_view(uuid, text, jsonb), public._nbpack_credit_fill(), public._nbpack_live(uuid, jsonb, jsonb),
    public.nbpack_state(), public.nbpack_claim(integer, text, integer) from public, anon, authenticated;
grant execute on function public.nbpack_state(), public.nbpack_claim(integer, text, integer) to authenticated;


-- ───────────────────────── 變身・絕境覺醒（2026-12-08） ─────────────────────────
-- 戰鬥在用戶端進行，所以伺服器不宣稱「確認玩家真的瀕死」——這一段保證的是伺服器真的管得到的事：
--   * 資格：這一場有沒有覺醒的資格由 awaken_roll 在出征時決定（機率、每個帳號多久才擲一次、個人冷卻、每日全服上限都在這裡），
--     玩家在戰場上做什麼（關自動喝藥、壓低生命、反覆受傷）都不會提高機率；反覆進場／撤退／重登也只有每 gap 秒一次的擲骰。
--   * 廣播：全服廣播只在 awaken_claim 寫入（world_bc），一場最多一則（ukey 唯一）；沒有資格的場次、已結算的場次、開場後真實時間還沒到 min 秒的請求一律拒絕。
--     用戶端自己發不出廣播，也偽造不了別人的覺醒。
--   * 收益：變身不改掉落（次數與時間上限照 _run_drop）、金幣（結算上限照 _run_finish）、JOB 經驗的任何規則。
--   * GM 測試（awaken_test）：只有 GM、只在 Beta 站；這一場標成測試場次（runs.is_test）並清空已記錄的戰利品，之後 run_drop／run_settle／run_claim 都不發任何東西。
-- 管不到的事（如實記錄）：改過的用戶端可以提早知道這一場有資格、可以在沒有瀕死時觸發、可以在自己的畫面上假裝變身——和既有的用戶端戰鬥作弊同一層級；
--   它拿不到更多掉落與金幣（上限同上），也得不到伺服器的廣播與千里魔鏡的傳奇標記（那兩樣只認這裡的紀錄）。
-- 設定 game_config 'awaken'：on = 各站開放對象（off｜tester｜all）、p = 每次擲骰的機率、gap = 同一帳號兩次擲骰的最短間隔秒、cd = 覺醒後的個人冷卻秒、
--   min = 開場後幾秒內不會觸發、day = 每站每天（台灣時間）最多幾次覺醒、need = 帳號至少要有幾場已結算的場次（擋大量新帳號洗機率）、form = 變身、secs = 持續秒數（顯示與核對用）。
alter table public.runs add column if not exists is_test boolean not null default false; -- GM 的變身測試場次：不擲掉落、不結算、不補領
create table if not exists public.awaken_state (
    user_id   uuid primary key references auth.users (id) on delete cascade,
    rolled_at timestamptz,   -- 上一次擲骰
    last_at   timestamptz    -- 上一次真的覺醒
);
create table if not exists public.awaken_log (
    run        uuid primary key,
    user_id    uuid not null,
    env        text not null,
    kind       text not null,          -- fate 絕境覺醒｜test GM 測試
    form       text not null,
    granted_at timestamptz not null default now(),
    claimed_at timestamptz,            -- 觸發（廣播）的時間；null = 有資格但還沒觸發
    t          integer                 -- 用戶端回報的戰鬥秒數（只是紀錄）
);
create index if not exists awaken_log_claimed on public.awaken_log (claimed_at);
alter table public.awaken_state enable row level security;
alter table public.awaken_log enable row level security;
revoke all on public.awaken_state, public.awaken_log from anon, authenticated;
insert into public.game_config (k, v) values ('awaken', '{"on":{"prod":"off","beta":"tester"},"p":0.01,"gap":600,"cd":604800,"min":40,"day":5,"need":3,"form":"dk","secs":90}'::jsonb) on conflict (k) do nothing;

create or replace function public._aw_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'awaken'), '{}'::jsonb)
$$;
create or replace function public._aw_on(p_role text, p_c jsonb) returns boolean
language sql stable set search_path = '' as $$
    with c as (select coalesce(case when jsonb_typeof(p_c -> 'on') = 'object' then p_c -> 'on' ->> (public._client() ->> 'ch') else p_c ->> 'on' end, 'off') as o)
    select coalesce(c.o = 'all' or (c.o = 'tester' and p_role in ('tester', 'gm')), false) from c
$$;
-- 這一站今天（台灣時間）已經有幾次覺醒
create or replace function public._aw_today(p_env text) returns integer
language sql stable security definer set search_path = '' as $$
    select count(*)::integer from public.awaken_log l
    where l.kind = 'fate' and l.env = p_env and l.claimed_at is not null and (l.claimed_at at time zone 'Asia/Taipei')::date = (now() at time zone 'Asia/Taipei')::date
$$;

-- 出征後呼叫一次：這一場有沒有覺醒的資格。回傳 { ok: true, aw: { f 變身, min 秒 } | null } 或 { ok: false, reason: banned | off | norun }
create or replace function public.awaken_roll(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._aw_cfg();
    env text := coalesce(public._client() ->> 'ch', 'prod');
    r   public.runs;
    s   public.awaken_state;
    l   public.awaken_log;
    f   text := coalesce(nullif(c ->> 'form', ''), 'dk');
    mn  integer := greatest(coalesce((c ->> 'min')::integer, 40), 0);
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    select * into l from public.awaken_log where run = p_run;
    if found then -- 同一場重問（網路重送）：回同樣的答案，不重擲
        return jsonb_build_object('ok', true, 'aw', case when l.kind = 'fate' and l.claimed_at is null then jsonb_build_object('f', l.form, 'min', mn) end);
    end if;
    if r.started_at < now() - interval '2 minutes' then return jsonb_build_object('ok', true, 'aw', null); end if; -- 只在開場時擲
    insert into public.awaken_state (user_id) values (uid) on conflict (user_id) do nothing;
    select * into s from public.awaken_state where user_id = uid for update;
    if s.rolled_at is not null and s.rolled_at > now() - make_interval(secs => greatest(coalesce((c ->> 'gap')::integer, 600), 0)) then return jsonb_build_object('ok', true, 'aw', null); end if;
    update public.awaken_state set rolled_at = now() where user_id = uid;
    if s.last_at is not null and s.last_at > now() - make_interval(secs => greatest(coalesce((c ->> 'cd')::integer, 604800), 0)) then return jsonb_build_object('ok', true, 'aw', null); end if;
    if (select count(*) from public.runs x where x.user_id = uid and x.settled_at is not null and not x.is_test and coalesce(x.play_s, 0) >= 60) < coalesce((c ->> 'need')::integer, 3) then return jsonb_build_object('ok', true, 'aw', null); end if;
    if public._aw_today(env) >= coalesce((c ->> 'day')::integer, 5) then return jsonb_build_object('ok', true, 'aw', null); end if;
    if random() >= least(greatest(coalesce((c ->> 'p')::numeric, 0), 0), 1) then return jsonb_build_object('ok', true, 'aw', null); end if;
    insert into public.awaken_log (run, user_id, env, kind, form) values (p_run, uid, env, 'fate', f);
    return jsonb_build_object('ok', true, 'aw', jsonb_build_object('f', f, 'min', mn));
end $$;

-- 觸發的當下登記並寫全服廣播。回傳 { ok: true, bc: 廣播編號 | null } 或 { ok: false, reason: banned | off | none | late | early | cap }
create or replace function public.awaken_claim(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._aw_cfg();
    env text := coalesce(public._client() ->> 'ch', 'prod');
    r   public.runs;
    l   public.awaken_log;
    el  integer;
    bc  bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into l from public.awaken_log where run = p_run and user_id = uid and kind = 'fate' for update;
    if not found then
        perform public._flag(uid, 'aw_forge', 2, public._today(), jsonb_build_object('run', p_run)); -- 沒有資格的場次要求登記覺醒：正常的用戶端不會發生
        return jsonb_build_object('ok', false, 'reason', 'none');
    end if;
    if l.claimed_at is not null then return jsonb_build_object('ok', true, 'bc', null); end if; -- 重送：不重複廣播
    if exists (select 1 from public.legend_events e where e.run = p_run and e.status = 'fired') then return jsonb_build_object('ok', false, 'reason', 'used'); end if; -- 這一場已經有 GM 指定的傳奇變身：一場最多一次
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
    el := floor(extract(epoch from now() - r.started_at))::integer;
    if el < greatest(coalesce((c ->> 'min')::integer, 40), 0) - 2 then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
    if public._aw_today(env) >= coalesce((c ->> 'day')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cap'); end if;
    update public.awaken_log set claimed_at = now(), t = least(greatest(coalesce(p_t, 0), 0), el + 5) where run = p_run;
    update public.awaken_state set last_at = now() where user_id = uid;
    -- 正式站只有一般玩家上廣播（GM 與測試帳號不上）；Beta 站的測試玩家與 GM 也上（Beta 的廣播只有 Beta 看得到）
    if p.role = 'player' or env = 'beta' then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data)
                values (env, 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(p.name, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', l.form, 's', coalesce((c ->> 'secs')::integer, 90), 'r', p_run::text))
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    return jsonb_build_object('ok', true, 'bc', bc);
end $$;

-- GM 測試：只有 GM、只在 Beta 站。把進行中的這一場標成測試場次並清空已記錄的戰利品（之後不擲掉落、不結算、不補領），再回傳要測試的變身。
-- 回傳 { ok: true, f, bc } 或 { ok: false, reason: role | env | norun }
create or replace function public.awaken_test(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := public._aw_cfg();
    r   public.runs;
    f   text := coalesce(nullif(c ->> 'form', ''), 'dk');
    nm  text;
    bc  bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public.is_gm() then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if coalesce(public._client() ->> 'ch', 'prod') <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'env'); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found or r.settled_at is not null then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    update public.runs set is_test = true, loot = '[]'::jsonb, stones = 0, elites = 0, kings = 0, lords = 0, wheel = null, board = null, spins = 0, pots = null, pdrop = null, pgot = null where id = p_run;
    insert into public.awaken_log (run, user_id, env, kind, form, claimed_at) values (p_run, uid, 'beta', 'test', f, now())
        on conflict (run) do update set kind = 'test', claimed_at = now();
    if not r.is_test then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'awaken_test', uid, jsonb_build_object('run', p_run, 'form', f, 'dungeon', r.dungeon, 'diff', r.diff));
    end if;
    select name into nm from public.profiles where id = uid;
    begin
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values ('beta', 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(nm, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', f, 's', coalesce((c ->> 'secs')::integer, 90), 'r', p_run::text))
            on conflict (ukey) do nothing returning id into bc;
    exception when others then bc := null;
    end;
    return jsonb_build_object('ok', true, 'f', f, 'bc', bc);
end $$;

-- 千里魔鏡核對用：這一站目前還在變身時間內（觸發後 secs＋45 秒內、場次還沒結算）的場次。回傳 { rows: [{ r 場次, f 變身, left 秒 }] }
create or replace function public.awaken_live() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('rows', coalesce((select jsonb_agg(jsonb_build_object('r', x.run::text, 'f', x.form, 'left', x.lf)) from (
        select l.run, l.form, (coalesce((public._aw_cfg() ->> 'secs')::integer, 90) + 45 - floor(extract(epoch from now() - l.claimed_at)))::integer as lf
        from public.awaken_log l join public.runs r on r.id = l.run
        where auth.uid() is not null and l.env = coalesce(public._client() ->> 'ch', 'prod') and r.settled_at is null
          and l.claimed_at > now() - make_interval(secs => coalesce((public._aw_cfg() ->> 'secs')::integer, 90) + 45)
        order by l.claimed_at desc limit 20) x), '[]'::jsonb))
$$;

revoke execute on function public._aw_cfg(), public._aw_on(text, jsonb), public._aw_today(text), public.awaken_roll(uuid), public.awaken_claim(uuid, integer), public.awaken_test(uuid), public.awaken_live() from public, anon, authenticated;
grant execute on function public.awaken_roll(uuid), public.awaken_claim(uuid, integer), public.awaken_test(uuid), public.awaken_live() to authenticated;


-- ───────────────────────── GM 傳奇事件（2026-12-08） ─────────────────────────
-- 正式的營運活動工具：GM 指定一位正在副本裡的玩家（任何帳號：Google、訪客、測試玩家都可以，不必是測試帳號）突然獲得傳奇變身。
--   * 兩種方式：now = 立刻變身；fate = 這一場下一次符合絕境條件（真的要倒下的那一擊）時變身。指定只在那一場有效，場次結束就失效。
--   * 玩家的場次完全照常：不改 runs 的任何欄位，掉落、金幣、強化石、JOB 經驗、討伐寶箱、通關與首次通關獎勵、戰績全部照原本的規則結算，
--     變身前已經拿到的戰利品也原樣保留。變身讓戰鬥變快而間接增加的收益是經營者允許的活動效果（掉落次數與金幣仍受原本的伺服器上限約束）。
--   * 不受自然覺醒的機率、個人冷卻與每日上限限制；但一場最多一次傳奇變身：同一場已經有（未取消的）指定、或已經自然覺醒過，就不能再指定；
--     指定事件觸發過的場次，自然覺醒也不會再登記。持續時間 30～180 秒，由伺服器限制，不能延長或疊加。
--   * 權限：gm_legend_* 只有 GM（is_gm）能呼叫，而且這一站要開放（game_config 'awaken' 的 gm：{ 站別: on | off }，正式站預設 off）。
--     玩家端只有兩個函式：legend_take（讀自己這一場的待觸發事件）與 legend_fire（變身的當下登記），都只認自己的場次、伺服器上已有的待觸發事件。
--   * 送達：不輪詢、不另開連線。GM 指定後在既有的大廳中繼發一個只有場次前 8 碼的提示，對上的玩家才呼叫 legend_take；
--     沒收到提示的（斷線、訊號差）由下一次 run_drop 的回傳順便帶上 lg 記號。提示可以被任何人偽造，但內容只以伺服器為準，偽造不出事件。
--   * 紀錄：legend_events 一列一個事件（操作者、目標、場次、方式、秒數、是否廣播、建立／送達／觸發／取消時間），和自然覺醒（awaken_log）分開；
--     指定與取消另寫 audit_log。分析收益時用 legend_events.run 對 runs（outcome、play_s、loot）即可。
alter table public.runs add column if not exists env text; -- 這一場是從哪一站開始的（run_start 寫入；舊場次是 null）
alter table public.runs add column if not exists cv integer; -- 這一場開始時用戶端的快取版本（index.html 的 ?v=；run_start 寫入）。還沒更新、不認得傳奇事件的舊版用戶端不能被指定（game_config 'awaken' 的 gm_v）
create table if not exists public.legend_events (
    id           bigint generated always as identity primary key,
    run          uuid not null,
    user_id      uuid not null,          -- 目標玩家
    actor        uuid not null,          -- 指定的 GM
    env          text not null,
    form         text not null,
    secs         integer not null,
    mode         text not null,          -- now 立刻｜fate 下一次絕境
    bc           boolean not null default true,
    status       text not null default 'pending', -- pending 等待觸發｜fired 已觸發｜cancelled 已取消（場次結束還沒觸發的 pending 在畫面上顯示為「已失效」）
    dungeon      text,
    diff         smallint,
    created_at   timestamptz not null default now(),
    seen_at      timestamptz,            -- 玩家的用戶端讀到的時間
    fired_at     timestamptz,
    cancelled_at timestamptz,
    t            integer                 -- 觸發時用戶端回報的戰鬥秒數（只是紀錄）
);
create unique index if not exists legend_events_run on public.legend_events (run) where status <> 'cancelled';
create index if not exists legend_events_at on public.legend_events (created_at);
alter table public.legend_events enable row level security;
revoke all on public.legend_events from anon, authenticated;
update public.game_config set v = v || '{"gm":{"prod":"off","beta":"on"}}'::jsonb where k = 'awaken' and not (v ? 'gm');
-- gm_v：能被指定的最低用戶端版本（v1.7.0 = 119）。正式站的 gm 開關由 supabase/patch-v1.7.0-open.sql 開啟（2026-12-08，v1.7.0），這裡的預設值仍是 off
update public.game_config set v = v || '{"gm_v":119}'::jsonb where k = 'awaken' and not (v ? 'gm_v');

create or replace function public._lg_on() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(public._aw_cfg() -> 'gm' ->> coalesce(public._client() ->> 'ch', 'prod'), 'off') = 'on'
$$;

-- GM：正在出征的玩家（這一站、40 分鐘內開始、還沒結算；每位玩家只列最新的一場）與最近的事件。
-- 回傳 { on, env, runs: [{ run, uid, name, role, cls, jl, dg, df, s 已進行秒數, ev 這一場的事件狀態, old 用戶端還沒更新（不能指定） }], events: [{ id, run, name, by, mode, secs, bc, st, at, fired, dg, df, t, form }] }
create or replace function public.gm_legend_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    ch  text := coalesce(public._client() ->> 'ch', 'prod');
    c   jsonb := public._cfg();
    mv  integer := coalesce((public._aw_cfg() ->> 'gm_v')::integer, 0);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('on', public._lg_on(), 'env', ch,
        'runs', coalesce((select jsonb_agg(jsonb_build_object('run', x.id, 'uid', x.user_id, 'name', coalesce(x.name, '（未命名）'), 'role', x.role, 'cls', x.cls,
                'jl', coalesce((public._job_lvxp(case when jsonb_typeof(x.data -> 'job') = 'object' then x.data -> 'job' -> x.cls end, public._job_j(c -> 'job', x.cls)) ->> 'lv')::integer, 1),
                'dg', x.dungeon, 'df', x.diff, 's', floor(extract(epoch from now() - x.started_at))::integer, 'ev', x.ev, 'old', coalesce(x.cv, 0) < mv) order by x.started_at desc)
            from (select distinct on (r.user_id) r.id, r.user_id, r.cls, r.dungeon, r.diff, r.started_at, r.settled_at, r.is_test, r.cv, p.name, p.role, s.data,
                         (select e.status || ':' || e.mode from public.legend_events e where e.run = r.id and e.status <> 'cancelled') as ev
                  from public.runs r join public.profiles p on p.id = r.user_id left join public.saves s on s.user_id = r.user_id
                  where r.env = ch and r.started_at > now() - interval '40 minutes' and not p.banned
                  order by r.user_id, r.started_at desc) x
            where x.settled_at is null and not x.is_test), '[]'::jsonb),
        'events', coalesce((select jsonb_agg(jsonb_build_object('id', y.id, 'run', y.run, 'name', coalesce(y.name, '（未命名）'), 'by', coalesce(y.byname, 'GM'), 'mode', y.mode, 'secs', y.secs, 'bc', y.bc,
                'st', y.st, 'at', y.created_at, 'fired', y.fired_at, 'dg', y.dungeon, 'df', y.diff, 't', y.t, 'form', y.form) order by y.id desc)
            from (select e.*, p.name, a.name as byname, case when e.status = 'pending' and r.settled_at is not null then 'expired' when e.status = 'pending' and r.id is null then 'expired' else e.status end as st
                  from public.legend_events e left join public.profiles p on p.id = e.user_id left join public.profiles a on a.id = e.actor left join public.runs r on r.id = e.run
                  where e.env = ch order by e.id desc limit 30) y), '[]'::jsonb));
end $$;

-- GM：指定一場。回傳 { ok: true, id } 或 { ok: false, reason: off | norun | old | form | mode | dup | used | banned }
create or replace function public.gm_legend_set(p_run uuid, p_form text, p_secs integer, p_mode text, p_bc boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    env text := coalesce(public._client() ->> 'ch', 'prod');
    r   public.runs;
    sc  integer := least(greatest(coalesce(p_secs, 90), 30), 180);
    i   bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if not public._lg_on() then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_form, '') <> 'dk' then return jsonb_build_object('ok', false, 'reason', 'form'); end if;
    if coalesce(p_mode, '') not in ('now', 'fate') then return jsonb_build_object('ok', false, 'reason', 'mode'); end if;
    select * into r from public.runs where id = p_run for update;
    if not found or r.settled_at is not null or r.is_test or r.env is distinct from env then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if coalesce(r.cv, 0) < coalesce((public._aw_cfg() ->> 'gm_v')::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'old'); end if; -- 舊版用戶端不認得傳奇事件：不對它發事件
    if exists (select 1 from public.profiles where id = r.user_id and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if exists (select 1 from public.awaken_log l where l.run = p_run and l.claimed_at is not null) then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
    if exists (select 1 from public.legend_events e where e.run = p_run and e.status <> 'cancelled') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    insert into public.legend_events (run, user_id, actor, env, form, secs, mode, bc, dungeon, diff)
        values (p_run, r.user_id, uid, env, p_form, sc, p_mode, coalesce(p_bc, true), r.dungeon, r.diff) returning id into i;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'legend_set', r.user_id, jsonb_build_object('id', i, 'run', p_run, 'form', p_form, 'secs', sc, 'mode', p_mode, 'bc', coalesce(p_bc, true), 'env', env));
    return jsonb_build_object('ok', true, 'id', i);
end $$;

-- GM：取消還沒觸發的指定。回傳 { ok } 或 { ok: false, reason: none }
create or replace function public.gm_legend_cancel(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    e   public.legend_events;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    update public.legend_events set status = 'cancelled', cancelled_at = now() where id = p_id and status = 'pending' returning * into e;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'legend_cancel', e.user_id, jsonb_build_object('id', e.id, 'run', e.run));
    return jsonb_build_object('ok', true);
end $$;

-- 玩家：讀自己這一場還在等待觸發的事件（收到中繼提示或 run_drop 的 lg 記號時才呼叫）。回傳 { ok: true, ev: { f, secs, mode } | null }
create or replace function public.legend_take(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    e   public.legend_events;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public._lg_on() then return jsonb_build_object('ok', true, 'ev', null); end if;
    select * into e from public.legend_events where run = p_run and user_id = uid and status = 'pending' and env = coalesce(public._client() ->> 'ch', 'prod');
    if not found or not exists (select 1 from public.runs r where r.id = p_run and r.user_id = uid and r.settled_at is null and not r.is_test) then return jsonb_build_object('ok', true, 'ev', null); end if;
    if e.seen_at is null then update public.legend_events set seen_at = now() where id = e.id; end if;
    return jsonb_build_object('ok', true, 'ev', jsonb_build_object('f', e.form, 'secs', e.secs, 'mode', e.mode));
end $$;

-- 玩家：變身的當下登記（並依指定寫全服廣播）。回傳 { ok: true, bc } 或 { ok: false, reason: none | late | used }
create or replace function public.legend_fire(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    e   public.legend_events;
    bc  bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into e from public.legend_events where run = p_run and user_id = uid and status = 'pending' for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
    if exists (select 1 from public.awaken_log l where l.run = p_run and l.claimed_at is not null) then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
    update public.legend_events set status = 'fired', fired_at = now(), t = least(greatest(coalesce(p_t, 0), 0), floor(extract(epoch from now() - r.started_at))::integer + 5) where id = e.id;
    select * into p from public.profiles where id = uid;
    -- 廣播：GM 指定要廣播才發。正式站只有一般玩家上廣播（GM 與測試帳號不上），Beta 都上
    if e.bc and (p.role = 'player' or e.env = 'beta') then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data)
                values (e.env, 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(p.name, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', e.form, 's', e.secs, 'r', p_run::text, 'm', e.mode)) -- m：觸發情境（now 受到召喚｜fate 絕境），只決定廣播文字；事件來源留在 legend_events 與 audit_log，不寫進廣播
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    return jsonb_build_object('ok', true, 'bc', bc);
end $$;

-- 千里魔鏡核對用（取代上面的版本）：自然覺醒＋GM 指定事件，還在變身時間內、場次還沒結算的場次
create or replace function public.awaken_live() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('rows', coalesce((select jsonb_agg(jsonb_build_object('r', x.run::text, 'f', x.form, 'left', x.lf)) from (
        select l.run, l.form, (z.secs + 45 - floor(extract(epoch from now() - l.claimed_at)))::integer as lf, l.claimed_at as at
        from public.awaken_log l join public.runs r on r.id = l.run, (select coalesce((public._aw_cfg() ->> 'secs')::integer, 90) as secs) z
        where auth.uid() is not null and l.env = coalesce(public._client() ->> 'ch', 'prod') and r.settled_at is null
          and l.claimed_at > now() - make_interval(secs => z.secs + 45)
        union all
        select e.run, e.form, (e.secs + 45 - floor(extract(epoch from now() - e.fired_at)))::integer, e.fired_at
        from public.legend_events e join public.runs r on r.id = e.run
        where auth.uid() is not null and e.env = coalesce(public._client() ->> 'ch', 'prod') and r.settled_at is null and e.status = 'fired'
          and e.fired_at > now() - make_interval(secs => e.secs + 45)
        order by 4 desc limit 20) x), '[]'::jsonb))
$$;

revoke execute on function public._lg_on(), public.gm_legend_list(), public.gm_legend_set(uuid, text, integer, text, boolean), public.gm_legend_cancel(bigint), public.legend_take(uuid), public.legend_fire(uuid, integer), public.awaken_live() from public, anon, authenticated;
grant execute on function public.gm_legend_list(), public.gm_legend_set(uuid, text, integer, text, boolean), public.gm_legend_cancel(bigint), public.legend_take(uuid), public.legend_fire(uuid, integer), public.awaken_live() to authenticated;

-- ───────────────────────── 招魂・魂魄・融合・收藏（2026-12-09；前身：變身卡・合成・收藏，內部命名 tf_／tc_／tfscroll 沿用） ─────────────────────────
-- 怪物的魂魄可以收服。設定在掉落設定的 tf（src/loot.js 的 CFG.tf；測試期間只在 loot_beta），開關在 game_config 'tf'。
--   * 魂魄不是背包道具：第一次取得 → 帳號永久收服（tf_unlocks，計入圖鑑與收藏）；重複取得 → 魂魄庫（soul_bank，只用來融合）。不占背包與倉庫、不能擺攤、不能寄信。
--     所有產出都由伺服器決定並直接入庫（_soul_give）：招魂（soul_summon）、融合（soul_fuse）、GM 營運活動發放（gm_soul_give）、Beta 測試補給（tf_kit）。
--     **怪物、精英、BOSS、討伐寶箱與通關獎勵都不產出魂魄**（2026-12-09 完整移除狩獵魂魄；新增怪物可以加進招魂池，但不代表牠會掉魂魄）。
--   * 站別隔離：收服（tf_unlocks）與魂魄庫（soul_bank）依站別（env = prod｜beta，_soul_env）分開記——在 Beta 取得的魂魄、用它們融合出來的魂魄、因此完成的收藏，
--     在正式站一律不存在；正式站取得的也不會出現在 Beta。Beta 與正式站共用帳號與存檔，所以測試資產靠這個欄位隔離（測試鑽石另放 soul_tdia）。
--   * 招魂（soul_summon）：普通＝金幣、高級＝鑽石（單次／十次）；價格、貨幣與各品質機率在 tf.sum。扣款、擲骰、入庫、紀錄在同一個交易裡。
--   * 融合（soul_fuse）：魂魄庫裡同品質 n 個 → 1 個（升階機率 fuse.up[品質]，否則同品質隨機一個）；已永久收服的不會被消耗。
--   * 重複請求：招魂與融合都帶用戶端產生的識別碼（soul_ops 唯一鍵）——同一個識別碼重送、另一個分頁重送只回傳原本的結果，不再扣款、不再抽；
--     不同識別碼但存檔版本（rev）過期 → stale。斷線後用 soul_op(識別碼) 查回已完成的結果（只讀）。
--   * 出征（tf_run_start）：選了魂魄入體才呼叫。檢查收服、扣 1 張招魂幡、開場（run_start）在同一個交易裡——開場被拒絕就不扣；
--     p_key（用戶端每次出征產生一次）讓斷線重送、重複點擊都對應到同一場，不會扣第二張，也不會多開一場。
--   * 收藏組合的永久能力由收服紀錄算出（設定 tf.sets，每組只算一次，總量受 tf.cap 限制），不另外發放任何道具，所以沒有「重複領取」。
--   * 開關 game_config 'tf'：on = 各站開放對象（off｜tester｜all）。正式站預設 off：不能招魂／融合／購買招魂幡／魂魄入體出征。
--   * Beta 期間的變身卡（背包道具）由 _soul_migrate 一次性轉進魂魄庫（見函式說明）。
-- 管不到的事（如實記錄）：戰鬥在用戶端進行，魂魄的能力加成由用戶端套用——和既有的用戶端戰鬥同一層級；伺服器保證的是魂魄、收服、招魂幡、金幣與鑽石的帳。
alter table public.runs add column if not exists tf text;  -- 這一場入體的魂魄（tf_run_start 寫入）
alter table public.runs add column if not exists tfk text; -- 出征請求的識別碼（同一個識別碼只會開一場、扣一張招魂幡）
create unique index if not exists runs_tfk on public.runs (user_id, tfk) where tfk is not null;
create table if not exists public.tf_unlocks (
    user_id uuid not null references auth.users (id) on delete cascade,
    form    text not null,
    at      timestamptz not null default now(),
    env     text not null default 'prod', -- 在哪一站收服的（prod｜beta）；兩站各算各的
    primary key (user_id, form, env)
);
-- 魂魄與招魂幡的流水（GM 統計與追蹤用）：ev = sum 招魂｜fuse 融合｜gm GM 營運活動發放｜drop／bank 舊版的副本掉落與結算入庫（2026-12-09 起不再產生）｜buy 買招魂幡｜run 魂魄入體出征｜kit Beta 測試補給｜mig 變身卡轉換｜use 舊版使用卡片
create table if not exists public.tf_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    env     text not null,
    role    text,
    ev      text not null,
    k       text,            -- 魂魄（tc_<魂魄>）／招魂幡
    q       smallint,        -- 品質
    n       integer not null default 1,
    res     text,            -- fuse：得到的魂魄
    up      boolean,         -- fuse：有沒有升階
    gold    numeric not null default 0,
    ref     jsonb
);
alter table public.tf_log add column if not exists dia numeric not null default 0;
alter table public.tf_log add column if not exists isnew boolean; -- 這一個是不是新收服（否則進魂魄庫）
create index if not exists tf_log_at on public.tf_log (at);
create index if not exists tf_log_user on public.tf_log (user_id, at desc);
-- 魂魄庫：重複取得的魂魄（融合材料）。永久收服的那一個在 tf_unlocks，不在這裡
create table if not exists public.soul_bank (
    user_id uuid not null references auth.users (id) on delete cascade,
    form    text not null,
    n       integer not null default 0 check (n >= 0),
    env     text not null default 'prod', -- 站別（prod｜beta）
    primary key (user_id, form, env)
);
-- 站別隔離（2026-12-09）：舊版的主鍵是 (user_id, form)、不分站別。到這一版為止魂魄只在 Beta 開放過，所以現有的收服與魂魄庫全部算 Beta 的。
-- 只在主鍵還沒有 env 的資料庫執行一次（之後重跑不會再動資料）。
do $$
begin
    if not exists (select 1 from pg_catalog.pg_constraint k join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
                   where k.conrelid = 'public.tf_unlocks'::regclass and k.contype = 'p' and a.attname = 'env') then
        update public.tf_unlocks set env = 'beta' where env is distinct from 'beta';
        alter table public.tf_unlocks alter column env set default 'prod', alter column env set not null;
        alter table public.tf_unlocks drop constraint tf_unlocks_pkey;
        alter table public.tf_unlocks add primary key (user_id, form, env);
    end if;
    if not exists (select 1 from pg_catalog.pg_constraint k join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
                   where k.conrelid = 'public.soul_bank'::regclass and k.contype = 'p' and a.attname = 'env') then
        alter table public.soul_bank add column if not exists env text;
        update public.soul_bank set env = 'beta' where env is distinct from 'beta';
        alter table public.soul_bank alter column env set default 'prod', alter column env set not null;
        alter table public.soul_bank drop constraint soul_bank_pkey;
        alter table public.soul_bank add primary key (user_id, form, env);
    end if;
end $$;
-- 招魂與融合的紀錄（每次操作一筆；key = 用戶端的識別碼，重送只回傳這一筆的結果）。kind = n 普通招魂｜h 高級招魂｜f 融合
create table if not exists public.soul_ops (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    key     text not null,
    kind    text not null,
    n       integer not null default 1, -- 招魂次數／融合用掉的個數
    cur     text,                       -- gold｜dia
    cost    numeric not null default 0,
    res     jsonb not null,             -- 招魂 [{ f, q, new }]；融合 { got, q, up, new, use }
    env     text,
    role    text,
    unique (user_id, key)
);
create index if not exists soul_ops_at on public.soul_ops (at);
-- 測試鑽石：Beta 測試補給（tf_kit）發的，只能在 Beta 站的高級招魂使用。和存檔裡的鑽石（data.dia）完全分開——
-- Beta 與正式站共用存檔，測試鑽石如果寫進存檔就能拿到正式站用，所以另外放在這張表，任何正式站的功能都讀不到它。
create table if not exists public.soul_tdia (
    user_id uuid primary key references auth.users (id) on delete cascade,
    n       numeric not null default 0 check (n >= 0)
);
-- Beta 測試錢包（2026-12-09）：同一張表再放測試金幣（g）與測試招魂幡（sc）。Beta 站的普通招魂、融合手續費、購買招魂幡只扣測試金幣，
-- 帶魂魄出征只扣測試招魂幡，測試補給也只補到這裡——不碰存檔裡的真實金幣與背包（存檔兩站共用）。正式站完全不讀這張表。
alter table public.soul_tdia add column if not exists g numeric not null default 0 check (g >= 0);
alter table public.soul_tdia add column if not exists sc integer not null default 0 check (sc >= 0);
alter table public.tf_unlocks enable row level security;
alter table public.tf_log enable row level security;
alter table public.soul_bank enable row level security;
alter table public.soul_ops enable row level security;
alter table public.soul_tdia enable row level security;
revoke all on public.tf_unlocks, public.tf_log, public.soul_bank, public.soul_ops, public.soul_tdia from anon, authenticated;
insert into public.game_config (k, v) values ('tf', '{"on":{"prod":"off","beta":"tester"}}'::jsonb) on conflict (k) do nothing;
-- 舊版（變身卡）的函式：使用卡片與卡片合成已經由收服與魂魄融合取代
drop function if exists public.tf_use(text, integer);
drop function if exists public.tf_fuse(jsonb, integer);
-- 狩獵魂魄（副本掉落）已移除
drop function if exists public._tf_drop(uuid, public.runs, jsonb, jsonb, text, integer);
drop function if exists public._tf_mob(jsonb, jsonb);

-- 這個角色在目前這一站能不能用變身卡系統（掉落設定裡要有 tf；開關照 game_config 'tf' 的 on）
create or replace function public._tf_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_typeof(public._cfg() -> 'tf') = 'object', false)
        and coalesce(public._aw_on(p_role, coalesce((select gc.v from public.game_config gc where gc.k = 'tf'), '{}'::jsonb)), false)
$$;

create or replace function public._tf_log(p_uid uuid, p_ev text, p_k text, p_q integer, p_n integer, p_res text, p_up boolean, p_gold numeric, p_ref jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
    begin
        insert into public.tf_log (user_id, env, role, ev, k, q, n, res, up, gold, ref)
            values (p_uid, coalesce(public._client() ->> 'ch', 'prod'), (select p.role from public.profiles p where p.id = p_uid), p_ev, p_k, p_q::smallint, coalesce(p_n, 1), p_res, p_up, coalesce(p_gold, 0), p_ref);
    exception when others then null;
    end;
end $$;

-- 世界廣播（kind = 'tf'）：正式站只有一般玩家上廣播（GM 與測試帳號不上），Beta 都上
create or replace function public._tf_bc(p_uid uuid, p_key text, p_data jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    p  public.profiles;
    ch text := coalesce(public._client() ->> 'ch', 'prod');
    i  bigint;
begin
    begin
        select * into p from public.profiles where id = p_uid;
        if not found or p.banned or not (p.role = 'player' or ch = 'beta') then return null; end if;
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (ch, 'tf', p_key, p_uid, coalesce(p_data, '{}'::jsonb) || jsonb_build_object('n', coalesce(p.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
        return i;
    exception when others then return null;
    end;
end $$;

-- 魂魄資產的站別：prod｜beta（用戶端標頭 x-ol-client 的頻道；沒有標頭 = prod）。收服與魂魄庫的所有讀寫都只看這一站。
-- ol.soul_env：只有伺服器內部的一次性轉換（_soul_migrate）在自己的交易裡指定，用戶端沒有任何途徑能設定它
create or replace function public._soul_env() returns text
language sql stable set search_path = '' as $$
    select coalesce(nullif(current_setting('ol.soul_env', true), ''), case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end)
$$;

-- 魂魄入庫（記在目前這一站，_soul_env）：第一次取得 → 永久收服（tf_unlocks），回傳 true；已經收服 → 魂魄庫 +1，回傳 false。
-- p_ev 有值時順手寫一筆流水（k = tc_<魂魄>）。呼叫的地方都已經鎖住這個帳號的存檔，所以同一個帳號不會並行入庫。
create or replace function public._soul_give(p_uid uuid, p_form text, p_ev text, p_ref jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    nw integer;
    ev text := public._soul_env();
begin
    insert into public.tf_unlocks (user_id, form, env) values (p_uid, p_form, ev) on conflict (user_id, form, env) do nothing;
    get diagnostics nw = row_count;
    if nw = 0 then
        insert into public.soul_bank as b (user_id, form, env, n) values (p_uid, p_form, ev, 1) on conflict (user_id, form, env) do update set n = b.n + 1;
    end if;
    if p_ev is not null then
        begin
            insert into public.tf_log (user_id, env, role, ev, k, q, n, isnew, ref)
                values (p_uid, ev, (select p.role from public.profiles p where p.id = p_uid), p_ev, 'tc_' || p_form,
                        (public._cfg() -> 'tf' -> 'forms' -> p_form ->> 'q')::smallint, 1, nw = 1, p_ref);
        exception when others then null;
        end;
    end if;
    return nw = 1;
end $$;

-- 這個帳號在目前這一站的魂魄庫 { 魂魄: 數量 }（只列還有的）與已收服清單
create or replace function public._soul_bank(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_object_agg(b.form, b.n) from public.soul_bank b where b.user_id = p_uid and b.env = public._soul_env() and b.n > 0), '{}'::jsonb)
$$;
create or replace function public._soul_un(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_agg(u.form order by u.at, u.form) from public.tf_unlocks u where u.user_id = p_uid and u.env = public._soul_env()), '[]'::jsonb)
$$;

-- 這個帳號現在能用的測試鑽石：只有 Beta 站的測試玩家與 GM 才有（其他情況一律 0）
create or replace function public._soul_tdia(p_uid uuid) returns numeric
language sql stable security definer set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' and (select p.role from public.profiles p where p.id = p_uid) in ('tester', 'gm')
        then coalesce((select t.n from public.soul_tdia t where t.user_id = p_uid), 0) else 0 end
$$;

-- Beta 測試錢包：Beta 站回傳 { dia: 測試鑽石, gold: 測試金幣, sc: 測試招魂幡 }（沒有領過補給 = 全部 0），正式站回傳 null（用戶端照常用存檔裡的金幣、鑽石與背包）
create or replace function public._soul_tw(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when public._soul_env() = 'beta' then coalesce((select jsonb_build_object('dia', t.n, 'gold', t.g, 'sc', t.sc) from public.soul_tdia t where t.user_id = p_uid),
        '{"dia": 0, "gold": 0, "sc": 0}'::jsonb) end
$$;

-- 村莊魂魄展示（2026-12-09）：城鎮連線是公開的轉送頻道，玩家送出的資料都可以被改。所以「我選的魂魄」附上一個伺服器發的展示憑證：
--   tok = sha256(伺服器密鑰 spec.key ':soul:' 站別 '|' 小寫名稱 '|' 魂魄) 的前 16 個十六進位字。只有已收服的魂魄、目前這一站才拿得到；
--   別人看到時把（名稱、魂魄、憑證）批次交給 soul_show_ok 核對（不讀任何資料表、不寫入），核對不過就不畫。Beta 的憑證在正式站核對不過。
create or replace function public._soul_vtok(p_env text, p_name text, p_form text) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or coalesce(p_name, '') = '' then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':soul:' || p_env || '|' || lower(p_name) || '|' || p_form, 'UTF8')), 'hex'), 16) end
$$;
-- 自己的展示憑證：{ 魂魄: 憑證 }，只有這一站已收服的魂魄
create or replace function public._soul_vt(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_object_agg(u.form, public._soul_vtok(u.env, p.name, u.form)) from public.tf_unlocks u join public.profiles p on p.id = u.user_id
                     where u.user_id = p_uid and u.env = public._soul_env() and coalesce(p.name, '') <> ''), '{}'::jsonb)
$$;
-- 核對別人展示的魂魄：p_q = [[名稱, 魂魄, 憑證], …]（最多 40 筆）→ [true|false, …]。這一站的招魂開關關著（off）時一律 false。
create or replace function public.soul_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                coalesce((select g.v -> 'on' ->> public._soul_env() from public.game_config g where g.k = 'tf'), 'off') <> 'off'
                and jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and length(x ->> 1) <= 16
                and x ->> 2 = public._soul_vtok(public._soul_env(), x ->> 0, x ->> 1), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;

-- 進城時讀一次：{ ok, on, un: [已收服的魂魄], bank: { 魂魄: 魂魄庫裡的數量 }, tdia: 測試鑽石（只有 Beta 站的測試帳號有）, kit: 這個帳號能不能領 Beta 測試補給 }。沒開放 = { ok: true, on: false }
create or replace function public.tf_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._tf_on(p.role) then return jsonb_build_object('ok', true, 'on', false, 'un', '[]'::jsonb, 'bank', '{}'::jsonb); end if;
    return jsonb_build_object('ok', true, 'on', true, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid), 'vt', public._soul_vt(uid),
        'kit', p.role in ('tester', 'gm') and (public._client() ->> 'ch') = 'beta');
end $$;

-- 招魂：p_kind = 'n' 普通（金幣）｜'h' 高級（鑽石）；p_n = 1，或設定有 n10 時可以 10。價格、貨幣、各品質機率都在掉落設定的 tf.sum（沒有設定 = 不能招魂）。
-- 伺服器擲品質（p[品質] %）再從那個品質的魂魄裡平均抽一個；扣款、入庫（_soul_give）、紀錄（soul_ops）、存檔版本在同一個交易裡。
-- p_key：用戶端這一次招魂的識別碼（8～64 個字）。同一個識別碼再送一次（斷線重送、重複點擊、另一個分頁）只回傳原本那一次的結果（dup: true），不再扣款、不再抽。
-- Beta 站：一律只扣 Beta 測試錢包（soul_tdia：普通招魂扣測試金幣 g、高級招魂扣測試鑽石 n；紀錄的 cur = 'tgold'／'tdia'），不夠就拒絕——絕不動存檔裡的真實金幣與鑽石。
-- 回傳 { ok: true, kind, n, res: [{ f, q, new }], cur（gold｜dia｜tdia）, cost, rev, data, un, bank, tdia, bc } 或 { ok: false, reason: banned | restart | ops | off | bad | stale | gold | dia }
create or replace function public.soul_summon(p_kind text, p_n integer, p_rev integer, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    sm   jsonb;
    op   public.soul_ops;
    d    jsonb;
    rv   integer;
    cur  text;
    cost numeric;
    bal  numeric;
    r    numeric;
    q    integer;
    i    integer;
    j    integer;
    f    text;
    nw   boolean;
    res  jsonb := '[]'::jsonb;
    ec   jsonb := '{}'::jsonb;
    bc   bigint;
    b2   bigint;
    td   numeric := 0;
    tst  boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('soul', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    sm := c -> 'tf' -> 'sum' -> coalesce(p_kind, '');
    if p_kind is null or p_kind not in ('n', 'h') or p_n is null or p_key is null or char_length(p_key) not between 8 and 64
       or jsonb_typeof(sm) is distinct from 'object' or jsonb_typeof(sm -> 'p') is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    -- 同一個識別碼已經招過：回傳原本的結果（不看存檔版本——那一次已經讓版本前進了）
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
    if found then
        if op.kind <> p_kind or op.n <> p_n or coalesce(op.env, 'prod') <> public._soul_env() then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'rev', rv, 'data', d,
            'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
    end if;
    cur := sm ->> 'cur';
    cost := case when p_n = 1 then (sm ->> 'cost')::numeric when p_n = 10 then (sm ->> 'n10')::numeric end;
    if cur is null or cur not in ('gold', 'dia') or cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- 設定漏填 = 不能招魂
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bal := case when jsonb_typeof(d -> cur) = 'number' then (d ->> cur)::numeric else 0 end;
    tst := public._soul_env() = 'beta'; -- Beta 站只用測試錢包（存檔那一列已經鎖住，同一個帳號不會並行扣款）
    if tst then
        td := coalesce((select case when cur = 'gold' then t.g else t.n end from public.soul_tdia t where t.user_id = uid), 0);
        if td < cost then return jsonb_build_object('ok', false, 'reason', cur); end if;
    elsif bal < cost then return jsonb_build_object('ok', false, 'reason', cur); end if; -- 金幣／鑽石不夠：什麼都不扣
    for i in 1 .. p_n loop
        r := random() * 100; q := null;
        for j in 0 .. jsonb_array_length(sm -> 'p') - 1 loop
            if r < (sm -> 'p' ->> j)::numeric then q := j; exit; end if;
            r := r - (sm -> 'p' ->> j)::numeric;
        end loop;
        q := coalesce(q, 0); -- 機率合計不到 100 的零頭算最低品質
        f := null;
        select t.key into f from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q order by random() limit 1;
        if f is null then raise exception 'soul pool empty: q%', q using errcode = '22023'; end if; -- 設定錯誤：整筆退回，不扣款
        nw := public._soul_give(uid, f, 'sum', jsonb_build_object('kind', p_kind, 'key', p_key));
        res := res || jsonb_build_array(jsonb_build_object('f', f, 'q', q, 'new', nw));
        ec := ec || jsonb_build_object('soul_got|q' || q, coalesce((ec ->> ('soul_got|q' || q))::integer, 0) + 1);
        if q >= 3 then -- 紫色以上：世界廣播（紅色由用戶端顯示成傳說廣播）
            b2 := public._tf_bc(uid, 'ss:' || uid || ':' || p_key || ':' || i, jsonb_build_object('k', 'tc_' || f, 'q', q, 'src', 'sum', 'kind', p_kind));
            bc := coalesce(b2, bc);
        end if;
    end loop;
    if tst then
        cur := case when cur = 'gold' then 'tgold' else 'tdia' end;
        update public.soul_tdia t set g = t.g - case when cur = 'tgold' then cost else 0 end, n = t.n - case when cur = 'tdia' then cost else 0 end where t.user_id = uid;
        bal := td;
    else
        d := d || jsonb_build_object(cur, bal - cost);
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid; -- 用測試錢包時存檔內容不變，版本照樣前進（其他分頁同時送出的請求會被擋下）
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, p_kind, p_n, cur, cost, res, coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_summon', uid, jsonb_build_object('kind', p_kind, 'n', p_n, 'cur', cur, 'cost', cost, 'left', bal - cost, 'res', res, 'key', p_key, 'rev', rv + 1));
    perform public._econ(uid, ec || jsonb_build_object(cur || '_out:soul_sum', cost, 'soul_sum|' || p_kind, p_n));
    return jsonb_build_object('ok', true, 'kind', p_kind, 'n', p_n, 'res', res, 'cur', cur, 'cost', cost, 'rev', rv + 1, 'data', d,
        'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid), 'bc', bc);
end $$;

-- 魂魄融合：p_souls = { 魂魄: 數量 }，全部同一個品質、合計剛好 fuse.n 個，只從魂魄庫（重複取得的）扣——已經永久收服的那一個不會被消耗。
-- 升階機率 fuse.up[品質]，否則得到同品質的隨機一個；結果一樣走 _soul_give（還沒收服的直接永久收服，否則進魂魄庫）。扣材料、扣手續費、發結果在同一個交易裡。
-- p_key 和 soul_summon 一樣：同一個識別碼重送只回傳原本的結果。
-- 回傳 { ok: true, got, q, up, new, fee, rev, data, un, bank, bc } 或 { ok: false, reason: banned | restart | ops | off | bad | top | stale | gold | noitem }
create or replace function public.soul_fuse(p_souls jsonb, p_rev integer, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    fz   jsonb;
    op   public.soul_ops;
    d    jsonb;
    rv   integer;
    e    record;
    q    integer := null;
    q2   integer;
    tot  integer := 0;
    fee  numeric;
    tst  boolean := false;
    gold numeric;
    up   boolean;
    got  text;
    nw   boolean;
    res  jsonb;
    cnt  integer;
    bc   bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('soul', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    fz := c -> 'tf' -> 'fuse';
    if p_souls is null or jsonb_typeof(p_souls) <> 'object' or jsonb_typeof(fz) is distinct from 'object' or p_key is null or char_length(p_key) not between 8 and 64 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
    if found then
        if op.kind <> 'f' or coalesce(op.env, 'prod') <> public._soul_env() then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid));
    end if;
    for e in select t.key as k, t.value as v from jsonb_each(p_souls) t order by t.key loop
        if not (c -> 'tf' -> 'forms') ? e.k or jsonb_typeof(e.v) <> 'number' or (e.v #>> '{}') !~ '^[0-9]{1,3}$' or (e.v #>> '{}')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if q is null then q := (c -> 'tf' -> 'forms' -> e.k ->> 'q')::integer; elsif q <> (c -> 'tf' -> 'forms' -> e.k ->> 'q')::integer then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        tot := tot + (e.v #>> '{}')::integer;
    end loop;
    if q is null or tot <> coalesce((fz ->> 'n')::integer, 4) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if q >= jsonb_array_length(fz -> 'up') then return jsonb_build_object('ok', false, 'reason', 'top'); end if; -- 最高品質不能再融合
    fee := greatest(coalesce(public._at(fz -> 'fee', q), 0), 0);
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    tst := public._soul_env() = 'beta'; -- Beta 站：手續費只扣測試金幣
    gold := case when tst then coalesce((select t.g from public.soul_tdia t where t.user_id = uid), 0) when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < fee then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    -- 先確認魂魄庫裡每一種都夠，再一起扣（不夠就什麼都不動）
    if exists (select 1 from jsonb_each(p_souls) t where coalesce((select b.n from public.soul_bank b where b.user_id = uid and b.form = t.key and b.env = public._soul_env()), 0) < (t.value #>> '{}')::integer) then
        return jsonb_build_object('ok', false, 'reason', 'noitem');
    end if;
    update public.soul_bank b set n = b.n - (p_souls ->> b.form)::integer where b.user_id = uid and b.env = public._soul_env() and p_souls ? b.form;
    up := random() < coalesce(public._at(fz -> 'up', q), 0);
    q2 := q + case when up then 1 else 0 end;
    select t.key into got from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q2 order by random() limit 1;
    if got is null then -- 下一個品質還沒有任何魂魄：照同品質給
        up := false; q2 := q;
        select t.key into got from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q2 order by random() limit 1;
    end if;
    if got is null then raise exception 'soul pool empty: q%', q2 using errcode = '22023'; end if;
    nw := public._soul_give(uid, got, null, null);
    if tst then update public.soul_tdia t set g = t.g - fee where t.user_id = uid; else d := d || jsonb_build_object('gold', gold - fee); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    begin
        insert into public.tf_log (user_id, env, role, ev, k, q, n, res, up, gold, isnew, ref)
            values (uid, coalesce(public._client() ->> 'ch', 'prod'), p.role, 'fuse', null, q::smallint, tot, 'tc_' || got, up, fee, nw, jsonb_build_object('use', p_souls, 'key', p_key));
    exception when others then null;
    end;
    perform public._econ(uid, jsonb_build_object(case when tst then 'tgold_out:tf_fuse' else 'gold_out:tf_fuse' end, fee, 'tf_fuse|q' || q, 1, 'tf_fuse_up|q' || q, case when up then 1 else 0 end));
    if up and q2 >= 3 then bc := public._tf_bc(uid, 'sf:' || uid || ':' || p_key, jsonb_build_object('k', 'tc_' || got, 'q', q2, 'src', 'fuse')); end if;
    res := jsonb_build_object('got', got, 'q', q2, 'up', up, 'new', nw);
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, 'f', tot, case when tst then 'tgold' else 'gold' end, fee, res || jsonb_build_object('use', p_souls), coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_fuse', uid, jsonb_build_object('use', p_souls, 'got', got, 'q', q2, 'up', up, 'new', nw, 'fee', fee, 'key', p_key, 'rev', rv + 1));
    -- 監控（只記錄）：一小時內融合超過 300 次
    select count(*) into cnt from public.tf_log l where l.user_id = uid and l.ev = 'fuse' and l.at > now() - interval '1 hour';
    if cnt > 300 then perform public._flag(uid, 'tf_fuse_many', 1, public._today(), jsonb_build_object('n', cnt)); end if;
    return res || jsonb_build_object('ok', true, 'fee', fee, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid), 'bc', bc);
end $$;

-- 查回一次已經完成的招魂／融合（斷線、關掉祭壇、重新整理之後用同一個識別碼查）：只讀，不會再抽、不扣任何東西。
-- 回傳和當初相同的結果加 dup: true（招魂 { kind, n, res, cur, cost, un, bank }；融合 { kind: 'f', got, q, up, new, fee, un, bank }，都另外帶目前存檔的 rev 與 data）；沒有這個識別碼 = { ok: false, reason: 'none' }
create or replace function public.soul_op(p_key text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    op  public.soul_ops;
    d   jsonb;
    rv  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key and coalesce(o.env, 'prod') = public._soul_env(); -- 只查這一站的紀錄
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select s.data, s.rev into d, rv from public.saves s where s.user_id = uid; -- 目前的存檔（當時已經扣過款）：用戶端直接換上
    if op.kind = 'f' then
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'kind', 'f', 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid));
    end if;
    return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
end $$;

-- 向招魂師買招魂幡（金幣回收）。Beta 站：只扣測試金幣、招魂幡進 Beta 測試錢包（sc），不進背包。回傳 { ok: true, n, gold, rev, data, tw } 或 { ok: false, reason: banned | restart | ops | off | bad | stale | gold | full }
create or replace function public.tf_buy(p_n integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    k    text;
    d    jsonb;
    rv   integer;
    cost numeric;
    gold numeric;
    res  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('soul', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    k := c -> 'tf' ->> 'scroll';
    if k is null or p_n is null or p_n < 1 or p_n > coalesce((c -> 'tf' ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    cost := greatest(coalesce((c -> 'tf' ->> 'price')::numeric, 0), 0) * p_n;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if public._soul_env() = 'beta' then -- Beta 站：測試金幣 → 測試招魂幡（存檔內容不變，版本照樣前進）
        if coalesce((select t.g from public.soul_tdia t where t.user_id = uid), 0) < cost then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        if coalesce((select t.sc from public.soul_tdia t where t.user_id = uid), 0) + p_n > 999 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        update public.soul_tdia t set g = t.g - cost, sc = t.sc + p_n where t.user_id = uid;
        update public.saves set rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._tf_log(uid, 'buy', k, null, p_n, null, null, cost, jsonb_build_object('cur', 'tgold'));
        perform public._econ(uid, jsonb_build_object('tgold_out:tfscroll', cost));
        return jsonb_build_object('ok', true, 'n', p_n, 'gold', cost, 'rev', rv + 1, 'data', d, 'tw', public._soul_tw(uid));
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < cost then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    res := public._bag_add(d, k, p_n, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    d := (res -> 'd') || jsonb_build_object('gold', gold - cost, 'bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'buy', k, null, p_n, null, null, cost, null);
    perform public._econ(uid, jsonb_build_object('gold_out:tfscroll', cost, 'tf_scroll_buy', p_n));
    return jsonb_build_object('ok', true, 'n', p_n, 'gold', cost, 'rev', rv + 1, 'data', d);
end $$;

-- 帶著變身出征：檢查解鎖 → 開場（run_start 的所有規則照舊）→ 扣 1 張變身卷軸，全部在同一個交易裡；任何一步不成立就什麼都不扣。
-- p_key：用戶端這一次出征的識別碼（8～64 個字）。同一個識別碼再送一次（斷線重送、重複點擊）回傳原本那一場，不會再扣卷軸、也不會多開一場。
-- 回傳 run_start 的結果再加上 { tf, rev, data }（重送時多一個 dup: true），或 { ok: false, reason: banned | off | bad | stale | tflock | noscroll | run_start 的各種原因 }
create or replace function public.tf_run_start(p_dungeon text, p_diff integer, p_cls text, p_form text, p_rev integer, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    k   text;
    r   public.runs;
    d   jsonb;
    rv  integer;
    res jsonb;
    rs  jsonb;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    k := c -> 'tf' ->> 'scroll';
    if k is null or p_form is null or not (c -> 'tf' -> 'forms') ? p_form or p_key is null or char_length(p_key) not between 8 and 64 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    -- 同一個識別碼已經開過場：回傳那一場（只限還沒結算、和這次相同的副本・難度・變身）
    select * into r from public.runs where user_id = uid and tfk = p_key;
    if found then
        if r.settled_at is not null or r.dungeon <> p_dungeon or r.diff <> p_diff or r.tf is distinct from p_form then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return jsonb_build_object('ok', true, 'run', r.id, 'sk', public._spec_rs(r.id), 'tf', r.tf, 'dup', true, 'rev', rv, 'data', d);
    end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if not exists (select 1 from public.tf_unlocks u where u.user_id = uid and u.form = p_form and u.env = public._soul_env()) then return jsonb_build_object('ok', false, 'reason', 'tflock'); end if;
    if public._soul_env() = 'beta' then -- Beta 站：只扣測試招魂幡（Beta 測試錢包），背包裡的招魂幡不動
        if coalesce((select t.sc from public.soul_tdia t where t.user_id = uid), 0) < 1 then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
    else
        res := public._bag_take(d, k, 1);
        if (res ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
    end if;
    rs := public.run_start(p_dungeon, p_diff, p_cls);
    if not coalesce((rs ->> 'ok')::boolean, false) then return rs; end if; -- 開場被拒絕（維護、重啟、未解鎖的難度…）：到這裡還沒寫入任何東西
    if res is null then update public.soul_tdia t set sc = t.sc - 1 where t.user_id = uid; else d := res -> 'd'; end if;
    update public.runs set tf = p_form, tfk = p_key where id = (rs ->> 'run')::uuid;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'run', p_form, (c -> 'tf' -> 'forms' -> p_form ->> 'q')::integer, 1, null, null, 0, jsonb_build_object('run', rs -> 'run', 'dg', p_dungeon, 'df', p_diff));
    perform public._econ(uid, jsonb_build_object('tf_scroll_use', 1, 'tf_run|' || p_form, 1));
    return rs || jsonb_build_object('tf', p_form, 'rev', rv + 1, 'data', d, 'tw', public._soul_tw(uid));
end $$;

-- Beta 測試補給：只有測試玩家與 GM、只在 Beta 站、每個帳號 1 小時一次。每種魂魄各幾個（依品質 5／5／4／2／1，直接入庫：第一個收服、其餘進魂魄庫）
-- ＋Beta 測試錢包：測試鑽石 3,000、測試金幣 200,000、測試招魂幡 20（各自補到這個數量為止，不累積；只能在 Beta 站使用）。不寫進存檔、不進背包。
-- 測試鑽石不寫進存檔（Beta 與正式站共用存檔），放在 soul_tdia：正式站的任何功能（鑽石轉盤、未來的鑽石用途）都讀不到，也不能轉成存檔裡的鑽石。
-- 測試補給的魂魄記在 Beta 這一站（_soul_env = beta）：正式站看不到、不能用，也不算進正式站的收藏。
create or replace function public.tf_kit(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    d   jsonb;
    rv  integer;
    f   record;
    res jsonb;
    kd  constant numeric := 3000;
    kg  constant numeric := 200000;
    ks  constant integer := 20;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if (public._client() ->> 'ch') is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('test', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'tf_kit' and a.at > now() - interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for f in select t.key as k, (t.value ->> 'q')::integer as q from jsonb_each(c -> 'tf' -> 'forms') t order by 2, 1 loop
        for i in 1 .. (array[5, 5, 4, 2, 1])[least(f.q, 4) + 1] loop perform public._soul_give(uid, f.k, 'kit', null); end loop;
    end loop;
    update public.saves set rev = rv + 1, updated_at = now() where user_id = uid; -- 存檔內容不變（版本前進，讓其他分頁重新讀取）
    insert into public.soul_tdia as t (user_id, n, g, sc) values (uid, kd, kg, ks) on conflict (user_id) do update set n = greatest(t.n, kd), g = greatest(t.g, kg), sc = greatest(t.sc, ks);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tf_kit', uid, jsonb_build_object('tdia', kd, 'tgold', kg, 'tsc', ks));
    perform public._econ(uid, jsonb_build_object('tf_kit', 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
end $$;

-- GM：招魂系統的營運統計（最近 p_days 天，1～90）。只讀。
--   on 各站開關、pub 正式設定裡有沒有魂魄、cfg 目前 GM 看到的設定（招魂價格與機率、融合機率與手續費、招魂幡價格）、
--   log 流水彙總（站別×角色×事件×品質：次數、個數、新收服、金幣、升階次數）、sum 招魂產出（站別×角色×普通／高級×品質：個數、新收服）、
--   spend 招魂花費（站別×角色×普通／高級：操作次數、招魂次數、金幣、鑽石）、fuse 融合結果分布、
--   own 各魂魄的收服人數、tier 各品質的收藏人數、users、sets 完成 N 組的人數分布、setn 各組完成人數、held 魂魄庫存量（tc_<魂魄>）、top 持有最多的帳號——這幾項只算「目前這一站」（env）的魂魄資產；held 另含全服招魂幡存量、
--   runs 出征次數與魂魄入體的比例、forms 各魂魄的入體次數、top 持有最多的帳號、warn 異常（單日融合、招魂次數特別多的帳號；舊版的副本掉落紀錄仍會列出）
create or replace function public.gm_tf_stats(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := public._cfg();
    days integer := least(greatest(coalesce(p_days, 7), 1), 90);
    t0   timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90));
    ev   text := public._soul_env();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('days', days, 'env', ev,
        'on', coalesce((select gc.v -> 'on' from public.game_config gc where gc.k = 'tf'), '{}'::jsonb),
        'pub', coalesce(jsonb_typeof((select g.v -> 'tf' from public.game_config g where g.k = 'loot')) = 'object', false),
        'cfg', coalesce(c -> 'tf', '{}'::jsonb) - 'forms' - 'sets',
        'log', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'ev', x.ev, 'q', x.q, 'c', x.c, 'n', x.n, 'nw', x.nw, 'gold', x.gold, 'up', x.up) order by x.env, x.ev, x.q, x.role)
            from (select l.env, coalesce(l.role, 'player') as role, l.ev, l.q, count(*) as c, sum(l.n) as n, count(*) filter (where l.isnew) as nw, sum(l.gold) as gold, count(*) filter (where l.up) as up
                  from public.tf_log l where l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'sum', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'kind', x.kind, 'q', x.q, 'c', x.c, 'nw', x.nw) order by x.env, x.kind, x.role, x.q)
            from (select l.env, coalesce(l.role, 'player') as role, coalesce(l.ref ->> 'kind', '?') as kind, l.q, count(*) as c, count(*) filter (where l.isnew) as nw
                  from public.tf_log l where l.ev = 'sum' and l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'spend', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'kind', x.kind, 'ops', x.ops, 'pulls', x.pulls, 'gold', x.gold, 'dia', x.dia, 'tdia', x.tdia, 'tgold', x.tgold) order by x.env, x.kind, x.role)
            from (select coalesce(o.env, 'prod') as env, coalesce(o.role, 'player') as role, o.kind, count(*) as ops, sum(o.n) as pulls,
                         coalesce(sum(o.cost) filter (where o.cur = 'gold'), 0) as gold, coalesce(sum(o.cost) filter (where o.cur = 'dia'), 0) as dia,
                         coalesce(sum(o.cost) filter (where o.cur = 'tdia'), 0) as tdia, coalesce(sum(o.cost) filter (where o.cur = 'tgold'), 0) as tgold
                  from public.soul_ops o where o.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'fuse', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'q', x.q, 'res', x.res, 'c', x.c) order by x.env, x.q, x.res)
            from (select l.env, l.q, l.res, count(*) as c from public.tf_log l where l.ev = 'fuse' and l.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'own', coalesce((select jsonb_object_agg(x.form, x.c) from (select u.form, count(*) as c from public.tf_unlocks u where u.env = ev group by 1) x), '{}'::jsonb),
        'tier', coalesce((select jsonb_object_agg(x.q, x.c) from (select (c -> 'tf' -> 'forms' -> u.form ->> 'q') as q, count(distinct u.user_id) as c from public.tf_unlocks u
            where u.env = ev and (c -> 'tf' -> 'forms') ? u.form group by 1) x), '{}'::jsonb),
        'users', (select count(distinct u.user_id) from public.tf_unlocks u where u.env = ev),
        'sets', coalesce((select jsonb_object_agg(y.n, y.c) from (select x.n, count(*) as c from (
                select z.user_id, (select count(*) from jsonb_each(c -> 'tf' -> 'sets') s where (s.value -> 'f') <@ z.fs) as n
                from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u where u.env = ev group by u.user_id) z) x group by 1) y), '{}'::jsonb),
        'setn', coalesce((select jsonb_object_agg(s.key, (select count(*) from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u where u.env = ev group by u.user_id) z where (s.value -> 'f') <@ z.fs))
            from jsonb_each(c -> 'tf' -> 'sets') s), '{}'::jsonb),
        'held', coalesce((select jsonb_object_agg('tc_' || x.form, x.n) from (select b.form, sum(b.n) as n from public.soul_bank b where b.env = ev and b.n > 0 group by 1) x), '{}'::jsonb)
            || coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
                from public.saves sv, public._inv_all(sv.data) t(x) where t.x ->> 'k' = (c -> 'tf' ->> 'scroll') group by 1) x), '{}'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'all', x.a, 'tf', x.t) order by x.env)
            from (select coalesce(r.env, 'prod') as env, count(*) as a, count(*) filter (where r.tf is not null) as t from public.runs r where r.started_at >= greatest(t0, now() - interval '3 days') group by 1) x), '[]'::jsonb),
        'forms', coalesce((select jsonb_object_agg(x.k, x.c) from (select l.k, count(*) as c from public.tf_log l where l.ev = 'run' and l.at >= t0 group by 1) x), '{}'::jsonb),
        'top', coalesce((select jsonb_agg(jsonb_build_object('uid', y.user_id, 'name', y.name, 'role', y.role, 'un', y.un, 'cards', y.cards) order by y.un + y.cards desc)
            from (select x.user_id, coalesce(pp.name, '（未命名）') as name, pp.role, x.un, x.cards
                  from (select z.user_id, sum(z.un) as un, sum(z.cards) as cards from (
                            select u.user_id, count(*) as un, 0::bigint as cards from public.tf_unlocks u where u.env = ev group by 1
                            union all select b.user_id, 0, sum(b.n) from public.soul_bank b where b.env = ev and b.n > 0 group by 1) z group by 1) x
                  join public.profiles pp on pp.id = x.user_id order by x.un + x.cards desc limit 15) y), '[]'::jsonb),
        'warn', coalesce((select jsonb_agg(jsonb_build_object('uid', x.user_id, 'name', coalesce(pp.name, '（未命名）'), 'role', pp.role, 'day', x.day, 'ev', x.ev, 'n', x.n) order by x.n desc)
            from (select l.user_id, (l.at at time zone 'Asia/Taipei')::date as day, l.ev, sum(l.n) as n from public.tf_log l where l.at >= t0 and l.ev in ('drop', 'fuse', 'sum') group by 1, 2, 3
                  having (l.ev = 'drop' and sum(l.n) >= 20) or (l.ev = 'fuse' and count(*) >= 200) or (l.ev = 'sum' and count(*) >= 1000)) x join public.profiles pp on pp.id = x.user_id), '[]'::jsonb));
end $$;

-- GM：某位玩家的魂魄資產（兩站都列，各自標示）。{ un: [{ form, at, env }], bank: { prod: { 魂魄: 數量 }, beta: { … } }, held: { 招魂幡: 張數 }, log: 最近 60 筆流水, ops: 最近 30 次招魂／融合 }
create or replace function public.gm_tf_user(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := public._cfg();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object(
        'un', coalesce((select jsonb_agg(jsonb_build_object('form', u.form, 'at', u.at, 'env', u.env) order by u.at) from public.tf_unlocks u where u.user_id = p_user), '[]'::jsonb),
        'bank', jsonb_build_object(
            'prod', coalesce((select jsonb_object_agg(b.form, b.n) from public.soul_bank b where b.user_id = p_user and b.env = 'prod' and b.n > 0), '{}'::jsonb),
            'beta', coalesce((select jsonb_object_agg(b.form, b.n) from public.soul_bank b where b.user_id = p_user and b.env = 'beta' and b.n > 0), '{}'::jsonb)),
        'held', coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
            from public.saves sv, public._inv_all(sv.data) t(x) where sv.user_id = p_user and t.x ->> 'k' = (c -> 'tf' ->> 'scroll') group by 1) x), '{}'::jsonb),
        'log', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'env', x.env, 'ev', x.ev, 'k', x.k, 'q', x.q, 'n', x.n, 'res', x.res, 'up', x.up, 'new', x.isnew, 'gold', x.gold, 'ref', x.ref) order by x.id desc)
            from (select * from public.tf_log l where l.user_id = p_user order by l.id desc limit 60) x), '[]'::jsonb),
        'ops', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'env', x.env, 'kind', x.kind, 'n', x.n, 'cur', x.cur, 'cost', x.cost, 'res', x.res) order by x.id desc)
            from (select * from public.soul_ops o where o.user_id = p_user order by o.id desc limit 30) x), '[]'::jsonb));
end $$;

-- 一次性資產轉換（2026-12-09，招魂重製）：Beta 期間的變身卡是背包道具，現在魂魄不再是道具。
-- 把每個帳號的背包／倉庫／暫存箱、還沒領的信件附件、攤位上還沒賣出的 tc_* 全部入庫：每種第一個永久收服（如果還沒收服），其餘進魂魄庫；原處移除。
-- 已經解鎖的資格（tf_unlocks）原樣保留。轉換後原處不再有 tc_*，所以重跑不會重複轉換；每個帳號寫一筆 audit_log（轉換前各處的數量、新收服的、進魂魄庫的）。
-- 正式站的變身卡從來沒有開放（只有測試玩家與 GM 的存檔會有），一般玩家的存檔不會被動到。
create or replace function public._soul_migrate() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    rec   record;
    it    record;
    d     jsonb;
    sec   text;
    arr   jsonb;
    cnt   jsonb;        -- { 魂魄: 總數 }
    src   jsonb;        -- { bag／wh／box／mail／stall: 數量 }
    nw    jsonb;
    bk    jsonb;
    f     text;
    n     integer;
    i     integer;
    m     integer;
    users integer := 0;
    total integer := 0;
begin
    perform set_config('ol.soul_env', 'beta', true); -- 變身卡只在 Beta 存在過：轉出來的魂魄記在 Beta（只影響這個交易）
    for rec in
        select s.user_id as uid from public.saves s where exists (select 1 from public._inv_all(s.data) t(x) where t.x ->> 'k' like 'tc\_%')
        union select ml.user_id from public.mails ml where ml.claimed_at is null and ml.deleted_at is null and (ml.expires_at is null or ml.expires_at > now())
            and exists (select 1 from jsonb_array_elements(ml.items) t(x) where t.x ->> 'k' like 'tc\_%')
        union select si.seller from public.stall_items si where si.state = 'on' and si.k like 'tc\_%'
    loop
        cnt := '{}'::jsonb; src := '{}'::jsonb; nw := '[]'::jsonb; bk := '{}'::jsonb;
        select s.data into d from public.saves s where s.user_id = rec.uid for update;
        if found then
            foreach sec in array array['bag', 'wh', 'box'] loop
                arr := d -> sec;
                continue when jsonb_typeof(arr) is distinct from 'array';
                m := 0;
                for it in select t.x from jsonb_array_elements(arr) t(x) where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'tc\_%' loop
                    f := substr(it.x ->> 'k', 4);
                    n := greatest(case when jsonb_typeof(it.x -> 'n') = 'number' then floor((it.x ->> 'n')::numeric)::integer else 1 end, 1);
                    cnt := cnt || jsonb_build_object(f, coalesce((cnt ->> f)::integer, 0) + n); m := m + n;
                end loop;
                continue when m = 0;
                src := src || jsonb_build_object(sec, m);
                if sec = 'box' then -- 暫存箱沒有固定格數：直接拿掉
                    d := d || jsonb_build_object(sec, coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(arr) with ordinality t(x, i)
                        where not (jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'tc\_%')), '[]'::jsonb));
                else -- 背包與倉庫：格子留空
                    d := d || jsonb_build_object(sec, (select jsonb_agg(case when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'tc\_%' then 'null'::jsonb else t.x end order by t.i)
                        from jsonb_array_elements(arr) with ordinality t(x, i)));
                end if;
            end loop;
            if src <> '{}'::jsonb then update public.saves s set data = d, rev = s.rev + 1, updated_at = now() where s.user_id = rec.uid; end if;
        end if;
        -- 還沒領的信件附件（含攤位返還信）：只拿掉 tc_*，其他附件與信件本身不動
        m := 0;
        for it in select ml.id, ml.items from public.mails ml where ml.user_id = rec.uid and ml.claimed_at is null and ml.deleted_at is null and (ml.expires_at is null or ml.expires_at > now())
            and exists (select 1 from jsonb_array_elements(ml.items) t(x) where t.x ->> 'k' like 'tc\_%') for update loop
            for f, n in select substr(t.x ->> 'k', 4), greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)
                from jsonb_array_elements(it.items) t(x) where t.x ->> 'k' like 'tc\_%' loop
                cnt := cnt || jsonb_build_object(f, coalesce((cnt ->> f)::integer, 0) + n); m := m + n;
            end loop;
            update public.mails ml set items = coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(it.items) with ordinality t(x, i) where t.x ->> 'k' not like 'tc\_%'), '[]'::jsonb) where ml.id = it.id;
        end loop;
        if m > 0 then src := src || jsonb_build_object('mail', m); end if;
        -- 攤位上還沒賣出的：下架（標成已返還，不寄信），攤位的剩餘件數跟著減，空了就收攤
        m := 0;
        for it in select si.id, si.stall_id, si.k from public.stall_items si where si.seller = rec.uid and si.state = 'on' and si.k like 'tc\_%' for update loop
            f := substr(it.k, 4);
            cnt := cnt || jsonb_build_object(f, coalesce((cnt ->> f)::integer, 0) + 1); m := m + 1;
            update public.stall_items si set state = 'back' where si.id = it.id;
            update public.stalls st set left_n = greatest(st.left_n - 1, 0) where st.id = it.stall_id;
            update public.stalls st set closed_at = now(), close_why = 'soul' where st.id = it.stall_id and st.closed_at is null and st.left_n = 0;
        end loop;
        if m > 0 then src := src || jsonb_build_object('stall', m); end if;
        continue when cnt = '{}'::jsonb;
        for f, n in select t.key, (t.value #>> '{}')::integer from jsonb_each(cnt) t order by t.key loop
            for i in 1 .. n loop
                if public._soul_give(rec.uid, f, null, null) then nw := nw || to_jsonb(f); else bk := bk || jsonb_build_object(f, coalesce((bk ->> f)::integer, 0) + 1); end if;
            end loop;
            total := total + n;
        end loop;
        users := users + 1;
        insert into public.audit_log (actor, action, target, detail) values (null, 'soul_migrate', rec.uid, jsonb_build_object('from', src, 'cards', cnt, 'new', nw, 'bank', bk));
        begin
            insert into public.tf_log (user_id, env, role, ev, n, ref) values (rec.uid, 'beta', (select p.role from public.profiles p where p.id = rec.uid), 'mig', (select sum((t.value #>> '{}')::integer) from jsonb_each(cnt) t), jsonb_build_object('from', src, 'cards', cnt, 'new', nw, 'bank', bk));
        exception when others then null;
        end;
    end loop;
    perform set_config('ol.soul_env', '', true);
    return jsonb_build_object('users', users, 'souls', total);
end $$;

-- GM 營運活動發放魂魄：發到「目前這一站」（GM 操作的那一站）的資產——第一個永久收服、其餘進魂魄庫（_soul_give，流水 ev = 'gm'）。
-- 一次 1～20 個、原因必填，寫操作履歷。魂魄不能用信件寄送，這是 GM 唯一的發放途徑。
-- 回傳 { ok: true, form, n, new: 這次是不是新收服, env } 或 { ok: false, reason: bad | nouser }
create or replace function public.gm_soul_give(p_user uuid, p_form text, p_n integer, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := public._cfg();
    nw  boolean := false;
    rsn text := btrim(coalesce(p_reason, ''));
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_user is null or p_form is null or not coalesce((c -> 'tf' -> 'forms') ? p_form, false) or p_n is null or p_n < 1 or p_n > 20 or char_length(rsn) < 2 or char_length(rsn) > 200 then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    perform 1 from public.saves sv where sv.user_id = p_user for update; -- 和招魂、融合用同一把鎖，不會和玩家自己的操作並行
    if not found then return jsonb_build_object('ok', false, 'reason', 'nouser'); end if;
    for i in 1 .. p_n loop
        if public._soul_give(p_user, p_form, 'gm', jsonb_build_object('by', auth.uid(), 'reason', rsn)) then nw := true; end if;
    end loop;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_soul_give', p_user,
        jsonb_build_object('form', p_form, 'n', p_n, 'new', nw, 'env', public._soul_env(), 'reason', rsn));
    return jsonb_build_object('ok', true, 'form', p_form, 'n', p_n, 'new', nw, 'env', public._soul_env());
end $$;

-- GM：切換某一站的開放對象（off｜tester｜all），寫操作履歷。正式站要運作還需要把掉落設定公開（loot.sql），見 gm_tf_stats 的 pub
create or replace function public.gm_tf_set(p_site text, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v0 jsonb;
    v1 jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_mode is null or p_site not in ('prod', 'beta') or p_mode not in ('off', 'tester', 'all') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select gc.v into v0 from public.game_config gc where gc.k = 'tf' for update;
    v0 := coalesce(v0, '{}'::jsonb);
    v1 := v0 || jsonb_build_object('on', coalesce(case when jsonb_typeof(v0 -> 'on') = 'object' then v0 -> 'on' end, '{}'::jsonb) || jsonb_build_object(p_site, p_mode));
    insert into public.game_config (k, v) values ('tf', v1) on conflict (k) do update set v = excluded.v, updated_at = now();
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_tf_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'from', v0 -> 'on', 'to', v1 -> 'on'));
    return jsonb_build_object('ok', true, 'on', v1 -> 'on');
end $$;

revoke execute on function public._tf_on(text), public._tf_log(uuid, text, text, integer, integer, text, boolean, numeric, jsonb), public._tf_bc(uuid, text, jsonb), public._soul_env(),
    public._soul_give(uuid, text, text, jsonb), public._soul_bank(uuid), public._soul_un(uuid), public._soul_tdia(uuid), public._soul_tw(uuid), public._soul_vtok(text, text, text), public._soul_vt(uuid), public._soul_migrate(), public.soul_show_ok(jsonb),
    public.tf_state(), public.soul_summon(text, integer, integer, text), public.soul_fuse(jsonb, integer, text), public.soul_op(text), public.tf_buy(integer, integer),
    public.tf_run_start(text, integer, text, text, integer, text), public.tf_kit(integer), public.gm_tf_stats(integer), public.gm_tf_user(uuid), public.gm_tf_set(text, text), public.gm_soul_give(uuid, text, integer, text) from public, anon, authenticated;
grant execute on function public.soul_show_ok(jsonb) to authenticated;
grant execute on function public.tf_state(), public.soul_summon(text, integer, integer, text), public.soul_fuse(jsonb, integer, text), public.soul_op(text), public.tf_buy(integer, integer),
    public.tf_run_start(text, integer, text, text, integer, text), public.tf_kit(integer), public.gm_tf_stats(integer), public.gm_tf_user(uuid), public.gm_tf_set(text, text), public.gm_soul_give(uuid, text, integer, text) to authenticated;
-- 一次性資產轉換：把 Beta 期間的變身卡（背包／倉庫／暫存箱／信件／攤位）轉進魂魄庫。沒有東西可轉時什麼都不做（可重複執行）
select public._soul_migrate() as soul_migrate;

-- @soul_retire
-- 舊版小王魂魄退役（2026-12-13，第三章）：哥布林王 gking → 哥布林法師 gmage、墓穴守衛長 warden → 喪鐘守墓人 knell（四隻都是紫色）。
-- 兩個副本換了專屬小王，舊小王的魂魄從招魂池移除（掉落設定的 tf.forms 不再有它們）；已經持有的照下面的規則轉成新的小王魂魄，總數不變：
--   * 只收服了舊的：收服紀錄直接改成新的（保留原本的收服時間）。
--   * 新舊都收服了：舊的那一個變成新魂魄的重複（新魂魄的魂魄庫 +1）。
--   * 魂魄庫裡的舊魂魄：全部加到新魂魄的魂魄庫。
--   * 還沒結算的場次入體的是舊魂魄：改記成新魂魄（同為紫色，JOB 經驗加成相同）。
-- p_env：轉換哪一站（beta｜prod），兩站的魂魄資產各自獨立。每一筆變動記在 soul_retire_log（回復用），每個帳號寫一筆 audit_log。
-- 重跑不會重複轉換（舊魂魄已經沒有了）。魂魄不是背包道具，背包、倉庫、信件、攤位裡不會有它們，不用處理。
create table if not exists public.soul_retire_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    env     text not null,
    old     text not null,
    new     text not null,
    how     text not null,  -- un：收服紀錄改成新魂魄　dup：新舊都收服了，舊的進新魂魄的魂魄庫　bank：魂魄庫搬過去
    n       integer not null default 1,
    at0     timestamptz     -- un／dup：舊魂魄原本的收服時間（回復用）
);
alter table public.soul_retire_log enable row level security;
revoke all on public.soul_retire_log from anon, authenticated;

create or replace function public._soul_retire(p_env text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    mp jsonb := '{"gking": "gmage", "warden": "knell"}'::jsonb;
    o  text;
    nw text;
    r  record;
    un integer := 0;
    dp integer := 0;
    bk integer := 0;
    rn integer := 0;
    k  integer;
begin
    if p_env is null or p_env not in ('beta', 'prod') then raise exception 'soul_retire: env must be beta or prod' using errcode = '22023'; end if;
    for o, nw in select t.key, t.value #>> '{}' from jsonb_each(mp) t order by t.key loop
        -- 收服紀錄
        for r in select u.user_id, u.at from public.tf_unlocks u where u.form = o and u.env = p_env order by u.user_id for update loop
            if exists (select 1 from public.tf_unlocks x where x.user_id = r.user_id and x.form = nw and x.env = p_env) then
                delete from public.tf_unlocks u where u.user_id = r.user_id and u.form = o and u.env = p_env;
                insert into public.soul_bank as b (user_id, form, env, n) values (r.user_id, nw, p_env, 1) on conflict (user_id, form, env) do update set n = b.n + 1;
                insert into public.soul_retire_log (user_id, env, old, new, how, n, at0) values (r.user_id, p_env, o, nw, 'dup', 1, r.at);
                dp := dp + 1;
            else
                update public.tf_unlocks u set form = nw where u.user_id = r.user_id and u.form = o and u.env = p_env;
                insert into public.soul_retire_log (user_id, env, old, new, how, n, at0) values (r.user_id, p_env, o, nw, 'un', 1, r.at);
                un := un + 1;
            end if;
        end loop;
        -- 魂魄庫
        for r in select b.user_id, b.n from public.soul_bank b where b.form = o and b.env = p_env and b.n > 0 order by b.user_id for update loop
            insert into public.soul_bank as b (user_id, form, env, n) values (r.user_id, nw, p_env, r.n) on conflict (user_id, form, env) do update set n = b.n + excluded.n;
            insert into public.soul_retire_log (user_id, env, old, new, how, n) values (r.user_id, p_env, o, nw, 'bank', r.n);
            bk := bk + r.n;
        end loop;
        delete from public.soul_bank b where b.form = o and b.env = p_env;
        -- 還沒結算的場次
        update public.runs u set tf = nw where u.tf = o and u.settled_at is null and coalesce(u.env, 'prod') = p_env;
        get diagnostics k = row_count; rn := rn + k;
    end loop;
    insert into public.audit_log (actor, action, target, detail)
        select null, 'soul_retire', l.user_id, jsonb_build_object('env', p_env, 'rows', jsonb_agg(jsonb_build_object('old', l.old, 'new', l.new, 'how', l.how, 'n', l.n) order by l.id))
        from public.soul_retire_log l where l.env = p_env and l.at = now() group by l.user_id;
    return jsonb_build_object('env', p_env, 'un', un, 'dup', dp, 'bank', bk, 'runs', rn,
        'users', (select count(distinct l.user_id) from public.soul_retire_log l where l.env = p_env and l.at = now()));
end $$;

-- 回復 _soul_retire（這一站所有還沒回復的轉換，新的先回復）：收服紀錄改回舊魂魄、從新魂魄的魂魄庫扣回搬過去的數量。
-- 轉換之後玩家可能已經把新魂魄拿去融合：扣不夠的部分就只扣到 0，短少的數量回報在 short（GM 另外處理）。
create or replace function public._soul_retire_undo(p_env text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    l     record;
    have  integer;
    took  integer;
    short jsonb := '[]'::jsonb;
    n     integer := 0;
begin
    if p_env is null or p_env not in ('beta', 'prod') then raise exception 'soul_retire_undo: env must be beta or prod' using errcode = '22023'; end if;
    for l in select * from public.soul_retire_log x where x.env = p_env order by x.id desc for update loop
        if l.how = 'un' then
            if exists (select 1 from public.tf_unlocks u where u.user_id = l.user_id and u.form = l.new and u.env = p_env) then
                if exists (select 1 from public.tf_unlocks u where u.user_id = l.user_id and u.form = l.old and u.env = p_env) then
                    delete from public.tf_unlocks u where u.user_id = l.user_id and u.form = l.new and u.env = p_env;
                else
                    update public.tf_unlocks u set form = l.old, at = coalesce(l.at0, u.at) where u.user_id = l.user_id and u.form = l.new and u.env = p_env;
                end if;
            else
                short := short || jsonb_build_array(jsonb_build_object('user', l.user_id, 'form', l.new, 'how', 'un', 'n', 1));
                insert into public.tf_unlocks (user_id, form, env, at) values (l.user_id, l.old, p_env, coalesce(l.at0, now())) on conflict (user_id, form, env) do nothing;
            end if;
        else
            have := coalesce((select b.n from public.soul_bank b where b.user_id = l.user_id and b.form = l.new and b.env = p_env), 0);
            took := least(have, l.n);
            if took > 0 then update public.soul_bank b set n = b.n - took where b.user_id = l.user_id and b.form = l.new and b.env = p_env; end if;
            if took < l.n then short := short || jsonb_build_array(jsonb_build_object('user', l.user_id, 'form', l.new, 'how', l.how, 'n', l.n - took)); end if;
            if l.how = 'dup' then
                insert into public.tf_unlocks (user_id, form, env, at) values (l.user_id, l.old, p_env, coalesce(l.at0, now())) on conflict (user_id, form, env) do nothing;
            else
                insert into public.soul_bank as b (user_id, form, env, n) values (l.user_id, l.old, p_env, l.n) on conflict (user_id, form, env) do update set n = b.n + excluded.n;
            end if;
        end if;
        insert into public.audit_log (actor, action, target, detail) values (null, 'soul_retire_undo', l.user_id, jsonb_build_object('env', p_env, 'old', l.old, 'new', l.new, 'how', l.how, 'n', l.n));
        delete from public.soul_retire_log x where x.id = l.id;
        n := n + 1;
    end loop;
    return jsonb_build_object('env', p_env, 'rows', n, 'short', short);
end $$;
revoke execute on function public._soul_retire(text), public._soul_retire_undo(text) from public, anon, authenticated;
-- @soul_retire end

-- ───────────────────────── 破碎精華・祝福強化石（v1.9.0，2026-12-09，Beta）─────────────────────────
-- 資源循環：強化石＋多餘的裝備 → 一般強化 → 失敗破碎時回收「破碎精華」（shard）→ 精華＋強化石＋金幣在鐵匠合成「祝福強化石」（bstone）→ 保護高價值裝備。
--   破碎精華：只在一般強化失敗、裝備真的破碎時產生。數量 = 品質基礎 × 破碎前等級係數（loot 設定的 bless.sh：base[品質]、lv[破碎前的 e]）。
--             出售、丟棄、其他方式移除、祝福強化失敗都不產生。金裝（q 5）尚未開放，不產生。
--   祝福強化：成功率、每次的石頭數量（換成祝福強化石）、金幣和一般強化完全一樣；成功 +1，失敗裝備不破碎、不降級，但材料與金幣照扣。
--             安定區（成功率 100%）內不能使用（reason safe），不加成功率、沒有保底、上限 +15、能力成長不變。
--   合成：強化石 bless.craft.st ＋ 破碎精華 bless.craft.sh ＋ 金幣 bless.craft.g → 1 顆祝福強化石，100% 成功，可以一次合成多顆（最多 bless.craft.max）。
--   兩種新道具可以堆疊、放倉庫、GM 信件寄送、照現有擺攤規則在玩家攤位整包販售；沒有拍賣場、不能賣給 NPC、任何怪物／寶箱／通關都不掉落。
-- 開關：game_config 'bless' = { on: { prod: 玩家自己的資產（存檔裡的強化石、裝備；兩站共用存檔，所以在 Beta 站也照這個開關）,
--                                     beta: Beta 測試工坊（只用測試錢包裡的測試資產）} }，各為 off｜tester｜all。掉落設定（_cfg）裡也要有 bless。
-- Beta 隔離：Beta 測試只在「測試工坊」裡進行——測試強化石、測試精華、測試祝福強化石、測試金幣與測試裝備都放在 soul_tdia（Beta 測試錢包），
--   測試裝備永遠只存在錢包裡（tg），沒有任何函式能把它移到存檔、背包、倉庫、信件或攤位，所以用測試材料強化出來的裝備也不會進入正式經濟。
--   正式站完全不讀測試錢包。真實存檔裡的裝備在 Beta 站照正式站的規則（bless.on.prod；目前 off = 只有一般強化、沒有精華）。
alter table public.soul_tdia add column if not exists st integer not null default 0 check (st >= 0);  -- 測試強化石
alter table public.soul_tdia add column if not exists sh integer not null default 0 check (sh >= 0);  -- 測試破碎精華
alter table public.soul_tdia add column if not exists bs integer not null default 0 check (bs >= 0);  -- 測試祝福強化石
alter table public.soul_tdia add column if not exists tg jsonb not null default '[]'::jsonb;          -- 測試裝備 [{ u, k, e }]（只存在這裡）
alter table public.soul_tdia add column if not exists tu integer not null default 0;                  -- 測試裝備的下一個編號
alter table public.soul_tdia add column if not exists tr integer not null default 0;                  -- 測試工坊的版本（防重複送出、多分頁）
insert into public.game_config (k, v) values ('bless', '{"on":{"prod":"off","beta":"tester"}}'::jsonb) on conflict (k) do nothing;
-- 每一次祝福相關的動作（真實資產 src = save、測試工坊 src = test）：統計、追查與 GM 報表用
create table if not exists public.bless_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    env     text,
    role    text,
    src     text not null default 'save' check (src in ('save', 'test')),
    ev      text not null,               -- enh（強化）｜craft（合成）｜kit（測試補給）
    mode    text,                        -- n 一般｜b 祝福
    k       text,
    u       integer,
    q       smallint,
    e       smallint,                    -- 強化前的等級
    ok      boolean,
    broke   boolean not null default false,
    sh      integer not null default 0,  -- 精華：強化破碎產出（+）／合成消耗（−）
    st      integer not null default 0,  -- 消耗的強化石
    bs      integer not null default 0,  -- 祝福強化石：合成產出（+）／祝福強化消耗（−）
    gold    numeric not null default 0,
    n       integer not null default 1
);
create index if not exists bless_log_at on public.bless_log (at);
create index if not exists bless_log_user on public.bless_log (user_id, at desc);
alter table public.bless_log enable row level security;
revoke all on public.bless_log from anon, authenticated;

-- 強化表（和 enhance_item 相同）：{ rate, st: 石頭數量, g: 金幣 }；e ≥ 15 回傳 null
create or replace function public._bl_cost(p_kind text, p_e integer) returns jsonb
language sql immutable set search_path = '' as $$
    select case when p_e is null or p_e < 0 or p_e >= 15 then null else jsonb_build_object(
        'rate', (case when p_kind = 'weapon' then array[100, 100, 100, 100, 100, 100, 70, 60, 50, 40, 30, 20, 10, 5, 1] else array[100, 100, 100, 100, 100, 80, 70, 60, 50, 40, 30, 20, 10, 5, 1] end)[p_e + 1],
        'st', (array[1, 1, 2, 2, 3, 3, 5, 5, 10, 10, 20, 20, 40, 40, 80])[p_e + 1],
        'g', (array[50, 100, 150, 200, 250, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 10000])[p_e + 1]) end
$$;
-- 破碎精華的數量：品質 p_q 的裝備在 +p_e 破碎（品質基礎 × 等級係數；金裝與設定以外的品質 = 0）
create or replace function public._bl_shards(p_c jsonb, p_q integer, p_e integer) returns integer
language sql immutable set search_path = '' as $$
    select coalesce((p_c -> 'bless' -> 'sh' -> 'base' ->> p_q)::integer * (p_c -> 'bless' -> 'sh' -> 'lv' ->> least(greatest(p_e, 0), 14))::integer, 0)
$$;
-- 玩家自己的資產（存檔）能不能用：掉落設定有 bless，且 bless.on.prod 對這個角色開放（兩站共用存檔，所以兩站都看 prod）
create or replace function public._bl_real(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_typeof(public._cfg() -> 'bless') = 'object', false) and coalesce((
        select (g.v -> 'on' ->> 'prod') = 'all' or ((g.v -> 'on' ->> 'prod') = 'tester' and p_role in ('tester', 'gm')) from public.game_config g where g.k = 'bless'), false)
$$;
-- Beta 測試工坊能不能用：只有 Beta 站、測試帳號或 GM，掉落設定有 bless，且 bless.on.beta 開放
create or replace function public._bl_test(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((public._client() ->> 'ch') = 'beta' and p_role in ('tester', 'gm') and jsonb_typeof(public._cfg() -> 'bless') = 'object', false) and coalesce((
        select (g.v -> 'on' ->> 'beta') in ('all', 'tester') from public.game_config g where g.k = 'bless'), false)
$$;
-- 存檔上的破碎精華／祝福強化石不能比雲端少（只有伺服器函式能減少）：少了就放回背包。回傳 { d, fixed }
--   背包與暫存箱都滿、放不回去的部分（v1.18.3 起）不在這裡寄信：save_put 在存檔確定寫入時用 _bl_owe 比對「最後寫入的存檔」和雲端，
--   少多少寄多少。原本在這裡寄信，存檔之後被拒收（裝備放不回去、版本不符）時信件仍然寄出，可以無限重複。
create or replace function public._bl_keep(p_uid uuid, p_new jsonb, p_old jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c     jsonb := public._cfg();
    d     jsonb := p_new;
    k     text;
    n0    integer;
    n1    integer;
    r     jsonb;
    fixed boolean := false;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7', 'wbchest'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(d) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        r := public._bag_add(d, k, n0 - n1, coalesce(c, '{}'::jsonb) || jsonb_build_object('stack', coalesce(c -> 'stack', '{}'::jsonb) || jsonb_build_object(k, case k when 'shard' then 999 else 99 end)));
        d := r -> 'd'; fixed := true;
    end loop;
    return jsonb_build_object('d', d, 'fixed', fixed);
end $$;

-- 背包裡（只算背包，不算暫存箱）有幾個 p_k
create or replace function public._bl_bag(p_d jsonb, p_k text) returns integer
language sql immutable set search_path = '' as $$
    select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0)::integer
    from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k
$$;
create or replace function public._bl_log(p_uid uuid, p_src text, p_ev text, p_mode text, p_k text, p_u integer, p_q integer, p_e integer, p_ok boolean, p_broke boolean,
    p_sh integer, p_st integer, p_bs integer, p_gold numeric, p_n integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
    begin
        insert into public.bless_log (user_id, env, role, src, ev, mode, k, u, q, e, ok, broke, sh, st, bs, gold, n)
            values (p_uid, coalesce(public._client() ->> 'ch', 'prod'), (select p.role from public.profiles p where p.id = p_uid), p_src, p_ev, p_mode, p_k, p_u, p_q::smallint, p_e::smallint,
                    p_ok, coalesce(p_broke, false), coalesce(p_sh, 0), coalesce(p_st, 0), coalesce(p_bs, 0), coalesce(p_gold, 0), coalesce(p_n, 1));
    exception when others then null;
    end;
end $$;
-- 測試錢包給用戶端的樣子
create or replace function public._bl_tw(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_build_object('st', t.st, 'sh', t.sh, 'bs', t.bs, 'gold', t.g, 'tg', t.tg, 'rev', t.tr) from public.soul_tdia t where t.user_id = p_uid),
        '{"st": 0, "sh": 0, "bs": 0, "gold": 0, "tg": [], "rev": 0}'::jsonb)
$$;

-- 進鐵匠時讀一次：{ ok, real: 自己的裝備能不能用破碎精華與祝福強化, test: 能不能用 Beta 測試工坊, cfg: { sh, craft }, tw: 測試錢包（只有 test）, kit: 能不能領測試補給 }
create or replace function public.bless_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    rl  boolean;
    ts  boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', true, 'real', false, 'test', false); end if;
    rl := public._bl_real(p.role); ts := public._bl_test(p.role);
    return jsonb_build_object('ok', true, 'real', rl, 'test', ts)
        || case when rl or ts then jsonb_build_object('cfg', public._cfg() -> 'bless') else '{}'::jsonb end
        || case when ts then jsonb_build_object('tw', public._bl_tw(uid), 'kit', not exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'bless_kit' and a.at > now() - interval '1 hour')) else '{}'::jsonb end;
end $$;

-- 強化自己的裝備（一般／祝福）。p_uid = 道具實體的 u，p_rev = 存檔版本，p_mode = 'n' 一般｜'b' 祝福。
-- 一般強化失敗：裝備破碎，依品質與破碎前等級得到破碎精華（擲骰前先確認背包放得下，放不下回 room，什麼都不扣）。
-- 祝福強化失敗：裝備與等級不變，祝福強化石與金幣照扣，沒有精華。
-- 回傳 { ok: true, success, e, rate, mode, sh: 得到的精華, rev, data } 或 { ok: false, reason: banned | restart | ops | off | stale | noitem | frozen | cannot | max | safe | gold | stone | bstone | room | bad }
create or replace function public.enhance_bless(p_uid integer, p_rev integer, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    c     jsonb := public._cfg();
    d     jsonb;
    d2    jsonb;
    r     integer;
    path  text[];
    v     jsonb;
    kind  text;
    e     integer;
    cs    jsonb;
    rate  integer;
    ng    integer;
    ns    integer;
    gold  numeric;
    q     integer;
    sh    integer := 0;
    mat   text := case when p_mode = 'b' then 'bstone' else 'stone' end;
    res   jsonb;
    win   boolean;
    bc    bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_mode is null or p_mode not in ('n', 'b') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._bl_real(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    select array['bag', (x.idx - 1)::text], x.val into path, v
        from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality x(val, idx)
        where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    if path is null then
        select array['eq', x.slot], x.val into path, v
            from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) x(slot, val)
            where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    end if;
    if path is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if public._frozen(uid, p_uid) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if;
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, floor((v ->> 'e')::numeric)::integer) else 0 end;
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    cs := public._bl_cost(kind, e); rate := (cs ->> 'rate')::integer; ns := (cs ->> 'st')::integer; ng := (cs ->> 'g')::integer;
    if p_mode = 'b' and rate >= 100 then return jsonb_build_object('ok', false, 'reason', 'safe'); end if; -- 安定區不需要（也不能）用祝福強化石
    q := coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    if public._bl_bag(d, mat) < ns then return jsonb_build_object('ok', false, 'reason', case when p_mode = 'b' then 'bstone' else 'stone' end); end if;
    -- 扣材料與金幣（只扣同一種石頭：一般強化只扣強化石，祝福強化只扣祝福強化石）
    res := public._bag_take(d, mat, ns);
    if (res ->> 'n')::integer <> ns then return jsonb_build_object('ok', false, 'reason', case when p_mode = 'b' then 'bstone' else 'stone' end); end if;
    d := jsonb_set(res -> 'd', '{gold}', to_jsonb(gold - ng));
    -- 一般強化有破碎風險：先確認破碎時的精華放得下（裝備拿掉之後；不放暫存箱、不折金幣），放不下就整筆不做
    if p_mode = 'n' and rate < 100 then
        sh := case when v ? 'nb' then 0 -- T-I09：新手禮包裝備（綁定）碎裂不留破碎精華（精華可以做成能擺攤的祝福強化石）
                   when coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 then public._bl_shards(c, q, e) else 0 end; -- v1.13.0：測試裝備（試煉之劍、Beta 測試中的新裝備：賣價 0）碎裂不產生真的破碎精華
        if sh > 0 then
            d2 := public._bag_add(jsonb_set(d, path, 'null'::jsonb), 'shard', sh, c || '{"box": 0}'::jsonb);
            if coalesce((d2 ->> 'left')::integer, 0) > 0 or coalesce((d2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'room', 'sh', sh); end if;
        end if;
    end if;
    win := rate >= 100 or random() * 100 < rate;
    if win then
        d := jsonb_set(d, path, jsonb_set(v, '{e}', to_jsonb(e + 1))); sh := 0;
    elsif p_mode = 'n' then
        if sh > 0 then d := d2 -> 'd'; else d := jsonb_set(d, path, 'null'::jsonb); end if;
    end if; -- 祝福強化失敗：裝備原樣（不破碎、不降級）
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    if rate < 100 then
        insert into public.audit_log (actor, action, target, detail)
            values (uid, 'enhance', uid, jsonb_build_object('k', v ->> 'k', 'u', p_uid, 'from', e, 'rate', rate, 'success', win, 'mode', p_mode, 'sh', sh));
    end if;
    if p_mode = 'b' then
        perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'bstone_out:enhance', ns, case when win then 'benh_ok|q' else 'benh_fail|q' end || q, 1));
    else
        perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'stone_out:enhance', ns, case when win then 'enh_ok|q' else 'enh_fail|q' end || q, 1, 'shard_in|q' || q, sh));
    end if;
    if rate < 100 or q >= 3 then
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', case when p_mode = 'b' then (case when win then 'benh_ok' else 'benh_fail' end) else (case when win then 'enh_ok' else 'enh_fail' end) end,
            'k', v ->> 'k', 'u', p_uid, 'e', case when win then e + 1 else e end, 'ref', jsonb_build_object('from', e, 'rate', rate, 'mode', p_mode, 'sh', sh, 'mat', ns))));
    end if;
    perform public._bl_log(uid, 'save', 'enh', p_mode, v ->> 'k', p_uid, q, e, win, p_mode = 'n' and not win, sh, case when p_mode = 'n' then ns else 0 end, case when p_mode = 'b' then -ns else 0 end, ng, 1);
    if e + 1 >= 8 then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', q, 'to', e + 1, 'ok', win, 'gone', p_mode = 'n' and not win, 'bless', p_mode = 'b'));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'mode', p_mode, 'sh', sh, 'rev', r + 1, 'data', d, 'bc', bc);
end $$;

-- 在鐵匠合成祝福強化石 p_n 顆（自己的資產）。材料不夠、或成品放不進背包（不放暫存箱）就整筆不做。
-- 回傳 { ok: true, n, rev, data } 或 { ok: false, reason: banned | restart | ops | off | bad | stale | stone | shard | gold | room }
create or replace function public.bless_craft(p_n integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    rc   jsonb := c -> 'bless' -> 'craft';
    d    jsonb;
    r    integer;
    nst  integer;
    nsh  integer;
    ng   numeric;
    gold numeric;
    res  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._bl_real(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_n is null or p_n < 1 or p_n > coalesce((rc ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    nst := (rc ->> 'st')::integer * p_n; nsh := (rc ->> 'sh')::integer * p_n; ng := (rc ->> 'g')::numeric * p_n;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if public._bl_bag(d, 'stone') < nst then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if public._bl_bag(d, 'shard') < nsh then return jsonb_build_object('ok', false, 'reason', 'shard'); end if;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    d := public._bag_take(d, 'stone', nst) -> 'd';
    d := public._bag_take(d, 'shard', nsh) -> 'd';
    res := public._bag_add(d, 'bstone', p_n, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 or coalesce((res ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'room'); end if;
    d := (res -> 'd') || jsonb_build_object('gold', gold - ng, 'bagNew', true);
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    perform public._econ(uid, jsonb_build_object('gold_out:bless_craft', ng, 'stone_out:craft', nst, 'shard_out:craft', nsh, 'bstone_in:craft', p_n, 'bless_craft_ops', 1));
    perform public._bl_log(uid, 'save', 'craft', null, 'bstone', null, null, null, true, false, -nsh, nst, p_n, ng, p_n);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'bless_craft', uid, jsonb_build_object('n', p_n, 'st', nst, 'sh', nsh, 'gold', ng, 'rev', r + 1));
    return jsonb_build_object('ok', true, 'n', p_n, 'rev', r + 1, 'data', d);
end $$;

-- ── Beta 測試工坊（只在 Beta 站、只給測試帳號與 GM；只讀寫測試錢包 soul_tdia，不碰存檔）
-- 測試補給：測試強化石、測試精華、測試祝福強化石、測試金幣補到固定量；每個品質補一組在安定值的測試裝備（武器＋防具）與幾件已經衝高的。每小時一次。
create or replace function public.bless_kit() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    t   public.soul_tdia;
    vtg jsonb;
    vtu integer;
    f   record;
    addg jsonb := '[]'::jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if (public._client() ->> 'ch') is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('test', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._bl_test(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'bless_kit' and a.at > now() - interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    insert into public.soul_tdia (user_id) values (uid) on conflict (user_id) do nothing;
    select * into t from public.soul_tdia where user_id = uid for update;
    vtg := coalesce(t.tg, '[]'::jsonb); vtu := coalesce(t.tu, 0);
    -- 每個品質（白～紅）各挑一把武器、一件防具：安定值（武器 +6、防具 +5）各一件，藍色以上另外各一件 +9 的武器
    for f in select x.q, x.kind, x.k from (
                select (c -> 'items' -> ei.k ->> 'q')::integer as q, ei.kind, ei.k, row_number() over (partition by (c -> 'items' -> ei.k ->> 'q')::integer, ei.kind order by ei.k) as rn
                from public.enh_items ei where (c -> 'items') ? ei.k and ei.k not like 't\_%' and coalesce((c -> 'items' -> ei.k ->> 'q')::integer, 9) <= least(coalesce((c ->> 'qmax')::integer, 4), 4)) x
             where x.rn = 1 order by x.q, x.kind desc loop
        vtu := vtu + 1; addg := addg || jsonb_build_array(jsonb_build_object('u', vtu, 'k', f.k, 'e', case when f.kind = 'weapon' then 6 else 5 end));
        if f.q >= 2 and f.kind = 'weapon' then vtu := vtu + 1; addg := addg || jsonb_build_array(jsonb_build_object('u', vtu, 'k', f.k, 'e', 9)); end if;
    end loop;
    vtg := vtg || addg;
    if jsonb_array_length(vtg) > 60 then vtg := (select coalesce(jsonb_agg(x.v order by x.i), '[]'::jsonb) from jsonb_array_elements(vtg) with ordinality x(v, i) where x.i > jsonb_array_length(vtg) - 60); end if;
    update public.soul_tdia set st = greatest(st, 3000), sh = greatest(sh, 500), bs = greatest(bs, 80), g = greatest(g, 2000000), tg = vtg, tu = vtu, tr = tr + 1 where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'bless_kit', uid, jsonb_build_object('tst', 3000, 'tsh', 500, 'tbs', 80, 'tgold', 2000000, 'tgear', jsonb_array_length(addg)));
    perform public._bl_log(uid, 'test', 'kit', null, null, null, null, null, true, false, 0, 0, 0, 0, jsonb_array_length(addg));
    return jsonb_build_object('ok', true, 'tw', public._bl_tw(uid));
end $$;

-- 測試工坊：強化測試裝備 p_u（一般／祝福），規則和 enhance_bless 完全相同，但只扣測試錢包；p_rev = 測試工坊版本（tw.rev）
create or replace function public.bless_t_enh(p_u integer, p_rev integer, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    t    public.soul_tdia;
    i    integer;
    v    jsonb;
    kind text;
    e    integer;
    cs   jsonb;
    rate integer;
    ns   integer;
    ng   integer;
    q    integer;
    vsh  integer := 0;
    win  boolean;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_mode is null or p_mode not in ('n', 'b') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if not public._bl_test(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into t from public.soul_tdia where user_id = uid for update;
    if not found or t.tr <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'tw', public._bl_tw(uid)); end if;
    select (x.i - 1)::integer, x.v into i, v from jsonb_array_elements(t.tg) with ordinality x(v, i) where x.v ->> 'u' = p_u::text limit 1;
    if i is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := coalesce((v ->> 'e')::integer, 0);
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    cs := public._bl_cost(kind, e); rate := (cs ->> 'rate')::integer; ns := (cs ->> 'st')::integer; ng := (cs ->> 'g')::integer;
    if p_mode = 'b' and rate >= 100 then return jsonb_build_object('ok', false, 'reason', 'safe'); end if;
    if t.g < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    if p_mode = 'n' and t.st < ns then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if p_mode = 'b' and t.bs < ns then return jsonb_build_object('ok', false, 'reason', 'bstone'); end if;
    q := coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    win := rate >= 100 or random() * 100 < rate;
    if not win and p_mode = 'n' then vsh := public._bl_shards(c, q, e); end if;
    update public.soul_tdia set g = g - ng, st = st - case when p_mode = 'n' then ns else 0 end, bs = bs - case when p_mode = 'b' then ns else 0 end, sh = sh + vsh,
        tg = case when win then jsonb_set(tg, array[i::text, 'e'], to_jsonb(e + 1)) when p_mode = 'n' then tg - i else tg end, tr = tr + 1
        where user_id = uid;
    perform public._bl_log(uid, 'test', 'enh', p_mode, v ->> 'k', p_u, q, e, win, p_mode = 'n' and not win, vsh, case when p_mode = 'n' then ns else 0 end, case when p_mode = 'b' then -ns else 0 end, ng, 1);
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'mode', p_mode, 'sh', vsh, 'tw', public._bl_tw(uid));
end $$;

-- 測試工坊：用測試材料合成測試祝福強化石 p_n 顆
create or replace function public.bless_t_craft(p_n integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    rc  jsonb := public._cfg() -> 'bless' -> 'craft';
    t   public.soul_tdia;
    nst integer;
    nsh integer;
    ng  numeric;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if not public._bl_test(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_n is null or p_n < 1 or p_n > coalesce((rc ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    nst := (rc ->> 'st')::integer * p_n; nsh := (rc ->> 'sh')::integer * p_n; ng := (rc ->> 'g')::numeric * p_n;
    select * into t from public.soul_tdia where user_id = uid for update;
    if not found or t.tr <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'tw', public._bl_tw(uid)); end if;
    if t.st < nst then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if t.sh < nsh then return jsonb_build_object('ok', false, 'reason', 'shard'); end if;
    if t.g < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    update public.soul_tdia set st = st - nst, sh = sh - nsh, g = g - ng, bs = bs + p_n, tr = tr + 1 where user_id = uid;
    perform public._bl_log(uid, 'test', 'craft', null, 'bstone', null, null, null, true, false, -nsh, nst, p_n, ng, p_n);
    return jsonb_build_object('ok', true, 'n', p_n, 'tw', public._bl_tw(uid));
end $$;

-- GM：破碎精華與祝福強化石的營運統計（最近 p_days 天，1～90）。只讀。只算真實資產（src = save）；測試工坊另外列在 test。
--   on 開關、cfg 設定、broke 各品質的破碎件數與產出精華、enh 一般／祝福 × 品質 × 成功失敗、craft 合成（次數、顆數、精華、強化石、金幣）、
--   daily 每日（台灣時間）：精華產出／消耗、祝福強化石合成／消耗、強化石淨消耗（econ：產出 − 消耗）、held 全服存量（背包＋倉庫＋暫存箱＋信件＋攤位）、
--   top 持有最多的帳號、hi 高強化裝備（+8 以上）的件數分布、market 攤位成交（件數、數量、均價、買賣雙方集中度）、test 測試工坊用量
create or replace function public.gm_bless_stats(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    days integer := least(greatest(coalesce(p_days, 7), 1), 90);
    t0   timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90));
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('days', days,
        'on', coalesce((select gc.v -> 'on' from public.game_config gc where gc.k = 'bless'), '{}'::jsonb),
        'pub', coalesce(jsonb_typeof((select g.v -> 'bless' from public.game_config g where g.k = 'loot')) = 'object', false),
        'cfg', coalesce(public._cfg() -> 'bless', '{}'::jsonb),
        'broke', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'q', x.q, 'c', x.c, 'sh', x.sh) order by x.env, x.role, x.q)
            from (select l.env, coalesce(l.role, 'player') as role, l.q, count(*) as c, sum(l.sh) as sh from public.bless_log l
                  where l.src = 'save' and l.ev = 'enh' and l.broke and l.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'enh', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'mode', x.mode, 'q', x.q, 'ok', x.ok, 'fail', x.fail, 'st', x.st, 'bs', x.bs, 'gold', x.gold) order by x.env, x.role, x.mode, x.q)
            from (select l.env, coalesce(l.role, 'player') as role, l.mode, l.q, count(*) filter (where l.ok) as ok, count(*) filter (where not l.ok) as fail,
                         sum(l.st) as st, -sum(l.bs) as bs, sum(l.gold) as gold
                  from public.bless_log l where l.src = 'save' and l.ev = 'enh' and l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'craft', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'ops', x.ops, 'n', x.n, 'sh', x.sh, 'st', x.st, 'gold', x.gold) order by x.env, x.role)
            from (select l.env, coalesce(l.role, 'player') as role, count(*) as ops, sum(l.bs) as n, -sum(l.sh) as sh, sum(l.st) as st, sum(l.gold) as gold
                  from public.bless_log l where l.src = 'save' and l.ev = 'craft' and l.at >= t0 group by 1, 2) x), '[]'::jsonb),
        'daily', coalesce((select jsonb_agg(jsonb_build_object('day', x.day, 'env', x.env, 'm', x.m, 'v', x.v) order by x.day, x.env, x.m)
            from (select d.day, d.env, d.m, sum(d.v) as v from public.econ_daily d
                  where d.day >= (t0 at time zone 'Asia/Taipei')::date and d.role = 'player'
                    and d.m in ('shard_in', 'shard_out:craft', 'bstone_in:craft', 'bstone_out:enhance', 'stone_in', 'wheel_out:stone', 'stone_out:enhance', 'stone_out:craft', 'benh_ok', 'benh_fail', 'enh_ok', 'enh_fail')
                    and (d.dim = '' or d.m in ('shard_in', 'benh_ok', 'benh_fail', 'enh_ok', 'enh_fail', 'wheel_out:stone'))
                  group by 1, 2, 3) x), '[]'::jsonb),
        'held', (select jsonb_build_object(
                'shard', coalesce(sum(case when t.x ->> 'k' = 'shard' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) end), 0),
                'bstone', coalesce(sum(case when t.x ->> 'k' = 'bstone' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) end), 0),
                'stone', coalesce(sum(case when t.x ->> 'k' = 'stone' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) end), 0),
                'users_shard', count(distinct s.user_id) filter (where t.x ->> 'k' = 'shard'), 'users_bstone', count(distinct s.user_id) filter (where t.x ->> 'k' = 'bstone'))
            from public.saves s join public.profiles pr on pr.id = s.user_id and pr.role = 'player', public._inv(s.data) t(x) where t.x ->> 'k' in ('shard', 'bstone', 'stone')),
        'held_mail', coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum((t.x ->> 'n')::numeric) as n from public.mails m, jsonb_array_elements(m.items) t(x)
            where m.claimed_at is null and m.deleted_at is null and m.expired_at is null and t.x ->> 'k' in ('shard', 'bstone') group by 1) x), '{}'::jsonb),
        'held_stall', coalesce((select jsonb_object_agg(x.k, x.n) from (select i.k, sum(i.n) as n from public.stall_items i where i.state = 'on' and i.k in ('shard', 'bstone') group by 1) x), '{}'::jsonb),
        'top', coalesce((select jsonb_agg(jsonb_build_object('user', y.user_id, 'name', y.name, 'shard', y.sh, 'bstone', y.bs) order by y.sh + y.bs * 10 desc) from (
            select s.user_id, pr.name, sum(case when t.x ->> 'k' = 'shard' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) else 0 end) as sh,
                   sum(case when t.x ->> 'k' = 'bstone' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) else 0 end) as bs
            from public.saves s join public.profiles pr on pr.id = s.user_id and pr.role = 'player', public._inv(s.data) t(x) where t.x ->> 'k' in ('shard', 'bstone')
            group by 1, 2 order by 3 + 4 * 10 desc limit 10) y), '[]'::jsonb),
        'hi', coalesce((select jsonb_object_agg(x.e, x.c) from (select (t.x ->> 'e')::integer as e, count(*) as c from public.saves s join public.profiles pr on pr.id = s.user_id and pr.role = 'player',
            public._inv(s.data) t(x) where jsonb_typeof(t.x -> 'e') = 'number' and (t.x ->> 'e')::integer >= 8 group by 1) x), '{}'::jsonb),
        'market', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'k', x.k, 'c', x.c, 'n', x.n, 'gold', x.gold, 'unit', x.unit, 'sellers', x.sellers, 'buyers', x.buyers, 'top_seller', x.ts) order by x.env, x.k)
            from (select i.env, i.k, count(*) as c, sum(i.n) as n, sum(i.price) as gold, round(sum(i.price) / greatest(sum(i.n), 1), 1) as unit,
                         count(distinct i.seller) as sellers, count(distinct i.buyer) as buyers,
                         round(100.0 * max(z.c) / greatest(count(*), 1), 1) as ts
                  from public.stall_items i left join lateral (select count(*) as c from public.stall_items i2 where i2.k = i.k and i2.env = i.env and i2.state = 'sold' and i2.sold_at >= t0
                        group by i2.seller order by 1 desc limit 1) z on true
                  where i.state = 'sold' and i.k in ('shard', 'bstone') and i.sold_at >= t0 group by 1, 2) x), '[]'::jsonb),
        'test', coalesce((select jsonb_agg(jsonb_build_object('ev', x.ev, 'mode', x.mode, 'c', x.c, 'ok', x.ok, 'broke', x.broke, 'sh', x.sh, 'bs', x.bs, 'users', x.users) order by x.ev, x.mode)
            from (select l.ev, l.mode, count(*) as c, count(*) filter (where l.ok) as ok, count(*) filter (where l.broke) as broke, sum(l.sh) as sh, sum(l.bs) as bs, count(distinct l.user_id) as users
                  from public.bless_log l where l.src = 'test' and l.at >= t0 group by 1, 2) x), '[]'::jsonb));
end $$;

-- GM：切換某一站的開放對象（off｜tester｜all），寫操作履歷。prod = 玩家自己的資產（兩站共用存檔），beta = Beta 測試工坊
create or replace function public.gm_bless_set(p_site text, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v0 jsonb;
    v1 jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_mode is null or p_site not in ('prod', 'beta') or p_mode not in ('off', 'tester', 'all') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select gc.v into v0 from public.game_config gc where gc.k = 'bless' for update;
    v0 := coalesce(v0, '{}'::jsonb);
    v1 := v0 || jsonb_build_object('on', coalesce(case when jsonb_typeof(v0 -> 'on') = 'object' then v0 -> 'on' end, '{}'::jsonb) || jsonb_build_object(p_site, p_mode));
    insert into public.game_config (k, v) values ('bless', v1) on conflict (k) do update set v = excluded.v, updated_at = now();
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_bless_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'from', v0 -> 'on', 'to', v1 -> 'on'));
    return jsonb_build_object('ok', true, 'on', v1 -> 'on');
end $$;

revoke execute on function public._bl_cost(text, integer), public._bl_shards(jsonb, integer, integer), public._bl_real(text), public._bl_test(text), public._bl_bag(jsonb, text), public._bl_keep(uuid, jsonb, jsonb),
    public._bl_log(uuid, text, text, text, text, integer, integer, integer, boolean, boolean, integer, integer, integer, numeric, integer), public._bl_tw(uuid),
    public.bless_state(), public.enhance_bless(integer, integer, text), public.bless_craft(integer, integer), public.bless_kit(), public.bless_t_enh(integer, integer, text),
    public.bless_t_craft(integer, integer), public.gm_bless_stats(integer), public.gm_bless_set(text, text) from public, anon, authenticated;
grant execute on function public.bless_state(), public.enhance_bless(integer, integer, text), public.bless_craft(integer, integer), public.bless_kit(), public.bless_t_enh(integer, integer, text),
    public.bless_t_craft(integer, integer), public.gm_bless_stats(integer), public.gm_bless_set(text, text) to authenticated;

-- ───────────────────────── 高階強化覺醒（v1.10.0）─────────────────────────
-- +10／+12／+15 的覺醒能力在戰鬥中由用戶端計算（和裝備能力、強化增幅一樣；強化等級本來就只能由伺服器提高），伺服器只負責兩件事：
-- 1. 別人看得到的高強化光效：村莊連線是公開的轉送頻道，送出的資料都可以被改，所以光效附上一個伺服器發的展示憑證
--    _awk_code(存檔) = 裝備欄裡強化 +10 以上、等級最高的那一件 → 階段（10／12／15）×10＋品質（同階段取品質高的）；沒有 = 0
--    tok = sha256(spec.key ':aw:' 站別 '|' 小寫名稱 '|' 代碼 '|' UTC 日期) 的前 16 個十六進位字；核對時接受今天與昨天（換裝後重新領）
-- 2. Beta 試穿（只有 Beta 站的測試帳號）：soul_tdia.awt = 10／12／15，身上可以強化的裝備一律當成那個等級（只影響能力計算與光效，存檔完全不動）；
--    試穿中的出征一律是「演練場次」：不開伺服器場次、不擲掉落、不結算金幣、JOB 經驗與通關（用戶端 voidOver）
-- 開關：game_config 'awk' = { on: { prod, beta } }（off｜tester｜all）。正式站預設 off
insert into public.game_config (k, v) values ('awk', '{"on": {"prod": "off", "beta": "tester"}}'::jsonb) on conflict (k) do nothing;
alter table public.soul_tdia add column if not exists awt integer not null default 0;
do $$ begin
    if not exists (select 1 from pg_constraint where conname = 'soul_tdia_awt_chk') then
        alter table public.soul_tdia add constraint soul_tdia_awt_chk check (awt in (0, 10, 12, 15));
    end if;
end $$;

create or replace function public._awk_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select case g.v -> 'on' ->> public._soul_env() when 'all' then true when 'tester' then p_role in ('tester', 'gm') else false end
                     from public.game_config g where g.k = 'awk'), false)
$$;

-- p_t：Beta 試穿等級（0 = 不試穿）
create or replace function public._awk_code(p_d jsonb, p_t integer) returns integer
language sql stable security definer set search_path = '' as $$
    select coalesce(max(b.lv * 10 + b.q) filter (where b.lv >= 10), 0) from (
        select case when a.e >= 15 then 15 when a.e >= 12 then 12 when a.e >= 10 then 10 else 0 end lv, a.q from (
            select case when coalesce(p_t, 0) > 0 then p_t else coalesce(case when jsonb_typeof(t.x -> 'e') = 'number' then floor((t.x ->> 'e')::numeric)::integer end, 0) end e,
                   least(greatest(coalesce((public._cfg() -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0), 0), 5) q
            from jsonb_each(case when jsonb_typeof(p_d -> 'eq') = 'object' then p_d -> 'eq' else '{}'::jsonb end) t(kk, x)
            where jsonb_typeof(t.x) = 'object' and exists (select 1 from public.enh_items i where i.k = t.x ->> 'k')) a) b
$$;

create or replace function public._awk_tok(p_env text, p_name text, p_code integer, p_day date) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or coalesce(p_name, '') = '' or coalesce(p_code, 0) <= 0 then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':aw:' || p_env || '|' || lower(p_name) || '|' || p_code || '|' || p_day, 'UTF8')), 'hex'), 16) end
$$;

-- 自己的狀態：{ ok, on, code, tok, t: 試穿等級, test: 能不能試穿 }。沒開放 = { ok: true, on: false }
create or replace function public.awk_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    d    jsonb;
    env  text := public._soul_env();
    tst  boolean;
    t    integer := 0;
    c    integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._awk_on(p.role) then return jsonb_build_object('ok', true, 'on', false); end if;
    tst := env = 'beta' and p.role in ('tester', 'gm');
    if tst then t := coalesce((select s.awt from public.soul_tdia s where s.user_id = uid), 0); end if;
    select s.data into d from public.saves s where s.user_id = uid;
    c := public._awk_code(d, t);
    return jsonb_build_object('ok', true, 'on', true, 'code', c, 'tok', public._awk_tok(env, p.name, c, (now() at time zone 'utc')::date), 't', t, 'test', tst);
end $$;

-- 核對別人展示的高強化光效：p_q = [[名稱, 代碼, 憑證], …]（最多 40 筆）→ [true|false, …]。這一站的開關關著（off）時一律 false
create or replace function public.awk_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                coalesce((select g.v -> 'on' ->> public._soul_env() from public.game_config g where g.k = 'awk'), 'off') <> 'off'
                and jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and (x ->> 1) ~ '^1[025][0-5]$'
                and x ->> 2 in (public._awk_tok(public._soul_env(), x ->> 0, (x ->> 1)::integer, (now() at time zone 'utc')::date),
                                public._awk_tok(public._soul_env(), x ->> 0, (x ->> 1)::integer, (now() at time zone 'utc')::date - 1)), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;

-- Beta 試穿：只有 Beta 站的測試帳號；p_lv = 0（取消）／10／12／15。回傳 awk_state()
create or replace function public.awk_test_set(p_lv integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._soul_env() <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if not public._awk_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_lv is null or p_lv not in (0, 10, 12, 15) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    insert into public.soul_tdia (user_id, awt) values (uid, p_lv) on conflict (user_id) do update set awt = excluded.awt;
    return public.awk_state();
end $$;

revoke execute on function public._awk_on(text), public._awk_code(jsonb, integer), public._awk_tok(text, text, integer, date),
    public.awk_state(), public.awk_show_ok(jsonb), public.awk_test_set(integer) from public, anon, authenticated;
grant execute on function public.awk_state(), public.awk_show_ok(jsonb), public.awk_test_set(integer) to authenticated;

-- v1.13.1 鐵匠鋪強化特效：核對別人在村莊展示的強化結果（只讀，不寫入任何資料）。
--   p_q = [[名稱, 種類], …]（最多 20 筆；種類 2 成功、3 失敗碎裂、4 祝福強化失敗保留）→ [true|false, …]
--   依據是強化函式在同一筆交易寫下的紀錄：這個玩家最近 12 秒內有這個結果才算數。
--     enhance_bless（目前的用戶端）每一次都寫 bless_log（src = 'save'，包含必定成功的安定區）；
--     enhance_item（祝福強化關閉時的舊路徑）只在有風險時寫 audit_log（action = 'enhance'）。
--   測試工坊（bless_t_enh，測試錢包）寫的是 src = 'test'，不會通過（測試強化的結果只在自己的畫面上顯示）。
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

-- ───────────────────────── v1.11.0 營運觀察：逐場戰鬥摘要（2026-12-09） ─────────────────────────
-- 每一場結算（run_settle）或補領（run_claim）寫一列，用來比較 v1.11.0 技能隨機成長前後的戰鬥與經濟。
--   伺服器可信欄位：從 runs 與結算結果複製（副本、難度、職業、站別、出征時的快取版本 cv、結束方式、時長、精英／王／終局王、金幣、強化石、戰利品、藥水、JOB）。
--   c：用戶端回報的分析摘要（run_settle 的 p_sg：裝備品質與強化、JOB、帶的技能、各技能最終等級與成長、卡片品質與成長方向的出現／選擇次數、寶箱 BUFF、首領戰時間與傷害）。
--      只做統計參考，不拿來發放任何資產，也不參與結算；格式不對或超過 8 KB 就不存。
--   一場只會有一列（主鍵 run；同一場只能結算一次）；寫入失敗不影響結算。保留 120 天（寫入時偶爾清掉更舊的）。
--   分析時排除：env <> 'prod'、role <> 'player'；GM 的變身測試場次（runs.is_test）在 run_settle 就結束了，不會進來；Beta 演習沒有伺服器場次。
create table if not exists public.run_obs (
    run        uuid primary key,
    user_id    uuid not null,
    at         timestamptz not null default now(),
    env        text,
    role       text,
    cv         integer,
    dungeon    text,
    diff       smallint,
    cls        text,
    tf         text,
    started_at timestamptz,
    outcome    text,
    play_s     integer,
    elites     integer,
    kings      integer,
    lords      integer,
    gold       numeric,
    clear      numeric,
    stones     integer,
    loot       jsonb,
    pots       jsonb,
    potgold    numeric,
    jobxp      numeric,
    job_lv     integer,
    c          jsonb
);
alter table public.run_obs add column if not exists pv smallint; -- v1.12.0：這一場的時間軸規則（0 舊制 6:00／2 新節奏 5:00；發布前的場次是 null）
create index if not exists run_obs_at on public.run_obs (at);
create index if not exists run_obs_user on public.run_obs (user_id, cls, at); -- v1.13.1：勇者榜同分排序找舊紀錄的達成時間（_job_rank_build）
alter table public.run_obs enable row level security;
revoke all on public.run_obs from anon, authenticated;

create or replace function public._run_obs(p_uid uuid, p_run uuid, p_c jsonb, p_sum jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    r public.runs;
    c jsonb := null;
begin
    begin
        select * into r from public.runs where id = p_run;
        if not found then return; end if;
        if jsonb_typeof(p_c) = 'object' and octet_length(p_c::text) <= 8000 then c := p_c; end if;
        insert into public.run_obs (run, user_id, env, role, cv, pv, dungeon, diff, cls, tf, started_at, outcome, play_s, elites, kings, lords,
                                    gold, clear, stones, loot, pots, potgold, jobxp, job_lv, c, rv)
            values (r.id, p_uid, r.env, (select pp.role from public.profiles pp where pp.id = p_uid), r.cv, r.pv, r.dungeon, r.diff, r.cls, r.tf, r.started_at, r.outcome, r.play_s,
                    r.elites, r.kings, r.lords,
                    nullif(p_sum ->> 'gold', '')::numeric, coalesce(nullif(p_sum ->> 'clear', '')::numeric, 0) + coalesce(nullif(p_sum ->> 'first', '')::numeric, 0),
                    nullif(p_sum ->> 'stones', '')::integer, r.loot, p_sum -> 'pots', nullif(p_sum ->> 'potgold', '')::numeric,
                    nullif(p_sum -> 'job' ->> 'xp', '')::numeric, nullif(p_sum -> 'job' ->> 'lv1', '')::integer, c, r.revives) -- rv：死亡復活次數（伺服器記的，見 @revive）
            on conflict (run) do nothing;
        if random() < 0.02 then delete from public.run_obs where at < now() - interval '120 days'; end if;
    exception when others then null;
    end;
end $$;
revoke execute on function public._run_obs(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;

-- ───────────────────────── v1.12.0 BOSS 自主戰鬥與副本節奏革新（2026-12-10） ─────────────────────────
-- 哥布林之夜改成 2:30 小王、5:00 終局王（用戶端 game.js 的 PACE2）。伺服器要分得出「舊制 6:00」與「新節奏 5:00」的場次，各用各的時間軸驗證：
--   * 掉落設定 dg.<副本>.p2 ＝ 新節奏的規則（kt／lt／es／ee／ef／ew／ep，覆蓋同名欄位）＋ cv（用戶端快取版本 ≥ cv 的場次才是新節奏）。沒有 p2 的副本（亡骨墓穴）一律舊制。
--   * runs.pv：開場（run_start）時用 _pace_pv 決定並記下 0／2，之後的 _run_drop 依這一場的 pv 選規則——發布當下還在打的舊場次、還沒重新整理的舊版用戶端都是 pv 0，照舊用 6:00 驗證；
--     新節奏的場次不能用舊制（王的時間還沒到會被擋下）、舊制的場次也拿不到新節奏較早的王。不放寬任何一邊。
--   * 精英上限（_elite_cap）吃同一份合併後的規則：新節奏 es 45～ee 300、機率 ×1.2，每場的上限和舊制相同。金幣上限、JOB 經驗、通關獎勵、討伐寶箱、轉盤都不看時間軸，沒有改。
--   * 最快通關（clear_records）多一個 pv：新舊時間軸的秒數分開記、不互相覆蓋；dg_fast_get 與資產監控的「異常快速通關」依 pv 用各自的終局王時間。舊制的紀錄原封不動留著。
--   * run_obs.pv：營運觀察逐場摘要帶著這一場的規則（發布前的場次是 null）。
create or replace function public._pace_pv(p_dg jsonb) returns integer
language plpgsql stable set search_path = '' as $$
begin
    if jsonb_typeof(p_dg -> 'p2') = 'object' and coalesce((public._client() ->> 'v')::integer, 0) >= coalesce((p_dg -> 'p2' ->> 'cv')::integer, 2147483647) then return 2; end if;
    return 0;
end $$;
revoke execute on function public._pace_pv(jsonb) from public, anon, authenticated;
alter table public.clear_records add column if not exists pv smallint not null default 0; -- 0 舊制（發布前的紀錄都是）／2 新節奏
do $$ begin
    if (select count(*) from pg_index i cross join lateral unnest(i.indkey) k where i.indrelid = 'public.clear_records'::regclass and i.indisprimary) < 4 then
        alter table public.clear_records drop constraint clear_records_pkey;
        alter table public.clear_records add primary key (dungeon, diff, user_id, pv);
    end if;
end $$;

-- @raid-begin
-- ───────────────────────── 多人團本（raid；Beta，2026-12-10） ─────────────────────────
-- 即時多人組隊 BOSS 討伐。戰鬥在用戶端進行（隊長端主控 BOSS、各自主控自己的角色，經大廳中繼同步），伺服器管理：
--   * 隊伍房間（建立、加入、邀請、公開招募、隨機匹配、準備、開戰）——raid_rooms／raid_members／raid_invites。不設計時器：逾時的隊員與房間在有人查詢時順便清掉。
--   * 每週次數（台灣時間週一 00:00 重置）：免費 free 次＋鑽石追加 extra 次，只有成功討伐才扣——raid_week。
--   * 結算（raid_end）：每位隊員各自回報、各自擲一次掉落；同一位隊員只結算一次（結果記在 raid_members.res，重送回傳同一份）。
--     通關要過半數隊員回報一致（或第一票 10 秒後沒有反對），而且開戰後至少 tmin 秒、不超過 limit＋緩衝；被多數隊友判定沒有參與的人不發獎勵也不扣次數。
--     伺服器無法驗證用戶端的戰鬥過程（和單人副本相同），保證的是：資格、次數、扣款、掉落只發一次、時間下限與隊員之間的一致性。
--   * 站別隔離：Beta 站的團本是 Beta 專屬功能——追加次數只扣測試錢包（soul_tdia.n），掉落只記錄在結果裡、不寫進存檔；每週次數依站別分開。
--     正式站：扣存檔的鑽石、裝備進背包（放不下寄 48 小時戰利品信）、寫資產履歷與經濟彙總。
--   * 開關：game_config 'raid'.on = { prod, beta }（off／tester／all），預設正式站關閉。掉落機率 boss.<id>.pq＝[白,綠,藍,紫,紅,金]%，從 dg 的 src 掉落池抽。
--   這一段（@raid-begin～@raid-end）可以整段重複執行，也就是更新檔 supabase/patch-raid.sql 的全部內容；還原用 supabase/patch-raid-rollback.sql。
insert into public.game_config (k, v) values ('raid', '{"on":{"prod":"off","beta":"tester"},"free":5,"extra":5,"price":[200,200,200,200,200],"boss":{"gobking":{"dg":"goblin","src":"lord","df":2,"pq":[0,0,50,6,1,0],"min":2,"max":4,"limit":480,"tmin":75,"grace":140,"need":{"dg":"goblin","df":2},"bag":[[100,[["purse2",75,1,1],["purse2",25,2,2]]],[60,[["stone",1,3,5]]],[20,[["jobbook",1,1,1]]],[30,[["pot_w",1,2,2]]]]}}}'::jsonb) on conflict (k) do nothing;
-- v2（2026-12-11）：入場資格 need（曾經通關的一般副本難度；run_firsts）與通關道具 bag（和裝備分開擲）。已經有 bag 的不覆蓋
update public.game_config set v = jsonb_set(v, '{boss,gobking}', (v -> 'boss' -> 'gobking') || '{"need":{"dg":"goblin","df":2},"bag":[[100,[["purse2",75,1,1],["purse2",25,2,2]]],[60,[["stone",1,3,5]]],[20,[["jobbook",1,1,1]]],[30,[["pot_w",1,2,2]]]]}'::jsonb)
    where k = 'raid' and jsonb_typeof(v -> 'boss' -> 'gobking') = 'object' and not ((v -> 'boss' -> 'gobking') ? 'bag');

create table if not exists public.raid_rooms (
    id         uuid primary key default gen_random_uuid(),
    env        text not null,
    boss       text not null,
    code       text not null,
    pub        boolean not null default false,
    auto       boolean not null default false,   -- 隨機匹配開的房間：人到齊就開戰
    leader     uuid not null,
    state      text not null default 'open',     -- open｜run｜done
    key        text not null,                    -- 中繼頻道名稱（只有隊員拿得到）
    result     text,                             -- win｜fail
    n          smallint,                         -- 開戰時的人數
    created_at timestamptz not null default now(),
    touched_at timestamptz not null default now(),
    started_at timestamptz,
    first_win  timestamptz,
    ended_at   timestamptz
);
create index if not exists raid_rooms_open on public.raid_rooms (env, boss, created_at) where state = 'open';
create index if not exists raid_rooms_code on public.raid_rooms (code) where state = 'open';
create table if not exists public.raid_members (
    room      uuid not null references public.raid_rooms (id) on delete cascade,
    user_id   uuid not null,
    env       text not null,
    name      text not null,
    cls       text,
    slot      smallint not null,
    ready     boolean not null default false,
    live      boolean not null default true,     -- 還在這個房間裡（離開、被清掉、結算完就是 false）
    joined_at timestamptz not null default now(),
    seen_at   timestamptz not null default now(),
    left_at   timestamptz,
    vote      text,
    voted_at  timestamptz,
    act       jsonb,
    res       jsonb,
    primary key (room, user_id)
);
create unique index if not exists raid_members_one on public.raid_members (user_id, env) where live;
-- @raidnorw-cols-begin
-- v3（2026-12-16，無獎勵參與）：「能不能參加」和「有沒有獎勵」分開記錄。
--   pay ＝ 玩家自己選擇這一場要用鑽石追加獎勵（預設否：系統不會自動扣鑽石）；在等待室裡可以切換，隨機匹配時一起送出。
--   rw  ＝ 開戰的那一刻由伺服器決定、之後不再改變的獎勵資格：free 用免費次數｜paid 用鑽石追加｜none 無獎勵挑戰（照常參戰，通關沒有團本獎勵）；
--         null ＝ 這位玩家的站別沒有開啟無獎勵參與（舊規則）。斷線重連、主控交接、重返戰場都不會改變它。
--   rwc ＝ rw = paid 時，開戰當下顯示給玩家的追加價格（結算時不會扣得比這個多）。
alter table public.raid_members add column if not exists pay boolean not null default false;
alter table public.raid_members add column if not exists rw text;
alter table public.raid_members add column if not exists rwc numeric;
-- @raidnorw-cols-end
create table if not exists public.raid_week (
    user_id uuid not null,
    env     text not null,
    wk      date not null,
    free    integer not null default 0,
    paid    integer not null default 0,
    spent   numeric not null default 0,
    primary key (user_id, env, wk)
);
create table if not exists public.raid_invites (
    id         bigint generated always as identity primary key,
    room       uuid not null references public.raid_rooms (id) on delete cascade,
    from_name  text not null,
    to_uid     uuid not null,
    created_at timestamptz not null default now(),
    unique (room, to_uid)
);
create index if not exists raid_invites_to on public.raid_invites (to_uid);
alter table public.raid_rooms enable row level security;
alter table public.raid_members enable row level security;
alter table public.raid_week enable row level security;
alter table public.raid_invites enable row level security;
revoke all on public.raid_rooms, public.raid_members, public.raid_week, public.raid_invites from anon, authenticated;

create or replace function public._raid_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'raid'), '{}'::jsonb)
$$;
create or replace function public._raid_env() returns text
language sql stable set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end
$$;
-- 這一週（台灣時間週一 00:00 起）的日期
create or replace function public._raid_wk() returns date
language sql stable set search_path = '' as $$
    select date_trunc('week', now() at time zone 'Asia/Taipei')::date
$$;
-- 這個帳號在這一站能拿來追加討伐的鑽石：Beta＝測試錢包，正式站＝存檔
create or replace function public._raid_dia(p_uid uuid) returns numeric
language sql stable security definer set search_path = '' as $$
    select case when public._raid_env() = 'beta' then coalesce((select t.n from public.soul_tdia t where t.user_id = p_uid), 0)
        else coalesce((select case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric else 0 end from public.saves s where s.user_id = p_uid), 0) end
$$;
-- 本週次數：{ free, extra, fu 已用免費, pu 已用追加, left 還能討伐幾次, cost 下一次要花的鑽石（免費＝0，用完＝null）, dia, reset 下次重置（毫秒） }
create or replace function public._raid_week(p_uid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c  jsonb := public._raid_cfg();
    fr integer := greatest(coalesce((c ->> 'free')::integer, 0), 0);
    ex integer := least(greatest(coalesce((c ->> 'extra')::integer, 0), 0), coalesce(jsonb_array_length(c -> 'price'), 0));
    w  public.raid_week;
    fu integer; pu integer;
begin
    select * into w from public.raid_week where user_id = p_uid and env = public._raid_env() and wk = public._raid_wk();
    fu := least(coalesce(w.free, 0), fr); pu := least(coalesce(w.paid, 0), ex);
    return jsonb_build_object('free', fr, 'extra', ex, 'fu', fu, 'pu', pu, 'left', (fr - fu) + (ex - pu),
        'cost', case when fu < fr then 0 when pu < ex then (c -> 'price' ->> pu)::numeric end,
        'dia', public._raid_dia(p_uid),
        'reset', floor(extract(epoch from ((public._raid_wk() + 7)::timestamp at time zone 'Asia/Taipei')) * 1000));
end $$;
-- 這位隊員現在能不能出戰（有剩餘次數，而且追加次數付得起）：null＝可以，否則 quota｜dia
create or replace function public._raid_can(p_uid uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare w jsonb := public._raid_week(p_uid);
begin
    if (w ->> 'cost') is null then return 'quota'; end if;
    if (w ->> 'cost')::numeric > (w ->> 'dia')::numeric then return 'dia'; end if;
    return null;
end $$;
-- 無獎勵參與（v3，2026-12-16）：本週獎勵次數用完、或不想花鑽石追加的玩家，仍然可以建立／加入隊伍、接受邀請、用代碼、隨機匹配、完整參戰，
--   只是通關後沒有團本獎勵（不發戰利品與金幣袋、不扣次數、不扣鑽石）。開關 raid.norw.on ＝ { prod, beta }（off／tester／all），依玩家的角色判斷；
--   關閉＝舊規則（次數用完或付不起追加的人不能匹配、隊長不能開戰；用完免費次數後通關自動扣追加鑽石）。所有團本 BOSS 共用，不寫死在個別副本。
create or replace function public._raid_norw(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(public._aw_on((select p.role from public.profiles p where p.id = p_uid), public._raid_cfg() -> 'norw'), false)
$$;
-- 這位玩家這一場的獎勵資格：free 免費次數｜paid 鑽石追加（玩家自己選了 p_pay、還有追加次數、付得起）｜none 無獎勵挑戰
create or replace function public._raid_rw(p_uid uuid, p_pay boolean) returns text
language plpgsql stable security definer set search_path = '' as $$
declare w jsonb := public._raid_week(p_uid);
begin
    if (w ->> 'cost') is null then return 'none'; end if;
    if (w ->> 'cost')::numeric <= 0 then return 'free'; end if;
    if coalesce(p_pay, false) and (w ->> 'cost')::numeric <= (w ->> 'dia')::numeric then return 'paid'; end if;
    return 'none';
end $$;
-- 入場資格（v2）：boss.<id>.need ＝ { dg, df }（或多個條件的陣列，全部都要符合）：曾經通關 dg 副本的 df 難度（或更高難度）。
--   以伺服器的通關紀錄 run_firsts 為準（v1.0.3 起已把存檔裡的舊紀錄補進來），永久保留、不受每週重置影響。沒有設定 need＝不限制。
create or replace function public._raid_need(p_uid uuid, p_boss text) returns boolean
language sql stable security definer set search_path = '' as $$
    with n as (select public._raid_cfg() -> 'boss' -> p_boss -> 'need' as v),
         l as (select x from n, jsonb_array_elements(case jsonb_typeof(n.v) when 'array' then n.v when 'object' then jsonb_build_array(n.v) else '[]'::jsonb end) e(x))
    select not exists (select 1 from l where not exists (select 1 from public.run_firsts f where f.user_id = p_uid and f.dungeon = l.x ->> 'dg' and f.diff >= coalesce((l.x ->> 'df')::integer, 0)))
$$;
-- 通關道具（v2）：boss.<id>.bag ＝ [[機率%, [[道具, 權重, 最少, 最多], …]], …]，每一列獨立擲一次，中了就從選項依權重抽一個。回傳 [[道具, 數量], …]
create or replace function public._raid_bag(p_bag jsonb) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
    out jsonb := '[]'::jsonb; e jsonb; o jsonb; tot numeric; r numeric; pick jsonb; lo integer; hi integer;
begin
    if jsonb_typeof(p_bag) is distinct from 'array' then return out; end if;
    for e in select x from jsonb_array_elements(p_bag) t(x) loop
        if jsonb_typeof(e -> 1) is distinct from 'array' or random() * 100 >= coalesce((e ->> 0)::numeric, 0) then continue; end if;
        select sum(greatest(coalesce((y ->> 1)::numeric, 0), 0)) into tot from jsonb_array_elements(e -> 1) t(y);
        if coalesce(tot, 0) <= 0 then continue; end if;
        r := random() * tot; pick := null;
        for o in select y from jsonb_array_elements(e -> 1) t(y) loop
            pick := o; r := r - greatest(coalesce((o ->> 1)::numeric, 0), 0);
            exit when r < 0;
        end loop;
        lo := greatest(coalesce((pick ->> 2)::integer, 1), 1); hi := greatest(coalesce((pick ->> 3)::integer, lo), lo);
        out := out || jsonb_build_array(jsonb_build_array(pick ->> 0, lo + floor(random() * (hi - lo + 1))::integer));
    end loop;
    return out;
end $$;
-- 順便清理：等待中的房間裡 25 秒沒回報的隊員離隊、隊長不在就換人、沒人就關閉；10 分鐘沒動靜的等待房間關閉；超過時限的戰鬥關閉。
create or replace function public._raid_sweep(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
    r   public.raid_rooms;
    c   jsonb := public._raid_cfg();
    lim integer;
    nl  uuid;
begin
    select * into r from public.raid_rooms where id = p_room for update;
    if not found or r.state = 'done' then return; end if;
    if r.state = 'open' then
        update public.raid_members set live = false, left_at = now() where room = p_room and live and seen_at < now() - interval '25 seconds';
        select m.user_id into nl from public.raid_members m where m.room = p_room and m.live order by (m.user_id = r.leader) desc, m.slot limit 1;
        if nl is null or r.touched_at < now() - interval '10 minutes' then
            update public.raid_members set live = false, left_at = coalesce(left_at, now()) where room = p_room and live;
            update public.raid_rooms set state = 'done', ended_at = now() where id = p_room;
            delete from public.raid_invites where room = p_room;
        elsif nl <> r.leader then
            update public.raid_rooms set leader = nl where id = p_room;
            update public.raid_members set ready = true where room = p_room and user_id = nl;
        end if;
    else
        lim := coalesce((c -> 'boss' -> r.boss ->> 'limit')::integer, 480);
        if r.started_at < now() - make_interval(secs => lim + 180) then
            update public.raid_members set live = false where room = p_room and live;
            update public.raid_rooms set state = 'done', result = coalesce(result, 'fail'), ended_at = coalesce(ended_at, now()) where id = p_room;
        end if;
    end if;
end $$;
-- 給隊員看的房間內容
create or replace function public._raid_view(p_room uuid, p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'boss', r.boss, 'code', r.code, 'pub', r.pub, 'auto', r.auto, 'state', r.state, 'result', r.result,
        'key', case when r.state = 'run' then r.key end, -- v1.18.3：頻道金鑰只在開戰後給（開戰時重新產生，大廳階段離開或被踢的人拿不到）
        'lead', r.leader = p_uid, 'el', case when r.started_at is not null then round(extract(epoch from (clock_timestamp() - r.started_at))::numeric, 2) end,
        'idle', round(extract(epoch from (clock_timestamp() - (select max(m.joined_at) from public.raid_members m where m.room = r.id and m.live)))::numeric, 1),
        'me', (select m.slot from public.raid_members m where m.room = r.id and m.user_id = p_uid),
        'mem', coalesce((select jsonb_agg(jsonb_build_object('s', m.slot, 'n', m.name, 'c', m.cls, 'r', m.ready, 'l', m.user_id = r.leader, 'me', m.user_id = p_uid, 'on', m.live,
                -- v3 獎勵資格 w：等待中＝照目前的次數與選擇預估；開戰後＝開戰時記下的（不再改變）。null＝這位玩家沒有開啟無獎勵參與（舊規則）
                'w', case when r.state = 'open' then case when public._raid_norw(m.user_id) then public._raid_rw(m.user_id, m.pay) end else m.rw end,
                'pay', case when m.user_id = p_uid then m.pay end) order by m.slot)
            from public.raid_members m where m.room = r.id and (m.live or (r.state <> 'open' and m.left_at is null))), '[]'::jsonb))
    from public.raid_rooms r where r.id = p_room
$$;
-- 這個帳號目前所在的房間
create or replace function public._raid_my(p_uid uuid) returns uuid
language sql stable security definer set search_path = '' as $$
    select m.room from public.raid_members m where m.user_id = p_uid and m.env = public._raid_env() and m.live limit 1
$$;
-- 進入房間（內部）：先離開原本的房間，再佔一個空位
create or replace function public._raid_enter(p_room uuid, p_uid uuid, p_ready boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare
    r   public.raid_rooms;
    c   jsonb := public._raid_cfg();
    mx  integer;
    sl  integer;
    nm  text;
    cl  text;
    old uuid;
begin
    select * into r from public.raid_rooms where id = p_room for update;
    if not found or r.state <> 'open' then return 'gone'; end if;
    if exists (select 1 from public.raid_members m where m.room = p_room and m.user_id = p_uid and m.live) then return null; end if;
    if not public._raid_need(p_uid, r.boss) then return 'need'; end if; -- 入場資格：邀請、代碼、公開招募、隨機匹配都走這裡
    mx := least(coalesce((c -> 'boss' -> r.boss ->> 'max')::integer, 4), 8);
    if (select count(*) from public.raid_members m where m.room = p_room and m.live) >= mx then return 'full'; end if;
    old := public._raid_my(p_uid);
    if old is not null then
        if (select o.state from public.raid_rooms o where o.id = old) = 'run' then return 'busy'; end if;
        update public.raid_members set live = false, left_at = now() where room = old and user_id = p_uid;
    end if;
    select g into sl from generate_series(0, mx - 1) g where not exists (select 1 from public.raid_members m where m.room = p_room and m.live and m.slot = g) order by g limit 1;
    select coalesce(nullif(p.name, ''), s.data ->> 'name', '勇者'), s.data ->> 'cls' into nm, cl from public.profiles p left join public.saves s on s.user_id = p.id where p.id = p_uid;
    insert into public.raid_members (room, user_id, env, name, cls, slot, ready) values (p_room, p_uid, r.env, left(coalesce(nm, '勇者'), 20), cl, sl, p_ready)
        on conflict (room, user_id) do update set live = true, left_at = null, slot = excluded.slot, ready = excluded.ready, seen_at = now(), joined_at = now(), name = excluded.name, cls = excluded.cls, vote = null, voted_at = null, act = null, res = null, pay = false, rw = null, rwc = null;
    update public.raid_rooms set touched_at = now() where id = p_room;
    delete from public.raid_invites where room = p_room and to_uid = p_uid;
    return null;
end $$;
-- 共用的開頭檢查：回傳 null＝可以，否則 { ok:false, reason }
create or replace function public._raid_gate(p_uid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.profiles;
begin
    if p_uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = p_uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('raid', null) is not null or public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2：團本可以單獨暫停（暫停出征也一起擋團本，和之前一樣）
    if not public._aw_on(p.role, public._raid_cfg()) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 這一站規定的最低用戶端版本（raid.cv；團本 1.20 起）：同一隊都用同一套傷害規則。沒有設定＝不限制
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((public._raid_cfg() -> 'cv' ->> public._raid_env())::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    return null;
end $$;
create or replace function public._raid_out(p_uid uuid, p_list boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := public._raid_cfg();
    env0 text := public._raid_env();
    rm   uuid := public._raid_my(p_uid);
    ls   jsonb;
begin
    if rm is not null then
        update public.raid_members set seen_at = now() where room = rm and user_id = p_uid;
        perform public._raid_sweep(rm);
        rm := public._raid_my(p_uid);
        if rm is not null then perform public._raid_auto(rm); end if; -- v1.18.5 T-A28
    end if;
    if p_list then
        select coalesce(jsonb_agg(x.o order by x.at), '[]'::jsonb) into ls from (
            select jsonb_build_object('id', r.id, 'boss', r.boss, 'n', (select count(*) from public.raid_members m where m.room = r.id and m.live),
                'lead', (select m.name from public.raid_members m where m.room = r.id and m.user_id = r.leader)) as o, r.created_at as at
            from public.raid_rooms r where r.env = env0 and r.state = 'open' and r.pub and not r.auto and r.touched_at > now() - interval '10 minutes'
              and exists (select 1 from public.raid_members m where m.room = r.id and m.live and m.seen_at > now() - interval '25 seconds')
            order by r.created_at limit 20) x;
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'env', env0, 'now', floor(extract(epoch from clock_timestamp()) * 1000),
        'cfg', jsonb_build_object('free', c -> 'free', 'extra', c -> 'extra', 'price', c -> 'price', 'norw', public._raid_norw(p_uid),
            'boss', (select coalesce(jsonb_object_agg(t.key, jsonb_build_object('min', t.value -> 'min', 'max', t.value -> 'max', 'limit', t.value -> 'limit', 'pq', t.value -> 'pq', 'need', t.value -> 'need', 'bag', t.value -> 'bag')), '{}'::jsonb) from jsonb_each(c -> 'boss') t)),
        'unl', (select coalesce(jsonb_object_agg(t.key, public._raid_need(p_uid, t.key)), '{}'::jsonb) from jsonb_each(c -> 'boss') t),
        'week', public._raid_week(p_uid), 'room', case when rm is not null then public._raid_view(rm, p_uid) end, 'list', ls,
        'inv', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'n', i.from_name, 'boss', r.boss) order by i.id), '[]'::jsonb)
            from public.raid_invites i join public.raid_rooms r on r.id = i.room where i.to_uid = p_uid and r.env = env0 and r.state = 'open' and i.created_at > now() - interval '3 minutes'));
end $$;

-- 狀態＋輪詢：本週次數、所在房間、邀請；p_list＝要不要公開招募中的隊伍。等待室裡每 2 秒左右呼叫一次（同時回報「我還在」）。
create or replace function public.raid_state(p_list boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    return public._raid_out(uid, coalesce(p_list, false));
end $$;
create or replace function public.raid_create(p_boss text, p_pub boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    old uuid; rid uuid; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_boss is null or jsonb_typeof(c -> 'boss' -> p_boss) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not public._raid_need(uid, p_boss) then return jsonb_build_object('ok', false, 'reason', 'need'); end if;
    old := public._raid_my(uid);
    if old is not null and (select o.state from public.raid_rooms o where o.id = old) = 'run' then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    if random() < 0.05 then delete from public.raid_rooms where created_at < now() - interval '14 days'; end if;
    insert into public.raid_rooms (env, boss, code, pub, leader, key)
        values (public._raid_env(), p_boss, upper(substr(md5(gen_random_uuid()::text), 1, 6)), coalesce(p_pub, false), uid, md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))
        returning id into rid;
    why := public._raid_enter(rid, uid, true);
    if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    return public._raid_out(uid, false);
end $$;
-- 加入：p_room（公開隊伍清單）或 p_code（隊伍代碼）
create or replace function public.raid_join(p_room uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_room is not null then select r.id into rid from public.raid_rooms r where r.id = p_room and r.env = public._raid_env() and r.state = 'open' and r.pub;
    elsif p_code is not null and char_length(p_code) between 4 and 12 then select r.id into rid from public.raid_rooms r where r.code = upper(trim(p_code)) and r.env = public._raid_env() and r.state = 'open' order by r.created_at desc limit 1;
    end if;
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._raid_sweep(rid);
    why := public._raid_enter(rid, uid, false);
    if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    return public._raid_out(uid, false);
end $$;
-- 隨機匹配：找一個還有空位的匹配房間，沒有就開一個新的等人。匹配房間的隊員一律算已準備。
--   v3：p_pay＝這一場要用鑽石追加獎勵（玩家在按下匹配時自己選的；匹配房間人到齊就自動出發，所以和匹配一起送出）。開啟無獎勵參與時，次數用完也能匹配（無獎勵挑戰）。
drop function if exists public.raid_match(text);
create or replace function public.raid_match(p_boss text, p_pay boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    old uuid; rid uuid; why text; x record;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_boss is null or jsonb_typeof(c -> 'boss' -> p_boss) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not public._raid_need(uid, p_boss) then return jsonb_build_object('ok', false, 'reason', 'need'); end if;
    why := case when public._raid_norw(uid) then null else public._raid_can(uid) end;
    if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    old := public._raid_my(uid);
    if old is not null and (select o.state from public.raid_rooms o where o.id = old) = 'run' then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    if old is not null and (select o.auto and o.boss = p_boss from public.raid_rooms o where o.id = old) then
        update public.raid_members set pay = coalesce(p_pay, false) where room = old and user_id = uid and live;
        return public._raid_out(uid, false);
    end if;
    for x in select r.id from public.raid_rooms r where r.env = public._raid_env() and r.boss = p_boss and r.state = 'open' and r.auto and r.touched_at > now() - interval '2 minutes'
        order by r.created_at limit 5 for update skip locked loop
        perform public._raid_sweep(x.id);
        if public._raid_enter(x.id, uid, true) is null then rid := x.id; exit; end if;
    end loop;
    if rid is null then
        insert into public.raid_rooms (env, boss, code, pub, auto, leader, key)
            values (public._raid_env(), p_boss, upper(substr(md5(gen_random_uuid()::text), 1, 6)), true, true, uid, md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))
            returning id into rid;
        why := public._raid_enter(rid, uid, true);
        if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    end if;
    update public.raid_members set pay = coalesce(p_pay, false) where room = rid and user_id = uid and live;
    return public._raid_out(uid, false);
end $$;
-- 等待室裡的操作：p_op＝ready｜unready｜pub｜priv｜leave｜kick（p_slot）｜pay／nopay（v3：這一場要不要用鑽石追加獎勵；只改自己的選擇，開戰時才決定與扣款）
create or replace function public.raid_set(p_op text, p_slot integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; r public.raid_rooms;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null and p_op is distinct from 'leave' then return g; end if;
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    rid := public._raid_my(uid);
    if rid is null then return case when g is null then public._raid_out(uid, false) else jsonb_build_object('ok', true) end; end if;
    select * into r from public.raid_rooms where id = rid for update;
    if p_op = 'leave' then
        update public.raid_members set live = false, left_at = now() where room = rid and user_id = uid; -- 戰鬥中離開＝放棄這一場（沒有獎勵、不扣次數）
        if r.state = 'open' then perform public._raid_sweep(rid); end if;
    elsif r.state <> 'open' then return jsonb_build_object('ok', false, 'reason', 'busy');
    elsif p_op in ('ready', 'unready') then
        update public.raid_members set ready = (p_op = 'ready' or uid = r.leader or r.auto) where room = rid and user_id = uid;
    elsif p_op in ('pub', 'priv') and r.leader = uid and not r.auto then
        update public.raid_rooms set pub = (p_op = 'pub'), touched_at = now() where id = rid;
    elsif p_op = 'kick' and r.leader = uid and not r.auto and p_slot is not null then
        update public.raid_members set live = false, left_at = now() where room = rid and slot = p_slot and live and user_id <> uid;
    elsif p_op in ('pay', 'nopay') then
        update public.raid_members set pay = (p_op = 'pay') where room = rid and user_id = uid and live;
    else return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    if g is not null then return jsonb_build_object('ok', true); end if;
    return public._raid_out(uid, false);
end $$;
-- 邀請（依角色名稱）：對方在團本介面或城鎮裡會看到邀請。p_name 找不到或不在這一站開放名單內都回 nouser（不洩漏帳號資訊）。
create or replace function public.raid_invite(p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; r public.raid_rooms; tu uuid; tr text; fn text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    rid := public._raid_my(uid);
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into r from public.raid_rooms where id = rid;
    if r.state <> 'open' or r.auto then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    if p_name is null or char_length(trim(p_name)) not between 1 and 24 then return jsonb_build_object('ok', false, 'reason', 'nouser'); end if;
    select p.id, p.role into tu, tr from public.profiles p where lower(p.name) = lower(trim(p_name)) and not p.banned limit 1;
    if tu is null or tu = uid or not public._aw_on(tr, public._raid_cfg()) then return jsonb_build_object('ok', false, 'reason', 'nouser'); end if;
    if not public._raid_need(tu, r.boss) then return jsonb_build_object('ok', false, 'reason', 'tneed'); end if;
    if (select count(*) from public.raid_invites i where i.room = rid and i.created_at > now() - interval '3 minutes') >= 12 then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
    select m.name into fn from public.raid_members m where m.room = rid and m.user_id = uid;
    insert into public.raid_invites (room, from_name, to_uid) values (rid, coalesce(fn, '勇者'), tu)
        on conflict (room, to_uid) do update set created_at = now(), from_name = excluded.from_name;
    return jsonb_build_object('ok', true);
end $$;
-- 回覆邀請：p_yes＝加入，否則拒絕（刪掉邀請）
create or replace function public.raid_inv(p_id bigint, p_yes boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    delete from public.raid_invites i where i.id = p_id and i.to_uid = uid returning i.room into rid;
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if coalesce(p_yes, false) then
        perform public._raid_sweep(rid);
        why := public._raid_enter(rid, uid, false);
        if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    end if;
    return public._raid_out(uid, false);
end $$;
-- 開戰（隊長）：人數夠、全員準備、入場資格。回傳房間內容（含中繼頻道）。
--   沒有開啟無獎勵參與的隊員（舊規則）：每個人都要還有次數、追加次數要付得起。開啟的隊員：次數用完或沒選擇追加也能出發（無獎勵挑戰），不擋全隊。
--   每位隊員這一場的獎勵資格（raid_members.rw）在這裡決定並記下來，之後不再改變。
create or replace function public.raid_start() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    rid uuid; r public.raid_rooms; cnt integer; m record; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if public._rs_lock() is not null then return jsonb_build_object('ok', false, 'reason', 'rslock'); end if;
    rid := public._raid_my(uid);
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._raid_sweep(rid);
    select * into r from public.raid_rooms where id = rid for update;
    if r.state = 'run' then return public._raid_out(uid, false); end if;
    if r.state <> 'open' or r.leader <> uid then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    g := public._raid_go(rid);
    if g is not null then return g; end if;
    return public._raid_out(uid, false);
end $$;

-- v1.18.5 T-A28：開戰（檢查人數、準備、資格 → 換金鑰、記獎勵資格）。成功回 null，否則回 { ok: false, reason, who? }。
--   raid_start（隊長按開戰）與 _raid_auto（匹配房間由伺服器自動開戰）共用；呼叫前房間已鎖定且是 open
create or replace function public._raid_go(rid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := public._raid_cfg();
    r   public.raid_rooms; cnt integer; m record; why text;
begin
    select * into r from public.raid_rooms where id = rid for update;
    if not found or r.state <> 'open' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select count(*) into cnt from public.raid_members x where x.room = rid and x.live;
    if cnt < coalesce((c -> 'boss' -> r.boss ->> 'min')::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'few'); end if;
    for m in select x.user_id, x.name, x.ready from public.raid_members x where x.room = rid and x.live order by x.slot loop
        if not m.ready then return jsonb_build_object('ok', false, 'reason', 'unready', 'who', m.name); end if;
        if not public._raid_need(m.user_id, r.boss) then return jsonb_build_object('ok', false, 'reason', 'need', 'who', m.name); end if;
        if not public._raid_norw(m.user_id) then
            why := public._raid_can(m.user_id);
            if why is not null then return jsonb_build_object('ok', false, 'reason', why, 'who', m.name); end if;
        end if;
    end loop;
    -- v1.18.3：開戰時換一把新的頻道金鑰（戰鬥封包的簽章用）。只有開戰當下的隊員拿得到；之前在大廳離開或被踢的人手上的舊金鑰無效
    update public.raid_rooms set state = 'run', started_at = now(), touched_at = now(), n = cnt,
        key = encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex') where id = rid;
    delete from public.raid_invites where room = rid;
    -- v3：獎勵資格在開戰的這一刻決定（伺服器依本週次數、鑽石與玩家自己的選擇），記在隊員紀錄上；結算只照這份紀錄
    update public.raid_members x set rw = y.rw, rwc = case when y.rw = 'paid' then (public._raid_week(x.user_id) ->> 'cost')::numeric end
      from (select z.user_id, case when public._raid_norw(z.user_id) then public._raid_rw(z.user_id, z.pay) end as rw from public.raid_members z where z.room = rid and z.live) y
     where x.room = rid and x.user_id = y.user_id and x.live;
    return null;
end $$;
revoke execute on function public._raid_go(uuid) from public, anon, authenticated;

-- v1.18.5 T-A28：匹配房間由伺服器開戰——人到齊，或已達最少人數且 12 秒沒有新隊員（和用戶端 autoStart 同一條規則）。
--   任何隊員的輪詢都會觸發，隊長的用戶端不開戰也不能把被配進來的人扣住。條件不符或有人不符資格就照舊等
create or replace function public._raid_auto(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
    c  jsonb := public._raid_cfg();
    r  public.raid_rooms; n integer; idle numeric;
begin
    select * into r from public.raid_rooms where id = p_room;
    if not found or r.state <> 'open' or not r.auto or public._rs_lock() is not null then return; end if;
    select count(*), extract(epoch from clock_timestamp() - max(m.joined_at)) into n, idle from public.raid_members m where m.room = p_room and m.live;
    if n >= coalesce((c -> 'boss' -> r.boss ->> 'max')::integer, 4) or (n >= coalesce((c -> 'boss' -> r.boss ->> 'min')::integer, 2) and idle >= 12) then
        perform public._raid_go(p_room);
    end if;
end $$;
revoke execute on function public._raid_auto(uuid) from public, anon, authenticated;
-- 結算（每位隊員各自呼叫；p_res＝win｜fail、p_act＝我看到有實際參與的隊員位置 [0..3]、p_rev＝存檔版本（正式站發裝備時用））。
--   回傳 { ok, wait:true }＝還在等其他隊員回報（1～2 秒後重送）；{ ok, win, items, cost, week, … }＝這個人的最終結果（重送回傳同一份）。
-- @raidend-begin
create or replace function public.raid_end(p_room uuid, p_res text, p_t integer, p_act jsonb, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._raid_cfg();
    lc   jsonb := public._cfg();
    r    public.raid_rooms;
    m    public.raid_members;
    b    jsonb;
    env0 text := public._raid_env();
    el   numeric;
    nr   integer; wins integer; fails integer; okv integer; nt integer; eq integer;
    d    jsonb; rv integer;
    w    public.raid_week;
    fr   integer; ex integer;
    cost numeric := 0; cur text := null; bal numeric;
    dg   jsonb; it text; q integer;
    put  jsonb; mi jsonb := '[]'::jsonb; ml jsonb;
    bag  jsonb; bx jsonb; bec jsonb := '{}'::jsonb;
    res  jsonb; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('settle', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if p_res is null or p_res not in ('win', 'fail') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 房間
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into r from public.raid_rooms where id = p_room and env = env0 for update;
    if not found or r.state = 'open' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into m from public.raid_members where room = p_room and user_id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if m.res is not null then return m.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid)); end if;
    if m.left_at is not null then return jsonb_build_object('ok', false, 'reason', 'left'); end if;
    b := c -> 'boss' -> r.boss;
    if jsonb_typeof(b) is distinct from 'object' or jsonb_typeof(b -> 'pq') is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'off'); end if; -- 設定漏填＝不發
    el := extract(epoch from (now() - r.started_at));
    if p_res = 'win' and el < coalesce((b ->> 'tmin')::numeric, 60) and r.result is null then
        perform public._flag(uid, 'raid_early', 2, p_room::text, jsonb_build_object('el', el));
        return jsonb_build_object('ok', false, 'reason', 'early');
    end if;
    if p_res = 'win' and r.result is null and el > coalesce((b ->> 'limit')::numeric, 480) + coalesce((b ->> 'grace')::numeric, 60) then p_res := 'fail'; end if; -- 超過時限才回報的通關不算
    if m.vote is null then
        update public.raid_members set vote = p_res, voted_at = now(), seen_at = now(),
            act = (select coalesce(jsonb_agg(distinct t.n), '[]'::jsonb) from (select case when jsonb_typeof(x) = 'number' then floor((x #>> '{}')::numeric)::integer end as n
                from jsonb_array_elements(case when jsonb_typeof(p_act) = 'array' then p_act else '[]'::jsonb end) e(x)) t where t.n between 0 and 7),
            st = public._raid_st(p_act, p_t)
            where room = p_room and user_id = uid;
        m.vote := p_res;
    end if;
    select count(*) filter (where x.left_at is null), count(*) filter (where x.vote = 'win'), count(*) filter (where x.vote = 'fail'), count(*),
           count(*) filter (where x.vote = 'fail' and x.voted_at < r.started_at + make_interval(secs => coalesce((b ->> 'tmin')::numeric, 60)))
        into nr, wins, fails, nt, eq from public.raid_members x where x.room = p_room and (x.left_at is null or x.vote is not null);
    nt := nt - eq; fails := fails - eq; -- v1.18.5 T-A27：還不可能通關之前就回報失敗＝放棄（等同離開），不再算票
    if r.result is null then
        if wins > 0 and r.first_win is null then r.first_win := now(); update public.raid_rooms set first_win = now() where id = p_room; end if;
        -- v1.18.5 T-A27：nt＝還在隊上的人＋已經回報的人（回報後才離開的也算一票；提早放棄的不算）。
        --   過半數回報失敗才失敗；過半數回報通關才通關；沒有人回報失敗時的平手（例如兩人隊另一人當掉）等 10 秒算通關；
        --   通關與失敗票數相同（說法衝突）算失敗：不發獎勵、也不扣次數——寧可這一場白打，也不讓一個人的說法換到獎勵
        if nt <= 0 or fails * 2 > nt or (fails > 0 and wins = fails and wins + fails = nt) then r.result := 'fail';
        elsif wins * 2 > nt or (fails = 0 and wins * 2 >= nt and r.first_win < now() - interval '10 seconds') then
            r.result := 'win';
            if wins * 2 <= nr then perform public._flag(uid, 'raid_minority', 2, p_room::text, jsonb_build_object('wins', wins, 'fails', fails, 'n', nr)); end if; -- v1.18.3：1 → 2
            -- v1.18.3：通關快得不合理（低於 log.fast 秒，預設 150；伺服器經過的秒數）→ 安全事件（事件中心＋營運警報；只記錄，不影響這一場的判定與獎勵）
            if el < coalesce((c -> 'log' ->> 'fast')::numeric, 150) then
                perform public._sec_event('raid_fast', uid, '團本通關快得不合理', jsonb_build_object('msg', '團本 ' || r.boss || ' 開戰 ' || round(el) || ' 秒就判定通關（' || wins || '/' || nr || ' 人回報通關）', 'room', p_room, 'boss', r.boss, 'el', round(el), 'wins', wins, 'n', nr), 2);
            end if;
        elsif el > coalesce((b ->> 'limit')::numeric, 480) + coalesce((b ->> 'grace')::numeric, 60) then r.result := 'fail';
        end if;
        if r.result is not null then update public.raid_rooms set result = r.result, state = 'done', ended_at = now() where id = p_room; end if;
    end if;
    if r.result is null and m.vote = 'fail' then -- v1.18.5 T-A27：放棄的人自己先結算（失敗），隊伍照常繼續
        res := jsonb_build_object('win', false);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    if r.result is null then return jsonb_build_object('ok', true, 'wait', true); end if;
    if r.result = 'fail' then
        res := jsonb_build_object('win', false);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    -- v3 無獎勵挑戰：開戰時就決定這一場沒有團本獎勵——照常參與通關判定、傷害統計與異常標記，不發戰利品與金幣袋、不扣次數、不扣鑽石
    if m.rw = 'none' then
        res := jsonb_build_object('win', true, 'norw', true, 'items', '[]'::jsonb);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    -- 通關：有沒有實際參與。v1.18.5 T-A27：只看「其他」回報通關的隊員，至少 2 人、而且不到一半看到這個人有參與才算掛機
    --   （兩人隊裡一個人的說法不能讓隊友拿不到獎勵；自己那一票不算）
    select count(*) filter (where x.act @> to_jsonb(m.slot::integer)), count(*) into okv, ex from public.raid_members x where x.room = p_room and x.vote = 'win' and x.user_id <> uid;
    if ex >= 2 and okv * 2 < ex then
        res := jsonb_build_object('win', true, 'afk', true, 'items', '[]'::jsonb);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    if env0 = 'prod' and rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    fr := greatest(coalesce((c ->> 'free')::integer, 0), 0);
    ex := least(greatest(coalesce((c ->> 'extra')::integer, 0), 0), coalesce(jsonb_array_length(c -> 'price'), 0));
    insert into public.raid_week (user_id, env, wk) values (uid, env0, public._raid_wk()) on conflict do nothing;
    select * into w from public.raid_week where user_id = uid and env = env0 and wk = public._raid_wk() for update;
    if w.free >= fr then
        if w.paid >= ex or m.rw = 'free' then -- v3：開戰時用免費次數的人，不會因為結算時免費次數不夠而自動改扣鑽石
            res := jsonb_build_object('win', true, 'quota', true, 'items', '[]'::jsonb);
            update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
            return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
        end if;
        cost := (c -> 'price' ->> w.paid)::numeric;
        if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        bal := public._raid_dia(uid);
        if bal < cost or (m.rw = 'paid' and cost > coalesce(m.rwc, 0)) then -- 開戰後把鑽石花掉了（或追加價格比開戰時高）：這一場沒有獎勵、不扣次數
            res := jsonb_build_object('win', true, 'nodia', true, 'items', '[]'::jsonb);
            update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
            return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
        end if;
        cur := case when env0 = 'beta' then 'tdia' else 'dia' end;
    end if;
    -- 掉落：每人獨立擲一次（從 dg 的 src 掉落池抽；v1.13.0 的新掉落池照用戶端版本）
    dg := public._gear_g2(lc -> 'dg' -> (b ->> 'dg'), lc);
    it := public._gear_pick(coalesce(dg -> (b ->> 'src'), '[]'::jsonb), dg -> 'all', b -> 'pq', lc, coalesce(d ->> 'cls', m.cls));
    q := case when it is not null then coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) end;
    -- 通關道具（v2）：和裝備分開擲，不影響裝備機率；設定的第一列是 100% 的金幣袋，所以每次通關至少一樣（不在道具表裡的代碼不發）
    bag := coalesce((select jsonb_agg(x) from jsonb_array_elements(public._raid_bag(b -> 'bag')) t(x) where (lc -> 'items') ? (x ->> 0) and (x ->> 1)::integer > 0), '[]'::jsonb);
    if env0 = 'beta' then
        if cur is not null then update public.soul_tdia t set n = t.n - cost where t.user_id = uid; end if;
    else
        if cur is not null then d := d || jsonb_build_object('dia', bal - cost); end if;
        if it is not null then
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('raid', p_room, 'boss', r.boss))));
            -- 世界廣播的來源是團本首領（rb）：dg／df 只是團本借用的掉落池（哥布林之夜・地獄），寫進廣播會顯示成錯的副本（2026-12-21 修正）
            if q >= 2 then bc := public._bc_add(uid, 'drop', 'r:' || p_room || ':' || uid, jsonb_build_object('k', it, 'q', q, 'src', 'raid', 'rb', r.boss)); end if;
        end if;
        for bx in select x from jsonb_array_elements(bag) t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|raid:' || r.boss, coalesce((bec ->> ('drop_out:' || (bx ->> 0) || '|raid:' || r.boss))::numeric, 0) + (bx ->> 1)::numeric);
        end loop;
        if jsonb_array_length(mi) > 0 then ml := public._loot_mail(uid, p_room, 'raid:' || r.boss, 0, mi); end if;
        if it is not null or jsonb_array_length(bag) > 0 then d := d || jsonb_build_object('bagNew', true); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
    end if;
    update public.raid_week set free = free + case when cur is null then 1 else 0 end, paid = paid + case when cur is null then 0 else 1 end, spent = spent + cost
        where user_id = uid and env = env0 and wk = public._raid_wk();
    res := jsonb_build_object('win', true, 'items', case when it is null then '[]'::jsonb else jsonb_build_array(it) end, 'bag', bag, 'cost', cost, 'cur', cur, 'test', env0 = 'beta', 'mail', ml, 'bc', bc, 't', round(el));
    update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'raid_end', uid, jsonb_build_object('room', p_room, 'boss', r.boss, 'env', env0, 'item', it, 'q', q, 'bag', bag, 'cost', cost, 'cur', cur, 'el', round(el), 't', p_t, 'n', r.n, 'rw', m.rw));
    perform public._econ(uid, jsonb_build_object('raid|' || r.boss, 1) || case when cur is not null then jsonb_build_object(cur || '_out:raid', cost) else '{}'::jsonb end
        || case when it is not null and env0 = 'prod' then jsonb_build_object('gear:q' || q || ':0|raid:' || r.boss, 1) else '{}'::jsonb end
        || case when env0 = 'prod' then bec else '{}'::jsonb end);
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid));
end $$;
-- @raidend-end

revoke execute on function public._raid_need(uuid, text), public._raid_bag(jsonb), public._raid_norw(uuid), public._raid_rw(uuid, boolean) from public, anon, authenticated;
revoke execute on function public._raid_cfg(), public._raid_env(), public._raid_wk(), public._raid_dia(uuid), public._raid_week(uuid), public._raid_can(uuid), public._raid_sweep(uuid),
    public._raid_view(uuid, uuid), public._raid_my(uuid), public._raid_enter(uuid, uuid, boolean), public._raid_gate(uuid), public._raid_out(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.raid_state(boolean), public.raid_create(text, boolean), public.raid_join(uuid, text), public.raid_match(text, boolean), public.raid_set(text, integer),
    public.raid_invite(text), public.raid_inv(bigint, boolean), public.raid_start(), public.raid_end(uuid, text, integer, jsonb, integer) from public, anon;
grant execute on function public.raid_state(boolean), public.raid_create(text, boolean), public.raid_join(uuid, text), public.raid_match(text, boolean), public.raid_set(text, integer),
    public.raid_invite(text), public.raid_inv(bigint, boolean), public.raid_start(), public.raid_end(uuid, text, integer, jsonb, integer) to authenticated;
-- @raidlog-begin
-- ── 團本結算紀錄與異常標記（2026-12-11；收集真人 Beta 測試數據用）
--   紀錄本體就是 raid_rooms（人數、開戰／結束時間、結果）＋ raid_members（每位隊員的回報、是否參與、結算結果）；這裡只多存一欄：
--     raid_members.st ＝ 這位隊員結算時回報的戰鬥統計（用戶端看到的：戰鬥秒數、階段、王剩餘生命、各階段合作機制成功／失敗次數、每位隊員的傷害／合作次數／倒地次數／走位量）。
--   用戶端把它放在 raid_end 的 p_act 陣列裡多帶一個物件（舊版用戶端不帶＝st 是 null），不增加請求。
--   異常標記在查詢時才計算（gm_raid_log），門檻在 game_config 'raid'.log，改門檻不用重寫紀錄。標記只給 GM 看：不處罰、不影響通關判定與獎勵。
alter table public.raid_members add column if not exists st jsonb;
update public.game_config set v = v || '{"log":{"fast":150,"gap":30,"dmg":0.7,"diff":0.25}}'::jsonb where k = 'raid' and not (v ? 'log');
-- 從回報陣列裡取出統計物件（太大或格式不對就不存），順便記下用戶端回報的戰鬥秒數
create or replace function public._raid_st(p_act jsonb, p_t integer) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce((select x from jsonb_array_elements(case when jsonb_typeof(p_act) = 'array' then p_act else '[]'::jsonb end) e(x)
            where jsonb_typeof(x) = 'object' and length(x::text) <= 1500 limit 1), '{}'::jsonb) || jsonb_build_object('ct', least(greatest(coalesce(p_t, 0), 0), 99999))
$$;
-- 一場團本的異常標記（文字陣列；沒有異常＝空陣列）
--   split 有人回報通關、有人回報失敗｜minority 沒有過半數就判定通關｜fast 通關時間低於 log.fast 秒｜nostat 通關者沒有回報統計
--   nomech 回報的三個階段有任何一個合作機制成功 0 次｜lowdmg 回報的全隊傷害不到王生命的 log.dmg｜mismatch 隊員之間回報的全隊傷害差距超過 log.diff
--   timegap 用戶端戰鬥秒數和伺服器經過秒數差超過 log.gap｜abandon 沒有人回報就逾時結束
create or replace function public._raid_flags(p_room uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    r    public.raid_rooms;
    lg   jsonb := coalesce(public._raid_cfg() -> 'log', '{}'::jsonb);
    f    text[] := '{}';
    nv   integer; wins integer; fails integer; nost integer; nomech integer; gap integer;
    dmax numeric; dmin numeric; mx numeric; pz numeric;
begin
    select * into r from public.raid_rooms where id = p_room;
    if not found or r.started_at is null then return '[]'::jsonb; end if;
    -- 安全時間（選卡、轉階段）不算戰鬥：取回報通關的隊員裡最大的安全秒數，最多到這隻王的結算緩衝（沒有設定時 60）
    select max(least(greatest((m.st ->> 'pz')::numeric, 0), coalesce((public._raid_cfg() #>> array['boss', r.boss, 'grace'])::numeric, 60))) into pz
      from public.raid_members m where m.room = p_room and m.vote = 'win' and jsonb_typeof(m.st -> 'pz') = 'number';
    select count(*) filter (where m.left_at is null or m.vote is not null), count(*) filter (where m.vote = 'win'), count(*) filter (where m.vote = 'fail'),
           count(*) filter (where m.vote = 'win' and (m.st is null or not (m.st ? 'pl'))),
           count(*) filter (where m.vote = 'win' and m.st ? 'pl' and (jsonb_typeof(m.st -> 'mc') is distinct from 'array'
               or coalesce((m.st -> 'mc' ->> 0)::numeric, 0) < 1 or coalesce((m.st -> 'mc' ->> 1)::numeric, 0) < 1 or coalesce((m.st -> 'mc' ->> 2)::numeric, 0) < 1)),
           count(*) filter (where m.vote = 'win' and m.st ? 'ct' and abs((m.st ->> 'ct')::numeric - extract(epoch from (m.voted_at - r.started_at))) > coalesce((lg ->> 'gap')::numeric, 30))
      into nv, wins, fails, nost, nomech, gap from public.raid_members m where m.room = p_room;
    select max(t.d), min(t.d), max(t.mx) into dmax, dmin, mx from (
        select (select coalesce(sum(case when jsonb_typeof(e.value -> 0) = 'number' then (e.value ->> 0)::numeric else 0 end), 0) from jsonb_each(m.st -> 'pl') e) as d,
               case when jsonb_typeof(m.st -> 'mx') = 'number' then (m.st ->> 'mx')::numeric end as mx
        from public.raid_members m where m.room = p_room and m.vote = 'win' and jsonb_typeof(m.st -> 'pl') = 'object') t;
    if wins > 0 and fails > 0 then f := array_append(f, 'split'); end if;
    if r.result = 'win' then
        if wins * 2 <= nv then f := array_append(f, 'minority'); end if;
        if extract(epoch from (coalesce(r.first_win, r.ended_at) - r.started_at)) - coalesce(pz, 0) < coalesce((lg ->> 'fast')::numeric, 150) then f := array_append(f, 'fast'); end if;
        if nost > 0 then f := array_append(f, 'nostat'); end if;
        if nomech > 0 then f := array_append(f, 'nomech'); end if;
        if dmax is not null and mx > 0 and dmax < mx * coalesce((lg ->> 'dmg')::numeric, 0.7) then f := array_append(f, 'lowdmg'); end if;
        if dmax > 0 and (dmax - dmin) / dmax > coalesce((lg ->> 'diff')::numeric, 0.25) then f := array_append(f, 'mismatch'); end if;
        if gap > 0 then f := array_append(f, 'timegap'); end if;
    elsif r.result = 'fail' and wins + fails = 0 then f := array_append(f, 'abandon');
    end if;
    return to_jsonb(f);
end $$;
-- GM：團本結算紀錄（新的在前）。p_env＝all｜prod｜beta、p_flag＝true 只看有異常標記的場次
create or replace function public.gm_raid_log(p_env text default 'all', p_limit integer default 50, p_offset integer default 0, p_flag boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('log', public._raid_cfg() -> 'log', 'rows', coalesce((select jsonb_agg(x.j order by x.started_at desc) from (
        select r.started_at, jsonb_build_object('id', r.id, 'env', r.env, 'boss', r.boss, 'n', r.n, 'result', r.result, 'state', r.state, 'at', r.started_at, 'end', r.ended_at,
            'sec', round(extract(epoch from (coalesce(r.first_win, r.ended_at) - r.started_at))), 'flags', fl.f,
            'mem', (select coalesce(jsonb_agg(jsonb_build_object('u', m.user_id, 'name', m.name, 'cls', m.cls, 'slot', m.slot, 'vote', m.vote,
                    'vsec', round(extract(epoch from (m.voted_at - r.started_at))), 'left', m.left_at is not null, 'act', m.act,
                    'res', m.res - 'data' - 'bc', 'st', m.st) order by m.slot), '[]'::jsonb) from public.raid_members m where m.room = r.id)) as j
        from public.raid_rooms r cross join lateral (select public._raid_flags(r.id) as f) fl
        where r.started_at is not null and (coalesce(p_env, 'all') = 'all' or r.env = p_env) and (not coalesce(p_flag, false) or jsonb_array_length(fl.f) > 0)
        order by r.started_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb));
end $$;
revoke execute on function public._raid_st(jsonb, integer), public._raid_flags(uuid), public.gm_raid_log(text, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.gm_raid_log(text, integer, integer, boolean) to authenticated;
-- @raidlog-end
-- @raidgrace-begin
-- 結算緩衝（秒）：開戰後超過「時限＋grace」才回報的通關不算。安全選卡與變身演出不計入時限（最多 77 秒），加上原本 60 秒的集合／網路緩衝 ＝ 140；沒有這個值時維持 60。
update public.game_config set v = jsonb_set(v, '{boss,gobking,grace}', '140'::jsonb) where k = 'raid' and v #> '{boss,gobking}' is not null and not ((v #> '{boss,gobking}') ? 'grace');
-- @raidgrace-end
-- 擺攤的位置規則：討伐團長葛蕾塔（1500, 668）的互動空間不能擺攤（和其他 NPC 相同大小的保護框）
update public.game_config set v = jsonb_set(v, '{box}', (v -> 'box') || '[[1436,624,1564,764]]'::jsonb)
 where k = 'stall' and jsonb_typeof(v -> 'box') = 'array' and not (v -> 'box') @> '[[1436,624,1564,764]]'::jsonb;
-- @raidrec-begin
-- ───────────────────────── 團本招募訊息（聊天室；2026-12-14 Beta） ─────────────────────────
-- 公開招募的隊長在聊天室發一則招募訊息（目標王、隊長、人數），其他人從訊息直接加入；訊息的狀態（招募中／額滿／已出發／取消／解散）跟著房間即時更新。
--   * 發訊息（raid_rec_post）：只有「這一站、等待中、公開、不是隨機匹配、還沒滿」的房間的隊長能發；被禁言（chat_bans）的人不能發。
--     防洗頻：同一個房間至少隔 gap 秒（預設 60）、同一個人 win 秒（預設 600）內最多 max 則（預設 4）；超過回 wait＝還要等幾秒。
--     內容由伺服器決定（房間、王、人數、隊長名字＝profiles.name、職業、語音代號＝封鎖用），寫進既有的世界廣播 world_bc（kind = raid），
--     送達沿用世界廣播：用戶端拿到編號，在大廳中繼發「有新廣播」的提示，其他人向伺服器讀（bc_list，2 分鐘內）。
--   * 讀狀態（raid_rec）：只讀、只回這一站「發過招募訊息」的房間（最多 12 間）：st＝open 招募中｜full 額滿｜run 已出發｜priv 取消招募｜gone 解散，
--     n／mx 人數、mem 隊員（名字、職業、隊長）。城鎮裡、畫面上還有招募訊息時才查（戰鬥中不查）。
--   * 加入沿用 raid_join(p_room)：伺服器照舊檢查公開、人數、入場資格、正在戰鬥中不能換隊。
--   * 開關：raid.rec.on ＝ { prod, beta }（off／tester／all）。正式站上線前是 off。
--   * 同一場團本的傷害規則（版本 cv）：raid.cv ＝ { prod, beta } 這一站最低的用戶端版本；比它舊的用戶端不能使用團本大廳（_raid_gate 回 cv），
--     避免同一隊裡有人用舊的傷害規則主控王（回 cv）。沒有設定＝不限制。
update public.game_config set v = v || '{"rec":{"on":{"prod":"off","beta":"tester"},"gap":60,"max":4,"win":600}}'::jsonb where k = 'raid' and not (v ? 'rec');
update public.game_config set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || '{"beta":213}'::jsonb)
 where k = 'raid' and coalesce((v -> 'cv' ->> 'beta')::integer, 0) < 213;
create index if not exists world_bc_raid on public.world_bc ((data ->> 'room')) where kind = 'raid';
create or replace function public.raid_rec_post() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c    jsonb := public._raid_cfg(); rc jsonb := coalesce(public._raid_cfg() -> 'rec', '{}'::jsonb);
    env0 text := public._raid_env();
    p    public.profiles; r public.raid_rooms;
    rid  uuid; cnt integer; mx integer; gp integer; lim integer; win integer; t0 timestamptz; k integer; vd text; cl text; i bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    select * into p from public.profiles where id = uid;
    if not public._aw_on(p.role, jsonb_build_object('on', rc -> 'on')) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._chat_ban(uid) is not null then return jsonb_build_object('ok', false, 'reason', 'mute'); end if;
    rid := public._raid_my(uid);
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._raid_sweep(rid);
    select * into r from public.raid_rooms where id = rid for update;
    if not found or r.state <> 'open' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if r.leader <> uid then return jsonb_build_object('ok', false, 'reason', 'lead'); end if;
    if r.auto or not r.pub then return jsonb_build_object('ok', false, 'reason', 'priv'); end if;
    mx := least(coalesce((c -> 'boss' -> r.boss ->> 'max')::integer, 4), 8);
    select count(*) into cnt from public.raid_members m where m.room = rid and m.live;
    if cnt >= mx then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    gp := least(greatest(coalesce((rc ->> 'gap')::integer, 60), 10), 3600);
    lim := least(greatest(coalesce((rc ->> 'max')::integer, 4), 1), 50);
    win := least(greatest(coalesce((rc ->> 'win')::integer, 600), 60), 86400);
    select max(b.at) into t0 from public.world_bc b where b.kind = 'raid' and b.data ->> 'room' = rid::text;
    if t0 is not null and t0 > now() - make_interval(secs => gp) then
        return jsonb_build_object('ok', false, 'reason', 'wait', 'wait', ceil(gp - extract(epoch from (now() - t0))));
    end if;
    select count(*), min(b.at) into k, t0 from public.world_bc b where b.kind = 'raid' and b.user_id = uid and b.at > now() - make_interval(secs => win);
    if k >= lim then return jsonb_build_object('ok', false, 'reason', 'wait', 'wait', ceil(win - extract(epoch from (now() - t0)))); end if;
    select v.vid into vd from public.voice_ids v where v.user_id = uid;
    select m.cls into cl from public.raid_members m where m.room = rid and m.user_id = uid;
    insert into public.world_bc (env, kind, ukey, user_id, data)
        values (env0, 'raid', 'raid:' || rid || ':' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint, uid,
            jsonb_build_object('room', rid, 'boss', r.boss, 'cnt', cnt, 'mx', mx, 'n', left(coalesce(nullif(p.name, ''), '勇者'), 20), 'c', cl, 'v', vd))
        on conflict (ukey) do nothing returning id into i;
    update public.raid_rooms set touched_at = now() where id = rid; -- 有在招募：等待房間不會因為 10 分鐘沒動靜被關掉（每次招募最多延長 10 分鐘）
    return jsonb_build_object('ok', i is not null, 'bc', i, 'gap', gp);
end $$;
create or replace function public.raid_rec(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid(); c jsonb := public._raid_cfg(); env0 text := public._raid_env(); p public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    return jsonb_build_object('ok', true, 'rows', coalesce((
        select jsonb_agg(jsonb_build_object('id', r.id, 'boss', r.boss, 'mx', x.mx, 'n', x.n,
            'st', case when r.state = 'open' and (x.n = 0 or r.touched_at < now() - interval '10 minutes' or not exists (select 1 from public.raid_members m where m.room = r.id and m.live and m.seen_at > now() - interval '25 seconds')) then 'gone'
                       when r.state = 'open' and r.pub and x.n >= x.mx then 'full' when r.state = 'open' and r.pub then 'open' when r.state = 'open' then 'priv'
                       when r.started_at is not null then 'run' else 'gone' end,
            'mem', case when r.state = 'open' then (select coalesce(jsonb_agg(jsonb_build_array(m.name, m.cls, m.user_id = r.leader) order by m.slot), '[]'::jsonb)
                from public.raid_members m where m.room = r.id and m.live) else '[]'::jsonb end))
        from public.raid_rooms r
        cross join lateral (select least(coalesce((c -> 'boss' -> r.boss ->> 'max')::integer, 4), 8) as mx,
            (select count(*)::integer from public.raid_members m where m.room = r.id and m.live) as n) x
        where r.id = any (p_ids[1:12]) and r.env = env0
          and exists (select 1 from public.world_bc b where b.kind = 'raid' and b.data ->> 'room' = r.id::text and b.env = env0)), '[]'::jsonb));
end $$;
revoke execute on function public.raid_rec_post(), public.raid_rec(uuid[]) from public, anon;
grant execute on function public.raid_rec_post(), public.raid_rec(uuid[]) to authenticated;
-- @raidrec-end
-- @raidnorw-cfg-begin
-- 無獎勵參與（v3，2026-12-16 Beta）的開關：正式站 off（舊規則不變）、Beta 測試玩家。已經有設定的不覆蓋
update public.game_config set v = v || '{"norw":{"on":{"prod":"off","beta":"tester"}}}'::jsonb where k = 'raid' and not (v ? 'norw');
-- @raidnorw-cfg-end
-- @raid-end

-- @handoff-begin
-- ───────────────────────── 訪客跨瀏覽器接續（綁定 Google 用） ─────────────────────────
-- 問題：LINE 等 App 的內建瀏覽器不能做 Google 登入，而訪客的登入狀態只存在那個內建瀏覽器裡。
-- 做法：訪客在原本的瀏覽器產生一張「一次性、5 分鐘有效」的接續單，把這個訪客的登入狀態交給外部瀏覽器（Safari／Chrome），
--       在那裡完成 Google 綁定。帳號還是同一個（同一個 user id），不搬任何玩家資料。
-- 安全設計：
--   · 接續碼（256 bit 亂數）只在網址裡；伺服器只存它的 SHA-256（id），不知道接續碼本身。
--   · 登入憑證在用戶端用「接續碼＋4 位數驗證碼」導出的金鑰加密後才上傳（ct）；資料庫裡沒有可以直接使用的憑證。
--   · 4 位數驗證碼不在網址裡（顯示在原本的畫面上，由玩家在新瀏覽器輸入）；連結被轉傳或看到也不夠。錯 5 次整張作廢。
--   · 建立接續單必須以那個訪客的身分登入（auth.uid()）＝確認原訪客的控制權；Google 的控制權由 Google 登入本身確認。
--   · 一次只會有一個瀏覽器持有這個訪客的登入：原本的瀏覽器在接續期間不更新憑證，接續完成（moved）後就放掉。
--     伺服器用 auth.refresh_tokens 判斷新瀏覽器是不是真的換到了憑證（就算確認訊息沒送到也看得出來）。
--   · 全程不碰 saves／profiles 等玩家資料；每一步都寫進 audit_log。
--   這一段（@handoff-begin～@handoff-end）可以整段重複執行，也就是 supabase/patch-handoff.sql；還原用 supabase/patch-handoff-rollback.sql。
create table if not exists public.handoffs (
    id         text primary key,                 -- sha256('id:' || 接續碼)，十六進位
    user_id    uuid not null,                    -- 產生接續單的訪客
    sid        uuid,                             -- 那個瀏覽器的登入工作階段（auth.sessions.id）
    pin        text not null,                    -- sha256('pin:' || 接續碼 || ':' || 驗證碼)
    ct         text,                             -- 加密過的登入憑證；用完、過期、作廢就清掉
    who        text,                             -- 第一個通過驗證的瀏覽器的隨機識別（雜湊）；同一個瀏覽器斷線重試可以再拿一次
    tries      integer not null default 0,       -- 驗證碼輸入錯誤次數
    state      text not null default 'open' check (state in ('open', 'claimed', 'moved', 'dead')),
    why        text,
    at         timestamptz not null default now(),
    claimed_at timestamptz,
    done_at    timestamptz
);
create index if not exists handoffs_user on public.handoffs (user_id, at desc);
alter table public.handoffs enable row level security; -- 沒有 policy、沒有 grant：只能透過下面的函式存取
revoke all on public.handoffs from anon, authenticated;

-- 依時間與實際狀況推進一張接續單的狀態（open 5 分鐘沒人接 → dead；claimed 之後新瀏覽器換到憑證 → moved；180 秒內沒換到 → dead）
create or replace function public._handoff_roll(p_id text) returns public.handoffs
language plpgsql security definer set search_path = '' as $$
declare
    h   public.handoffs;
    rot boolean;
begin
    select * into h from public.handoffs where id = p_id for update;
    if not found then return null; end if;
    if h.state = 'open' and now() > h.at + interval '300 seconds' then
        update public.handoffs set state = 'dead', why = 'expired', ct = null, done_at = now() where id = p_id returning * into h;
    elsif h.state = 'claimed' then
        rot := h.sid is not null and exists (select 1 from auth.refresh_tokens t where t.session_id = h.sid and t.created_at > h.at);
        if rot then
            update public.handoffs set state = 'moved', why = coalesce(why, 'rotated'), ct = null, done_at = now() where id = p_id returning * into h;
            insert into public.audit_log (actor, action, target, detail) values (h.user_id, 'handoff_moved', h.user_id, jsonb_build_object('id', left(h.id, 12), 'by', 'rotated'));
        elsif now() > h.claimed_at + interval '180 seconds' then
            update public.handoffs set state = 'dead', why = 'unused', ct = null, done_at = now() where id = p_id returning * into h;
        end if;
    end if;
    return h;
end $$;
revoke all on function public._handoff_roll(text) from public, anon, authenticated;

-- 訪客產生接續單。一次只有一張有效；一小時最多 8 張。
create or replace function public.handoff_new(p_id text, p_pin text, p_ct text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    sid uuid;
    x   record;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public._is_guest(uid) then return jsonb_build_object('ok', false, 'reason', 'linked'); end if; -- 已經綁定 Google 的帳號不需要（直接用 Google 登入）
    if p_id is null or p_id !~ '^[0-9a-f]{64}$' or p_pin is null or p_pin !~ '^[0-9a-f]{64}$' or p_ct is null or length(p_ct) < 40 or length(p_ct) > 2000 then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    begin sid := (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id')::uuid; exception when others then sid := null; end;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    for x in select id from public.handoffs where user_id = uid and state in ('open', 'claimed') loop perform public._handoff_roll(x.id); end loop;
    if exists (select 1 from public.handoffs where user_id = uid and state = 'claimed') then return jsonb_build_object('ok', false, 'reason', 'wait'); end if; -- 有一張正在被接續：等它結束
    if (select count(*) from public.handoffs where user_id = uid and at > now() - interval '1 hour') >= 8 then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    update public.handoffs set state = 'dead', why = 'replaced', ct = null, done_at = now() where user_id = uid and state = 'open';
    delete from public.handoffs where at < now() - interval '30 days';
    insert into public.handoffs (id, user_id, sid, pin, ct) values (p_id, uid, sid, p_pin, p_ct);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'handoff_new', uid, jsonb_build_object('id', left(p_id, 12)));
    return jsonb_build_object('ok', true, 'ttl', 300);
end $$;

-- 訪客取消還沒被接走的接續單（關掉視窗時）。已經被接走的不能取消，回傳目前狀態。
create or replace function public.handoff_cancel(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    h   public.handoffs;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    h := public._handoff_roll(p_id);
    if h.id is null or h.user_id <> uid then return jsonb_build_object('ok', false, 's', 'dead'); end if;
    if h.state = 'open' then
        update public.handoffs set state = 'dead', why = 'cancel', ct = null, done_at = now() where id = p_id returning * into h;
    end if;
    return jsonb_build_object('ok', h.state = 'dead', 's', case h.state when 'claimed' then 'wait' else h.state end);
end $$;

-- 接續單現在的狀態（原本的瀏覽器用來判斷還能不能繼續使用自己的登入）：open｜wait（已被接走，等新瀏覽器完成）｜moved（已移到新瀏覽器）｜dead
-- 要知道 id（接續碼的雜湊）才查得到，所以不需要登入；回傳的內容不含任何憑證。
create or replace function public.handoff_state(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h public.handoffs;
begin
    if p_id is null or p_id !~ '^[0-9a-f]{64}$' then return jsonb_build_object('s', 'dead'); end if;
    h := public._handoff_roll(p_id);
    if h.id is null then return jsonb_build_object('s', 'dead'); end if;
    return jsonb_build_object('s', case h.state when 'claimed' then 'wait' else h.state end, 'why', h.why,
        'left', case when h.state = 'open' then greatest(0, ceil(300 - extract(epoch from now() - h.at)))::integer end,
        'linked', not public._is_guest(h.user_id));
end $$;

-- 新瀏覽器領取接續單：要有接續碼（id）＋驗證碼（p_pin 是兩者的雜湊）。成功時回傳加密的憑證與「幾秒內要用掉」。
-- 只有第一個通過驗證的瀏覽器（p_who）拿得到；同一個瀏覽器重試會再拿到同一份。驗證碼錯 5 次整張作廢。
create or replace function public.handoff_claim(p_id text, p_pin text, p_who text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h public.handoffs;
begin
    if p_id is null or p_id !~ '^[0-9a-f]{64}$' or p_who is null or p_who !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    h := public._handoff_roll(p_id);
    if h.id is null or h.state in ('dead', 'moved') or h.ct is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if h.state = 'claimed' and h.who is distinct from p_who then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if p_pin is null or h.pin <> p_pin then
        if h.state = 'claimed' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
        update public.handoffs set tries = tries + 1 where id = p_id returning * into h;
        if h.tries >= 5 then
            update public.handoffs set state = 'dead', why = 'pin', ct = null, done_at = now() where id = p_id;
            insert into public.audit_log (actor, action, target, detail) values (null, 'handoff_lock', h.user_id, jsonb_build_object('id', left(h.id, 12)));
            return jsonb_build_object('ok', false, 'reason', 'gone');
        end if;
        return jsonb_build_object('ok', false, 'reason', 'pin', 'left', 5 - h.tries);
    end if;
    if h.state = 'open' then
        update public.handoffs set state = 'claimed', who = p_who, claimed_at = now() where id = p_id returning * into h;
        insert into public.audit_log (actor, action, target, detail) values (null, 'handoff_claim', h.user_id, jsonb_build_object('id', left(h.id, 12)));
    end if;
    return jsonb_build_object('ok', true, 'ct', h.ct, 'use', greatest(0, floor(120 - extract(epoch from now() - h.claimed_at)))::integer);
end $$;

-- 新瀏覽器已經用接續來的憑證登入成功（以那個訪客的身分呼叫）：接續完成，原本的瀏覽器放掉登入
create or replace function public.handoff_ack(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    h   public.handoffs;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    h := public._handoff_roll(p_id);
    if h.id is null or h.user_id <> uid then return jsonb_build_object('ok', false); end if;
    if h.state = 'claimed' then
        update public.handoffs set state = 'moved', why = 'ack', ct = null, done_at = now() where id = p_id returning * into h;
        insert into public.audit_log (actor, action, target, detail) values (uid, 'handoff_moved', uid, jsonb_build_object('id', left(h.id, 12), 'by', 'ack'));
    end if;
    return jsonb_build_object('ok', h.state = 'moved');
end $$;

revoke execute on function public.handoff_new(text, text, text), public.handoff_cancel(text), public.handoff_ack(text), public.handoff_state(text), public.handoff_claim(text, text, text) from public, anon;
grant execute on function public.handoff_new(text, text, text), public.handoff_cancel(text), public.handoff_ack(text) to authenticated;
grant execute on function public.handoff_state(text), public.handoff_claim(text, text, text) to anon, authenticated;
-- @handoff-end

-- ───────────────────────── 資產守恆：有識別碼的裝備不會因為用戶端的存檔而消失（patch-keep，2026-12-12） ─────────────────────────
-- @keep-begin
-- 起因：2026-12-11 有玩家的 3 件裝備被一次用戶端存檔帶走（asset_log gone），伺服器沒有任何賣出、強化、擺攤或回收紀錄。
-- 原則：有自己識別碼（u）的裝備，產生、消失、轉移、屬性變更都只能由伺服器函式做（掉落、結算、郵件、商店、強化、擺攤、倉庫、回收）。
--   save_put（嚴格模式）收到的存檔，裝備一律和雲端逐件（u＋k）比對：
--     少了 → 放回（原本的背包格空著就放原格，否則第一個空格，再不行放暫存箱）；
--     重複的 u、雲端沒有的 u（已賣出／已轉移／捏造） → 拿掉；同一件的屬性（強化等級等）和雲端不同 → 以雲端為準；
--     放不回去（背包、暫存箱都滿） → 整份存檔不收，回傳雲端的進度（用戶端照「其他裝置有較新的進度」同步）。
--   不把新舊背包合併：比對的基準是鎖住的雲端存檔（伺服器已經做完的賣出、強化失敗、擺攤都已經反映在裡面），所以不會把賣掉的裝備加回來。
--   可堆疊的道具（強化石、藥水、卷軸…）照舊由 _save_guard 管數量上限（藥水在戰鬥中消耗、屬於用戶端可以減少的東西）。
-- 每次修正記一筆 save_anoms（前後的裝備清單、版本、用戶端資訊）、資產履歷（keep／fake／dupfix／attrfix）與異常（gear_keep）；正常存檔不多寫任何東西。
-- 這一段（@keep-begin～@keep-end）加上修改過的 save_put、_save_track 就是 supabase/patch-keep.sql；還原用 supabase/patch-keep-rollback.sql。

-- 裝備守恆的修正紀錄（只在發生時寫，正常存檔不寫；量很小，先全部保留，需要時再清理）。
--   rev：雲端版本；crev：用戶端送來的版本；ctx：{ ch, v, gen, dev, tab, sid, src, seq }；res：fixed 修正後收下／reject 整份拒收
--   miss／dup／fake／attr：[{ x: 道具, at: 位置 }]；sent：用戶端送來的裝備清單（[u, k, e, 位置]），before：雲端的裝備清單（同格式）
create table if not exists public.save_anoms (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    rev     integer,
    crev    integer,
    ctx     jsonb,
    res     text not null,
    miss    jsonb not null default '[]'::jsonb,
    dup     jsonb not null default '[]'::jsonb,
    fake    jsonb not null default '[]'::jsonb,
    attr    jsonb not null default '[]'::jsonb,
    sent    jsonb,
    before  jsonb
);
create index if not exists save_anoms_user on public.save_anoms (user_id, at desc);
create index if not exists save_anoms_at on public.save_anoms (at);
alter table public.save_anoms enable row level security;
revoke all on public.save_anoms from anon, authenticated;

-- 開關：game_config keep = "all"（所有玩家）／"tester"（只有測試玩家與 GM，Beta 驗證用）／其他 = 關閉。全新安裝預設 all；
-- 正式服的更新檔先寫入 "tester"（tools/gen-patch-keep.mjs），使用者確認後才改成 "all"。
insert into public.game_config (k, v) values ('keep', '"all"'::jsonb) on conflict (k) do nothing;
create or replace function public._keep_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select case g.v #>> '{}' when 'all' then true when 'tester' then coalesce(p_role, '') in ('tester', 'gm') else false end from public.game_config g where g.k = 'keep'), false)
$$;

-- 這個請求的用戶端工作階段：{ dev, tab, sid, src, seq }（請求標頭 x-ol-ctx = '<裝置>.<分頁>.<這次載入>[.<時機>[.<序號>]]'；沒有或格式不對 = {}）
--   dev：這個瀏覽器（localStorage）；tab：這個分頁（sessionStorage，重新整理不變）；sid：這次載入；src：auto 自動存檔／unload 關頁／sync 同步後補送…
create or replace function public._cctx() returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    h text;
    m text[];
begin
    begin
        h := (nullif(current_setting('request.headers', true), '')::jsonb) ->> 'x-ol-ctx';
    exception when others then h := null;
    end;
    m := regexp_match(coalesce(h, ''), '^([0-9a-z]{1,16})\.([0-9a-z]{1,16})\.([0-9a-z]{1,16})(?:\.([a-z]{1,12}))?(?:\.([0-9]{1,9}))?$');
    if m is null then return '{}'::jsonb; end if;
    return jsonb_strip_nulls(jsonb_build_object('dev', m[1], 'tab', m[2], 'sid', m[3], 'src', m[4], 'seq', m[5]::integer));
end $$;

-- 道具的強化等級（沒有寫 = 0）
create or replace function public._ge(p_x jsonb) returns integer
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p_x -> 'e') = 'number' then floor((p_x ->> 'e')::numeric)::integer else 0 end
$$;

-- 有自己識別碼的裝備有哪些種類：{ 種類: true }（有商人收購價 sell、不能堆疊）。每次存檔算一次，逐件比對時只查這個小表（不要每件都去翻整份掉寶設定）
create or replace function public._gear_keys(p_cfg jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce(jsonb_object_agg(t.k, true), '{}'::jsonb) from jsonb_each(case when jsonb_typeof(p_cfg -> 'items') = 'object' then p_cfg -> 'items' else '{}'::jsonb end) t(k, v)
    where jsonb_typeof(t.v) = 'object' and t.v ? 'sell' and not coalesce((p_cfg -> 'stack') ? t.k, false)
$$;

-- 一份存檔（背包、身上、暫存箱）的裝備簽章：識別碼、種類、強化等級排序後串起來（快速比對用）
create or replace function public._gear_sig(p_d jsonb, p_gk jsonb) returns text
language sql immutable set search_path = '' as $$
    select coalesce(string_agg(z.s, ',' order by z.s), '') from (
        select coalesce(t.x ->> 'u', '?') || ':' || (t.x ->> 'k') || ':' || case when jsonb_typeof(t.x -> 'e') = 'number' then floor((t.x ->> 'e')::numeric)::text else '0' end
            || case when t.x ? 'nb' then ':b' else '' end as s -- T-I09：新手綁定也算（存檔拿掉 nb 會走逐件比對，以雲端為準補回）
        from (select x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) x
              union all select x from jsonb_each(case when jsonb_typeof(p_d -> 'eq') = 'object' then p_d -> 'eq' else '{}'::jsonb end) e(k, x)
              union all select x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'box') = 'array' then p_d -> 'box' else '[]'::jsonb end) x) t
        where jsonb_typeof(t.x) = 'object' and p_gk ? (t.x ->> 'k')) z
$$;

-- 裝備守恆（save_put 用）。p_new：用戶端送來的存檔（已經過 _enh_clamp 等整理），p_old：鎖住的雲端存檔。倉庫一律以雲端為準，不在這裡比對。
-- 回傳 { d, miss, dup, fake, attr, full }
create or replace function public._gear_keep(p_new jsonb, p_old jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    d     jsonb := p_new;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    box_n integer := coalesce((p_cfg ->> 'box')::integer, 60);
    gk    jsonb := public._gear_keys(p_cfg);
    old   jsonb := '{}'::jsonb;  -- u → { x: 雲端的道具, at: 雲端的位置 }
    seen  jsonb := '{}'::jsonb;
    bag   jsonb;
    eq    jsonb;
    box   jsonb := '[]'::jsonb;
    v     jsonb;
    o     jsonb;
    key   text;
    u     text;
    i     integer;
    j     integer;
    miss  jsonb := '[]'::jsonb;
    dup   jsonb := '[]'::jsonb;
    fake  jsonb := '[]'::jsonb;
    attr  jsonb := '[]'::jsonb;
    nofit boolean := false;
begin
    if p_cfg is null or jsonb_typeof(d) <> 'object' or jsonb_typeof(p_old) <> 'object' then
        return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', false);
    end if;
    -- 快速路徑：兩邊的裝備（識別碼、種類、強化等級）完全一樣（絕大多數的存檔）= 只是搬動位置，不用逐件比對
    if public._gear_sig(d, gk) = public._gear_sig(p_old, gk) then
        return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', false);
    end if;
    select coalesce(jsonb_object_agg(z.u, z.o), '{}'::jsonb) into old from (
        select distinct on (l.x ->> 'u') l.x ->> 'u' as u, jsonb_build_object('x', l.x, 'at', l.loc || ':' || l.pos, 'n', count(*) over (partition by l.x ->> 'u')) as o
        from public._inv_loc(p_old) l
        where l.loc <> 'wh' and public._ju(l.x) is not null and gk ? (l.x ->> 'k')
        order by l.x ->> 'u', l.loc, l.pos) z;
    -- 用戶端送來的：背包、身上、暫存箱，逐件看。同一個識別碼最多留到雲端的件數（雲端本來就重複的舊資料不由這裡刪除）
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    for i in 0 .. jsonb_array_length(bag) - 1 loop
        v := bag -> i;
        continue when jsonb_typeof(v) <> 'object' or not gk ? (v ->> 'k');
        u := case when public._ju(v) is null then null else v ->> 'u' end;
        o := case when u is null then null else old -> u end;
        if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'bag:' || i)); bag := jsonb_set(bag, array[i::text], 'null'::jsonb);
        elsif coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'bag:' || i)); bag := jsonb_set(bag, array[i::text], 'null'::jsonb);
        else
            seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
            if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'bag:' || i)); end if;
                bag := jsonb_set(bag, array[i::text], o -> 'x');
            end if;
        end if;
    end loop;
    eq := case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else null end;
    if eq is not null then
        for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) order by t.kk loop
            continue when jsonb_typeof(v) <> 'object' or not gk ? (v ->> 'k');
            u := case when public._ju(v) is null then null else v ->> 'u' end;
            o := case when u is null then null else old -> u end;
            if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'eq:' || key)); eq := jsonb_set(eq, array[key], 'null'::jsonb);
            elsif coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'eq:' || key)); eq := jsonb_set(eq, array[key], 'null'::jsonb);
            else
                seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
                if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'eq:' || key)); end if;
                eq := jsonb_set(eq, array[key], o -> 'x');
            end if;
            end if;
        end loop;
    end if;
    i := 0;
    for v in select t.x from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end) with ordinality t(x, n) order by t.n loop
        if jsonb_typeof(v) = 'object' and gk ? (v ->> 'k') then
            u := case when public._ju(v) is null then null else v ->> 'u' end;
            o := case when u is null then null else old -> u end;
            if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'box:' || i)); i := i + 1; continue; end if;
            if coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'box:' || i)); i := i + 1; continue; end if;
            seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
            if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'box:' || i)); end if;
                v := o -> 'x';
            end if;
        end if;
        box := box || jsonb_build_array(v); i := i + 1;
    end loop;
    -- 雲端有、送來的存檔沒有的：放回去（依雲端的位置排序，結果固定）
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    for u, o in select t.k, t.v from jsonb_each(old) t(k, v) where not seen ? t.k order by t.v ->> 'at', t.k loop
        j := null;
        if o ->> 'at' like 'bag:%' then
            i := substr(o ->> 'at', 5)::integer;
            if i < jsonb_array_length(bag) and jsonb_typeof(bag -> i) = 'null' then j := i; end if;
        end if;
        if j is null then select min(t.n - 1)::integer into j from jsonb_array_elements(bag) with ordinality t(x, n) where jsonb_typeof(t.x) = 'null'; end if;
        if j is not null then
            bag := jsonb_set(bag, array[j::text], o -> 'x');
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', 'bag:' || j));
        elsif jsonb_array_length(box) < box_n then
            box := box || jsonb_build_array(o -> 'x');
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', 'box:' || (jsonb_array_length(box) - 1)));
        else
            nofit := true;
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', null));
        end if;
    end loop;
    if jsonb_array_length(miss) + jsonb_array_length(dup) + jsonb_array_length(fake) + jsonb_array_length(attr) > 0 then
        d := d || jsonb_build_object('bag', bag, 'box', box) || case when eq is not null then jsonb_build_object('eq', eq) else '{}'::jsonb end;
    end if;
    return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', nofit);
end $$;

-- 一份存檔的裝備清單（save_anoms 用，精簡）：[[u, k, e, 位置], …]
create or replace function public._gear_list(p_d jsonb, p_cfg jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_array(l.x -> 'u', l.x ->> 'k', coalesce(l.x -> 'e', '0'::jsonb), l.loc || ':' || l.pos) order by l.loc, l.pos), '[]'::jsonb)
    from public._inv_loc(p_d) l where l.loc <> 'wh' and public._gear_keys(p_cfg) ? (l.x ->> 'k')
$$;

-- 記下一次裝備守恆的修正：save_anoms 一筆、資產履歷（keep 放回／fake 拿掉伺服器沒有的／dupfix 拿掉重複的／attrfix 屬性改回雲端）、異常 gear_keep。
create or replace function public._gear_anom(p_uid uuid, p_rev integer, p_crev integer, p_kg jsonb, p_sent jsonb, p_res text) returns void
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := public._cfg();
    ctx jsonb := public._client() || public._cctx();
    aid bigint;
    hi  integer;
begin
    insert into public.save_anoms (user_id, rev, crev, ctx, res, miss, dup, fake, attr, sent, before)
        values (p_uid, p_rev, p_crev, ctx, p_res, p_kg -> 'miss', p_kg -> 'dup', p_kg -> 'fake', p_kg -> 'attr',
                public._gear_list(p_sent, c), (select public._gear_list(s.data, c) from public.saves s where s.user_id = p_uid))
        returning id into aid;
    perform public._alog(p_uid, coalesce((select jsonb_agg(z.r order by z.o) from (
            select 1 as o, jsonb_build_object('ev', 'keep', 'k', t.x -> 'x' ->> 'k', 'u', t.x -> 'x' -> 'u', 'e', coalesce(t.x -> 'x' -> 'e', '0'::jsonb), 'ref', jsonb_build_object('anom', aid, 'rev', p_rev, 'crev', p_crev, 'at', t.x -> 'at', 'to', t.x -> 'to', 'res', p_res)) as r from jsonb_array_elements(p_kg -> 'miss') t(x)
            union all select 2, jsonb_build_object('ev', 'fake', 'k', t.x -> 'x' ->> 'k', 'u', t.x -> 'x' -> 'u', 'e', coalesce(t.x -> 'x' -> 'e', '0'::jsonb), 'ref', jsonb_build_object('anom', aid, 'rev', p_rev, 'at', t.x -> 'at')) from jsonb_array_elements(p_kg -> 'fake') t(x)
            union all select 3, jsonb_build_object('ev', 'dupfix', 'k', t.x -> 'x' ->> 'k', 'u', t.x -> 'x' -> 'u', 'e', coalesce(t.x -> 'x' -> 'e', '0'::jsonb), 'ref', jsonb_build_object('anom', aid, 'rev', p_rev, 'at', t.x -> 'at')) from jsonb_array_elements(p_kg -> 'dup') t(x)
            union all select 4, jsonb_build_object('ev', 'attrfix', 'k', t.x -> 'to' ->> 'k', 'u', t.x -> 'to' -> 'u', 'e', coalesce(t.x -> 'to' -> 'e', '0'::jsonb), 'ref', jsonb_build_object('anom', aid, 'rev', p_rev, 'sent', t.x -> 'x', 'at', t.x -> 'at')) from jsonb_array_elements(p_kg -> 'attr') t(x)
        ) z), '[]'::jsonb));
    -- 風險：整份拒收，或放回／捏造／重複的有藍裝以上 = 中（2）；其他（白綠裝、只有強化等級不同）= 低（1）。不自動處置，只給 GM 判讀
    select coalesce(max(coalesce((c -> 'items' -> (t.x -> 'x' ->> 'k') ->> 'q')::integer, 0)), -1) into hi
        from jsonb_array_elements((p_kg -> 'miss') || (p_kg -> 'fake') || (p_kg -> 'dup')) t(x);
    perform public._flag(p_uid, 'gear_keep', case when p_res = 'reject' or hi >= 2 then 2 else 1 end, public._today(),
        jsonb_build_object('anom', aid, 'rev', p_rev, 'crev', p_crev, 'res', p_res, 'miss', jsonb_array_length(p_kg -> 'miss'), 'dup', jsonb_array_length(p_kg -> 'dup'),
                           'fake', jsonb_array_length(p_kg -> 'fake'), 'attr', jsonb_array_length(p_kg -> 'attr'), 'ctx', ctx));
    perform public._econ(p_uid, jsonb_build_object('gear_keep|' || p_res, 1, 'gear_keep_items', jsonb_array_length(p_kg -> 'miss')));
exception when others then null; -- 紀錄失敗不能擋住存檔的修正本身
end $$;

revoke execute on function public._keep_on(text), public._cctx(), public._ge(jsonb), public._gear_sig(jsonb, jsonb), public._gear_keys(jsonb), public._gear_keep(jsonb, jsonb, jsonb), public._gear_list(jsonb, jsonb),
    public._gear_anom(uuid, integer, integer, jsonb, jsonb, text) from public, anon, authenticated;
-- @keep-end

-- @rank2 ───────────────────────── 勇者榜改版（五大榜・轉職階段・滿級時間；2026-12-13 Beta） ─────────────────────────
-- 取代舊的 job_rank（舊版用戶端仍在用 job_rank_get，正式公開、舊版用戶端退場後再移除）。
-- 規則（使用者定案 2026-12-13）：
--   * 五大榜：all（全職業）＋每個職業系（最初的一轉職業：knight／mage／archer／swordsman；之後新增的系自動出現）。
--     每位玩家在一個榜只出現一次＝取他在這個範圍內「養成進度最高」的一筆職業紀錄；不同職業的經驗不加總。
--   * 養成進度＝轉職階段（一轉 1、二轉 2…，沿著 job.adv[職業].base 往回數；三轉、四轉加進 job.adv 就自動是 3、4）
--     → JOB 等級 → 這一級的經驗 → 達到這個進度的時間（早的在前）。
--   * 滿級（等級 = 這個職業的上限）：只比「第一次滿級的時間」（job_reach，伺服器記錄），不看經驗——
--     最後一場的溢出經驗本來就不會留在存檔（_job_add 滿級時 xp 歸 0），滿級後繼續出征也不會改變任何排序欄位。
--   * 二轉以上的紀錄要真的有資格（_job_can：前一階段已滿級）而且已經轉職過（有 ua 解鎖時間、等級 > 1、有經驗或目前就是這個職業）；
--     只是打開過技能樹而建立的空紀錄不算。一轉紀錄沒有任何經驗時不上榜。
--   * 只有一般玩家（role = 'player'、沒有停權）；訪客與 Google 相同；GM／測試帳號不列入。
--   * 篩選：rank_get(榜, 篩選) 的篩選是 's<階段>'（例 s2＝只看二轉）或職業代碼（例 paladin），從 rank_rec 即時排名。
--   * 每小時一份快照：不再依賴有人打開勇者榜——任何存檔寫入（結算、手記、進城存檔…）都會順便檢查「這個整點算過了沒」，
--     沒算過就重算（排名只會因為存檔改變而改變，所以沒人遊玩的時段不必重算）。打開勇者榜也會檢查一次。重算失敗保留上一份。
--   * 排名歷史（rank_hist）：五大榜前 100 名的名次每次變動記一筆（含掉出 100 名）；rank_board 記下這次與上次的名次、從何時起維持目前的名次。
--     未來的排名稱號用 _rank_standing(帳號) 在伺服器判定資格（本次不發放任何東西）。
create table if not exists public.job_reach (
    user_id uuid not null references auth.users (id) on delete cascade,
    cls     text not null,
    at      timestamptz,   -- 第一次滿級的時間（src = bound 時是「已確認的最晚時間」；unknown 時是空的）
    lo      timestamptz,   -- src = bound 時：已確認的最早可能時間（參考用，不參與排序）
    src     text not null, -- live 伺服器即時記錄／save 存檔的達成時間 at／obs 達成滿級的那一場結算／bound 從歷史資料推得的上限／unknown
    primary key (user_id, cls)
);
alter table public.job_reach enable row level security;
revoke all on public.job_reach from anon, authenticated;

create table if not exists public.rank_rec (        -- 快照：每位一般玩家每一筆可上榜的職業紀錄（篩選用）
    user_id uuid not null,
    cls     text not null,
    sys     text not null,     -- 職業系（最初的一轉職業）
    st      smallint not null, -- 轉職階段
    lv      integer not null,
    xp      bigint not null,   -- 這一級的經驗（滿級為 0）
    mx      boolean not null,  -- 已滿級
    t       timestamptz,       -- 達到這個進度的時間（滿級：第一次滿級的時間）
    name    text,
    primary key (user_id, cls)
);
alter table public.rank_rec enable row level security;
revoke all on public.rank_rec from anon, authenticated;
create table if not exists public.rank_board (      -- 快照：五大榜（每榜每人一列）
    b       text not null,
    user_id uuid not null,
    gen     integer not null,
    rk      integer not null,
    ord     integer not null,
    cls     text,
    st      smallint,
    lv      integer,
    mx      boolean,
    name    text,
    pk      integer,           -- 上一份快照的名次（新上榜 = 空）
    since   timestamptz not null default now(), -- 從這個時間起維持目前的名次
    primary key (b, gen, user_id)
);
create index if not exists rank_board_ord on public.rank_board (b, gen, ord);
alter table public.rank_board enable row level security;
revoke all on public.rank_board from anon, authenticated;
create table if not exists public.rank_hist (       -- 五大榜前 100 名的名次變動
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    b       text not null,
    user_id uuid not null,
    rk      integer,           -- 新名次（空 = 掉出前 100 名）
    pk      integer,           -- 原名次（空 = 新進前 100 名）
    cls     text,
    st      smallint,
    lv      integer
);
create index if not exists rank_hist_b on public.rank_hist (b, at);
create index if not exists rank_hist_u on public.rank_hist (user_id, at);
alter table public.rank_hist enable row level security;
revoke all on public.rank_hist from anon, authenticated;
create table if not exists public.rank_meta (
    id    smallint primary key default 1 check (id = 1),
    at    timestamptz, tried timestamptz, gen integer not null default 0, n integer, err text
);
alter table public.rank_meta enable row level security;
revoke all on public.rank_meta from anon, authenticated;

-- 職業的轉職階段與職業系：{ s 階段, sys 職業系 }（沿著 job.adv[職業].base 往回找，最多 9 階）
create or replace function public._job_stage(p_j jsonb, p_cls text) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    c text := p_cls;
    s integer := 1;
begin
    while p_j -> 'adv' -> c ->> 'base' is not null and s < 9 loop c := p_j -> 'adv' -> c ->> 'base'; s := s + 1; end loop;
    return jsonb_build_object('s', s, 'sys', c);
end $$;

-- 存檔寫入時：記下「第一次滿級」的時間（上一版存檔未滿級、這一版滿級），並順便做每小時的勇者榜重算。
--   等級只會由伺服器函式提高（_job_guard 擋下用戶端），所以這裡看到的跨過滿級一定是結算、手記或 GM 操作。
--   回溯沙漏重置後再次滿級會換成新的時間（重置後以重置後的資料為準）。任何錯誤都不影響存檔本身。
create or replace function public._job_reach_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    j   jsonb;
    v_cls text;
    r   jsonb;
    o   jsonb;
    mx  integer;
begin
    if new.data -> 'job' is distinct from old.data -> 'job' and jsonb_typeof(new.data -> 'job') = 'object' then
        begin
            j := (select g.v -> 'job' from public.game_config g where g.k = 'loot');
            if j is not null then
                for v_cls, r in select t.k, t.x from jsonb_each(new.data -> 'job') t(k, x) loop
                    continue when not coalesce(j -> 'nodes' ? v_cls, false) or jsonb_typeof(r) <> 'object' or jsonb_typeof(r -> 'lv') <> 'number';
                    mx := coalesce((public._job_j(j, v_cls) ->> 'max')::integer, 50);
                    continue when (r ->> 'lv')::numeric < mx;
                    o := case when jsonb_typeof(old.data -> 'job') = 'object' then old.data -> 'job' -> v_cls end;
                    continue when jsonb_typeof(o -> 'lv') = 'number' and (o ->> 'lv')::numeric >= mx;
                    insert into public.job_reach (user_id, cls, at, lo, src) values (new.user_id, v_cls, now(), null, 'live')
                        on conflict (user_id, cls) do update set at = excluded.at, lo = null, src = 'live';
                end loop;
            end if;
        exception when others then null;
        end;
    end if;
    begin perform public._rank_tick(); exception when others then null; end;
    return new;
end $$;
drop trigger if exists saves_job_reach on public.saves;
create trigger saves_job_reach after update on public.saves for each row execute function public._job_reach_trg();

-- 一次性（可重複執行，只補還沒有紀錄的）：替「已經滿級、還沒有滿級時間」的紀錄從可靠的歷史資料還原時間。不改任何存檔。
--   1. 存檔裡伺服器寫的達成時間 job.<職業>.at（v1.13.1 起；滿級後不再變）→ src save
--   2. run_obs 裡「拿到經驗後等級變成滿級」的那一場的結算時間（v1.11.0 起）→ src obs
--   3. 都沒有（在記錄開始前就滿級、或用勇者手記升上去）：用「已經是滿級的第一場出征的開始時間」當上限（手記只能在城鎮使用），
--      再不行用每日存檔備份第一次出現滿級的時間；lo 記下最後一次看到未滿級的備份時間 → src bound
--   4. 完全查不到 → src unknown、時間空著（排在同階段滿級玩家的最後；不捏造時間）
create or replace function public._job_reach_restore() returns integer
language plpgsql security definer set search_path = '' as $$
declare
    j  jsonb := (select g.v -> 'job' from public.game_config g where g.k = 'loot');
    x  record;
    mx integer;
    t  timestamptz;
    v_lo timestamptz;
    v_src text;
    n  integer := 0;
begin
    if j is null then return 0; end if;
    for x in select s.user_id, e.key as cls, e.value as r from public.saves s, jsonb_each(case when jsonb_typeof(s.data -> 'job') = 'object' then s.data -> 'job' else '{}'::jsonb end) e
             where coalesce(j -> 'nodes' ? e.key, false) and jsonb_typeof(e.value -> 'lv') = 'number'
               and not exists (select 1 from public.job_reach jr where jr.user_id = s.user_id and jr.cls = e.key) loop
        mx := coalesce((public._job_j(j, x.cls) ->> 'max')::integer, 50);
        continue when (x.r ->> 'lv')::numeric < mx;
        t := null; v_lo := null; v_src := 'unknown';
        if jsonb_typeof(x.r -> 'at') = 'number' then t := to_timestamp((x.r ->> 'at')::numeric / 1000); v_src := 'save'; end if;
        if t is null then
            select min(o.at) into t from public.run_obs o where o.user_id = x.user_id and o.cls = x.cls and o.jobxp > 0 and o.job_lv >= mx;
            if t is not null then v_src := 'obs'; end if;
        end if;
        if t is null then
            select min(o.started_at) into t from public.run_obs o where o.user_id = x.user_id and o.cls = x.cls and o.job_lv >= mx;
            if t is null then
                select min(b.created_at) into t from public.save_backups b where b.user_id = x.user_id and jsonb_typeof(b.data -> 'job' -> x.cls -> 'lv') = 'number' and (b.data -> 'job' -> x.cls ->> 'lv')::numeric >= mx;
            end if;
            if t is not null then
                v_src := 'bound';
                select max(b.created_at) into v_lo from public.save_backups b where b.user_id = x.user_id and b.created_at < t
                    and coalesce(case when jsonb_typeof(b.data -> 'job' -> x.cls -> 'lv') = 'number' then (b.data -> 'job' -> x.cls ->> 'lv')::numeric end, 1) < mx;
            end if;
        end if;
        insert into public.job_reach (user_id, cls, at, lo, src) values (x.user_id, x.cls, t, v_lo, v_src) on conflict (user_id, cls) do nothing;
        n := n + 1;
    end loop;
    return n;
end $$;

-- 重算一份快照（rank_rec → rank_board 新的一代 → rank_hist 名次變動 → 刪掉舊的一代）。回傳 rank_rec 筆數
create or replace function public._rank_build() returns integer
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := (select g.v from public.game_config g where g.k = 'loot');
    j   jsonb := c -> 'job';
    g0  integer := coalesce((select m.gen from public.rank_meta m where m.id = 1), 0);
    g1  integer := g0 + 1;
    n   integer;
begin
    if j is null then return 0; end if;
    delete from public.rank_rec where true; -- pg_safeupdate
    insert into public.rank_rec (user_id, cls, sys, st, lv, xp, mx, t, name)
        select z.user_id, z.cls, z.sys, z.st, z.lv, case when z.mx then 0 else z.xp end, z.mx,
               case when z.mx then (select jr.at from public.job_reach jr where jr.user_id = z.user_id and jr.cls = z.cls)
                    else coalesce(z.at, (select max(o.at) from public.run_obs o where o.user_id = z.user_id and o.cls = z.cls and o.jobxp > 0)) end,
               z.name
        from (
            select y.*, y.lv >= y.lvmax as mx from (
                select sv.user_id, e.key as cls, left(coalesce(p.name, sv.data ->> 'name', '勇者'), 20) as name,
                       (public._job_stage(j, e.key) ->> 'sys') as sys, (public._job_stage(j, e.key) ->> 's')::smallint as st,
                       (public._job_lvxp(e.value, public._job_j(j, e.key)) ->> 'lv')::integer as lv,
                       (public._job_lvxp(e.value, public._job_j(j, e.key)) ->> 'xp')::bigint as xp,
                       coalesce((public._job_j(j, e.key) ->> 'max')::integer, 50) as lvmax,
                       case when jsonb_typeof(e.value -> 'at') = 'number' then to_timestamp((e.value ->> 'at')::numeric / 1000) end as at,
                       e.value as r, sv.data as d
                from public.saves sv join public.profiles p on p.id = sv.user_id,
                     jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) e
                where p.role = 'player' and not p.banned and coalesce(j -> 'nodes' ? e.key, false) and jsonb_typeof(e.value) = 'object'
            ) y
            where case when y.st = 1 then y.lv > 1 or y.xp > 0
                       else public._job_can(y.d, y.cls, c) and (y.r ? 'ua' or y.lv > 1 or y.xp > 0 or y.d ->> 'cls' = y.cls) end
        ) z;
    get diagnostics n = row_count;
    -- 五大榜：每人在每個榜取最高進度的一筆
    insert into public.rank_board (b, user_id, gen, rk, ord, cls, st, lv, mx, name, pk, since)
        select q.b, q.user_id, g1, q.rk, q.ord, q.cls, q.st, q.lv, q.mx, q.name, o.rk,
               case when o.rk is not null and o.rk = q.rk then o.since else now() end
        from (
            select w.*, rank() over (partition by w.b order by w.st desc, w.lv desc, w.xp desc, w.t asc nulls last) as rk,
                   row_number() over (partition by w.b order by w.st desc, w.lv desc, w.xp desc, w.t asc nulls last, w.user_id) as ord
            from (
                select distinct on (u.b, u.user_id) u.* from (
                    select 'all' as b, r.* from public.rank_rec r union all select r.sys as b, r.* from public.rank_rec r) u
                order by u.b, u.user_id, u.st desc, u.lv desc, u.xp desc, u.t asc nulls last, u.cls
            ) w
        ) q
        left join public.rank_board o on o.b = q.b and o.gen = g0 and o.user_id = q.user_id;
    -- 名次變動（前 100 名）：新進、名次改變、掉出
    insert into public.rank_hist (b, user_id, rk, pk, cls, st, lv)
        select coalesce(nw.b, od.b), coalesce(nw.user_id, od.user_id), nw.rk, od.rk, coalesce(nw.cls, od.cls), coalesce(nw.st, od.st), coalesce(nw.lv, od.lv)
        from (select * from public.rank_board where gen = g1 and ord <= 100) nw
        full join (select * from public.rank_board where gen = g0 and ord <= 100) od on od.b = nw.b and od.user_id = nw.user_id
        where nw.rk is distinct from od.rk;
    delete from public.rank_board where gen <> g1;
    insert into public.rank_meta (id, gen) values (1, g1) on conflict (id) do update set gen = excluded.gen;
    return n;
end $$;

-- 每小時最多重算一次（這個整點算過就跳過；剛失敗 10 分鐘內不重試；別人正在算就用舊的）
create or replace function public._rank_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare
    m public.rank_meta;
    n integer;
begin
    select * into m from public.rank_meta where id = 1;
    if m.at is not null and m.at >= date_trunc('hour', now()) then return; end if;
    if m.tried is not null and m.tried > now() - interval '10 minutes' and (m.at is null or m.tried > m.at) then return; end if;
    if not pg_try_advisory_xact_lock(hashtext('oldland_rank2')) then return; end if;
    begin
        n := public._rank_build();
        insert into public.rank_meta (id, at, tried, n, err) values (1, now(), now(), n, null)
            on conflict (id) do update set at = excluded.at, tried = excluded.tried, n = excluded.n, err = null;
    exception when others then
        insert into public.rank_meta (id, tried, err) values (1, now(), left(sqlerrm, 200))
            on conflict (id) do update set tried = excluded.tried, err = excluded.err;
    end;
end $$;

-- 未來排名稱號的資格判定（伺服器端，本次不發放任何東西）：這個帳號目前在五大榜的名次與「從何時起維持這個名次」。
--   回傳 { 榜: { r 名次, since 毫秒, st 階段, c 職業 } }；不在榜上的榜不列。GM／測試帳號、停權帳號一律是 {}。
create or replace function public._rank_standing(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_object_agg(r.b, jsonb_build_object('r', r.rk, 'since', floor(extract(epoch from r.since) * 1000)::bigint, 'st', r.st, 'c', r.cls)), '{}'::jsonb)
    from public.rank_board r where r.user_id = p_uid and r.gen = (select m.gen from public.rank_meta m where m.id = 1)
$$;

-- 開勇者榜。p_f = ''：五大榜各前 20 名＋自己在五大榜的名次（切換主頁籤不必再連線）
--   回傳 { at, gen, top: { 榜: [{ r, n, c, s, lv, m }] }, me: { 榜: { r, c, s, lv, m } }, cnt: { 榜: 人數 }, ex }
-- p_f = 's<階段>' 或職業代碼：只回傳這個榜在這個篩選下的前 20 名與自己的名次 { at, b, f, list, me, cnt, ex }
create or replace function public.rank_get(p_b text default 'all', p_f text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    g    integer;
    v_at bigint;
    v_st integer;
    res  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    perform public._rank_tick();
    select m.gen, floor(extract(epoch from m.at) * 1000)::bigint into g, v_at from public.rank_meta m where m.id = 1;
    if coalesce(p_f, '') = '' then
        return jsonb_build_object('at', v_at, 'gen', g, 'ex', p.role <> 'player' or p.banned,
            'top', coalesce((select jsonb_object_agg(t.b, t.l) from (
                select r.b, jsonb_agg(jsonb_build_object('r', r.rk, 'n', r.name, 'c', r.cls, 's', r.st, 'lv', r.lv, 'm', r.mx) order by r.ord) as l
                from public.rank_board r where r.gen = g and r.ord <= 20 group by r.b) t), '{}'::jsonb),
            'cnt', coalesce((select jsonb_object_agg(t.b, t.n) from (select r.b, count(*) as n from public.rank_board r where r.gen = g group by r.b) t), '{}'::jsonb),
            'me', coalesce((select jsonb_object_agg(r.b, jsonb_build_object('r', r.rk, 'c', r.cls, 's', r.st, 'lv', r.lv, 'm', r.mx)) from public.rank_board r where r.gen = g and r.user_id = uid), '{}'::jsonb));
    end if;
    if coalesce(p_b, '') !~ '^[a-z0-9_]{1,24}$' or p_f !~ '^[a-z0-9_]{1,24}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    v_st := case when p_f ~ '^s[1-9]$' then substr(p_f, 2)::integer end;
    with f as (
        select r.* from public.rank_rec r
        where (p_b = 'all' or r.sys = p_b) and (case when v_st is not null then r.st = v_st else r.cls = p_f end)),
    w as (select distinct on (f.user_id) f.* from f order by f.user_id, f.st desc, f.lv desc, f.xp desc, f.t asc nulls last, f.cls),
    q as (select w.*, rank() over (order by w.st desc, w.lv desc, w.xp desc, w.t asc nulls last) as rk,
                 row_number() over (order by w.st desc, w.lv desc, w.xp desc, w.t asc nulls last, w.user_id) as ord from w)
    select jsonb_build_object('at', v_at, 'b', p_b, 'f', p_f, 'ex', p.role <> 'player' or p.banned, 'cnt', (select count(*) from q),
        'list', coalesce((select jsonb_agg(jsonb_build_object('r', q.rk, 'n', q.name, 'c', q.cls, 's', q.st, 'lv', q.lv, 'm', q.mx) order by q.ord) from q where q.ord <= 20), '[]'::jsonb),
        'me', (select jsonb_build_object('r', q.rk, 'c', q.cls, 's', q.st, 'lv', q.lv, 'm', q.mx) from q where q.user_id = uid))
    into res;
    return res;
end $$;

select public._job_reach_restore();

revoke execute on function public._job_stage(jsonb, text), public._job_reach_trg(), public._job_reach_restore(), public._rank_build(), public._rank_tick(), public._rank_standing(uuid) from public, anon, authenticated;
revoke execute on function public.rank_get(text, text) from public, anon;
grant execute on function public.rank_get(text, text) to authenticated;
-- 王者稱號的身分核對（v1.15.1）：城鎮的頭頂稱號不能只看名字（大廳的名字是各用戶端自己送的，可以假冒）。
--   持有者向伺服器取一個展示憑證（綁定 帳號＋這次連線的大廳代號＋10 分鐘時段，用伺服器金鑰簽），隨位置一起送出；
--   看到的人把「名字＋大廳代號＋憑證」批次交給 rank_title_ok 核對：名字必須是目前快照的第一名、憑證必須是這個帳號為這個大廳代號簽的（這個或上一個時段）。
--   假冒名字的人拿不到別人帳號的憑證；抄別人的憑證也要同時冒用對方的大廳代號，而且 20 分鐘內就失效。
create or replace function public._rank_ttok(p_uid uuid, p_nid text, p_b bigint) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or p_uid is null or coalesce(p_nid, '') = '' then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':rank:' || p_uid::text || '|' || p_nid || '|' || p_b, 'UTF8')), 'hex'), 16) end
$$;
-- 自己的展示憑證：{ ok, bs: [拿到第一名的榜], tok }（沒有第一名時沒有 tok）
create or replace function public.rank_title_tok(p_nid text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    bs  jsonb;
begin
    if uid is null or coalesce(p_nid, '') !~ '^[a-z0-9]{1,16}$' then return jsonb_build_object('ok', false); end if;
    select jsonb_agg(r.b order by r.b) into bs from public.rank_board r where r.gen = (select m.gen from public.rank_meta m where m.id = 1) and r.ord = 1 and r.user_id = uid;
    if bs is null then return jsonb_build_object('ok', true, 'bs', '[]'::jsonb); end if;
    return jsonb_build_object('ok', true, 'bs', bs, 'tok', public._rank_ttok(uid, p_nid, floor(extract(epoch from now()) / 600)::bigint));
end $$;
-- 核對別人：[[名字, 大廳代號, 憑證], …]（最多 20 筆）→ 每筆回傳他目前拿到第一名的榜（陣列），核對不過是 null
create or replace function public.rank_title_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 20 then '[]'::jsonb
        else coalesce((select jsonb_agg((
                select jsonb_agg(r.b order by r.b) from public.rank_board r
                where jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and length(x ->> 1) <= 16
                  and r.gen = (select m.gen from public.rank_meta m where m.id = 1) and r.ord = 1 and r.name = x ->> 0
                  and x ->> 2 in (public._rank_ttok(r.user_id, x ->> 1, floor(extract(epoch from now()) / 600)::bigint),
                                  public._rank_ttok(r.user_id, x ->> 1, floor(extract(epoch from now()) / 600)::bigint - 1))
            ) order by i) from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;
revoke execute on function public._rank_ttok(uuid, text, bigint) from public, anon, authenticated;
revoke execute on function public.rank_title_tok(text), public.rank_title_ok(jsonb) from public, anon;
grant execute on function public.rank_title_tok(text), public.rank_title_ok(jsonb) to authenticated;
-- @rank2-end

-- @voice-begin
-- ───────────────────────── 遊戲內語音「冒險者酒館」（LiveKit；2026-12-13 Beta） ─────────────────────────
-- 語音的傳輸交給自架的 LiveKit（wss://voice.oldland.tw）；資料庫只決定「誰、用什麼名字、可以進哪個房間、能做什麼」，以及營運管理。
--   * 進房憑證（LiveKit access token，HS256 JWT）由這裡用 LiveKit 的 API 金鑰簽發。金鑰放在 Supabase Vault（名稱 livekit_keys，
--     內容就是 livekit.yaml 裡 keys: 底下那一行「API 金鑰: 密鑰」），只有 security definer 函式讀得到，用戶端與 GM 介面都拿不到。
--   * 憑證的內容全部由伺服器決定：名字＝profiles.name、身分＝這個帳號的語音代號（voice_ids.vid，不公開帳號 id）、房間＝設定裡有的房間；
--     只能發布麥克風（不能開攝影機、分享螢幕、送資料訊息），不能改自己的名字與資料。同一個帳號再進房會把舊的連線擠掉。
--   * 拿不到憑證：沒登入、帳號停權（profiles.banned）、語音禁言（voice_bans）、這一站沒開放、沒有角色名稱、太頻繁（voice.rl）。
--   * 人數與成員：伺服器用管理憑證向 LiveKit 查詢（pg_net，非同步），結果快取在 voice_rooms；玩家查詢時順便更新（最多每 st 秒一次），
--     用戶端從頭到尾拿不到任何管理權限。更新時發現停權／禁言的人還在房間裡，就請 LiveKit 把他移出。
--   * 不錄音、不保存任何語音內容；只記錄簽發次數（限速）、檢舉與 GM 操作（audit_log）。
--   * 正式站與 Beta 的房間分開（LiveKit 房名 prod-tavern／beta-tavern）；開放對象依站別設定 voice.on = { prod, beta }（off／tester／all）。
--   * 之後的團本、隊伍、公會語音：在 voice.rooms 加房間，並在 _voice_can 加上資格檢查（例如團本成員），不需要改憑證的格式。
do $$ begin
    if exists (select 1 from pg_available_extensions where name = 'pg_net') then create extension if not exists pg_net; end if; -- 對外 HTTP（向 LiveKit 查人數、移出）；本機測試資料庫沒有就略過
end $$;
-- pg_net 的佇列（net.http_request_queue：送出前的請求，含 LiveKit 管理憑證）與回應（net._http_response：房內名單）：
-- Supabase 安裝 pg_net 時由平台的 supabase_admin 把 net 綱要授權給 anon／authenticated，專案的 postgres 收不回（不是授權者）。
-- 實際上用戶端碰不到：Data API 只開放 public、graphql_public（net／vault 回 PGRST106），沒有 pg_graphql，也不在 realtime 的 publication。
-- 另外三層保護：管理憑證只管單一房間（關房只有 roomCreate）、60 秒到期；佇列裡的請求送出就刪；回應讀完就刪（_voice_sync）。

insert into public.game_config (k, v) values ('voice', jsonb_build_object(
    'on', jsonb_build_object('prod', 'off', 'beta', 'tester'),
    'url', 'wss://voice.oldland.tw', 'api', 'https://voice.oldland.tw',
    'ttl', 180,            -- 憑證有效秒數（只用來進房；連線中的更新由 LiveKit 自己處理）。短一點：禁言前拿到的憑證能用的時間也短
    'st', 10,              -- 人數快取秒數（別人進出酒館的提示可以縮短到 2 秒）
    'rl', jsonb_build_array(3, 40), -- 限速：兩次簽發至少隔 3 秒、每小時最多 40 次
    'rooms', jsonb_build_object('tavern', jsonb_build_object('name', '冒險者酒館', 'max', 20))
)) on conflict (k) do nothing;
-- 2026-12-13：憑證效期 600 → 180 秒。只改還是舊預設值的設定，不覆蓋 GM 改過的值
do $$ begin
    if exists (select 1 from public.game_config where k = 'voice' and v ->> 'ttl' = '600') then
        perform set_config('ol.reason', '語音憑證效期 600 → 180 秒（縮短禁言前憑證可以重用的時間）', true);
        update public.game_config set v = jsonb_set(v, '{ttl}', '180'::jsonb) where k = 'voice' and v ->> 'ttl' = '600';
    end if;
end $$;

create table if not exists public.voice_ids (
    user_id    uuid primary key references auth.users (id) on delete cascade,
    vid        text not null unique,             -- 語音代號（v＋15 個十六進位字）：其他玩家看到的身分，不是帳號 id
    n_tok      integer not null default 0,       -- 累計簽發次數
    last_tok   timestamptz,                      -- 上次簽發
    hr_at      timestamptz,                      -- 限速：這一小時從什麼時候開始算
    hr_n       integer not null default 0,
    room       text,                             -- 上次簽發的 LiveKit 房名
    created_at timestamptz not null default now()
);
create table if not exists public.voice_bans (
    user_id uuid primary key references auth.users (id) on delete cascade,
    until   timestamptz,                         -- null = 永久
    reason  text,
    by_uid  uuid,
    at      timestamptz not null default now()
);
create table if not exists public.voice_reports (
    id       bigint generated always as identity primary key,
    env      text not null,
    room     text not null,
    reporter uuid not null references auth.users (id) on delete cascade,
    target   uuid not null references auth.users (id) on delete cascade,
    r_name   text,
    t_name   text,
    reason   text not null check (reason in ('abuse', 'harass', 'spam', 'noise', 'other')),
    note     text,
    state    text not null default 'open' check (state in ('open', 'done', 'dismissed')),
    gm_note  text,                               -- GM 的處理說明（玩家看不到）
    by_uid   uuid,
    done_at  timestamptz,
    at       timestamptz not null default now()
);
create index if not exists voice_reports_state on public.voice_reports (state, at desc);
create index if not exists voice_reports_rep on public.voice_reports (reporter, at desc);
create table if not exists public.voice_rooms (
    env   text not null,
    room  text not null,                         -- 設定裡的房間代號（tavern）
    n     integer not null default 0,            -- 人數
    ps    jsonb not null default '[]'::jsonb,    -- 成員 [[vid, 名字, 是不是 GM 0/1, 麥克風開著 0/1], …]
    at    timestamptz,                           -- 上次成功更新
    rq    bigint,                                -- 送出後還在等回應的 pg_net 請求
    rq_at timestamptz,
    err   text,                                  -- 上次更新失敗的原因（GM 看）
    primary key (env, room)
);
alter table public.voice_ids enable row level security;
alter table public.voice_bans enable row level security;
alter table public.voice_reports enable row level security;
alter table public.voice_rooms enable row level security;
revoke all on public.voice_ids, public.voice_bans, public.voice_reports, public.voice_rooms from anon, authenticated;

-- base64url（JWT 用，沒有 = 補位）
create or replace function public._b64u(p bytea) returns text
language sql immutable set search_path = '' as $$
    select translate(rtrim(replace(replace(encode(p, 'base64'), E'\n', ''), E'\r', ''), '='), '+/', '-_')
$$;
-- HMAC-SHA256：只用內建的 sha256（不依賴 pgcrypto，本機測試資料庫也能跑）；和 Node 的 crypto.createHmac('sha256') 逐位元相同（tools/test-voice.mjs）
create or replace function public._hmac256(p_key bytea, p_msg bytea) returns bytea
language plpgsql immutable set search_path = '' as $$
declare
    k  bytea := p_key;
    ip bytea;
    op bytea;
    i  integer;
begin
    if octet_length(k) > 64 then k := sha256(k); end if;
    k := k || decode(repeat('00', 64 - octet_length(k)), 'hex');
    ip := k; op := k;
    for i in 0..63 loop
        ip := set_byte(ip, i, get_byte(k, i) # 54);  -- 0x36
        op := set_byte(op, i, get_byte(k, i) # 92);  -- 0x5c
    end loop;
    return sha256(op || sha256(ip || p_msg));
end $$;
create or replace function public._jwt_hs256(p_claims jsonb, p_secret text) returns text
language plpgsql immutable set search_path = '' as $$
declare
    h text := public._b64u(convert_to('{"alg":"HS256","typ":"JWT"}', 'UTF8'));
    b text := public._b64u(convert_to(p_claims::text, 'UTF8'));
begin
    return h || '.' || b || '.' || public._b64u(public._hmac256(convert_to(p_secret, 'UTF8'), convert_to(h || '.' || b, 'UTF8')));
end $$;

-- LiveKit 的 API 金鑰：Vault 的 livekit_keys ＝「API 金鑰: 密鑰」（livekit.yaml 的 keys: 底下那一行，前後空白、引號不影響）。
--   回傳 [金鑰, 密鑰]；還沒設定（或本機測試資料庫沒有 Vault）回傳 null。本機測試資料庫用一個同名的假 vault.decrypted_secrets（tools/test-voice.mjs）
create or replace function public._voice_key() returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
    s text;
    a text;
    m text[];
begin
    -- 兩種存法都可以：① livekit_keys ＝「API 金鑰: 密鑰」一行；② livekit_keys ＝ 只有密鑰，另存 livekit_api_key ＝ API 金鑰
    begin
        execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 order by created_at desc limit 1' into s using 'livekit_keys';
        execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 order by created_at desc limit 1' into a using 'livekit_api_key';
    exception when others then s := null; a := null;
    end;
    s := btrim(regexp_replace(coalesce(s, ''), '["'']', '', 'g'), E' \t\r\n');
    a := btrim(regexp_replace(coalesce(a, ''), '["'']', '', 'g'), E' \t\r\n');
    m := regexp_match(s, '^([A-Za-z0-9_-]{3,64})\s*:\s*([A-Za-z0-9_+/=.-]{16,255})$');
    if m is null and a ~ '^[A-Za-z0-9_-]{3,64}$' and s ~ '^[A-Za-z0-9_+/=.-]{16,255}$' then m := array[a, s]; end if;
    return m;
end $$;
create or replace function public._voice_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'voice'), '{}'::jsonb)
$$;
-- LiveKit 房名（2026-12-16 三套環境）：同一台 LiveKit 的房名是全伺服器共用的，任何有效憑證都進得去任何房名，所以環境隔離只靠房名。
--   <ns>-<站>-<房>；ns = game_config.voice.ns（公開測試服 'pub'；內測服不設＝房名照舊 prod-tavern／beta-tavern）。所有組房名的地方都經過這裡。
create or replace function public._voice_lk(p_env text, p_room text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce((select (gc.v ->> 'ns') || '-' from public.game_config gc where gc.k = 'voice' and (gc.v ->> 'ns') ~ '^[a-z0-9]{1,8}$'), '') || p_env || '-' || p_room
$$;
-- 站別：prod｜beta（用戶端標頭 x-ol-client 的頻道；沒有標頭 = prod）
create or replace function public._voice_env() returns text
language sql stable set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end
$$;
-- 這一站對這個角色開放了沒有
create or replace function public._voice_on(p_role text, p_c jsonb) returns boolean
language sql stable set search_path = '' as $$
    with o as (select coalesce(case when jsonb_typeof(p_c -> 'on') = 'object' then p_c -> 'on' ->> public._voice_env() end, 'off') as m)
    select coalesce(o.m = 'all' or (o.m = 'tester' and p_role in ('tester', 'gm')), false) from o
$$;
-- 進這個房間的資格（第一版只有公共的酒館＝開放對象都可以；團本、隊伍語音之後在這裡加成員檢查）
create or replace function public._voice_can(p_uid uuid, p_room text, p_rc jsonb) returns boolean
language sql stable set search_path = '' as $$
    select p_uid is not null and jsonb_typeof(p_rc) = 'object' and coalesce(p_rc ->> 'kind', 'public') = 'public'
$$;
-- 語音禁言中？回傳到期時間（永久 = infinity），沒有 = null
create or replace function public._voice_ban(p_uid uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
    select coalesce(b.until, 'infinity'::timestamptz) from public.voice_bans b where b.user_id = p_uid and (b.until is null or b.until > now())
$$;

-- 向 LiveKit 送一個管理請求（RoomService 的 Twirp API；pg_net 在交易結束後才真的送出，不會卡住呼叫的人）。
--   管理憑證只活 60 秒、只在伺服器內部；回傳 pg_net 的請求編號，沒有 pg_net 或金鑰時回傳 null（本機測試資料庫裝一個假的 net.http_post）
create or replace function public._voice_api(p_fn text, p_lkroom text, p_body jsonb) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
    k   text[] := public._voice_key();
    c   jsonb := public._voice_cfg();
    t   bigint := floor(extract(epoch from now()));
    tok text;
    rid bigint;
    -- 每種呼叫只給需要的權限：查名單／移出某人 = 只管這一個房間（roomAdmin + room）；關房 = roomCreate（LiveKit 規定）。有效 60 秒
    g   jsonb := case p_fn when 'ListParticipants' then jsonb_build_object('room', p_lkroom, 'roomAdmin', true)
                           when 'RemoveParticipant' then jsonb_build_object('room', p_lkroom, 'roomAdmin', true)
                           when 'DeleteRoom' then jsonb_build_object('roomCreate', true) end;
begin
    if k is null or g is null or coalesce(p_lkroom, '') !~ '^([a-z0-9]{1,8}-)?(prod|beta)-[a-z0-9]{1,16}$' or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return null; end if;
    tok := public._jwt_hs256(jsonb_build_object('iss', k[1], 'sub', 'oldland-db', 'nbf', t - 10, 'exp', t + 60, 'video', g), k[2]);
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 4000)' into rid
        using coalesce(c ->> 'api', 'https://voice.oldland.tw') || '/twirp/livekit.RoomService/' || p_fn, p_body,
              jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || tok);
    return rid;
end $$;
-- 請 LiveKit 把某人移出（兩站設定裡所有房間都送；人不在房間裡 LiveKit 只會回 not_found）。回傳送出幾個請求
create or replace function public._voice_kick(p_uid uuid) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    v  text := (select i.vid from public.voice_ids i where i.user_id = p_uid);
    rk text;
    ev text;
    n  integer := 0;
begin
    if v is null then return 0; end if;
    for ev in select unnest(array['prod', 'beta']) loop
        for rk in select jsonb_object_keys(coalesce(public._voice_cfg() -> 'rooms', '{}'::jsonb)) loop
            if public._voice_api('RemoveParticipant', public._voice_lk(ev, rk), jsonb_build_object('room', public._voice_lk(ev, rk), 'identity', v)) is not null then n := n + 1; end if;
        end loop;
    end loop;
    return n;
end $$;

-- 房間成員的快取：等待中的回應到了就寫回；太舊（超過 p_age 秒）就送出新的查詢。拿不到鎖（別人正在更新）就直接回傳快取，不等待。
--   回應裡發現停權／禁言的人，順便請 LiveKit 移出，也不列在成員裡。
create or replace function public._voice_sync(p_env text, p_room text, p_age numeric) returns public.voice_rooms
language plpgsql volatile security definer set search_path = '' as $$
declare
    r    public.voice_rooms;
    lk   text := public._voice_lk(p_env, p_room);
    code integer;
    body text;
    tout boolean;
    emsg text;
    got  integer := 0;
    j    jsonb;
    x    jsonb;
    xps  jsonb := '[]'::jsonb;
    xv   text;
    u    uuid;
    rl   text;
    mic  integer;
    rid  bigint;
begin
    insert into public.voice_rooms (env, room) values (p_env, p_room) on conflict (env, room) do nothing;
    select * into r from public.voice_rooms vr where vr.env = p_env and vr.room = p_room for update skip locked;
    if not found then select * into r from public.voice_rooms vr where vr.env = p_env and vr.room = p_room; return r; end if;
    if r.rq is not null then
        begin
            execute 'select status_code, content, timed_out, error_msg from net._http_response where id = $1' into code, body, tout, emsg using r.rq;
            get diagnostics got = row_count;
        exception when others then got := 0;
        end;
        if got > 0 then
            begin execute 'delete from net._http_response where id = $1' using r.rq; exception when others then null; end; -- 名單讀完就刪，不在 pg_net 留 6 小時
            if code = 200 then
                begin j := body::jsonb; exception when others then j := null; end;
                for x in select t.p from jsonb_array_elements(case when jsonb_typeof(j -> 'participants') = 'array' then j -> 'participants' else '[]'::jsonb end) t(p) loop
                    xv := left(coalesce(x ->> 'identity', ''), 40);
                    u := null; rl := null;
                    select i.user_id, p.role into u, rl from public.voice_ids i left join public.profiles p on p.id = i.user_id where i.vid = xv;
                    if u is not null and (coalesce((select p.banned from public.profiles p where p.id = u), false) or public._voice_ban(u) is not null) then
                        perform public._voice_api('RemoveParticipant', lk, jsonb_build_object('room', lk, 'identity', xv));
                        continue;
                    end if;
                    mic := case when exists (select 1 from jsonb_array_elements(case when jsonb_typeof(x -> 'tracks') = 'array' then x -> 'tracks' else '[]'::jsonb end) tr(t)
                        where (upper(coalesce(tr.t ->> 'source', '')) = 'MICROPHONE' or upper(coalesce(tr.t ->> 'type', '')) = 'AUDIO')
                          and coalesce(tr.t ->> 'muted', 'false') <> 'true') then 1 else 0 end;
                    xps := xps || jsonb_build_array(jsonb_build_array(xv, left(coalesce(x ->> 'name', ''), 20), case when rl = 'gm' then 1 else 0 end, mic));
                end loop;
                update public.voice_rooms vr set n = jsonb_array_length(xps), ps = xps, at = now(), rq = null, rq_at = null, err = null where vr.env = p_env and vr.room = p_room returning * into r;
            elsif code = 404 or coalesce(body, '') ~* 'not_found|does not exist' then -- 房間還沒有人進去過（或沒人之後被關掉了）
                update public.voice_rooms vr set n = 0, ps = '[]'::jsonb, at = now(), rq = null, rq_at = null, err = null where vr.env = p_env and vr.room = p_room returning * into r;
            else
                update public.voice_rooms vr set rq = null, rq_at = now(), err = left(coalesce(code::text, '') || ' ' || coalesce(case when tout then 'timeout' end, emsg, body, ''), 200)
                    where vr.env = p_env and vr.room = p_room returning * into r;
            end if;
        end if;
    end if;
    -- 送新的查詢：快取舊了，而且 ① 沒有等待中的請求（或等超過 8 秒）② 上一次失敗的話隔 30 秒再試（語音伺服器異常時不會一直打）
    if (r.at is null or r.at < now() - make_interval(secs => greatest(p_age, 1)))
       and (case when r.rq is not null then r.rq_at < now() - interval '8 seconds'
                 when r.err is not null then r.rq_at is null or r.rq_at < now() - interval '30 seconds'
                 else true end) then
        rid := public._voice_api('ListParticipants', lk, jsonb_build_object('room', lk));
        if rid is not null then update public.voice_rooms vr set rq = rid, rq_at = now() where vr.env = p_env and vr.room = p_room returning * into r; end if;
    end if;
    return r;
end $$;

-- 玩家：語音狀態（進城時、每 30 秒、收到「有人進出酒館」的提示時；p_fresh = 提示觸發，快取超過 2 秒就更新）
-- 回傳 { ok, url, rooms: [{ k, name, n, max, ps: [[名字, GM 0/1, 麥克風 0/1], …], rq: 正在更新, at }], ban: 禁言到期（毫秒；永久 -1） }
--      { ok: false, reason: off（這一站還沒開放給你）| banned | nokey（伺服器還沒設定金鑰）}
create or replace function public.voice_status(p_fresh boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._voice_cfg();
    ve  text := public._voice_env();
    rk  text;
    r   public.voice_rooms;
    res jsonb := '[]'::jsonb;
    b   timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._voice_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('voice', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2：語音暫停、停機維護、緊急維護
    if public._voice_key() is null then return jsonb_build_object('ok', false, 'reason', 'nokey'); end if;
    for rk in select jsonb_object_keys(coalesce(c -> 'rooms', '{}'::jsonb)) order by 1 loop
        r := public._voice_sync(ve, rk, case when p_fresh then 2 else coalesce((c ->> 'st')::numeric, 10) end);
        res := res || jsonb_build_array(jsonb_build_object('k', rk, 'name', c -> 'rooms' -> rk ->> 'name', 'n', coalesce(r.n, 0), 'max', coalesce((c -> 'rooms' -> rk ->> 'max')::integer, 20),
            'ps', coalesce((select jsonb_agg(jsonb_build_array(e -> 1, e -> 2, e -> 3)) from jsonb_array_elements(r.ps) t(e)), '[]'::jsonb),
            'rq', r.rq is not null, 'at', case when r.at is null then null else floor(extract(epoch from r.at) * 1000)::bigint end));
    end loop;
    b := public._voice_ban(uid);
    return jsonb_build_object('ok', true, 'url', c ->> 'url', 'rooms', res,
        'ban', case when b is null then null when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end);
end $$;

-- 玩家：進房憑證（按下「加入語音」、斷線重新連線時）。p_room：設定裡的房間代號（tavern）
-- 回傳 { ok, url, token, room（LiveKit 房名）, vid, name, ttl }
--      { ok: false, reason: banned | off | noname | room | vban（until 毫秒；永久 -1）| nokey | slow（太快，sec 秒後再試）| many（這一小時太多次）| full }
create or replace function public.voice_token(p_room text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._voice_cfg();
    ve   text := public._voice_env();
    rc   jsonb;
    k    text[];
    v    public.voice_ids;
    vr   public.voice_rooms;
    b    timestamptz;
    rl   jsonb;
    t    bigint := floor(extract(epoch from now()));
    ttl  integer;
    lk   text;
    mx   integer;
    tok  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._voice_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('voice', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    rc := case when coalesce(p_room, '') ~ '^[a-z0-9]{1,16}$' then c -> 'rooms' -> p_room end;
    if rc is null or not public._voice_can(uid, p_room, rc) then return jsonb_build_object('ok', false, 'reason', 'room'); end if;
    b := public._voice_ban(uid);
    if b is not null then return jsonb_build_object('ok', false, 'reason', 'vban', 'until', case when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end); end if;
    k := public._voice_key();
    if k is null then return jsonb_build_object('ok', false, 'reason', 'nokey'); end if;
    perform pg_advisory_xact_lock(hashtextextended('voice:' || uid::text, 0)); -- 同一個帳號同時要兩次時排隊，限速才準
    insert into public.voice_ids (user_id, vid) values (uid, 'v' || left(md5(uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
    select * into v from public.voice_ids i where i.user_id = uid for update;
    rl := case when jsonb_typeof(c -> 'rl') = 'array' then c -> 'rl' else '[3, 40]'::jsonb end;
    if v.last_tok > now() - make_interval(secs => (rl ->> 0)::numeric) then
        return jsonb_build_object('ok', false, 'reason', 'slow', 'sec', greatest(1, ceil(extract(epoch from (v.last_tok + make_interval(secs => (rl ->> 0)::numeric) - now()))))::integer);
    end if;
    if v.hr_at > now() - interval '1 hour' and v.hr_n >= (rl ->> 1)::integer then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    lk := public._voice_lk(ve, p_room);
    mx := coalesce((rc ->> 'max')::integer, 20);
    -- 客滿（30 秒內的快取；自己已經在裡面＝重新連線，不算）。LiveKit 本身也會依房間上限拒絕
    select * into vr from public.voice_rooms x where x.env = ve and x.room = p_room;
    if found and vr.at > now() - interval '30 seconds' and vr.n >= mx and not exists (select 1 from jsonb_array_elements(vr.ps) e(q) where e.q ->> 0 = v.vid) then
        return jsonb_build_object('ok', false, 'reason', 'full', 'max', mx);
    end if;
    ttl := greatest(60, least(coalesce((c ->> 'ttl')::integer, 600), 3600));
    tok := public._jwt_hs256(jsonb_build_object(
        'iss', k[1], 'sub', v.vid, 'jti', v.vid || '-' || t, 'name', p.name, 'nbf', t - 10, 'exp', t + ttl,
        'metadata', jsonb_build_object('g', case when p.role = 'gm' then 1 else 0 end)::text,
        'video', jsonb_build_object('room', lk, 'roomJoin', true, 'canPublish', true, 'canSubscribe', true, 'canPublishData', false,
            'canPublishSources', jsonb_build_array('microphone'), 'canUpdateOwnMetadata', false)), k[2]);
    update public.voice_ids i set n_tok = i.n_tok + 1, last_tok = now(), room = lk,
        hr_at = case when i.hr_at > now() - interval '1 hour' then i.hr_at else now() end,
        hr_n = case when i.hr_at > now() - interval '1 hour' then i.hr_n + 1 else 1 end
        where i.user_id = uid;
    return jsonb_build_object('ok', true, 'url', c ->> 'url', 'token', tok, 'room', lk, 'vid', v.vid, 'name', p.name, 'ttl', ttl);
end $$;

-- 玩家：檢舉語音房間裡的人。p_vid：對方的語音代號（LiveKit 的 identity）；p_reason：abuse 辱罵／harass 騷擾／spam 洗頻／noise 噪音／other
--   只能檢舉 2 小時內和自己進過同一個房間的人；每人每 24 小時最多 10 次、同一個人 24 小時內只算一次。沒有錄音，GM 依檢舉與其他回報判斷。
-- 回傳 { ok } 或 { ok: false, reason: banned | bad | gone（找不到這個人）| self | dup | many }
create or replace function public.voice_report(p_vid text, p_reason text, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    me  public.voice_ids;
    tg  public.voice_ids;
    nt  text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p_reason, '') not in ('abuse', 'harass', 'spam', 'noise', 'other') or char_length(coalesce(nt, '')) > 200 or coalesce(p_vid, '') !~ '^v[0-9a-f]{15}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into me from public.voice_ids i where i.user_id = uid;
    select * into tg from public.voice_ids i where i.vid = p_vid;
    -- 2026-12-14（社群安全）：文字聊天也會建立語音代號（封鎖名單共用），沒進過語音的人 last_tok／room 是空的 → 一律算「不在同一個房間」
    if tg.user_id is null or me.user_id is null or me.last_tok is null or tg.last_tok is null or me.last_tok < now() - interval '2 hours' or tg.last_tok < now() - interval '2 hours' or tg.room is distinct from me.room then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if tg.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform pg_advisory_xact_lock(hashtextextended('vrep:' || uid::text, 0));
    if exists (select 1 from public.voice_reports r where r.reporter = uid and r.target = tg.user_id and r.src = 'voice' and r.at > now() - interval '24 hours') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if (select count(*) from public.voice_reports r where r.reporter = uid and r.at > now() - interval '24 hours') >= 10 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    insert into public.voice_reports (env, room, reporter, target, r_name, t_name, reason, note)
        values (public._voice_env(), coalesce(me.room, ''), uid, tg.user_id, p.name, (select x.name from public.profiles x where x.id = tg.user_id), p_reason, nt);
    return jsonb_build_object('ok', true);
end $$;

-- ── GM（營運管理 → 客服 → 語音）
-- 總覽：開放設定、金鑰與 pg_net 是否就緒、兩站房間的成員（含帳號）、待處理檢舉、禁言名單（打開分頁或按「重新整理」才查詢）
create or replace function public.gm_voice_list() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb := public._voice_cfg();
    rk  text;
    ev  text;
    r   public.voice_rooms;
    rs  jsonb := '[]'::jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    for ev in select unnest(array['prod', 'beta']) loop
        for rk in select jsonb_object_keys(coalesce(c -> 'rooms', '{}'::jsonb)) order by 1 loop
            r := public._voice_sync(ev, rk, 2);
            rs := rs || jsonb_build_array(jsonb_build_object('env', ev, 'k', rk, 'name', c -> 'rooms' -> rk ->> 'name', 'max', c -> 'rooms' -> rk -> 'max', 'n', coalesce(r.n, 0), 'err', r.err, 'rq', r.rq is not null,
                'at', case when r.at is null then null else floor(extract(epoch from r.at) * 1000)::bigint end,
                'ps', coalesce((select jsonb_agg(jsonb_build_object('vid', q.e ->> 0, 'name', q.e ->> 1, 'gm', (q.e ->> 2)::integer, 'mic', (q.e ->> 3)::integer, 'uid', i.user_id))
                    from jsonb_array_elements(r.ps) q(e) left join public.voice_ids i on i.vid = q.e ->> 0), '[]'::jsonb)));
        end loop;
    end loop;
    return jsonb_build_object('ok', true, 'on', c -> 'on', 'key', public._voice_key() is not null,
        'net', to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is not null,
        'rooms', rs,
        -- 2026-12-14（社群安全）：文字聊天的檢舉也在這張表（src = chat，ev = 檢舉人附上的訊息＋伺服器登記的公鑰，GM 介面在瀏覽器裡驗章）；文字禁言另外列（cbans）
        'reports', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'env', x.env, 'room', x.room, 'reporter', x.reporter, 'target', x.target, 'r_name', x.r_name, 't_name', x.t_name,
            'reason', x.reason, 'note', x.note, 'state', x.state, 'gm_note', x.gm_note, 'at', x.at, 'src', x.src, 'ev', x.ev,
            'n7', (select count(*) from public.voice_reports y where y.target = x.target and y.at > now() - interval '7 days'),
            'ban', (select coalesce(b.until::text, 'forever') from public.voice_bans b where b.user_id = x.target and (b.until is null or b.until > now())),
            'cban', (select coalesce(b.until::text, 'forever') from public.chat_bans b where b.user_id = x.target and (b.until is null or b.until > now()))) order by x.id desc)
            from (select * from public.voice_reports v where v.state = 'open' or v.at > now() - interval '3 days' order by v.id desc limit 100) x), '[]'::jsonb),
        'bans', coalesce((select jsonb_agg(jsonb_build_object('uid', b.user_id, 'name', (select p.name from public.profiles p where p.id = b.user_id), 'until', b.until, 'reason', b.reason, 'at', b.at) order by b.at desc)
            from public.voice_bans b where b.until is null or b.until > now()), '[]'::jsonb),
        'cbans', coalesce((select jsonb_agg(jsonb_build_object('uid', b.user_id, 'name', (select p.name from public.profiles p where p.id = b.user_id), 'until', b.until, 'reason', b.reason, 'at', b.at) order by b.at desc)
            from public.chat_bans b where b.until is null or b.until > now()), '[]'::jsonb));
end $$;
-- 禁言：p_hours > 0 ＝ 幾小時（最多一年）；-1 ＝ 永久；0 ＝ 解除。禁言時立刻請 LiveKit 把人移出。必填原因
create or replace function public.gm_voice_ban(p_uid uuid, p_hours integer, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    rs text := nullif(btrim(coalesce(p_reason, '')), '');
    o  public.voice_bans;
    n  integer := 0;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_uid is null or p_hours is null or p_hours < -1 or p_hours > 8784 or rs is null or char_length(rs) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not exists (select 1 from public.profiles p where p.id = p_uid) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into o from public.voice_bans b where b.user_id = p_uid;
    if p_hours = 0 then
        delete from public.voice_bans b where b.user_id = p_uid;
    else
        insert into public.voice_bans (user_id, until, reason, by_uid, at) values (p_uid, case when p_hours = -1 then null else now() + make_interval(hours => p_hours) end, rs, auth.uid(), now())
            on conflict (user_id) do update set until = excluded.until, reason = excluded.reason, by_uid = excluded.by_uid, at = excluded.at;
        n := public._voice_kick(p_uid);
    end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), case when p_hours = 0 then 'voice_unban' else 'voice_ban' end, p_uid,
        jsonb_build_object('hours', p_hours, 'reason', rs, 'from', case when o.user_id is null then null else jsonb_build_object('until', o.until, 'reason', o.reason) end, 'kick', n));
    return jsonb_build_object('ok', true, 'kick', n);
end $$;
-- 踢出（不禁言，對方可以馬上再進來；用在掛機、誤開麥這類情況）
create or replace function public.gm_voice_kick(p_uid uuid, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare n integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_uid is null or char_length(coalesce(p_reason, '')) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    n := public._voice_kick(p_uid);
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'voice_kick', p_uid, jsonb_build_object('reason', nullif(btrim(coalesce(p_reason, '')), ''), 'n', n));
    return jsonb_build_object('ok', n > 0, 'n', n, 'reason', case when n = 0 then 'nokey' end);
end $$;
-- 清空房間（緊急停用時用：請 LiveKit 關閉房間，所有人立刻斷線；之後要不要再開放看 voice.on）。必填原因
create or replace function public.gm_voice_close(p_env text, p_room text, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare rid bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_env is null or p_env not in ('prod', 'beta') or coalesce(p_room, '') !~ '^[a-z0-9]{1,16}$' or nullif(btrim(coalesce(p_reason, '')), '') is null or char_length(p_reason) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    rid := public._voice_api('DeleteRoom', public._voice_lk(p_env, p_room), jsonb_build_object('room', public._voice_lk(p_env, p_room)));
    update public.voice_rooms vr set n = 0, ps = '[]'::jsonb, at = now(), rq = null, rq_at = null where vr.env = p_env and vr.room = p_room;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'voice_close', null, jsonb_build_object('env', p_env, 'room', p_room, 'reason', btrim(p_reason), 'sent', rid is not null));
    return jsonb_build_object('ok', rid is not null, 'reason', case when rid is null then 'nokey' end);
end $$;
-- 開放設定（依站別 off／tester／all）。設定變更另外記在 config_log（原因一起記）
create or replace function public.gm_voice_set(p_site text, p_mode text, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    v0 jsonb;
    v1 jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_mode is null or p_site not in ('prod', 'beta') or p_mode not in ('off', 'tester', 'all') or nullif(btrim(coalesce(p_reason, '')), '') is null or char_length(p_reason) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select gc.v into v0 from public.game_config gc where gc.k = 'voice' for update;
    v0 := coalesce(v0, '{}'::jsonb);
    v1 := v0 || jsonb_build_object('on', coalesce(case when jsonb_typeof(v0 -> 'on') = 'object' then v0 -> 'on' end, '{}'::jsonb) || jsonb_build_object(p_site, p_mode));
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    insert into public.game_config (k, v) values ('voice', v1) on conflict (k) do update set v = excluded.v, updated_at = now();
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_voice_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'from', v0 -> 'on', 'to', v1 -> 'on', 'reason', btrim(p_reason)));
    return jsonb_build_object('ok', true, 'on', v1 -> 'on');
end $$;
-- 檢舉處理：done 已處理／dismissed 不成立／open 重新打開；p_note 是 GM 自己看的說明
create or replace function public.gm_voice_report_set(p_id bigint, p_state text, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r public.voice_reports;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_state is null or p_state not in ('open', 'done', 'dismissed') or char_length(coalesce(p_note, '')) > 500 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into r from public.voice_reports x where x.id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    update public.voice_reports x set state = p_state, gm_note = nullif(btrim(coalesce(p_note, '')), ''), by_uid = auth.uid(), done_at = case when p_state = 'open' then null else now() end where x.id = p_id;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'voice_report_set', r.target, jsonb_build_object('id', p_id, 'state', p_state, 'from', r.state));
    return jsonb_build_object('ok', true);
end $$;

-- 禁言／停權後的守門（不靠玩家觸發）：禁言前拿到的憑證在效期內還能直接連上 LiveKit。
--   效期有兩種：我們發的 ttl 秒，以及連線中 LiveKit 自己換發的憑證（固定 10 分鐘，不受 ttl 影響）。
--   所以最近 max(ttl, 600) + 60 秒內有語音禁言（voice_ban）或帳號停權（set_banned，banned = true）時，pg_cron 每 15 秒呼叫一次：查兩站各房間的名單，
--   名單裡被禁言／停權的人由 _voice_sync 移出（帳號停權的人也因此會被移出語音）。平常沒有禁言時只做一次索引查詢，不向 LiveKit 送請求。
--   回傳這次查了幾個房間
create or replace function public._voice_guard() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb := public._voice_cfg();
    ttl integer := greatest(60, least(coalesce((c ->> 'ttl')::integer, 600), 3600));
    ev  text;
    rk  text;
    n   integer := 0;
begin
    if not exists (select 1 from public.audit_log a where a.action in ('voice_ban', 'set_banned') and a.at > now() - make_interval(secs => greatest(ttl, 600) + 60)
                   and (a.action = 'voice_ban' or a.detail ->> 'banned' = 'true')) then return 0; end if;
    for ev in select unnest(array['prod', 'beta']) loop
        for rk in select jsonb_object_keys(coalesce(c -> 'rooms', '{}'::jsonb)) loop
            perform public._voice_sync(ev, rk, 0);
            n := n + 1;
        end loop;
    end loop;
    return n;
end $$;
-- 壓測用的 GM 測試憑證函式（gm_voice_test_tokens）：2026-12-13 壓測完成後移除（需要時見 git 歷史 f188363）
drop function if exists public.gm_voice_test_tokens(text, integer);

revoke execute on function public._b64u(bytea), public._hmac256(bytea, bytea), public._jwt_hs256(jsonb, text), public._voice_key(), public._voice_cfg(), public._voice_env(),
    public._voice_on(text, jsonb), public._voice_can(uuid, text, jsonb), public._voice_ban(uuid), public._voice_api(text, text, jsonb), public._voice_lk(text, text), public._voice_kick(uuid), public._voice_guard(), public._voice_sync(text, text, numeric) from public, anon, authenticated;
revoke execute on function public.voice_status(boolean), public.voice_token(text), public.voice_report(text, text, text), public.gm_voice_list(), public.gm_voice_ban(uuid, integer, text),
    public.gm_voice_kick(uuid, text), public.gm_voice_close(text, text, text), public.gm_voice_set(text, text, text), public.gm_voice_report_set(bigint, text, text) from public, anon;
grant execute on function public.voice_status(boolean), public.voice_token(text), public.voice_report(text, text, text), public.gm_voice_list(), public.gm_voice_ban(uuid, integer, text),
    public.gm_voice_kick(uuid, text), public.gm_voice_close(text, text, text), public.gm_voice_set(text, text, text), public.gm_voice_report_set(bigint, text, text) to authenticated;
-- v1.18.5 T-A29：自架 MQTT 的驗證服務（tools/mqtt/oldland-mqtt-auth.py）在玩家建立大廳連線時，用玩家自己的登入憑證問「這個帳號可以連線嗎」（停權＝不行）。
--   沒有個人資料（剛建立、還沒 bootstrap）＝可以；驗證服務把結果快取 1 分鐘、查不到時放行。不回傳任何其他資料。
create or replace function public.mqtt_ok() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select not p.banned from public.profiles p where p.id = auth.uid()), auth.uid() is not null)
$$;
revoke execute on function public.mqtt_ok() from public, anon;
grant execute on function public.mqtt_ok() to authenticated;
-- 守門排程（pg_cron，Supabase 內建、免費；沒有 pg_cron 的環境例如本機測試資料庫就略過）。同名排程會覆蓋，重複執行沒關係。
--   voice-ban-guard：每 15 秒呼叫 _voice_guard（平常只做一次索引查詢）；voice-ban-guard-clean：每天清掉兩天前的執行紀錄（cron.job_run_details）
do $$ begin
    if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
        create extension if not exists pg_cron;
        perform cron.schedule('voice-ban-guard', '15 seconds', 'select public._voice_guard()');
        perform cron.schedule('voice-ban-guard-clean', '23 4 * * *', $c$delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname in ('voice-ban-guard', 'voice-ban-guard-clean')) and end_time < now() - interval '2 days'$c$);
    end if;
end $$;
-- @voice-end

-- @social-begin
-- ───────────────────────── 社群安全：聊天身分、戰報、封鎖・檢舉・禁言（對外封測前；2026-12-14 Beta） ─────────────────────────
-- 城鎮聊天走公開的 MQTT 中繼（src/net.js）：任何人不必開遊戲就能往頻道送任何東西，所以「誰說的」不能看封包裡的名字，要能驗證。
--   * 金鑰登記（chat_key）：每個用戶端每次開頁自己產生一把簽章金鑰（WebCrypto ECDSA P-256；私鑰不能匯出、不離開瀏覽器），
--     把公鑰交給伺服器。伺服器把它綁定到「這個帳號、這次連線的大廳代號（net.js 的 id）、這一站」，回傳金鑰代號 kid（預設 3 小時有效）。
--   * 聊天訊息帶 kid 與簽章（內容＝站別｜kid｜大廳代號｜時間｜文字）；位置封包帶 kid。收到的人用 chat_who 批次查 kid 的登記
--     （角色名稱、是不是 GM、公鑰、大廳代號；只在非戰鬥畫面查、結果快取），在本機驗章。顯示的名字與 GM 標記一律來自這裡，不看封包。
--     → 冒用別人或 GM：簽不出別人的訊息（沒有對方的私鑰）；把別人的 kid 抄進自己的位置封包，大廳代號對不上。
--     → 同一個大廳代號，同時只屬於一個帳號（別人登記過、還沒過期就拒絕）。
--   * 禁言（chat_bans）：照樣登記金鑰（城鎮裡照樣看得到人），別人查到的登記帶 m = 1 → 訊息不顯示（改過的用戶端繼續送也一樣）。停權（profiles.banned）查不到。
--   * 不保存任何聊天內容。只有玩家檢舉時，檢舉人附上的對方訊息（含簽章）連同伺服器登記的公鑰存進檢舉紀錄（voice_reports，src = chat），
--     GM 在營運介面用公鑰驗章（確定是對方送的、沒被改過）；處理完 30 天後清掉附件。金鑰登記過期 3 天後刪除。
--   * 戰報（通關／撐了多久）改由伺服器寫進世界廣播（run_bc：只承認伺服器結算過的場次與伺服器採用的遊玩秒數），用戶端不再自己喊。
--   * 正式站與 Beta：大廳頻道分開（用戶端 town1／beta1），金鑰也依站別登記與查詢；Beta 的金鑰只發給測試玩家與 GM（Beta 城鎮本來就只給他們）。
--   * 封鎖名單在用戶端（存檔設定 set.blk，跟著帳號同步），文字聊天與語音共用同一份，以語音代號（voice_ids.vid）辨識——不公開帳號 id。
--   * 文字過濾：用戶端依 chat_words（和角色名稱共用的 banned_words）把不雅字遮成＊；遮罩在「收到的人」那邊做，改過的用戶端也繞不過。
insert into public.game_config (k, v) values ('chat', jsonb_build_object(
    'ttl', 10800,                     -- 金鑰有效秒數（用戶端剩 1 小時就換新的；戰鬥中不換）
    'rl', jsonb_build_array(2, 40)    -- 限速：兩次登記至少隔 2 秒、每小時最多 40 次（重新整理頁面、換分頁都會登記一次）
)) on conflict (k) do nothing;

create table if not exists public.chat_keys (
    kid     text primary key,                    -- k＋15 個十六進位字（其他玩家看到的只有這個）
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null,                       -- prod | beta
    nid     text not null,                       -- 這次連線的大廳代號
    pub     text not null,                       -- 公鑰：P-256 未壓縮點 65 bytes 的 base64url（87 字）
    at      timestamptz not null default now(),
    exp     timestamptz not null
);
create index if not exists chat_keys_user on public.chat_keys (user_id, at desc);
create index if not exists chat_keys_nid on public.chat_keys (env, nid);
create index if not exists chat_keys_exp on public.chat_keys (exp);
create table if not exists public.chat_bans (
    user_id uuid primary key references auth.users (id) on delete cascade,
    until   timestamptz,                         -- null = 永久
    reason  text,
    by_uid  uuid,
    at      timestamptz not null default now()
);
alter table public.chat_keys enable row level security;
alter table public.chat_bans enable row level security;
revoke all on public.chat_keys, public.chat_bans from anon, authenticated;
-- 檢舉共用語音的檢舉表與 GM 分頁：src 來源（voice 語音／chat 文字）、ev 文字檢舉的證據
alter table public.voice_reports add column if not exists src text not null default 'voice';
alter table public.voice_reports add column if not exists ev jsonb;
do $$ begin
    if not exists (select 1 from pg_constraint where conname = 'voice_reports_src_chk') then
        alter table public.voice_reports add constraint voice_reports_src_chk check (src in ('voice', 'chat'));
    end if;
end $$;

create or replace function public._chat_env() returns text
language sql stable set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end
$$;
create or replace function public._chat_ban(p_uid uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
    select coalesce(b.until, 'infinity'::timestamptz) from public.chat_bans b where b.user_id = p_uid and (b.until is null or b.until > now())
$$;
-- 公鑰格式：P-256 未壓縮點（0x04 開頭、65 bytes）的 base64url
create or replace function public._chat_pub_ok(p text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare b bytea;
begin
    if coalesce(p, '') !~ '^[A-Za-z0-9_-]{87}$' then return false; end if;
    b := decode(translate(p, '-_', '+/') || '=', 'base64');
    return octet_length(b) = 65 and get_byte(b, 0) = 4;
exception when others then return false;
end $$;

-- 登記聊天金鑰：p_pub 公鑰、p_nid 大廳代號。回傳 { ok, kid, vid, n 角色名稱, g 是不是 GM, m 文字禁言到期（毫秒；-1 = 永久；0 = 沒有）, exp, now（毫秒，用戶端拿來校正時鐘） }
--   或 { ok: false, reason: banned | noname | off（Beta 只給測試玩家）| bad | slow | many | nid（大廳代號被別人用了） }
--   文字禁言中照樣登記：金鑰也是城鎮裡顯示名字的依據（禁言只是不能說話，不是從城鎮消失）；別人查到的登記帶 m = 1，訊息一律不顯示。
create or replace function public.chat_key(p_pub text, p_nid text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._chat_env();
    c   jsonb := coalesce((select g.v from public.game_config g where g.k = 'chat'), '{}'::jsonb);
    rl  jsonb;
    b   timestamptz;
    l0  timestamptz;
    nh  integer;
    vd  text;
    ttl integer;
    kd  text;
    ex  timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    if ev = 'beta' and p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('chat', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2：聊天暫停、停機維護、緊急維護（拿不到新的聊天金鑰）
    if coalesce(p_nid, '') !~ '^[a-z0-9]{1,16}$' or not public._chat_pub_ok(p_pub) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    b := public._chat_ban(uid);
    perform pg_advisory_xact_lock(hashtextextended('chatkey:' || uid::text, 0)); -- 同一個帳號同時登記兩次時排隊，限速才準
    rl := case when jsonb_typeof(c -> 'rl') = 'array' then c -> 'rl' else '[2, 40]'::jsonb end;
    select max(k.at), count(*) into l0, nh from public.chat_keys k where k.user_id = uid and k.at > now() - interval '1 hour';
    if l0 > now() - make_interval(secs => (rl ->> 0)::numeric) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    if nh >= (rl ->> 1)::integer then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    if exists (select 1 from public.chat_keys k where k.env = ev and k.nid = p_nid and k.exp > now() and k.user_id <> uid) then return jsonb_build_object('ok', false, 'reason', 'nid'); end if;
    insert into public.voice_ids (user_id, vid) values (uid, 'v' || left(md5(uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
    select i.vid into vd from public.voice_ids i where i.user_id = uid;
    ttl := greatest(600, least(coalesce((c ->> 'ttl')::integer, 10800), 86400));
    kd := 'k' || left(md5(uid::text || ':' || p_pub || ':' || clock_timestamp()::text || ':' || random()::text), 15);
    ex := now() + make_interval(secs => ttl);
    insert into public.chat_keys (kid, user_id, env, nid, pub, exp) values (kd, uid, ev, p_nid, p_pub, ex);
    delete from public.chat_keys k where k.exp < now() - interval '3 days'; -- 順便清掉過期 3 天以上的（檢舉只能附 3 天內的訊息）
    return jsonb_build_object('ok', true, 'kid', kd, 'vid', vd, 'n', p.name, 'g', case when p.role = 'gm' then 1 else 0 end,
        'm', case when b is null then 0 when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end,
        'exp', floor(extract(epoch from ex) * 1000)::bigint, 'now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint);
end $$;

-- 查別人的金鑰登記：[kid, …]（最多 24 個）→ 每個回傳 { k, v 語音代號, n 角色名稱, g GM 0/1, m 文字禁言中 0/1, p 公鑰, i 大廳代號, x 到期（毫秒） }，
--   查不到（不存在、別的站、過期、停權、沒有名字）是 null。只看和呼叫者同一站的。禁言中的人照樣查得到（城鎮裡看得到人），用戶端看到 m = 1 就不顯示他的訊息。
create or replace function public.chat_who(p_kids jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_kids) <> 'array' or jsonb_array_length(p_kids) > 24 then '[]'::jsonb
        else coalesce((select jsonb_agg((
                select jsonb_build_object('k', k.kid, 'v', i.vid, 'n', p.name, 'g', case when p.role = 'gm' then 1 else 0 end,
                    'm', case when public._chat_ban(k.user_id) is null and (p.role = 'gm' or not public._ops_off('chat')) then 0 else 1 end, 'p', k.pub, 'i', k.nid, -- v1.18.2：聊天暫停中，GM 以外的人都當成禁言（用戶端不顯示）
                    'x', floor(extract(epoch from k.exp) * 1000)::bigint)
                from public.chat_keys k join public.profiles p on p.id = k.user_id join public.voice_ids i on i.user_id = k.user_id
                where jsonb_typeof(x) = 'string' and k.kid = x #>> '{}' and k.env = public._chat_env() and k.exp > now()
                  and not p.banned and coalesce(p.name, '') <> ''
            ) order by o) from jsonb_array_elements(p_kids) with ordinality t(x, o)), '[]'::jsonb) end
$$;

-- 聊天的不雅字（和角色名稱共用 banned_words 的 bad 類；reserved 類只用在名字）。v = 清單的雜湊，用戶端沒變就不用重抓
create or replace function public.chat_words() returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null then '{}'::jsonb else
        (select jsonb_build_object('v', left(md5(coalesce(string_agg(w.word, '|' order by w.word), '')), 12), 'w', coalesce(jsonb_agg(w.word order by w.word), '[]'::jsonb))
         from public.banned_words w where w.kind = 'bad') end
$$;

-- 檢舉一則聊天：p_kid 對方的金鑰代號、p_reason abuse 辱罵／harass 騷擾／spam 洗頻／other、p_note 補充（選填，200 字）、
--   p_ev 對方的訊息 [{ k, i, t, m, s }, …]（1～6 則，原封不動的簽章訊息）。伺服器另外記下登記的公鑰，GM 用它驗章（檢舉人捏造不了內容）。
--   限制：同一站、3 天內登記的金鑰；檢舉人自己要在這一站登記過金鑰（看得到聊天的人）；同一人 24 小時一次；每人每 24 小時最多 10 次（和語音合計）。
-- 回傳 { ok } 或 { ok: false, reason: banned | bad | gone | self | dup | many }
create or replace function public.chat_report(p_kid text, p_reason text, p_note text, p_ev jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    k   public.chat_keys;
    ev  text := public._chat_env();
    nt  text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p_reason, '') not in ('abuse', 'harass', 'spam', 'other') or char_length(coalesce(nt, '')) > 200 or coalesce(p_kid, '') !~ '^k[0-9a-f]{15}$'
       or jsonb_typeof(p_ev) <> 'array' or jsonb_array_length(p_ev) not between 1 and 6
       or exists (select 1 from jsonb_array_elements(p_ev) e(m) where jsonb_typeof(m) <> 'object' or m ->> 'k' is distinct from p_kid
                  or coalesce(m ->> 'i', '') !~ '^[a-z0-9]{1,16}$' or jsonb_typeof(m -> 't') <> 'number' or jsonb_typeof(m -> 'm') <> 'string' or char_length(m ->> 'm') > 100
                  or coalesce(m ->> 's', '') !~ '^[A-Za-z0-9_-]{40,120}$' or exists (select 1 from jsonb_object_keys(m) x where x not in ('v', 'k', 'i', 't', 'm', 's'))) then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    select * into k from public.chat_keys x where x.kid = p_kid and x.env = ev and x.at > now() - interval '3 days';
    if not found or not exists (select 1 from public.chat_keys x where x.user_id = uid and x.env = ev and x.at > now() - interval '1 day') then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if k.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform pg_advisory_xact_lock(hashtextextended('vrep:' || uid::text, 0)); -- 和語音檢舉同一把鎖：每天的次數合計
    if exists (select 1 from public.voice_reports r where r.reporter = uid and r.target = k.user_id and r.src = 'chat' and r.at > now() - interval '24 hours') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if (select count(*) from public.voice_reports r where r.reporter = uid and r.at > now() - interval '24 hours') >= 10 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    insert into public.voice_reports (env, room, reporter, target, r_name, t_name, reason, note, src, ev)
        values (ev, 'town', uid, k.user_id, p.name, (select x.name from public.profiles x where x.id = k.user_id), p_reason, nt, 'chat',
                jsonb_build_object('kid', k.kid, 'nid', k.nid, 'pub', k.pub, 'env', k.env, 'ka', floor(extract(epoch from k.at) * 1000)::bigint, 'msgs', p_ev));
    update public.voice_reports r set ev = null where r.ev is not null and r.state <> 'open' and r.done_at < now() - interval '30 days'; -- 隱私：處理完 30 天的證據順便清掉
    return jsonb_build_object('ok', true);
end $$;

-- GM：文字禁言。p_hours > 0 ＝ 幾小時（最多一年）；-1 ＝ 永久；0 ＝ 解除。用戶端最晚 5 分鐘內重新查到 m = 1（GM 介面另外發提示，大家立刻重查）。必填原因
create or replace function public.gm_chat_ban(p_uid uuid, p_hours integer, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    rs text := nullif(btrim(coalesce(p_reason, '')), '');
    o  public.chat_bans;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_uid is null or p_hours is null or p_hours < -1 or p_hours > 8784 or rs is null or char_length(rs) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not exists (select 1 from public.profiles p where p.id = p_uid) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into o from public.chat_bans b where b.user_id = p_uid;
    if p_hours = 0 then
        delete from public.chat_bans b where b.user_id = p_uid;
    else
        insert into public.chat_bans (user_id, until, reason, by_uid, at) values (p_uid, case when p_hours = -1 then null else now() + make_interval(hours => p_hours) end, rs, auth.uid(), now())
            on conflict (user_id) do update set until = excluded.until, reason = excluded.reason, by_uid = excluded.by_uid, at = excluded.at;
    end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), case when p_hours = 0 then 'chat_unban' else 'chat_ban' end, p_uid,
        jsonb_build_object('hours', p_hours, 'reason', rs, 'from', case when o.user_id is null then null else jsonb_build_object('until', o.until, 'reason', o.reason) end));
    return jsonb_build_object('ok', true);
end $$;

-- 戰報：結算完成後用戶端呼叫一次（結算畫面，不在戰鬥中），回傳 { ok, bc 廣播編號 }；用戶端拿到編號就在大廳頻道發提示（和掉寶廣播同一條路）。
--   * 只承認伺服器的紀錄：自己的場次、10 分鐘內結算、不是測試場次、結束方式是 win／dead／retreat；時間用伺服器採用的遊玩秒數（runs.play_s）。
--   * 站別：場次開始的站要和這次請求的站相同（Beta 的戰報不會出現在正式站）。
--   * 一般玩家走 _bc_add（role = player、沒有停權）；測試帳號／GM 只在 Beta 廣播（和二轉廣播相同）。ukey = run:<場次>：重送不重複。
--   * 任何錯誤都回 ok = false，不影響結算本身。
create or replace function public.run_bc(p_run uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.runs;
    pr  public.profiles;
    ev  text := public._chat_env();
    d   jsonb;
    i   bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null or p_run is null then return jsonb_build_object('ok', false); end if;
    select * into r from public.runs x where x.id = p_run and x.user_id = uid;
    if not found or r.settled_at is null or r.settled_at < now() - interval '10 minutes' or r.is_test or coalesce(r.outcome, '') not in ('win', 'dead', 'retreat')
       or coalesce(r.env, 'prod') <> ev then return jsonb_build_object('ok', false); end if;
    select * into pr from public.profiles where id = uid;
    if not found or pr.banned then return jsonb_build_object('ok', false); end if;
    d := jsonb_build_object('dg', r.dungeon, 'df', r.diff, 'w', r.outcome = 'win', 't', greatest(0, coalesce(r.play_s, 0)), 'c', r.cls);
    if pr.role = 'player' then
        i := public._bc_add(uid, 'run', 'run:' || p_run, d);
    elsif ev = 'beta' then
        insert into public.world_bc (env, kind, ukey, user_id, data) values (ev, 'run', 'run:' || p_run, uid, d || jsonb_build_object('n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
    end if;
    return jsonb_build_object('ok', i is not null, 'bc', i);
exception when others then return jsonb_build_object('ok', false);
end $$;

revoke execute on function public._chat_env(), public._chat_ban(uuid), public._chat_pub_ok(text) from public, anon, authenticated;
revoke execute on function public.chat_key(text, text), public.chat_who(jsonb), public.chat_words(), public.chat_report(text, text, text, jsonb), public.gm_chat_ban(uuid, integer, text), public.run_bc(uuid) from public, anon;
grant execute on function public.chat_key(text, text), public.chat_who(jsonb), public.chat_words(), public.chat_report(text, text, text, jsonb), public.gm_chat_ban(uuid, integer, text), public.run_bc(uuid) to authenticated;
-- @social-end

-- @peek-begin
-- ───────────────────────── 查看其他勇者（角色資訊；2026-12-14 Beta） ─────────────────────────
-- 城鎮裡的勇者、聊天室的名字、勇者榜、團本隊員都可以點開「角色資訊」：外觀、名稱與稱號、職業與等級、穿戴的裝備（品質、強化、能力）、
-- 魂魄、榜單名次與冒險成就。全部從伺服器的資料讀出來，不採信用戶端自己宣告的裝備或屬性：
--   * 裝備＝伺服器保存的存檔（saves.data.eq）。裝備的存在與強化等級本來就以雲端為準（資產守恆 patch-keep、_enh_clamp），
--     這裡只回傳每一格的 [道具代碼, 強化等級]——能力由用戶端用同一份道具表算（和自己的裝備視窗同一套），不回傳資產識別碼 u。
--   * 魂魄＝存檔設定裡選擇的出征魂魄（set.soul），而且要是這個人在這一站真的收服的（tf_unlocks，依站別）；不是的就當作沒有。
--   * 名次＝勇者榜目前的快照（rank_board）；冒險成就＝伺服器記錄的首次通關（run_firsts）、全服最快通關紀錄（clear_records，和 dg_fast_get 同一套判定）、
--     滿級的職業（存檔的 JOB 經由伺服器的 _job_lvxp 整理）、魂魄收藏數（tf_unlocks，這一站）。
-- 只公開必要的：不回傳帳號 id、語音代號、email、登入方式、背包、倉庫、金幣、鑽石、信件、存檔的其他欄位。
-- 以角色名稱查詢（全服唯一、不分大小寫；四個入口顯示的名字本來就來自伺服器：聊天與城鎮＝chat_who、勇者榜＝rank_get、團本＝raid_members）。
-- 開放範圍由 game_config 'peek' 決定（依站別：all／tester／off）；沒有這一列時只有 Beta 站的測試員能用——正式公開＝寫入這一列（release SQL）。
-- 頻率上限（v1.19.0）：每個帳號每分鐘最多 game_config 'peek'.rl 次（預設 20），記在 peek_rl（每個帳號一列）；這是唯一的寫入。
-- 除了頻率紀錄，只讀、不寫入、不鎖任何東西：一次是一筆存檔的主鍵查詢＋幾個依帳號的小查詢。停權帳號查不到。現階段沒有隱藏裝備的選項（PVP 上線時再評估）。
-- 查詢頻率（每個帳號一列：目前這一分鐘的起點與次數）。只有 char_view 會寫；用戶端讀不到。
create table if not exists public.peek_rl (
    user_id uuid primary key references auth.users (id) on delete cascade,
    w       timestamptz not null default now(),
    n       integer not null default 0
);
alter table public.peek_rl enable row level security;
revoke all on table public.peek_rl from public, anon, authenticated;
create or replace function public.char_view(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    me  public.profiles;
    p   public.profiles;
    d   jsonb;
    c   jsonb := public._cfg();
    j   jsonb;
    ev  text := public._soul_env();
    cl  text;
    eq  jsonb := '{}'::jsonb;
    sl  text;
    o   jsonb;
    sp  text;
    jb  jsonb := '{}'::jsonb;
    jk  text;
    jr  jsonb;
    x   jsonb;
    rk  jsonb;
    lc  jsonb := (select g.v from public.game_config g where g.k = 'loot');
    pc  jsonb := (select g.v from public.game_config g where g.k = 'peek');
    k   integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into me from public.profiles where id = uid;
    if not found or me.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    -- 開放範圍（game_config 'peek'：{"on": {"prod": "all"|"tester"|"off", "beta": …}}）；沒有設定＝只有 Beta 站的測試員（公開前）
    if not coalesce(case pc -> 'on' ->> ev when 'all' then true when 'tester' then me.role in ('tester', 'gm') when 'off' then false end,
                    ev = 'beta' and me.role in ('tester', 'gm')) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    -- 頻率上限：每個帳號每分鐘 rl 次（預設 20；用戶端同一位 60 秒內不重查，正常點開遠低於此）。超過回傳 slow，不查詢
    insert into public.peek_rl as r (user_id, w, n) values (uid, now(), 1)
        on conflict (user_id) do update set
            w = case when r.w <= now() - interval '1 minute' then now() else r.w end,
            n = case when r.w <= now() - interval '1 minute' then 1 else r.n + 1 end
        returning r.n into k;
    if k > (case when jsonb_typeof(pc -> 'rl') = 'number' then greatest((pc ->> 'rl')::numeric, 1) else 20 end) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    if coalesce(p_name, '') = '' or char_length(p_name) > 20 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into p from public.profiles where lower(name) = lower(p_name);
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select s.data into d from public.saves s where s.user_id = p.id;
    if jsonb_typeof(d) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    j := coalesce(c -> 'job', lc -> 'job');
    cl := case when coalesce(d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then d ->> 'cls' else 'knight' end;
    -- 穿戴中的裝備：固定的 10 格，每格 [道具代碼, 強化等級]
    if jsonb_typeof(d -> 'eq') = 'object' then
        foreach sl in array array['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2'] loop
            o := d -> 'eq' -> sl;
            continue when jsonb_typeof(o) <> 'object' or coalesce(o ->> 'k', '') !~ '^[a-z0-9_]{1,24}$';
            eq := eq || jsonb_build_object(sl, jsonb_build_array(o ->> 'k',
                case when jsonb_typeof(o -> 'e') = 'number' then least(greatest(floor((o ->> 'e')::numeric)::integer, 0), 20) else 0 end));
        end loop;
    end if;
    -- 各職業的 JOB 等級（玩過的才列：等級 > 1 或目前的職業）：{ 職業: [等級, 滿級 1/0] }
    if j is not null and jsonb_typeof(d -> 'job') = 'object' then
        for jk, jr in select t.k, t.x from jsonb_each(d -> 'job') t(k, x) loop
            continue when not coalesce(j -> 'nodes' ? jk, false) or jsonb_typeof(jr) <> 'object';
            x := public._job_lvxp(jr, public._job_j(j, jk));
            continue when (x ->> 'lv')::integer <= 1 and jk <> cl;
            jb := jb || jsonb_build_object(jk, jsonb_build_array((x ->> 'lv')::integer,
                case when (x ->> 'lv')::integer >= coalesce((public._job_j(j, jk) ->> 'max')::integer, 50) then 1 else 0 end));
        end loop;
    end if;
    -- 魂魄：選擇的出征魂魄要是這一站收服的
    sp := case when jsonb_typeof(d -> 'set') = 'object' then d -> 'set' ->> 'soul' end;
    if coalesce(sp, '') !~ '^[a-z0-9_]{1,16}$' or not exists (select 1 from public.tf_unlocks u where u.user_id = p.id and u.form = sp and u.env = ev) then sp := null; end if;
    -- 勇者榜名次（一般玩家才有）
    select coalesce(jsonb_object_agg(r.b, r.rk), '{}'::jsonb) into rk from public.rank_board r
        where r.user_id = p.id and r.gen = (select m.gen from public.rank_meta m where m.id = 1);
    return jsonb_build_object('ok', true, 'n', p.name, 'c', cl, 'g', case when p.role = 'gm' then 1 else 0 end,
        'sk', case when p.role = 'gm' and d ->> 'skin' = 'royal' and cl = 'knight' then 'royal' else '' end,
        'eq', eq, 'job', jb, 'soul', sp,
        'sn', (select count(*) from public.tf_unlocks u where u.user_id = p.id and u.env = ev),
        'rk', rk,
        'clr', coalesce((select jsonb_object_agg(f.dungeon, f.df) from (select r.dungeon, max(r.diff) as df from public.run_firsts r where r.user_id = p.id group by r.dungeon) f), '{}'::jsonb),
        'fast', coalesce((select jsonb_agg(jsonb_build_array(t.dungeon, t.diff, t.secs) order by t.dungeon, t.diff) from (
            select distinct on (r.dungeon, r.diff) r.dungeon, r.diff, r.secs, r.user_id
            from public.clear_records r join public.profiles q on q.id = r.user_id
            where q.role = 'player' and not q.banned
              and r.pv = case when (lc -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end
              and r.secs >= coalesce((case when r.pv = 2 then lc -> 'dg' -> r.dungeon -> 'p2' ->> 'lt' else lc -> 'dg' -> r.dungeon ->> 'lt' end)::numeric, 0)
              and exists (select 1 from public.run_firsts f where f.user_id = r.user_id and f.dungeon = r.dungeon and f.diff = r.diff)
              and exists (select 1 from public.clear_records m where m.user_id = p.id and m.dungeon = r.dungeon and m.diff = r.diff)
            order by r.dungeon, r.diff, r.secs, r.at) t where t.user_id = p.id), '[]'::jsonb));
end $$;
revoke execute on function public.char_view(text) from public, anon;
grant execute on function public.char_view(text) to authenticated;
-- @peek-end

-- @friend-begin
-- ───────────────────────── 戰友（2026-12-14 Beta） ─────────────────────────
-- 讓一起打過仗的人留下長期的關係：邀請、接受、拒絕、解除；戰友名單跨裝置保存（這裡的資料表），在線與位置由城鎮頻道即時得知（不輪詢資料庫）。
--   * 戰友是雙向的：一方邀請、另一方接受才成立（friends 一段關係存兩列：我 → 他、他 → 我）。待回覆的邀請在 friend_reqs（st = 'p'）。
--   * 只用語音代號（voice_ids.vid，和聊天、語音、封鎖名單同一個公開代號）指稱別人；不回傳帳號 id、email、登入方式。
--   * 在線狀態不存資料庫：用戶端看城鎮頻道的位置封包（a[26] 聊天金鑰 → chat_who 由伺服器背書的名字與語音代號），比對戰友名單的語音代號。
--     名單只在打開戰友視窗、回到城鎮、收到「有變動」的無內容提示（城鎮頻道 f/<語音代號>）時才向伺服器讀；戰鬥中不讀。
--   * 防騷擾：每天最多送 day 次邀請；待回覆的邀請（送出 out、收到 inc）與戰友人數（max）有上限；被拒絕或被解除後，cool 小時內不能再邀請同一人；
--     對方的封鎖名單（存檔設定 set.blk，和聊天、語音共用）裡有我 → 送不出去（nope）；我封鎖的人送來的邀請不顯示。
--   * 正式站與 Beta 分開：每一列記下站別（env，依請求標頭 x-ol-client，和聊天金鑰同一套），各站只看得到自己的；Beta 只開放給測試帳號與 GM。
--   * 開放範圍：game_config 'friend'.on = { prod, beta }（all／tester／off）；沒有這一列時只有 Beta 站的測試員能用。正式公開＝把 prod 改成 all。
--   * 不涉資產、不發獎勵、沒有親密度；不寫 audit_log（社交關係不是資產）。
insert into public.game_config (k, v) values ('friend', jsonb_build_object(
    'on', jsonb_build_object('prod', 'off', 'beta', 'tester'),
    'max', 50,     -- 戰友人數上限
    'inc', 30,     -- 收到、還沒回覆的邀請上限（超過時別人送不進來）
    'out', 20,     -- 送出、還沒被回覆的邀請上限
    'day', 30,     -- 每天最多送出幾次邀請
    'cool', 72,    -- 被拒絕或被解除戰友後，多少小時內不能再邀請同一人
    'exp', 14      -- 沒有回覆的邀請幾天後失效
)) on conflict (k) do nothing;

create table if not exists public.friends (
    env     text not null,                      -- prod | beta
    user_id uuid not null references auth.users (id) on delete cascade,
    fid     uuid not null references auth.users (id) on delete cascade,
    at      timestamptz not null default now(),
    primary key (env, user_id, fid)
);
create index if not exists friends_fid on public.friends (env, fid);
create table if not exists public.friend_reqs (
    env      text not null,
    from_uid uuid not null references auth.users (id) on delete cascade,
    to_uid   uuid not null references auth.users (id) on delete cascade,
    st       text not null default 'p' check (st in ('p', 'x')), -- p 待回覆；x 被拒絕或被解除（at 起 cool 小時內 from 不能再邀請 to）
    at       timestamptz not null default now(),
    primary key (env, from_uid, to_uid)
);
create index if not exists friend_reqs_to on public.friend_reqs (env, to_uid, st);
create table if not exists public.friend_rl (     -- 每天送出的邀請數（每個帳號一列）
    user_id uuid primary key references auth.users (id) on delete cascade,
    d       date not null default current_date,
    n       integer not null default 0
);
alter table public.friends enable row level security;
alter table public.friend_reqs enable row level security;
alter table public.friend_rl enable row level security;
revoke all on public.friends, public.friend_reqs, public.friend_rl from public, anon, authenticated;

create or replace function public._fr_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'friend'), '{}'::jsonb)
$$;
-- 這個角色在這一站能不能用戰友（沒有設定＝只有 Beta 站的測試員與 GM）
create or replace function public._fr_on(p_role text, p_c jsonb, p_env text) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(case p_c -> 'on' ->> p_env when 'all' then true when 'tester' then p_role in ('tester', 'gm') when 'off' then false end,
                    p_env = 'beta' and p_role in ('tester', 'gm'))
$$;
create or replace function public._fr_num(p_c jsonb, p_k text, p_d integer) returns integer
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p_c -> p_k) = 'number' then greatest(floor((p_c ->> p_k)::numeric)::integer, 0) else p_d end
$$;
-- 帳號的語音代號（公開代號；沒有就建立一個，和 chat_key／voice 同一個公式）
create or replace function public._fr_vid(p_uid uuid) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v text;
begin
    select i.vid into v from public.voice_ids i where i.user_id = p_uid;
    if v is null then
        insert into public.voice_ids (user_id, vid) values (p_uid, 'v' || left(md5(p_uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
        select i.vid into v from public.voice_ids i where i.user_id = p_uid;
    end if;
    return v;
end $$;
-- p_uid 的封鎖名單（存檔設定 set.blk：[[語音代號, 名字], …]）裡有沒有 p_vid
create or replace function public._fr_blk(p_uid uuid, p_vid text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select exists (select 1 from jsonb_array_elements(s.data -> 'set' -> 'blk') e where jsonb_typeof(e) = 'array' and e ->> 0 = p_vid)
                     from public.saves s where s.user_id = p_uid and jsonb_typeof(s.data -> 'set' -> 'blk') = 'array'), false)
$$;
-- 共同的身分檢查：回傳 null（可以用）或 { ok: false, reason }
create or replace function public._fr_gate(p_uid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare p public.profiles;
begin
    if p_uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = p_uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    if not public._fr_on(p.role, public._fr_cfg(), public._chat_env()) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    return null;
end $$;
-- 兩個帳號依固定順序上鎖（同一對同時操作時排隊；人數上限才準）
create or replace function public._fr_lock(a uuid, b uuid) returns void
language plpgsql volatile set search_path = '' as $$
begin
    perform pg_advisory_xact_lock(hashtextextended('fr:' || least(a, b)::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('fr:' || greatest(a, b)::text, 0));
end $$;
-- 成為戰友（呼叫前已上鎖）：雙方都還有空位才成立；兩個方向的邀請一起清掉
create or replace function public._fr_make(p_me uuid, p_you uuid, p_env text, p_c jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare mx integer := public._fr_num(p_c, 'max', 50);
begin
    if exists (select 1 from public.friends f where f.env = p_env and f.user_id = p_me and f.fid = p_you) then return null; end if;
    if (select count(*) from public.friends f where f.env = p_env and f.user_id = p_me) >= mx then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    if (select count(*) from public.friends f where f.env = p_env and f.user_id = p_you) >= mx then return jsonb_build_object('ok', false, 'reason', 'tfull'); end if;
    insert into public.friends (env, user_id, fid) values (p_env, p_me, p_you), (p_env, p_you, p_me) on conflict do nothing;
    delete from public.friend_reqs r where r.env = p_env and ((r.from_uid = p_me and r.to_uid = p_you) or (r.from_uid = p_you and r.to_uid = p_me));
    return null;
end $$;

-- 戰友名單：{ ok, me 自己的語音代號, max, fr: [[語音代號, 名字, 職業, JOB 等級, 最後上線（毫秒，到分）]], inc: [[語音代號, 名字, 職業, JOB 等級, 送出時間]], out: [[語音代號, 名字, 送出時間]] }
--   或 { ok: false, reason: banned | noname | off }。只讀。停權的人不出現；我封鎖的人送來的邀請不出現。
create or replace function public.friend_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    ex  interval;
    bl  jsonb;
begin
    if g is not null then return g; end if;
    ex := make_interval(days => public._fr_num(c, 'exp', 14));
    select case when jsonb_typeof(s.data -> 'set' -> 'blk') = 'array' then s.data -> 'set' -> 'blk' end into bl from public.saves s where s.user_id = uid;
    bl := coalesce(bl, '[]'::jsonb);
    return jsonb_build_object('ok', true, 'max', public._fr_num(c, 'max', 50),
        'me', (select i.vid from public.voice_ids i where i.user_id = uid),
        'fr', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, coalesce(sv.cl, 'knight'), coalesce(sv.lv, 1),
                    floor(extract(epoch from date_trunc('minute', greatest(p.last_seen, (select max(k.at) from public.chat_keys k where k.user_id = f.fid and k.env = ev)))) * 1000)::bigint)
                order by p.name)
            from public.friends f join public.profiles p on p.id = f.fid join public.voice_ids i on i.user_id = f.fid
            left join lateral (select case when coalesce(s.data ->> 'cls', '') ~ '^[a-z_]{1,16}$' then s.data ->> 'cls' end as cl,
                    case when jsonb_typeof(s.data -> 'job' -> (s.data ->> 'cls') -> 'lv') = 'number' then least(greatest(floor((s.data -> 'job' -> (s.data ->> 'cls') ->> 'lv')::numeric)::integer, 1), 99) end as lv
                from public.saves s where s.user_id = f.fid) sv on true
            where f.env = ev and f.user_id = uid and not p.banned and coalesce(p.name, '') <> ''), '[]'::jsonb),
        'inc', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, coalesce(sv.cl, 'knight'), coalesce(sv.lv, 1), floor(extract(epoch from r.at) * 1000)::bigint) order by r.at desc)
            from public.friend_reqs r join public.profiles p on p.id = r.from_uid join public.voice_ids i on i.user_id = r.from_uid
            left join lateral (select case when coalesce(s.data ->> 'cls', '') ~ '^[a-z_]{1,16}$' then s.data ->> 'cls' end as cl,
                    case when jsonb_typeof(s.data -> 'job' -> (s.data ->> 'cls') -> 'lv') = 'number' then least(greatest(floor((s.data -> 'job' -> (s.data ->> 'cls') ->> 'lv')::numeric)::integer, 1), 99) end as lv
                from public.saves s where s.user_id = r.from_uid) sv on true
            where r.env = ev and r.to_uid = uid and r.st = 'p' and r.at > now() - ex and not p.banned and coalesce(p.name, '') <> ''
              and not exists (select 1 from jsonb_array_elements(bl) e where jsonb_typeof(e) = 'array' and e ->> 0 = i.vid)), '[]'::jsonb),
        'out', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, floor(extract(epoch from r.at) * 1000)::bigint) order by r.at desc)
            from public.friend_reqs r join public.profiles p on p.id = r.to_uid join public.voice_ids i on i.user_id = r.to_uid
            where r.env = ev and r.from_uid = uid and r.st = 'p' and r.at > now() - ex and not p.banned and coalesce(p.name, '') <> ''), '[]'::jsonb));
end $$;

-- 邀請成為戰友（依角色名稱；入口的名字都來自伺服器：聊天與城鎮＝chat_who、勇者榜＝rank_get、團本＝raid_members、勇者資訊＝char_view）。
--   對方剛好也邀請過我 → 直接成為戰友（st = friend）。
-- 回傳 { ok, st: sent | friend, v 對方的語音代號, n 名字 } 或 { ok: false, reason:
--   banned | noname | off | gone（找不到、停權、這一站不能用）| self | blocked（我封鎖了他）| nope（對方不接受）| wait（cool 小時內被拒絕或解除過）|
--   full（我的戰友滿了）| tfull（對方的戰友或待回覆邀請滿了）| outfull（我送出的邀請太多）| many（今天送太多次） }
create or replace function public.friend_req(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    p   public.profiles;
    r   public.friend_reqs;
    mv  text;
    tv  text;
    x   jsonb;
    k   integer;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_name is null or char_length(btrim(p_name)) not between 1 and 20 then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into p from public.profiles q where lower(q.name) = lower(btrim(p_name));
    if not found or p.banned or not public._fr_on(p.role, c, ev) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if p.id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform public._fr_lock(uid, p.id);
    mv := public._fr_vid(uid); tv := public._fr_vid(p.id);
    if exists (select 1 from public.friends f where f.env = ev and f.user_id = uid and f.fid = p.id) then return jsonb_build_object('ok', true, 'st', 'friend', 'v', tv, 'n', p.name); end if;
    if public._fr_blk(uid, tv) then return jsonb_build_object('ok', false, 'reason', 'blocked'); end if;
    if public._fr_blk(p.id, mv) then return jsonb_build_object('ok', false, 'reason', 'nope'); end if;
    -- 順便清掉這兩個人過期的邀請與冷卻
    delete from public.friend_reqs q where q.env = ev and (q.from_uid in (uid, p.id) or q.to_uid in (uid, p.id))
        and ((q.st = 'p' and q.at < now() - make_interval(days => public._fr_num(c, 'exp', 14))) or (q.st = 'x' and q.at < now() - make_interval(hours => public._fr_num(c, 'cool', 72))));
    -- 對方也邀請過我：直接成為戰友
    if exists (select 1 from public.friend_reqs q where q.env = ev and q.from_uid = p.id and q.to_uid = uid and q.st = 'p') then
        x := public._fr_make(uid, p.id, ev, c);
        if x is not null then return x; end if;
        return jsonb_build_object('ok', true, 'st', 'friend', 'v', tv, 'n', p.name);
    end if;
    select * into r from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = p.id;
    if found and r.st = 'p' then return jsonb_build_object('ok', true, 'st', 'sent', 'v', tv, 'n', p.name); end if; -- 已經送過（重送不重複計算）
    if found and r.st = 'x' then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
    if (select count(*) from public.friends f where f.env = ev and f.user_id = uid) >= public._fr_num(c, 'max', 50) then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    if (select count(*) from public.friends f where f.env = ev and f.user_id = p.id) >= public._fr_num(c, 'max', 50)
       or (select count(*) from public.friend_reqs q where q.env = ev and q.to_uid = p.id and q.st = 'p') >= public._fr_num(c, 'inc', 30) then
        return jsonb_build_object('ok', false, 'reason', 'tfull');
    end if;
    if (select count(*) from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.st = 'p') >= public._fr_num(c, 'out', 20) then return jsonb_build_object('ok', false, 'reason', 'outfull'); end if;
    insert into public.friend_rl as l (user_id, d, n) values (uid, current_date, 1)
        on conflict (user_id) do update set d = current_date, n = case when l.d = current_date then l.n + 1 else 1 end
        returning l.n into k;
    if k > public._fr_num(c, 'day', 30) then
        update public.friend_rl l set n = l.n - 1 where l.user_id = uid; -- 沒送出的不算
        return jsonb_build_object('ok', false, 'reason', 'many');
    end if;
    insert into public.friend_reqs (env, from_uid, to_uid, st, at) values (ev, uid, p.id, 'p', now());
    return jsonb_build_object('ok', true, 'st', 'sent', 'v', tv, 'n', p.name);
end $$;

-- 回覆與管理：p_vid 對方的語音代號、p_op = yes（接受他的邀請）| no（拒絕）| del（解除戰友）| cancel（收回我送出的邀請）。
-- 回傳最新的 friend_list()（加上 st：friend | none）；或 { ok: false, reason: banned | noname | off | bad | gone（沒有這份邀請／這個人）| full | tfull }
--   拒絕與解除：對方 cool 小時內不能再邀請我（被解除的一方不會因為重送邀請一直打擾對方）。
create or replace function public.friend_act(p_vid text, p_op text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    tu  uuid;
    x   jsonb;
    st  text := 'none';
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if coalesce(p_vid, '') !~ '^v[0-9a-f]{15}$' or coalesce(p_op, '') not in ('yes', 'no', 'del', 'cancel') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select i.user_id into tu from public.voice_ids i where i.vid = p_vid;
    if tu is null or tu = uid then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._fr_lock(uid, tu);
    if p_op = 'yes' then
        if not exists (select 1 from public.friend_reqs q where q.env = ev and q.from_uid = tu and q.to_uid = uid and q.st = 'p'
                       and q.at > now() - make_interval(days => public._fr_num(c, 'exp', 14))) then
            if exists (select 1 from public.friends f where f.env = ev and f.user_id = uid and f.fid = tu) then st := 'friend';
            else return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
        else
            if not exists (select 1 from public.profiles q where q.id = tu and not q.banned) or public._fr_blk(tu, public._fr_vid(uid)) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
            x := public._fr_make(uid, tu, ev, c);
            if x is not null then return x; end if;
            st := 'friend';
        end if;
    elsif p_op = 'no' then
        update public.friend_reqs q set st = 'x', at = now() where q.env = ev and q.from_uid = tu and q.to_uid = uid and q.st = 'p';
    elsif p_op = 'del' then
        delete from public.friends f where f.env = ev and ((f.user_id = uid and f.fid = tu) or (f.user_id = tu and f.fid = uid));
        delete from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = tu;
        insert into public.friend_reqs as q (env, from_uid, to_uid, st, at) values (ev, tu, uid, 'x', now())
            on conflict (env, from_uid, to_uid) do update set st = 'x', at = now();
    else -- cancel
        delete from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = tu and q.st = 'p';
    end if;
    return public.friend_list() || jsonb_build_object('st', st);
end $$;

revoke execute on function public._fr_cfg(), public._fr_on(text, jsonb, text), public._fr_num(jsonb, text, integer), public._fr_vid(uuid), public._fr_blk(uuid, text),
    public._fr_gate(uuid), public._fr_lock(uuid, uuid), public._fr_make(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.friend_list(), public.friend_req(text), public.friend_act(text, text) from public, anon;
grant execute on function public.friend_list(), public.friend_req(text), public.friend_act(text, text) to authenticated;
-- @friend-end

-- @ng-begin
-- ───────────────────────── 命危・死騎降臨（v1.18.1：新手第一次普通通關的保護） ─────────────────────────
-- 帳號還沒有任何普通難度的首次通關時，出征普通副本的那一場有「死騎降臨」的資格：角色快倒下時，死亡騎士的力量降臨救下他（用戶端演出，見 game.js 的 ngGo）。
--   * 資格只由伺服器在開場時決定（ng_roll）：帳號沒有普通難度的首次通關（run_firsts diff 0，或存檔裡的通關數）、這一場是普通難度、不是測試場次、開場 2 分鐘內才問。
--     以帳號為單位：換職業、換裝置、訪客綁定 Google 都是同一個帳號，不會重新拿到資格；通關後（run_firsts 有紀錄）永久結束。
--   * 濫用上限：真的降臨過（ng = 2）的場次每個帳號最多 max 場（預設 3），之後的場次沒有資格——反覆半途離開不能無限拿到保護。
--   * 這一場的戰利品、金幣、JOB 經驗照一般規則結算（保護只是不讓角色倒下，不加任何收益）；
--     有資格的場次不寫通關秒數紀錄（submit_clear 跳過，最快通關與資產監控不受影響）。
--   * 降臨時用戶端登記一次（ng_fire，不等回覆、不擋戰鬥、沒有全服廣播）。戰鬥在用戶端執行，伺服器只保證資格與次數。
--   * 設定 game_config 'ng'：on（正式站／Beta 各自 off／tester／all）、max、form（變身）、secs（第一次降臨的秒數）、re（之後每次再臨的秒數）。
alter table public.runs add column if not exists ng smallint not null default 0; -- 0 沒有資格／1 有資格／2 死騎降臨過
insert into public.game_config (k, v) values ('ng', '{"on":{"prod":"off","beta":"all"},"max":3,"form":"dk","secs":90,"re":30}'::jsonb) on conflict (k) do nothing;
create or replace function public._ng_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'ng'), '{}'::jsonb)
$$;

-- 出征後呼叫一次。回傳 { ok: true, ng: { f 變身, secs, re } | null } 或 { ok: false, reason: banned | off | norun }
create or replace function public.ng_roll(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._ng_cfg();
    r   public.runs;
    sv  jsonb;
    f   text := coalesce(nullif(c ->> 'form', ''), 'dk');
    res jsonb;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    res := jsonb_build_object('ok', true, 'ng', jsonb_build_object('f', f, 'secs', least(greatest(coalesce((c ->> 'secs')::integer, 90), 30), 180), 're', least(greatest(coalesce((c ->> 're')::integer, 30), 10), 90)));
    if r.ng > 0 then return res; end if; -- 同一場重問（網路重送）：同樣的答案
    if r.diff <> 0 or r.started_at < now() - interval '2 minutes' then return jsonb_build_object('ok', true, 'ng', null); end if;
    if exists (select 1 from public.run_firsts x where x.user_id = uid and x.diff = 0) then return jsonb_build_object('ok', true, 'ng', null); end if;
    select s.data into sv from public.saves s where s.user_id = uid;
    if exists (select 1 from jsonb_each(case when jsonb_typeof(sv -> 'dg') = 'object' then sv -> 'dg' else '{}'::jsonb end) e
               where jsonb_typeof(e.value) = 'object' and jsonb_typeof(e.value -> 'clear') = 'number' and (e.value ->> 'clear')::numeric > 0) then
        return jsonb_build_object('ok', true, 'ng', null); -- 存檔裡已經有通關（首次通關紀錄之前的老玩家）
    end if;
    if (select count(*) from public.runs x where x.user_id = uid and x.ng = 2) >= greatest(coalesce((c ->> 'max')::integer, 3), 0) then return jsonb_build_object('ok', true, 'ng', null); end if;
    update public.runs set ng = 1 where id = p_run;
    return res;
end $$;

-- 降臨的當下登記一次（重送無害）。回傳 { ok: true } 或 { ok: false, reason: none }
create or replace function public.ng_fire(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.runs;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found or r.ng = 0 then
        if found then perform public._flag(uid, 'ng_forge', 2, public._today(), jsonb_build_object('run', p_run)); end if; -- 沒有資格的場次要求登記：正常的用戶端不會發生
        return jsonb_build_object('ok', false, 'reason', 'none');
    end if;
    if r.ng = 1 then update public.runs set ng = 2 where id = p_run; end if;
    return jsonb_build_object('ok', true);
end $$;

revoke execute on function public._ng_cfg() from public, anon, authenticated;
revoke execute on function public.ng_roll(uuid), public.ng_fire(uuid, integer) from public, anon;
grant execute on function public.ng_roll(uuid), public.ng_fire(uuid, integer) to authenticated;
-- @ng-end

-- @backup-begin
-- ───────────────────────── 資料庫外備份（待辦 T-B22，2026-12-14） ─────────────────────────
-- 備份程式在 VPS（tools/backup/oldland-backup.sh），每天用 pg_dump 備份整個資料庫、在拋棄式容器實際還原檢查、age 加密後存在 VPS。
-- 資料庫這邊只負責三件事：
--   1. 專用角色 oldland_backup：只能讀（pg_read_all_data＋bypassrls，pg_dump 需要），另外只能呼叫 ops_backup_report。
--      密碼不寫在這裡（公開 repo）：VPS 的安裝程式產生密碼，只把 SCRAM 驗證碼（不是密碼）交給資料庫設定。
--   2. ops_backups：每一次備份的結果（大小、耗時、sha256、筆數比對），失敗＝營運事件中心的緊急事件。
--   3. _backup_watch（pg_cron 每小時）：超過 26 小時沒有成功的備份（VPS 停擺、cron 沒跑、連不上）＝緊急事件；
--      備份事件透過 _ops_notify_push 送到 Telegram Bot 私訊（Vault 的 ops_notify_telegram；沒設定就只留在事件中心）。
--   2026-12-14 改版：通知管道統一為 Telegram（取消 Discord）；完整性驗證失敗分開成 backup:verify；
--      失敗或逾時之後第一次成功＝「恢復正常」通知，並把相關事件自動結案（紀錄留在事件中心，加註）；
--      送出後檢查 Telegram 的回應（pg_net），沒送到就標成 failed、之後重送（最多 8 次）。成功的備份不推播。
-- 不改任何玩家資料、遊戲規則或用戶端。重複執行沒關係。還原檔：patch-backup-rollback.sql。

create table if not exists public.ops_backups (
    id       bigint generated always as identity primary key,
    at       timestamptz not null default now(),
    kind     text not null default 'daily',      -- daily｜pre（版本更新前）｜drill（還原演練）｜manual
    ok       boolean not null,
    label    text,
    host     text,
    bytes    bigint,                              -- 加密後的檔案大小
    total_s  numeric,                             -- 整次耗時（秒）
    sha256   text,                                -- 加密檔的 sha256
    detail   jsonb                                -- manifest（筆數比對、各步驟耗時）或失敗原因；不含玩家資料
);
create index if not exists ops_backups_at on public.ops_backups (at desc);
alter table public.ops_backups enable row level security;
revoke all on public.ops_backups from anon, authenticated;
-- 通知送出時 pg_net 的請求編號（下一輪檢查 Telegram 有沒有真的收下）
alter table public.ops_events add column if not exists nreq bigint;

-- 備份程式回報結果（只有 oldland_backup 能呼叫）。p = manifest：{ ok, kind, label, host, bytes, sha256, total_s, … } 或 { ok: false, step, err }
create or replace function public.ops_backup_report(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    ok  boolean := coalesce((p ->> 'ok')::boolean, false);
    k   text := case when p ->> 'kind' in ('daily', 'pre', 'drill', 'manual') then p ->> 'kind' else 'manual' end;
    rid bigint;
begin
    if jsonb_typeof(p) <> 'object' or octet_length(p::text) > 20000 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    insert into public.ops_backups (kind, ok, label, host, bytes, total_s, sha256, detail)
        values (k, ok, left(p ->> 'label', 40), left(p ->> 'host', 40),
                case when p ->> 'bytes' ~ '^\d{1,15}$' then (p ->> 'bytes')::bigint end,
                case when p ->> 'total_s' ~ '^\d{1,7}(\.\d+)?$' then (p ->> 'total_s')::numeric end,
                case when p ->> 'sha256' ~ '^[0-9a-f]{64}$' then p ->> 'sha256' end, p)
        returning id into rid;
    if not ok then
        if p ->> 'step' in ('toc', 'verify_restore') then        -- 備份檔做出來了，但完整性檢查沒過（缺表、還原錯誤、筆數不符）
            perform public._event('backup', 4, '資料庫外備份完整性驗證失敗', jsonb_build_object('id', rid, 'kind', k, 'host', p ->> 'host', 'step', p ->> 'step', 'err', left(p ->> 'err', 400)),
                                  'backup:verify', 'urgent', 'all', 'tool');
        else
            perform public._event('backup', 4, '資料庫外備份失敗', jsonb_build_object('id', rid, 'kind', k, 'host', p ->> 'host', 'step', p ->> 'step', 'err', left(p ->> 'err', 400)),
                                  'backup:fail', 'urgent', 'all', 'tool');
        end if;
        perform public._ops_notify_push();
    elsif k in ('daily', 'pre') then
        perform public._backup_recover(rid, k, p ->> 'host');
    end if;
    delete from public.ops_backups where at < now() - interval '400 days';
    return jsonb_build_object('ok', true, 'id', rid);
end $$;

-- 每小時：已經開始備份（表裡有紀錄）之後，超過 26 小時沒有成功的每日／版本前備份 → 緊急事件（同一個 dkey 合併；通知最多每 6 小時重送一次，見 _event）
create or replace function public._backup_watch() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    last timestamptz;
    late boolean := false;
begin
    if exists (select 1 from public.ops_backups) then
        select max(b.at) into last from public.ops_backups b where b.ok and b.kind in ('daily', 'pre');
        if last is null or last < now() - interval '26 hours' then
            late := true;
            perform public._event('backup', 4, '資料庫外備份逾時：超過 26 小時沒有成功的備份',
                                  jsonb_build_object('last_ok', last, 'checked', now()), 'backup:stale', 'urgent', 'all', 'system');
        end if;
    end if;
    perform public._ops_notify_push();                 -- 也會檢查上一輪送出的有沒有真的送到
    return jsonb_build_object('late', late, 'last_ok', last);
end $$;

-- 失敗、驗證失敗或逾時之後的第一次成功備份：送一則「恢復正常」，把還開著的備份事件自動結案（紀錄留著，加註）。
-- 只有之前真的送出過警報時才推播恢復（沒推播過的失敗，恢復也不吵人）；結案時把待送的舊警報取消，之後再失敗會重新通知。
create or replace function public._backup_recover(p_id bigint, p_kind text, p_host text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    keys   jsonb;
    alerted boolean;
    eid    bigint;
begin
    select jsonb_agg(e.dkey order by e.id), bool_or(e.nsent_at is not null) into keys, alerted
      from public.ops_events e where e.kind = 'backup' and e.dkey in ('backup:fail', 'backup:verify', 'backup:stale') and e.state <> 'closed';
    if keys is null then return false; end if;
    eid := public._event('backup', 1, '資料庫外備份恢復正常', jsonb_build_object('id', p_id, 'kind', p_kind, 'host', p_host, 'resolved', keys),
                         'backup:ok:' || p_id, case when alerted then 'urgent' else 'none' end, 'all', 'tool');
    update public.ops_events e set state = 'closed', handled_at = now(),
           note = left(coalesce(e.note || ' ／ ', '') || '自動結案：' || to_char(now() at time zone 'Asia/Taipei', 'MM-DD HH24:MI') || ' 台灣時間備份成功（ops_backups #' || p_id || '）', 500),
           nstate = 'none', ntries = 0     -- 待送的舊警報取消；之後再失敗會重新通知（不受 6 小時合併影響）；nsent_at 留著當紀錄
     where e.kind = 'backup' and e.dkey in ('backup:fail', 'backup:verify', 'backup:stale') and e.state <> 'closed';
    perform public._ops_notify_push();
    update public.ops_events set state = 'closed', handled_at = now(), note = '自動：恢復通知' where id = eid;
    return true;
end $$;

-- Telegram 的 Bot token 與 chat id（Vault 的 ops_notify_telegram ＝「token|chat id」；經營者自己在儀表板輸入，不進程式碼）。格式不對＝沒設定。
create or replace function public._ops_tg() returns text
language plpgsql stable security definer set search_path = '' as $$
declare tg text;
begin
    begin
        execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 order by created_at desc limit 1' into tg using 'ops_notify_telegram';
    exception when others then return null;
    end;
    tg := btrim(coalesce(tg, ''));
    return case when tg ~ '^[0-9]{5,15}:[A-Za-z0-9_-]{30,}\|-?[0-9]{3,20}$' then tg end;
end $$;

-- 送一則 Telegram 私訊（pg_net，交易結束後才真的送出）。回傳 pg_net 的請求編號；沒設定或沒有 pg_net 回傳 null。
-- 多套資料庫共用同一個 Telegram（2026-12-16 起）：game_config 'env_name'（例："OLDLAND 公開測試服"）取代訊息裡第一個「OLDLAND」，
--   一眼看出是哪一套伺服器；沒有這個設定（內測服）＝照舊。
create or replace function public._ops_tg_send(p_text text) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
    tg  text := public._ops_tg();
    req bigint;
    nm  text := left(btrim((select gc.v #>> '{}' from public.game_config gc where gc.k = 'env_name' and jsonb_typeof(gc.v) = 'string')), 40);
begin
    if tg is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return null; end if;
    if coalesce(nm, '') <> '' and strpos(p_text, 'OLDLAND') > 0 then p_text := overlay(p_text placing nm from strpos(p_text, 'OLDLAND') for 7); end if;
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 8000)' into req
        using 'https://api.telegram.org/bot' || split_part(tg, '|', 1) || '/sendMessage',
              jsonb_build_object('chat_id', split_part(tg, '|', 2), 'text', left(p_text, 3500), 'disable_web_page_preview', true),
              jsonb_build_object('Content-Type', 'application/json');
    return req;
end $$;

-- 把待送的備份事件送到 Telegram。先檢查上一輪送出的回應：Telegram 沒回 2xx（token 錯、對方封鎖 bot、逾時）→ 標成 failed，這一輪重送（最多 8 次）。
-- 沒設定 Telegram：事件留在事件中心（待送），每日營運檢查會列在最上面。送 kind = 'backup'，以及 v1.18.3 起的安全異常 kind = 'security'（只送 urgent）；其他營運異常在 T-B28。
create or replace function public._ops_notify_push() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    e   record;
    msg text;
    req bigint;
    n   integer := 0;
    tw  text;
    sq  integer;
begin
    if to_regclass('net._http_response') is not null then
        execute $q$
            update public.ops_events x set nstate = 'failed',
                   nerr = left(coalesce('HTTP ' || r.status_code, '') || coalesce(' ' || r.error_msg, '') || case when r.timed_out then ' timeout' else '' end, 200)
              from net._http_response r
             where x.nstate = 'sent' and x.nreq = r.id and (r.status_code is null or r.status_code not between 200 and 299)
        $q$;
    end if;
    if public._ops_tg() is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return 0; end if;
    -- v1.18.3：安全異常（kind = 'security'，_sec_event）也推播；只推 urgent，每小時最多 6 則（大量帳號同時觸發時不洗版，其餘留在事件中心，下一輪再送）
    sq := greatest(6 - (select count(*) from public.ops_events x where x.kind = 'security' and x.nsent_at > now() - interval '1 hour')::integer, 0);
    for e in select x.id, x.kind, x.dkey, x.title, x.detail, x.n, x.last_at, x.state from public.ops_events x
             where ((x.kind = 'backup' and x.notify <> 'none') or (x.kind = 'security' and x.notify = 'urgent')) and x.state <> 'closed'
               and (x.nstate = 'pending' or (x.nstate = 'failed' and x.ntries < 8)) order by x.id limit 5 loop
        tw := to_char(e.last_at at time zone 'Asia/Taipei', 'MM-DD HH24:MI');
        if e.kind = 'security' then
            if sq <= 0 then continue; end if;
            sq := sq - 1;
            msg := '🚨 OLDLAND 安全警示：' || e.title
                || E'\n時間：' || tw || '（台灣）'
                || case when e.n > 1 then E'\n累計：第 ' || e.n || ' 次（同一帳號同一天合併）' else '' end
                || coalesce(E'\n玩家：' || (e.detail ->> 'name'), '') || coalesce('（' || left(e.detail ->> 'uid', 8) || '）', '')
                || coalesce(E'\n站別：' || (e.detail ->> 'ch'), '')
                || coalesce(E'\n摘要：' || left(e.detail ->> 'msg', 300), '')
                || E'\n處理：營運管理 → 事件中心（安全）。只是異常紀錄，不代表已確認作弊；處分由經營者決定。';
            req := public._ops_tg_send(msg);
            update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = e.id;
            n := n + 1;
            continue;
        end if;
        msg := case when e.dkey like 'backup:ok:%' then '🟢 ' when e.dkey = 'backup:stale' then '🟠 ' else '🔴 ' end || 'OLDLAND ' || e.title
            || E'\n時間：' || tw || '（台灣）'
            || case when e.n > 1 then E'\n累計：第 ' || e.n || ' 次' else '' end
            || coalesce(E'\n步驟：' || (e.detail ->> 'step'), '')
            || coalesce(E'\n原因：' || left(e.detail ->> 'err', 300), '')
            || case when e.dkey = 'backup:stale' then E'\n最後一次成功：' || coalesce(to_char((e.detail ->> 'last_ok')::timestamptz at time zone 'Asia/Taipei', 'MM-DD HH24:MI') || '（台灣）', '沒有紀錄') else '' end
            || case when e.dkey like 'backup:ok:%' then E'\n已自動結案：' || coalesce((select string_agg(case v when 'backup:fail' then '備份失敗' when 'backup:verify' then '完整性驗證失敗' else '逾時' end, '、')
                                                                          from jsonb_array_elements_text(e.detail -> 'resolved') v), '')
                    else E'\n處理：營運管理 → 事件中心；VPS 紀錄 /var/log/oldland-backup.log' end;
        req := public._ops_tg_send(msg);
        update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = e.id;
        n := n + 1;
    end loop;
    return n;
end $$;

-- 經營者手動測試（SQL Editor：select public._ops_notify_test();）：送一則測試私訊，回傳 pg_net 請求編號。
-- 幾秒後看結果（只看狀態碼，不要把回應內容貼出來）：select status_code, timed_out, error_msg from net._http_response where id = <編號>;
create or replace function public._ops_notify_test() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare req bigint;
begin
    if public._ops_tg() is null then return jsonb_build_object('ok', false, 'reason', 'Vault 沒有 ops_notify_telegram，或格式不是「token|chat id」'); end if;
    req := public._ops_tg_send('🔔 OLDLAND 營運通知測試（資料庫端）' || E'\n時間：' || to_char(now() at time zone 'Asia/Taipei', 'MM-DD HH24:MI:SS') || '（台灣）'
                               || E'\n收到這則＝資料庫的逾時監控與恢復通知可以送到這裡。');
    return jsonb_build_object('ok', req is not null, 'req', req);
end $$;

revoke execute on function public.ops_backup_report(jsonb), public._backup_watch(), public._ops_notify_push(), public._backup_recover(bigint, text, text),
    public._ops_tg(), public._ops_tg_send(text), public._ops_notify_test() from public, anon, authenticated;

-- 專用備份角色（密碼另外設定：VPS 安裝程式產生的 SCRAM 驗證碼）。沒有權限建立角色的環境（本機測試資料庫）就略過。
do $b$
begin
    if not exists (select 1 from pg_roles where rolname = 'oldland_backup') then
        create role oldland_backup login bypassrls connection limit 3;
    end if;
    alter role oldland_backup set statement_timeout = '20min';
    alter role oldland_backup set idle_in_transaction_session_timeout = '5min';
    if exists (select 1 from pg_roles where rolname = 'pg_read_all_data') then
        grant pg_read_all_data to oldland_backup;
    end if;
    grant usage on schema public to oldland_backup;
    grant execute on function public.ops_backup_report(jsonb) to oldland_backup;
exception when insufficient_privilege then
    raise notice '沒有權限建立備份角色（本機測試環境）：略過';
end $b$;

-- 每小時檢查一次（pg_cron；沒有 pg_cron 的環境略過）。同名排程會覆蓋。
do $c$
begin
    if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
        create extension if not exists pg_cron;
        perform cron.schedule('backup-watch', '7 * * * *', 'select public._backup_watch()');
    end if;
end $c$;
-- @backup-end

-- @sec1183-begin ───────────────────────── v1.18.3 對外封測前安全稽核（2026-12-15） ─────────────────────────
-- 報告：AI自我開發/安全稽核/。這一段放這次新增的內部函式與權限修正；改到既有函式的地方直接改原本的定義。

-- 安全異常事件（內部）：kind = 'security'，同一種異常＋同一個帳號＋同一天合併成一筆（dkey），進事件中心；
--   正式站（或非測試身分）的重要異常推播到營運警報 Telegram（_ops_notify_push，6 小時合併；每小時最多 6 則，超過的留在事件中心下一輪再送）。
--   測試帳號／GM 在 Beta 的異常只進事件中心（測試玩家測漏洞不洗版）。寫入或推播失敗不影響玩家的請求；不自動封鎖、不回收（準則〈二〉：異常只記錄給 GM 判讀）。
--   p_type：raid_dmg（團本回報傷害不合理）、raid_fast（團本討伐快得不合理）、gm_deny（非 GM 呼叫營運函式）… 見報告〈安全事件〉。
create or replace function public._sec_event(p_type text, p_uid uuid, p_title text, p_detail jsonb, p_sev integer default 3) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
    ch  text := coalesce(public._client() ->> 'ch', 'prod');
    rl  text := (select p.role from public.profiles p where p.id = p_uid);
    nt  text := case when ch = 'beta' and rl in ('tester', 'gm') then 'digest' else 'urgent' end;
    eid bigint;
begin
    begin
        eid := public._event('security', p_sev, left(p_title, 120),
            coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('type', p_type, 'uid', p_uid, 'ch', ch, 'role', coalesce(rl, '?'),
                'name', (select p.name from public.profiles p where p.id = p_uid)),
            'sec:' || p_type || ':' || coalesce(p_uid::text, '-') || ':' || to_char(now() at time zone 'Asia/Taipei', 'YYYYMMDD'),
            nt, case when ch = 'beta' then 'beta' else 'prod' end, 'system');
        if nt = 'urgent' then perform public._ops_notify_push(); end if;
    exception when others then null;
    end;
    return eid;
end $$;
revoke execute on function public._sec_event(text, uuid, text, jsonb, integer) from public, anon, authenticated;

-- 內部函式不對外（Supabase 的預設權限會明確授權給 anon／authenticated，只 revoke from public, anon 不夠；PostgREST 也不擋底線開頭的名稱）
revoke execute on function public._staff() from public, anon, authenticated; -- 定義在 _rs_stale 前面（_rs_lock 用到它）
revoke execute on function public._backup_save(uuid, text), public._enh_clamp(jsonb, jsonb) from public, anon, authenticated;
-- 舊版訪客移植系統（v1.0.6，schema.sql 已經沒有；正式服殘留，T-A07）：撤銷執行權限，表與紀錄保留
do $l$
begin
    if to_regprocedure('public.legacy_submit(jsonb)') is not null then revoke execute on function public.legacy_submit(jsonb) from public, anon, authenticated; end if;
    if to_regprocedure('public.gm_legacy_list(text)') is not null then revoke execute on function public.gm_legacy_list(text) from public, anon, authenticated; end if;
    if to_regprocedure('public.gm_legacy_get(bigint)') is not null then revoke execute on function public.gm_legacy_get(bigint) from public, anon, authenticated; end if;
    if to_regprocedure('public.gm_legacy_decide(bigint, boolean, text, text)') is not null then revoke execute on function public.gm_legacy_decide(bigint, boolean, text, text) from public, anon, authenticated; end if;
end $l$;
-- 存檔確定寫入前（save_put）：最後要寫入的存檔 p_new 上的破碎精華／祝福強化石比雲端 p_old 少多少（_bl_keep 放不回背包的部分），就寄多少。
-- 只在寫入的那條路徑呼叫，所以被拒收的存檔不會寄信；_save_guard 退回雲端版本時兩邊一樣多，也不會寄。
create or replace function public._bl_owe(p_uid uuid, p_new jsonb, p_old jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    k  text;
    n0 integer;
    n1 integer;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(p_new) <> 'object' then return; end if;
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7', 'wbchest'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(p_new) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        insert into public.mails (user_id, to_name, sender, title, body, items)
        values (p_uid, p_new ->> 'name', case when k in ('mcard', 'mcard7', 'wbchest') then '奧蘭德營運團隊' else '鐵匠葛倫' end,
                case when k in ('mcard', 'mcard7') then '代為保管的冒險者月卡' when k = 'wbchest' then '血月古龍狩獵寶箱（代為保管）' else '代為保管的強化材料' end,
                case when k in ('mcard', 'mcard7') then '背包放不下的冒險者月卡先替你保管在這裡，記得領取。' when k = 'wbchest' then '背包放不下的血月古龍狩獵寶箱先替你保管在這裡。這封信沒有領取期限。' else '背包放不下的強化材料先替你保管在這裡，記得領取。' end, jsonb_build_array(jsonb_build_object('k', k, 'n', n0 - n1)));
    end loop;
end $$;
revoke execute on function public._bl_owe(uuid, jsonb, jsonb) from public, anon, authenticated;
-- 團本封包簽章（v1.18.3）：Beta 站的團本要求用戶端版本 ≥ 227（同一隊都用簽章協定）。正式站在發布時另外提高 cv.prod（release-1183.sql）
update public.game_config set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || '{"beta":227}'::jsonb)
 where k = 'raid' and coalesce((v -> 'cv' ->> 'beta')::integer, 0) < 227;
-- 副本場次被同一個帳號的新場次取代的時間（run_start 寫入；見 run_start、_run_drop、_run_finish）
alter table public.runs add column if not exists sup timestamptz;
-- @sec1183-end

-- @opsdata-begin ───────────────────────── 營運數據接口 v1（2026-12-15，研發部 → AI 營運部；營運部 OPS-001／行銷部 XD-004） ─────────────────────────
-- 交付報告：AI自我開發/營運數據接口/。營運部原稿：oldland-operations/contracts/rnd/patch-ops-data-v1.proposed.sql（研發部審閱後改寫，差異記在報告）。
-- 三件事：A. 玩家來源歸因（profiles.ref／utm／ref_at＋account_ref）　B. 每日登入紀錄（seen_day，account_bootstrap 寫入）
--   C. 營運部取數的 HTTPS 接口 ops_api（2026-12-15 改版：不建立能直接登入資料庫的角色——平台擴充套件對 PUBLIC 開放的權限，任何可登入的角色都會拿到）
-- 不改任何玩家的存檔、資產、裝備、帳號；既有帳號的歸因欄位維持 null（不回填），seen_day 從套用當天開始記錄（不由 last_seen 推算歷史登入）。

-- ── A. 玩家來源歸因：只記第一次、只接受帳號建立 24 小時內、只能寫自己的帳號、伺服器清洗字元與長度
alter table public.profiles add column if not exists ref text;           -- 行銷追蹤碼（A-Z a-z 0-9 _ -，最多 32 字）
alter table public.profiles add column if not exists utm jsonb;          -- {source, medium, campaign, content}，每個值 A-Z a-z 0-9 _ . -，最多 48 字
alter table public.profiles add column if not exists ref_at timestamptz; -- 有值＝已經記過，之後一律不再接受（不能覆寫）
-- 玩家看得到自己的這三欄（profiles_read），但沒有任何 update 權限：只能經過這個函式寫一次
create or replace function public.account_ref(p_ref text, p_utm jsonb default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   text := left(regexp_replace(left(coalesce(p_ref, ''), 256), '[^A-Za-z0-9_-]', '', 'g'), 32);
    u   jsonb := '{}'::jsonb;
    n   integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if jsonb_typeof(p_utm) = 'object' and pg_column_size(p_utm) <= 2048 then
        select coalesce(jsonb_object_agg(e.key, left(regexp_replace(left(e.value, 256), '[^A-Za-z0-9_.-]', '', 'g'), 48)) filter (where regexp_replace(left(e.value, 256), '[^A-Za-z0-9_.-]', '', 'g') <> ''), '{}'::jsonb) into u
            from jsonb_each_text(p_utm) e where e.key in ('source', 'medium', 'campaign', 'content') and e.value is not null;
    end if;
    if r = '' and u = '{}'::jsonb then return false; end if;
    -- ref_at is null：已經記過（不論來源）就不再改；created_at：上線前的舊帳號與 24 小時以上的帳號一律不歸因給新活動。同時兩個請求時第二個等鎖後條件不成立
    update public.profiles set ref = nullif(r, ''), utm = nullif(u, '{}'::jsonb), ref_at = now()
        where id = uid and ref_at is null and created_at > now() - interval '24 hours';
    get diagnostics n = row_count;
    return n > 0;
end $$;
revoke all on function public.account_ref(text, jsonb) from public, anon, authenticated;
grant execute on function public.account_ref(text, jsonb) to authenticated;

-- ── B. 每日登入紀錄：每個帳號每個台灣日期每站最多一列（account_bootstrap 寫入；同一天再載入是 on conflict do nothing，只查主鍵不寫入）
--   不記 IP、裝置、時間點。開 RLS、沒有 policy、沒有 grant：用戶端不能讀也不能寫。保留 400 天（_asset_prune，和 play_day 相同）
create table if not exists public.seen_day (
    user_id uuid not null references auth.users (id) on delete cascade,
    day     date not null,
    env     text not null,
    primary key (user_id, day, env)   -- 依帳號查（留存世代）；契約欄位 (day, user_id, env) 不變
);
alter table public.seen_day enable row level security;
revoke all on table public.seen_day from public, anon, authenticated;

-- ── C. 營運數據：兩個彙總函式是 stable（資料庫拒絕在裡面寫入）＋ security definer、沒有參數，**不開放給任何角色**；只經由下面的 ops_api 呼叫
-- 每日營運快照（契約 oldland.ops.snapshot/1；查詢內容由營運部產生，研發部審閱後套用。和營運部原稿的差異見 AI自我開發/營運數據接口/）
create or replace function public.ops_snapshot() returns jsonb
language plpgsql stable security definer set search_path = '' as $ops$
begin
    -- 同一時間只算一份（營運部同一個交易裡先後呼叫兩個函式可以重入；另一條連線同時呼叫 → busy，稍後重試）
    if not pg_try_advisory_xact_lock(20261215, 1) then raise exception 'ops data busy' using errcode = '55P03'; end if;
    return (
        with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
        vp as (select p.id, p.created_at, p.last_seen, coalesce(p.guest, false) as guest, (p.created_at at time zone 'Asia/Taipei')::date as cday
            from public.profiles p where p.role = 'player' and not p.banned),
        pd as (select x.day, x.user_id, x.runs, x.wins, x.play_s, x.gold, x.kills, x.oc, x.dg, x.cls
            from public.play_day x join vp on vp.id = x.user_id cross join d where x.env = 'prod' and x.day > d.d0 - 60),
        ob as (select o.run, o.user_id, o.at, (o.at at time zone 'Asia/Taipei')::date as day, o.dungeon, o.diff, o.cls, o.outcome, o.play_s, o.gold
            from public.run_obs o join vp on vp.id = o.user_id where o.env = 'prod' and o.role = 'player' and o.at > now() - interval '30 days'),
        days as (select (d.d0 - g.i) as day from d cross join generate_series(0, 29) g(i)),
        -- 新手引導：最近 14 天建立的一般玩家（q = 存檔裡的任務進度；t = 各里程碑的時間）
        nb as (select vp.id, vp.created_at, vp.last_seen, s.data -> 'q' as q, coalesce(s.data -> 'q' -> 't', '{}'::jsonb) as t
            from vp left join public.saves s on s.user_id = vp.id where vp.created_at > now() - interval '14 days'),
        -- 每位玩家最近 3 天的金幣效率（異常候選用；只留有 10 分鐘以上戰鬥時間的人）
        gph as (select pd.user_id, sum(pd.runs) as runs, sum(pd.wins) as wins, sum(pd.play_s) as play_s, sum(pd.gold) as gold, sum(pd.kills) as kills,
                sum(pd.gold) * 3600.0 / nullif(sum(pd.play_s), 0) as g
            from pd cross join d where pd.day > d.d0 - 3 group by pd.user_id having sum(pd.play_s) >= 600),
        -- 各副本難度的通關秒數中位數（最近 30 天、至少 10 場通關）
        dgm as (select ob.dungeon, ob.diff, percentile_cont(0.5) within group (order by ob.play_s) as p50, count(*) as n
            from ob where ob.outcome = 'win' and ob.play_s > 0 group by 1, 2 having count(*) >= 10),
        gold as (select s.user_id, (s.data ->> 'gold')::numeric as g from public.saves s join vp on vp.id = s.user_id where jsonb_typeof(s.data -> 'gold') = 'number'),
        -- 留存用：新帳號（最近 30 天註冊）、副本活動日、戰鬥日（副本＋團本開戰）
        coh as (select vp.id, vp.cday, vp.guest, (vp.last_seen at time zone 'Asia/Taipei')::date as lday from vp cross join d where vp.cday > d.d0 - 30),
        rday as (select distinct rm.user_id, (rr.started_at at time zone 'Asia/Taipei')::date as day
            from public.raid_members rm join public.raid_rooms rr on rr.id = rm.room join coh on coh.id = rm.user_id
            where rr.env = 'prod' and rr.started_at is not null and rm.joined_at <= rr.started_at and (rm.left_at is null or rm.left_at >= rr.started_at)),
        cdg as (select c.id, bool_or(p.day = c.cday) as d0, bool_or(p.day = c.cday + 1) as d1, bool_or(p.day = c.cday + 3) as d3, bool_or(p.day = c.cday + 7) as d7
            from coh c join pd p on p.user_id = c.id group by c.id),
        ccb as (select c.id, bool_or(a.day = c.cday + 1) as c1, bool_or(a.day = c.cday + 3) as c3, bool_or(a.day = c.cday + 7) as c7
            from coh c join (select pd.user_id, pd.day from pd union select rday.user_id, rday.day from rday) a on a.user_id = c.id group by c.id),
        sold as (select si.seller, si.buyer, si.price, coalesce(si.fee, 0) as fee, st.kind, st.sink
            from public.stall_items si join public.stalls st on st.id = si.stall_id where si.env = 'prod' and si.state = 'sold' and si.sold_at > now() - interval '7 days')
        select jsonb_build_object(
            'schema', 'oldland.ops.snapshot/1',
            'at', now(), 'day', (select d0 from d), 'tz', 'Asia/Taipei',
            'source', jsonb_build_object('env', 'prod', 'simulated', false),
            -- 1. 帳號
            'accounts', (select jsonb_build_object('total', count(*), 'players', count(*) filter (where pp.role = 'player' and not pp.banned), 'banned', count(*) filter (where pp.banned),
                'guest', count(*) filter (where pp.role = 'player' and not pp.banned and coalesce(pp.guest, false)),
                'seen24', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '24 hours'),
                'seen7d', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '7 days'),
                'seen30d', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '30 days'),
                'roles', (select jsonb_object_agg(z.role, z.n) from (select role, count(*) as n from public.profiles group by 1) z)) from public.profiles pp),
            -- 2. 每日（最近 30 個台灣日期）：活躍人數、場次、通關、戰鬥秒數、金幣、新帳號
            'daily', (select jsonb_agg(jsonb_build_object('day', ds.day, 'dau', coalesce(a.dau, 0), 'runs', coalesce(a.runs, 0), 'wins', coalesce(a.wins, 0), 'play_s', coalesce(a.play_s, 0),
                    'gold', coalesce(a.gold, 0), 'kills', coalesce(a.kills, 0), 'p50_s', a.p50_s, 'new', coalesce(n.n, 0), 'new_guest', coalesce(n.g, 0)) order by ds.day)
                from days ds
                left join (select pd.day, count(*) as dau, sum(pd.runs) as runs, sum(pd.wins) as wins, sum(pd.play_s) as play_s, sum(pd.gold) as gold, sum(pd.kills) as kills,
                    round(percentile_cont(0.5) within group (order by pd.play_s)) as p50_s from pd group by pd.day) a on a.day = ds.day
                left join (select vp.cday, count(*) as n, count(*) filter (where vp.guest) as g from vp group by vp.cday) n on n.cday = ds.day),
            'active', (select jsonb_build_object(
                'wau', count(distinct pd.user_id) filter (where pd.day > d.d0 - 7), 'wau_prev', count(distinct pd.user_id) filter (where pd.day > d.d0 - 14 and pd.day <= d.d0 - 7),
                'mau', count(distinct pd.user_id) filter (where pd.day > d.d0 - 30)) from pd cross join d),
            -- 每人每日戰鬥時間分布（最近 7 天；單位：人日）
            'play_buckets', (select jsonb_build_object('lt5', count(*) filter (where pd.play_s < 300), 'm5_15', count(*) filter (where pd.play_s >= 300 and pd.play_s < 900),
                'm15_30', count(*) filter (where pd.play_s >= 900 and pd.play_s < 1800), 'm30_60', count(*) filter (where pd.play_s >= 1800 and pd.play_s < 3600),
                'm60_120', count(*) filter (where pd.play_s >= 3600 and pd.play_s < 7200), 'gt120', count(*) filter (where pd.play_s >= 7200)) from pd cross join d where pd.day > d.d0 - 7),
            'outcomes_7d', (select jsonb_object_agg(z.k, z.n) from (select o.key as k, sum((o.value #>> '{}')::numeric) as n from pd cross join d cross join lateral jsonb_each(pd.oc) o where pd.day > d.d0 - 7 group by 1) z),
            -- 3. 留存：最近 30 天每個註冊日的新帳號。三種口徑分開，不可互相代替：
            --    d0／d1／d3／d7＝副本活動留存：第 N 個台灣日期有副本結算（play_day）。
            --    c1／c3／c7＝戰鬥留存：第 N 天有副本結算或參加過開戰的團本（團本房間只保留 14 天，更早的世代只算到副本）。
            --    l1／l3／l7＝登入回訪（下限式）：最後登入日（profiles.last_seen）在第 N 天或之後。不是「第 N 天當天有登入」；
            --              逐日登入紀錄要等研發部的 public.seen_day（login 欄位，見 patch-ops-data-v1）。
            'cohorts', (select jsonb_agg(jsonb_build_object('day', z.cday, 'n', z.n, 'guest', z.guest, 'played', z.played, 'd0', z.p0, 'd1', z.p1, 'd3', z.p3, 'd7', z.p7,
                    'c1', z.c1, 'c3', z.c3, 'c7', z.c7, 'l1', z.l1, 'l3', z.l3, 'l7', z.l7) order by z.cday) from (
                select c.cday, count(*) as n, count(*) filter (where c.guest) as guest, count(g.id) as played,
                    count(*) filter (where g.d0) as p0, count(*) filter (where g.d1) as p1, count(*) filter (where g.d3) as p3, count(*) filter (where g.d7) as p7,
                    count(*) filter (where b.c1) as c1, count(*) filter (where b.c3) as c3, count(*) filter (where b.c7) as c7,
                    count(*) filter (where c.lday >= c.cday + 1) as l1, count(*) filter (where c.lday >= c.cday + 3) as l3, count(*) filter (where c.lday >= c.cday + 7) as l7
                from coh c left join cdg g on g.id = c.id left join ccb b on b.id = c.id group by c.cday) z),
            'login_cohorts', (select jsonb_agg(jsonb_build_object('day', z.cday, 'n', z.n, 'd1', z.l1, 'd3', z.l3, 'd7', z.l7) order by z.cday) from (
                select c.cday, count(*) as n, count(*) filter (where s.l1) as l1, count(*) filter (where s.l3) as l3, count(*) filter (where s.l7) as l7
                from coh c left join (select c2.id, bool_or(sd.day = c2.cday + 1) as l1, bool_or(sd.day = c2.cday + 3) as l3, bool_or(sd.day = c2.cday + 7) as l7
                    from coh c2 join public.seen_day sd on sd.user_id = c2.id and sd.env = 'prod' group by c2.id) s on s.id = c.id
                where c.cday >= (select min(s0.day) from public.seen_day s0 where s0.env = 'prod') -- 研發部：開始記錄之前註冊的世代沒有逐日登入資料，不輸出（不當成 0）
                group by c.cday) z),
            -- 4. 新手漏斗（最近 14 天的新帳號走到引導的哪一步；口徑同研發部 ops-daily-readonly.sql）
            'newbie', (select jsonb_build_object('accounts', count(*), 'guided', count(*) filter (where nb.q is not null and nb.q ->> 'old' is null),
                'steps', jsonb_build_object('town', count(*) filter (where nb.t ? 's'), 'nb1', count(*) filter (where nb.t ? 'nb1'), 'eq', count(*) filter (where nb.t ? 'eq'), 'nb2', count(*) filter (where nb.t ? 'nb2'),
                    'run', count(*) filter (where nb.t ? 'run'), 'end', count(*) filter (where nb.t ? 'end'), 'nb3', count(*) filter (where nb.t ? 'nb3'), 'nb4', count(*) filter (where nb.t ? 'nb4'),
                    'enh', count(*) filter (where nb.t ? 'enh'), 'done', count(*) filter (where nb.t ? 'done')),
                'skip', count(*) filter (where nb.t ? 'skip'),
                'idle24', count(*) filter (where nb.q is not null and nb.q ->> 'done' is null and not nb.t ? 'skip' and nb.last_seen < now() - interval '24 hours'),
                'secs', jsonb_build_object(
                    'to_run', percentile_cont(0.5) within group (order by (nb.t ->> 'run')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'run' and nb.t ? 's'),
                    'to_end', percentile_cont(0.5) within group (order by (nb.t ->> 'end')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'end' and nb.t ? 's'),
                    'to_done', percentile_cont(0.5) within group (order by (nb.t ->> 'done')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'done' and nb.t ? 's'))) from nb),
            'newbie_claims', (select jsonb_object_agg(z.q, z.n) from (select ql.q, count(*) as n from public.quest_log ql join vp on vp.id = ql.user_id where ql.env = 'prod' and ql.at > now() - interval '14 days' group by 1
                union all select 'nbpack' || g.stage, count(*) from public.nbpack_log g join vp on vp.id = g.user_id where g.env = 'prod' and g.at > now() - interval '14 days' group by g.stage) z),
            -- 5. 職業：出征場次與人數（play_day.cls；7 天／30 天），以及轉職階段分布（rank_rec 快照：職業、職業系、階段、人數、滿級人數、平均等級）
            'class_runs', (select jsonb_object_agg(z.c, jsonb_build_array(z.r7, z.u7, z.r30, z.u30)) from (
                select e.key as c, coalesce(sum(e.value::numeric) filter (where pd.day > d.d0 - 7), 0) as r7, count(distinct pd.user_id) filter (where pd.day > d.d0 - 7) as u7,
                    sum(e.value::numeric) as r30, count(distinct pd.user_id) as u30
                from pd cross join d cross join lateral jsonb_each_text(pd.cls) e where pd.day > d.d0 - 30 group by 1) z),
            'jobs', (select jsonb_agg(jsonb_build_array(z.cls, z.sys, z.st, z.n, z.mx, z.lv) order by z.st, z.n desc) from (
                select r.cls, r.sys, r.st, count(*) as n, count(*) filter (where r.mx) as mx, round(avg(r.lv), 1) as lv from public.rank_rec r join vp on vp.id = r.user_id group by 1, 2, 3) z),
            'jobs_at', (select m.at from public.rank_meta m where m.id = 1),
            -- 6. 副本：各副本難度的挑戰與通關（run_obs；[副本, 難度, 7天場次, 7天通關, 7天人數, 7天陣亡, 7天撤退, 30天場次, 30天通關, 通關秒數中位數, 最快通關秒數]）
            'dungeons', (select jsonb_agg(jsonb_build_array(z.dungeon, z.diff, z.n7, z.w7, z.u7, z.dead7, z.ret7, z.n30, z.w30, z.p50, z.mn) order by z.n30 desc) from (
                select ob.dungeon, ob.diff, count(*) filter (where ob.at > now() - interval '7 days') as n7, count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'win') as w7,
                    count(distinct ob.user_id) filter (where ob.at > now() - interval '7 days') as u7,
                    count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'dead') as dead7, count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'retreat') as ret7,
                    count(*) as n30, count(*) filter (where ob.outcome = 'win') as w30,
                    round(percentile_cont(0.5) within group (order by ob.play_s) filter (where ob.outcome = 'win')) as p50, min(ob.play_s) filter (where ob.outcome = 'win') as mn
                from ob group by 1, 2) z),
            'first_clears', (select jsonb_agg(jsonb_build_array(z.dungeon, z.diff, z.n) order by z.dungeon, z.diff) from (
                select f.dungeon, f.diff, count(*) as n from public.run_firsts f join vp on vp.id = f.user_id group by 1, 2) z),
            -- 7. 經濟：每日 × 口徑 × 指標（[日期, 口徑, 指標, 數量]；口徑 faucet 產出／sink 回收／xfer 轉移／gm GM 發放／test 測試補給）
            'econ', (select jsonb_agg(jsonb_build_array(z.day, z.kind, z.m, z.v) order by z.day, z.kind, z.m) from (
                select ed.day, public._econ_kind(ed.m) as kind, ed.m, sum(ed.v) as v from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and public._econ_kind(ed.m) <> 'other' group by 1, 2, 3) z),
            -- 強化成敗、強化石、帳號建立等非金幣指標（[指標, 細項, 7天, 30天]）
            'econ_misc', (select jsonb_agg(jsonb_build_array(z.m, z.dim, z.v7, z.v30) order by z.m, z.dim) from (
                select ed.m, ed.dim, coalesce(sum(ed.v) filter (where ed.day > d.d0 - 7), 0) as v7, sum(ed.v) as v30 from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and ed.m in ('enh_ok', 'enh_fail', 'stone_out:enhance', 'acct_new', 'acct_link', 'job_reset', 'spins') group by 1, 2) z),
            'holdings', (select jsonb_build_object('day', es.day, 'at', es.at, 'player', es.v -> 'player') from public.econ_snap es order by es.day desc limit 1),
            'gold_dist', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(g.g), 0), 'p50', percentile_cont(0.5) within group (order by g.g), 'p90', percentile_cont(0.9) within group (order by g.g),
                'p99', percentile_cont(0.99) within group (order by g.g), 'max', max(g.g),
                'top10', (select coalesce(sum(t.g), 0) from (select g2.g from gold g2 order by g2.g desc limit 10) t)) from gold g),
            -- 前 10 名的持有量；帳號代碼只附在持有全服 10% 以上的人（集中度異常候選），其他人只給數字
            'gold_top', (select jsonb_agg(jsonb_build_array(case when t.g >= 0.1 * (select sum(g3.g) from gold g3) then left(t.user_id::text, 8) end, t.g) order by t.g desc)
                from (select g.user_id, g.g from gold g order by g.g desc limit 10) t),
            -- 穿在身上的裝備強化等級分布（{ 強化等級: 件數 }）
            'enh_dist', (select jsonb_object_agg(z.e, z.n) from (
                select least(greatest((b.x ->> 'e')::numeric, 0), 30)::int as e, count(*) as n
                from public.saves s join vp on vp.id = s.user_id cross join lateral jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}'::jsonb end) b(kk, x)
                where jsonb_typeof(b.x) = 'object' and b.x ? 'k' and jsonb_typeof(b.x -> 'e') = 'number' group by 1) z),
            -- 8. 市集（最近 7 天成交；玩家之間的成交是轉移，手續費與 GM 供應攤才是回收）
            'market', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(s.price), 0), 'fee', coalesce(sum(s.fee) filter (where not s.sink), 0),
                'sink', coalesce(sum(s.price) filter (where s.sink), 0), 'buyers', count(distinct s.buyer), 'sellers', count(distinct s.seller),
                'open', (select count(*) from public.stalls st where st.env = 'prod' and st.closed_at is null)) from sold s),
            'market_pairs', (select jsonb_agg(jsonb_build_array(left(z.seller::text, 8), left(z.buyer::text, 8), z.n, z.gold) order by z.gold desc) from (
                select s.seller, s.buyer, count(*) as n, sum(s.price) as gold from sold s where s.kind = 'player' and not s.sink group by 1, 2 having count(*) >= 3 order by sum(s.price) desc limit 5) z),
            -- 9. 社群：戰友、團隊討伐（公會尚未實裝，沒有資料表）
            -- 研發部：friends 每段戰友關係是雙向兩列，links／new7d 是列數（≈ 關係數 × 2）；pairs／new7d_pairs 才是關係數。pending 只算一般玩家送出、14 天內還有效的邀請
            'friends', (select jsonb_build_object('links', count(*), 'users', count(distinct f.user_id), 'new7d', count(*) filter (where f.at > now() - interval '7 days'),
                'pairs', count(*) filter (where f.user_id < f.fid), 'new7d_pairs', count(*) filter (where f.user_id < f.fid and f.at > now() - interval '7 days'),
                'pending', (select count(*) from public.friend_reqs r join vp on vp.id = r.from_uid where r.env = 'prod' and r.st = 'p' and r.at > now() - interval '14 days')) from public.friends f join vp on vp.id = f.user_id where f.env = 'prod'),
            'raids', (select jsonb_agg(jsonb_build_array(z.boss, z.r7, z.s7, z.w7, z.f7, z.avg_n, z.solo7, z.r30) order by z.r30 desc) from (
                select rr.boss, count(*) filter (where rr.created_at > now() - interval '7 days') as r7,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null) as s7,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.result = 'win') as w7, count(*) filter (where rr.created_at > now() - interval '7 days' and rr.result = 'fail') as f7,
                    round(avg(rr.n) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null), 2) as avg_n,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null and rr.n = 1) as solo7, count(*) as r30
                from public.raid_rooms rr where rr.env = 'prod' and rr.created_at > now() - interval '30 days' group by 1) z),
            'raid_users', (select jsonb_build_object('u7', count(distinct rm.user_id) filter (where rm.joined_at > now() - interval '7 days'), 'u30', count(distinct rm.user_id))
                from public.raid_members rm join vp on vp.id = rm.user_id where rm.env = 'prod' and rm.joined_at > now() - interval '30 days'),
            -- 10. 玩家回報：標題只在資料庫內用關鍵字分類，不輸出任何玩家寫的文字（分類規則同 src/analyze/feedback.js）。每筆只有 [編號, 日期, 狀態, 類別, 截圖數, 已回覆]
            'bugs', (select jsonb_build_object('by_state', (select jsonb_object_agg(z.state, z.n) from (select state, count(*) as n from public.bug_reports group by 1) z),
                'new7d', count(*) filter (where b.created_at > now() - interval '7 days'), 'cat_v', 1,
                'items', (select jsonb_agg(jsonb_build_array(x.id, (x.created_at at time zone 'Asia/Taipei')::date, x.state,
                        case when x.title ~* '卡|當|閃退|黑畫面|白畫面|讀取|登入|登不|進不|斷線|連線|無法' then 'crash'
                            when x.title ~* '搖桿|操作|手機|觸控|按鈕|直向|橫向|iphone|ios|android|音效|聲音' then 'control'
                            when x.title ~* '消失|不見|沒拿到|沒有拿到|扣|金幣|強化|擺攤|上架|信件|補償|裝備' then 'asset'
                            when x.title ~* '太強|太弱|太難|太簡單|平衡|傷害|判定|掉落|掉寶|機率|難度|王' then 'balance'
                            when x.title ~* '希望|建議|可以.*嗎|能不能|增加|新增|開放|公會|交易' then 'wish'
                            when x.title ~* '錯字|說明|顯示|翻譯|文字|名次|更新' then 'text' else 'other' end,
                        x.shots, x.reply is not null) order by x.created_at desc)
                    from (select bb.id, bb.created_at, bb.state, bb.title, bb.shots, bb.reply from public.bug_reports bb where bb.created_at > now() - interval '30 days' order by bb.created_at desc limit 60) x)) from public.bug_reports b),
            -- 11. 異常來源：遊戲端既有的資產異常旗標、存檔異常、營運事件；加上營運部自己的候選（金幣效率、過快通關、帳號暴增）
            'flags_open', (select jsonb_object_agg(z.kk, jsonb_build_array(z.n, z.new24)) from (select f.kind || '|' || f.sev as kk, count(*) as n, count(*) filter (where f.at > now() - interval '24 hours') as new24
                from public.asset_flags f where f.state = 'open' group by 1) z),
            -- 遊戲端已經判定的高風險旗標（風險 3 以上、最多 10 筆）才附帳號代碼，方便 GM 對照
            'flags_top', (select jsonb_agg(jsonb_build_array(f.id, f.kind, f.sev, f.n, left(f.user_id::text, 8), coalesce(p.role, '?'), f.last_at) order by f.sev desc, f.last_at desc)
                from (select * from public.asset_flags where state = 'open' and sev >= 3 order by sev desc, last_at desc limit 10) f left join public.profiles p on p.id = f.user_id),
            'scan_at', (select v -> 'scan_at' from public.game_config where k = 'assets'),
            'save_anoms_7d', (select jsonb_build_object('n', count(*), 'users', count(distinct a.user_id), 'by', (select jsonb_object_agg(z.res, z.n) from (select res, count(*) as n from public.save_anoms where at > now() - interval '7 days' group by 1) z))
                from public.save_anoms a where a.at > now() - interval '7 days'),
            'events_open', (select jsonb_object_agg(z.kk, z.n) from (select e.sev || '|' || e.kind as kk, count(*) as n from public.ops_events e where e.state <> 'closed' group by 1) z),
            'gph_stats', (select jsonb_build_object('n', count(*), 'avg', avg(gph.g), 'sd', stddev_samp(gph.g), 'p50', percentile_cont(0.5) within group (order by gph.g), 'p99', percentile_cont(0.99) within group (order by gph.g)) from gph),
            -- 只附金幣效率達中位數 5 倍以上的帳號（最多 10 個）；其他人只進上面的分布統計
            'gph_top', (select jsonb_agg(jsonb_build_array(left(t.user_id::text, 8), t.runs, t.wins, t.play_s, t.gold, t.kills, round(t.g)) order by t.g desc)
                from (select * from gph where gph.g >= 5 * (select percentile_cont(0.5) within group (order by g2.g) from gph g2) order by g desc limit 10) t),
            'fast_wins', (select jsonb_agg(jsonb_build_array(left(t.user_id::text, 8), t.dungeon, t.diff, t.play_s, round(t.p50), t.day) order by t.play_s::numeric / t.p50) from (
                select ob.user_id, ob.dungeon, ob.diff, ob.play_s, m.p50, ob.day from ob join dgm m on m.dungeon = ob.dungeon and m.diff = ob.diff
                where ob.outcome = 'win' and ob.play_s > 0 and ob.at > now() - interval '7 days' and ob.play_s < m.p50 * 0.35 order by ob.play_s::numeric / m.p50 limit 20) t),
            'new_burst', (select jsonb_agg(jsonb_build_array(z.h, z.n) order by z.n desc) from (
                select to_char(date_trunc('hour', vp.created_at at time zone 'Asia/Taipei'), 'YYYY-MM-DD HH24:00') as h, count(*) as n from vp where vp.created_at > now() - interval '48 hours' group by 1 order by count(*) desc limit 3) z),
            'runs_open', (select jsonb_build_object('n', count(*), 'over60', count(*) filter (where r.started_at < now() - interval '60 minutes')) from public.runs r where r.settled_at is null),
            -- 12. 伺服器狀態與資料涵蓋範圍（判斷哪些指標「資料不足」）
            'ops', (select jsonb_build_object('mode', v -> 'prod' -> 'mode', 'pause', v -> 'prod' -> 'pause') from public.game_config where k = 'ops'),
            'coverage', jsonb_build_object(
                'play_day', (select jsonb_build_array(min(day), max(day), count(*)) from public.play_day where env = 'prod'),
                'econ_daily', (select jsonb_build_array(min(day), max(day), count(*)) from public.econ_daily where env = 'prod'),
                'run_obs', (select jsonb_build_array(min((at at time zone 'Asia/Taipei')::date), max((at at time zone 'Asia/Taipei')::date), count(*)) from public.run_obs where env = 'prod'),
                'profiles', (select jsonb_build_array(min((created_at at time zone 'Asia/Taipei')::date), max((created_at at time zone 'Asia/Taipei')::date), count(*)) from public.profiles),
                'seen_day', (select jsonb_build_array(min(day), max(day), count(*)) from public.seen_day where env = 'prod'),
                'raid_rooms', (select jsonb_build_array(min((created_at at time zone 'Asia/Taipei')::date), max((created_at at time zone 'Asia/Taipei')::date), count(*)) from public.raid_rooms where env = 'prod')),
            'db_bytes', pg_database_size(current_database())
        )
    );
end $ops$;

-- 行銷來源歸因彙總（契約 oldland.mkt.attribution/1；每個代碼每天少於 3 個註冊併入 _other）
create or replace function public.ops_attribution() returns jsonb
language plpgsql stable security definer set search_path = '' as $ops$
begin
    -- 同一時間只算一份（營運部同一個交易裡先後呼叫兩個函式可以重入；另一條連線同時呼叫 → busy，稍後重試）
    if not pg_try_advisory_xact_lock(20261215, 1) then raise exception 'ops data busy' using errcode = '55P03'; end if;
    return (
        with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
        a as (select p.id, (p.created_at at time zone 'Asia/Taipei')::date as day, p.ref as code, coalesce(p.utm ->> 'source', '(none)') as src
            from public.profiles p cross join d where p.role = 'player' and not p.banned and p.ref is not null and (p.created_at at time zone 'Asia/Taipei')::date > d.d0 - 30),
        x as (select a.*, exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod') as fr,
                exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod' and pd.day = a.day + 1) as r1,
                exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod' and pd.day = a.day + 7) as r7 from a),
        c as (select x.code, x.day, count(*) as signups, count(*) filter (where x.fr) as first_runs, count(*) filter (where x.r1) as d1, count(*) filter (where x.r7) as d7 from x group by 1, 2),
        m as (select case when c.signups < 3 then '_other' else c.code end as code, c.day, sum(c.signups) as signups, sum(c.first_runs) as first_runs, sum(c.d1) as d1, sum(c.d7) as d7 from c group by 1, 2)
        select jsonb_build_object(
            'schema', 'oldland.mkt.attribution/1',
            'generatedAt', now(), 'day', (select d0 from d), 'simulated', false,
            'items', coalesce((select jsonb_agg(jsonb_build_object('code', m.code, 'day', m.day, 'visits', 0, 'signups', m.signups, 'first_runs', m.first_runs, 'd1_retained', m.d1, 'd7_retained', m.d7) order by m.day, m.code) from m), '[]'::jsonb),
            'sources', coalesce((select jsonb_agg(jsonb_build_object('day', z.day, 'utm_source', z.src, 'signups', z.n, 'first_runs', z.fr, 'd1_retained', z.r1, 'd7_retained', z.r7) order by z.day, z.src) from (
                select x.day, x.src, count(*) as n, count(*) filter (where x.fr) as fr, count(*) filter (where x.r1) as r1, count(*) filter (where x.r7) as r7 from x group by 1, 2 having count(*) >= 3) z), '[]'::jsonb),
            -- 對照組：同期間沒有 ref 的新帳號（自然流量），只給總數
            'organic', (select jsonb_build_object('signups', count(*)) from public.profiles p cross join d where p.role = 'player' and not p.banned and p.ref is null and (p.created_at at time zone 'Asia/Taipei')::date > d.d0 - 30)
        )
    );
end $ops$;

revoke all on function public.ops_snapshot(), public.ops_attribution() from public, anon, authenticated;

-- 營運部的 API 憑證：只存 SHA-256（憑證是 256 位元隨機值，不需要慢雜湊；資料庫外洩也還原不出憑證）。可以同時有多把（輪替：先加新的、營運部換好、再撤銷舊的）
--   新增：經營者在自己電腦執行 node tools/ops-api-key.mjs，把它印出的一行 insert 貼到 SQL Editor（只含雜湊）；憑證本身只顯示在經營者的終端機，不經過 AI 對話與 Git
--   撤銷：update public.ops_keys set revoked_at = now() where label = '<名稱>';（立即生效）
--   開 RLS、沒有 policy、沒有 grant：任何用戶端角色都讀不到
create table if not exists public.ops_keys (
    id                  bigint generated always as identity primary key,
    label               text not null unique check (label ~ '^[A-Za-z0-9_.-]{1,40}$'),
    hash                bytea not null unique check (length(hash) = 32),
    created_at          timestamptz not null default now(),
    expires_at          timestamptz,                 -- null＝不過期（工具預設 180 天）
    revoked_at          timestamptz,                 -- 有值＝已撤銷
    last_used_at        timestamptz,
    last_snapshot_at    timestamptz,                 -- 頻率限制：同一把憑證、同一種查詢 60 秒一次
    last_attribution_at timestamptz,
    n_used              bigint not null default 0
);
alter table public.ops_keys enable row level security;
revoke all on table public.ops_keys from public, anon, authenticated;

-- 營運部取數：POST /rest/v1/rpc/ops_api　body {"p_what": "snapshot" | "attribution"}　標頭 x-ol-ops-key: <憑證>（憑證不放網址、不放 body）
--   回 200：和原契約完全相同的 JSON（oldland.ops.snapshot/1、oldland.mkt.attribution/1）
--   回 401 unauthorized（沒帶、格式錯、錯的、撤銷或過期的憑證，不區分）／400 bad_request／429 rate_limited（Retry-After）／503 busy（另一份正在算）
--   失敗一律用 response.status 回應、不丟例外：不在資料庫錯誤紀錄留下任何請求內容。不執行任意 SQL：只有兩個固定查詢
--   保護：同一把憑證同一時間只有一個請求（列鎖）、同一種查詢 60 秒一次、全服同一時間只算一份（建議鎖）、逾時＝anon 角色的 statement_timeout（Supabase 預設 3 秒）
--   只授權給 anon（營運部用公開的 anon 金鑰＋自己的憑證）；登入中的玩家（authenticated）不能呼叫
create or replace function public.ops_api(p_what text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $ops$
declare
    k    text;
    r    public.ops_keys;
    last timestamptz;
    wait integer;
    out  jsonb;
begin
    begin
        k := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-ol-ops-key';
    exception when others then k := null;
    end;
    if k is null or k !~ '^olk_[A-Za-z0-9_-]{43}$' then
        perform set_config('response.status', '401', true); return jsonb_build_object('error', 'unauthorized');
    end if;
    select * into r from public.ops_keys o
        where o.hash = sha256(convert_to(k, 'UTF8')) and o.revoked_at is null and (o.expires_at is null or o.expires_at > now())
        for update;
    if not found then
        perform set_config('response.status', '401', true); return jsonb_build_object('error', 'unauthorized');
    end if;
    if p_what is null or p_what not in ('snapshot', 'attribution') then
        perform set_config('response.status', '400', true); return jsonb_build_object('error', 'bad_request');
    end if;
    last := case p_what when 'snapshot' then r.last_snapshot_at else r.last_attribution_at end;
    if last > now() - interval '60 seconds' then
        wait := greatest(1, ceil(extract(epoch from last + interval '60 seconds' - now()))::integer);
        perform set_config('response.status', '429', true);
        perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', wait::text))::text, true);
        return jsonb_build_object('error', 'rate_limited', 'retry_after', wait);
    end if;
    if not pg_try_advisory_xact_lock(20261215, 1) then
        perform set_config('response.status', '503', true); return jsonb_build_object('error', 'busy');
    end if;
    -- 先記錄這次使用（失敗的計算也算一次，避免反覆重試）
    update public.ops_keys o set last_used_at = now(), n_used = o.n_used + 1,
        last_snapshot_at = case when p_what = 'snapshot' then now() else o.last_snapshot_at end,
        last_attribution_at = case when p_what = 'attribution' then now() else o.last_attribution_at end
        where o.id = r.id;
    begin
        out := case p_what when 'snapshot' then public.ops_snapshot() else public.ops_attribution() end;
    exception when others then -- 不把內部錯誤細節回給呼叫端（逾時與取消不會被這裡攔下，照常中止）
        perform set_config('response.status', '500', true); return jsonb_build_object('error', 'internal');
    end;
    return out;
end $ops$;
revoke all on function public.ops_api(text) from public, anon, authenticated;
grant execute on function public.ops_api(text) to anon;

-- 權限檢查（任何一項不成立 → 整份失敗、交易還原）：
--   1. public 裡沒有對 PUBLIC 開放執行的函式（不能直接呼叫的 trigger／event_trigger 函式除外，例如平台的 rls_auto_enable；其他一律算）
--   2. ops_api 只有 anon 能執行；兩個彙總函式誰都不能執行；ops_keys、seen_day 用戶端角色都沒有任何權限
--   3. 沒有 ops_reader（營運部不使用資料庫登入帳號）
do $$
declare bad text;
begin
    select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and has_function_privilege('public', p.oid, 'execute') and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype);
    if bad is not null then raise exception '有對 PUBLIC 開放執行的函式（先 revoke from public 再套用）：%', bad; end if;
    if has_function_privilege('public', 'public.ops_api(text)', 'execute') or has_function_privilege('authenticated', 'public.ops_api(text)', 'execute')
        or not has_function_privilege('anon', 'public.ops_api(text)', 'execute') then raise exception 'ops_api 的權限不對（只能 anon）'; end if;
    select string_agg(x.r || ':' || f, ', ') into bad from unnest(array['public', 'anon', 'authenticated']) x(r), unnest(array['public.ops_snapshot()', 'public.ops_attribution()']) f
        where has_function_privilege(x.r, f, 'execute');
    if bad is not null then raise exception '彙總函式開放給了：%', bad; end if;
    select string_agg(x.r || ':' || t, ', ') into bad from unnest(array['public', 'anon', 'authenticated']) x(r), unnest(array['public.ops_keys', 'public.seen_day']) t
        where has_table_privilege(x.r, t, 'select') or has_table_privilege(x.r, t, 'insert') or has_table_privilege(x.r, t, 'update') or has_table_privilege(x.r, t, 'delete');
    if bad is not null then raise exception '資料表開放給了：%', bad; end if;
    if exists (select 1 from pg_roles where rolname = 'ops_reader') then raise exception '不應該有 ops_reader（營運部改用 ops_api）'; end if;
end $$;
-- @opsdata-end

-- @seat-begin
-- ───────────────────────── 單一操作權（T-A32～T-A35，2026-12-20） ─────────────────────────
-- 傳統 MMORPG 的單一登入規則：同一個帳號在同一套遊戲資料庫裡只有一個有效的「操作階段」（這一節叫它操作權）。
-- 新的裝置／分頁按下「進入遊戲」（seat_claim）就直接取得操作權，不詢問；原本的裝置之後的任何遊戲操作都被伺服器拒絕
-- （例外 'moved'，用戶端收到就回到登入畫面並顯示「您的帳號已於其他裝置登入」）。原本的戰鬥依既有的安全中斷規則處理：
-- 伺服器已經記錄的戰利品、途中回報的進度（run_drop 的 p_pr）由新的裝置進城時補領（run_claim），同一場只結算一次。
--   * 操作階段 = 登入工作階段（JWT 的 session_id，伺服器簽發、用戶端改不了）＋分頁（請求標頭 x-ol-ctx 的 tab：sessionStorage，重新整理不變）。
--     → 重新整理、手機切到背景再回來、短暫斷線：工作階段與分頁都沒變，照常遊玩，不會被登出。
--     → 同一個瀏覽器開第二個分頁（共用 session_id）、另一個瀏覽器或裝置（不同 session_id）：按下「進入遊戲」就取代原本的。
--   * 只有明確的「進入遊戲」會取得操作權（seat_claim p_take = true）。背景恢復、自動重連、重新同步都不會；
--     離線先進城、之後才連上的補取得（p_take = false）只有在沒有人持有、或持有的那一邊 10 分鐘沒有動靜時才會成功。
--   * 檢查（_seat_chk）放在營運閘門 _ops_gate 裡（所有走營運閘門的資產功能一起受管），沒有走營運閘門但會改變遊戲狀態的功能開頭各自呼叫；
--     tools/test-seat.mjs 會列出所有對玩家開放的函式，確認每一個不是有檢查，就是在明列的「不需要檢查」名單（登入、同步、唯讀查詢）。
--   * 取得操作權時，前一個操作階段的聊天金鑰立刻失效：城鎮裡那個重複的角色、私訊與聊天的身分都不再被承認（chat_who 查不到）。
--   * 開放範圍：game_config 'seat' = { "on": { "prod": off|tester|all, "beta": off|tester|all } }（依站別；沒有這一列 = 全部關閉，行為和以前一樣）。
--     內測服與 Beta 共用同一個資料庫：只開 Beta 時，內測服的請求完全照舊（包括 run_claim、run_sup 的舊規則）。
--   * 之後的世界 BOSS、PVP、公會戰、攻城戰：新的對戰功能開頭呼叫 _seat_chk（或走 _ops_gate），參加紀錄記下開場時的操作權世代
--     （_seat_gen；像 runs.sg），換裝置後舊世代的參加紀錄就能當成「已離開」處理，不必各自再做一套多開判斷。
create table if not exists public.play_seats (
    user_id uuid primary key references auth.users (id) on delete cascade,
    gen     bigint not null default 1,                -- 操作權世代：每次被新的操作階段取得就 +1
    sess    uuid,                                     -- 登入工作階段（JWT session_id）
    tab     text,                                     -- 分頁（x-ol-ctx 的 tab）
    dev     text,                                     -- 瀏覽器（x-ol-ctx 的 dev；只是記錄）
    ch      text,                                     -- 取得時的站別（prod／beta；只是記錄）
    since   timestamptz not null default now(),       -- 這一次取得的時間
    at      timestamptz not null default now(),       -- 持有的那一邊最後有動靜（最多每 60 秒更新一次）
    n       integer not null default 0                -- 被取代過幾次（營運觀察用）
);
alter table public.play_seats enable row level security;
revoke all on public.play_seats from anon, authenticated;
alter table public.runs add column if not exists sg bigint not null default 0;       -- 開場時的操作權世代（T-A32）
alter table public.runs add column if not exists cx jsonb;                           -- 開場的用戶端工作階段 { dev, tab, sid }（T-A32）
alter table public.runs add column if not exists last_at timestamptz;                -- 這一場最後一次掉落／回報（T-A32：判斷還在不在打）
alter table public.runs add column if not exists prog jsonb;                         -- 途中回報的進度 { g 金幣, t 秒, k 擊殺 }（run_drop 的 p_pr，只會變多）
alter table public.runs add column if not exists supq smallint not null default 0;   -- 被取代後還要求掉落的次數（T-A33）

-- jsonb 數值（不是數字 = 0）
create or replace function public._jnum(p jsonb) returns numeric
language sql immutable set search_path = '' as $$ select case when jsonb_typeof(p) = 'number' then (p #>> '{}')::numeric else 0 end $$;

-- 這一站有沒有開啟單一操作權（game_config 'seat'.on.<站別>：all／tester；tester 只限測試玩家與 GM）
create or replace function public._seat_on_ch(p_ch text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select case g.v -> 'on' ->> coalesce(p_ch, 'prod') when 'all' then true
        when 'tester' then exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('tester', 'gm')) else false end
        from public.game_config g where g.k = 'seat'), false)
$$;
create or replace function public._seat_on() returns boolean
language sql stable security definer set search_path = '' as $$ select public._seat_on_ch(public._client() ->> 'ch') $$;

-- 這個請求的操作階段：{ sess, tab, dev }（沒有 session_id 或分頁 = 缺的那一項是 null）
create or replace function public._seat_me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cl jsonb; cx jsonb := public._cctx(); se text;
begin
    begin cl := nullif(current_setting('request.jwt.claims', true), '')::jsonb; exception when others then cl := null; end;
    se := cl ->> 'session_id';
    if se !~ '^[0-9a-fA-F-]{36}$' then se := null; end if;
    return jsonb_build_object('sess', se, 'tab', cx ->> 'tab', 'dev', cx ->> 'dev');
end $$;

-- 目前的操作權世代（沒有人取得過 = 0）
create or replace function public._seat_gen(p_uid uuid) returns bigint
language sql stable security definer set search_path = '' as $$ select coalesce((select s.gen from public.play_seats s where s.user_id = p_uid), 0) $$;

-- 檢查：這個請求是不是這個帳號目前的操作階段。不是 → 例外 'moved'（hint 'moved'，detail = 目前的世代），整個請求不生效。
--   沒有登入（伺服器排程、營運接口）、這一站沒開、第一次取名（p_feat = 'name'）→ 不檢查。
--   這個帳號還沒有人取得過操作權（例如開啟當下還在玩的舊版用戶端，或從不呼叫 seat_claim 的用戶端）：第一個會改變狀態的請求就取得
--   （和空位時的 seat_claim 相同）；之後其他操作階段一律被拒——不呼叫 seat_claim 也繞不過單一操作權。沒有工作階段或分頁識別的請求一律拒絕。
create or replace function public._seat_chk(p_feat text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); s public.play_seats; me jsonb;
begin
    if uid is null or p_feat is not distinct from 'name' or not public._seat_on() then return; end if;
    me := public._seat_me();
    select * into s from public.play_seats where user_id = uid;
    if not found then
        if me ->> 'sess' is null or me ->> 'tab' is null then raise exception 'moved' using errcode = 'P0001', hint = 'moved', detail = '0'; end if;
        insert into public.play_seats (user_id, sess, tab, dev, ch) values (uid, (me ->> 'sess')::uuid, me ->> 'tab', me ->> 'dev', public._client() ->> 'ch')
            on conflict (user_id) do nothing;
        if found then return; end if;
        select * into s from public.play_seats where user_id = uid; -- 同時有另一個請求先取得了
    end if;
    if s.sess::text = me ->> 'sess' and s.tab = me ->> 'tab' then
        if s.at < now() - interval '60 seconds' then update public.play_seats set at = now() where user_id = uid; end if;
        return;
    end if;
    raise exception 'moved' using errcode = 'P0001', hint = 'moved', detail = s.gen::text;
end $$;

-- 開啟單一操作權時要求的最低用戶端版本（game_config 'seat'.minv = { prod: N, beta: N }，各站分開；這一站沒開或沒設 = 0）。restart_state 回報給用戶端：
--   舊版用戶端（不認得「被取代」）在城鎮／登入畫面輪詢時看到就自動更新到新版；戰鬥中不輪詢，打完這一場才更新（不影響正在戰鬥的玩家）。
--   只用來提示更新（版本是用戶端自己報的）；真正的限制是 _seat_chk。各站分開：內測服與 Beta 共用資料庫但 ?v 各自部署，
--   一個共用的數字會讓版本比較低的那一站要求一個它沒有的版本（一直顯示更新畫面）。
create or replace function public._seat_minv(p_ch text) returns integer
language sql stable security definer set search_path = '' as $$
    select case when public._seat_on_ch(p_ch) then coalesce((select case when jsonb_typeof(g.v -> 'minv' -> p_ch) = 'number' then (g.v -> 'minv' ->> p_ch)::integer end
        from public.game_config g where g.k = 'seat'), 0) else 0 end
$$;

-- 取得操作權（按下「進入遊戲」、建立角色後啟程）。p_take = false：自動補取得（離線先進城、之後才連上），只在沒有人持有或對方 10 分鐘沒有動靜時成功。
-- 回傳 { ok: true, on, gen, took（取代了別的操作階段）, rev（雲端存檔版本：和用戶端手上的不同就先重新同步再進城） }
--   或 { ok: false, reason: banned | ctx（用戶端太舊，沒有分頁識別）| moved（p_take = false 而且別人正在用）, gen }
create or replace function public.seat_claim(p_take boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    me  jsonb;
    se  uuid;
    tb  text;
    s   public.play_seats;
    had boolean;
    rv  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._seat_on() then return jsonb_build_object('ok', true, 'on', false); end if;
    me := public._seat_me(); se := (me ->> 'sess')::uuid; tb := me ->> 'tab';
    if se is null or tb is null then return jsonb_build_object('ok', false, 'reason', 'ctx'); end if;
    select s2.rev into rv from public.saves s2 where s2.user_id = uid;
    perform pg_advisory_xact_lock(hashtextextended('seat:' || uid::text, 0));
    select * into s from public.play_seats where user_id = uid for update;
    had := found;
    if had and s.sess = se and s.tab = tb then
        update public.play_seats set at = now() where user_id = uid;
        return jsonb_build_object('ok', true, 'on', true, 'gen', s.gen, 'took', false, 'rev', rv);
    end if;
    if had and not coalesce(p_take, true) and s.at > now() - interval '10 minutes' then
        return jsonb_build_object('ok', false, 'reason', 'moved', 'gen', s.gen);
    end if;
    if had then
        update public.play_seats set gen = gen + 1, sess = se, tab = tb, dev = me ->> 'dev', ch = public._client() ->> 'ch', since = now(), at = now(), n = n + 1
            where user_id = uid returning * into s;
        -- 前一個操作階段在城鎮與聊天的身分立刻失效（只限開啟了單一操作權的站；沒開的站照舊）
        update public.chat_keys k set exp = now() where k.user_id = uid and k.exp > now() and public._seat_on_ch(k.env);
    else
        insert into public.play_seats (user_id, sess, tab, dev, ch) values (uid, se, tb, me ->> 'dev', public._client() ->> 'ch') returning * into s;
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'gen', s.gen, 'took', had, 'rev', rv);
end $$;

-- 我還是這個帳號的操作階段嗎（用戶端在城鎮閒置、從背景回來、收到「別的裝置登入了」的提示時查一次）。持有中會順便更新「最後有動靜」。
-- 回傳 { ok: true, on, mine, gen }
create or replace function public.seat_state() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); s public.play_seats; me jsonb; mine boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public._seat_on() then return jsonb_build_object('ok', true, 'on', false, 'mine', true, 'gen', 0); end if;
    select * into s from public.play_seats where user_id = uid;
    if not found then return jsonb_build_object('ok', true, 'on', true, 'mine', false, 'gen', 0, 'free', true); end if;
    me := public._seat_me();
    mine := s.sess::text = me ->> 'sess' and s.tab = me ->> 'tab';
    if mine and s.at < now() - interval '60 seconds' then update public.play_seats set at = now() where user_id = uid; end if;
    return jsonb_build_object('ok', true, 'on', true, 'mine', mine, 'gen', s.gen);
end $$;

revoke execute on function public._jnum(jsonb), public._seat_on_ch(text), public._seat_on(), public._seat_me(), public._seat_gen(uuid), public._seat_chk(text), public._seat_minv(text) from public, anon, authenticated;
revoke execute on function public.seat_claim(boolean), public.seat_state() from public, anon;
grant execute on function public.seat_claim(boolean), public.seat_state() to authenticated;
-- @seat-end

-- @hunt-begin
-- ───────────────────────── 自動狩獵・冒險者月卡（2026-12-19，Beta） ─────────────────────────
-- 自動狩獵是「一般單人副本的另一種操作方式」：戰鬥、掉落、結算、經驗全部走原本的 run_start／run_drop／run_settle，沒有另一套規則。
-- 伺服器管的只有「能不能用自動狩獵開新的一場」與「用了多久」：
--   每個帳號每個台灣日期有 free_s 秒的免費時間（所有職業共用、不累積到隔天）；月卡有效期間不限時、也不扣免費時間。
--   自動狩獵的場次用 hunt_run_start 開場（包住 run_start／tf_run_start）：沒有額度就不開場；額度在場次進行中用完，照常打完、照常結算，只是不能再開下一場。
--   用掉的時間在結算後由用戶端回報（hunt_report：AI 實際操作的秒數，玩家接管的時間不算），伺服器只採用「不超過這一場實際經過時間」的值；
--   沒有回報的場次（重新整理、斷線、換裝置、關掉分頁）之後整場經過時間都算——所以不回報不會比較省。
--   還沒結清的場次，經過的時間先算進「已用」（_hunt_view），不能靠同時開好幾場或拖著不結算多用。
--   計時都搭在出征與結算當下的請求上，戰鬥中沒有任何請求。
-- 戰鬥在用戶端執行（和手動遊玩同一份信任邊界）：伺服器保證的是額度、月卡期限、每日鑽石與紀錄，不宣稱能分辨「這一場是不是 AI 在操作」。
-- 設定 game_config 'hunt'：
--   on    開放對象，依站別 {"prod": "off"|"tester"|"all", "beta": …}；沒有設定＝關閉
--   unl   這一站「所有人不限時」的對象（封測期間的營運開關，同樣 off／tester／all）
--   free_s 每日免費秒數　dg 可選：只開放清單裡的副本（沒有＝全部單人副本；團本不走 run_start，本來就不能用）
--   card  { days: 一張月卡的天數, dia: 每日登入鑽石, d7: 封測用七日月卡（mcard7）的天數 }
-- 冒險者月卡是背包裡的道具（mcard）：只由信件發放（GM 信件；之後官網付款成功也是寄信），不能賣、不能擺攤，存檔上少了會被補回（_bl_keep）。
--   使用（mcard_use）才開始計算期限；已經有效時再用一張＝延長；每日鑽石（mcard_daily）一個帳號一個台灣日期只有一次，不因為多張月卡或多個站別疊加，當天沒登入不補發。
-- Beta 與內測服共用資料庫與存檔：額度、月卡期限各站分開記（env）；每日鑽石直接進存檔（和正式流程完全相同），所以月卡只能由 GM 寄給單一測試帳號或 GM（gm_mail_send）。
create table if not exists public.hunt_acct (
    user_id    uuid not null references auth.users (id) on delete cascade,
    env        text not null default 'prod',
    card_until timestamptz,
    card_n     integer not null default 0,
    updated_at timestamptz not null default now(),
    primary key (user_id, env)
);
create table if not exists public.hunt_day (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null default 'prod',
    day     date not null,
    used_s  integer not null default 0, -- 扣免費時間的秒數
    card_s  integer not null default 0, -- 月卡／不限時期間的秒數（只做統計）
    runs    integer not null default 0,
    primary key (user_id, env, day)
);
create table if not exists public.hunt_runs (
    run       uuid primary key,
    user_id   uuid not null references auth.users (id) on delete cascade,
    env       text not null default 'prod',
    day       date not null,          -- 開場時的台灣日期：這一場的時間算在這一天
    free      boolean not null,       -- 開場時用的是免費時間（false＝月卡或不限時）
    at        timestamptz not null default now(),
    secs      integer,
    closed_at timestamptz
);
create index if not exists hunt_runs_open on public.hunt_runs (user_id) where closed_at is null;
create table if not exists public.mcard_log (
    id      bigint generated always as identity primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null default 'prod',
    ev      text not null,            -- use 使用月卡｜daily 每日鑽石｜gm GM 調整
    day     date not null,
    n       integer not null default 0,
    at      timestamptz not null default now(),
    detail  jsonb
);
create unique index if not exists mcard_daily_once on public.mcard_log (user_id, day) where ev = 'daily';
create index if not exists mcard_log_user on public.mcard_log (user_id, at);
alter table public.hunt_acct enable row level security;
alter table public.hunt_day enable row level security;
alter table public.hunt_runs enable row level security;
alter table public.mcard_log enable row level security;
revoke all on public.hunt_acct, public.hunt_day, public.hunt_runs, public.mcard_log from anon, authenticated;
insert into public.game_config (k, v) values ('hunt', '{"on":{"prod":"off","beta":"tester"},"unl":{"prod":"off","beta":"off"},"free_s":3600,"card":{"days":30,"dia":200,"d7":7}}'::jsonb)
    on conflict (k) do nothing;

create or replace function public._hunt_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'hunt'), '{}'::jsonb)
$$;
-- 這個請求算哪一站：只有測試帳號／GM 的 beta 標頭算 Beta，其他一律正式站
create or replace function public._hunt_env(p_role text) returns text
language sql stable security definer set search_path = '' as $$
    select case when public._client() ->> 'ch' = 'beta' and p_role in ('tester', 'gm') then 'beta' else 'prod' end
$$;
-- 設定裡 p_k（on／unl）在這一站對這個角色是否成立；沒有設定＝不成立
create or replace function public._hunt_mode(p_c jsonb, p_k text, p_role text, p_env text) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(case p_c -> p_k ->> p_env when 'all' then true when 'tester' then p_role in ('tester', 'gm') else false end, false)
$$;
-- 一場還沒結清的自動狩獵到現在算幾秒（場次已被取代或已結算＝算到那個時間；最多 2 小時；場次紀錄已清除＝0）
create or replace function public._hunt_el(p_at timestamptz, p_run uuid) returns integer
language sql stable security definer set search_path = '' as $$
    select coalesce((select least(greatest(floor(extract(epoch from coalesce(r.sup, r.settled_at, now()) - p_at))::integer, 0), 7200) from public.runs r where r.id = p_run), 0)
$$;
-- 結清一場：記下秒數並算進那一天
create or replace function public._hunt_charge(p_run uuid, p_secs integer) returns void
language plpgsql security definer set search_path = '' as $$
declare h public.hunt_runs;
begin
    update public.hunt_runs set secs = greatest(coalesce(p_secs, 0), 0), closed_at = now() where run = p_run and closed_at is null returning * into h;
    if not found then return; end if;
    insert into public.hunt_day (user_id, env, day, used_s, card_s, runs)
        values (h.user_id, h.env, h.day, case when h.free then h.secs else 0 end, case when h.free then 0 else h.secs end, 1)
        on conflict (user_id, env, day) do update set used_s = public.hunt_day.used_s + excluded.used_s, card_s = public.hunt_day.card_s + excluded.card_s, runs = public.hunt_day.runs + 1;
    perform public._econ(h.user_id, jsonb_build_object('hunt_s|' || case when h.free then 'free' else 'card' end, h.secs, 'hunt_run|' || case when h.free then 'free' else 'card' end, 1));
end $$;
-- 把已經結束（結算、被新場次取代、超過 2 小時）卻沒有回報的場次結清：整場經過時間都算
create or replace function public._hunt_close(p_uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare h record;
begin
    for h in select hr.run, hr.at, (r.id is null) as gone, r.settled_at, r.sup from public.hunt_runs hr left join public.runs r on r.id = hr.run
             where hr.user_id = p_uid and hr.closed_at is null order by hr.at for update of hr loop
        continue when not h.gone and h.settled_at is null and h.sup is null and h.at > now() - interval '2 hours';
        perform public._hunt_charge(h.run, public._hunt_el(h.at, h.run));
    end loop;
end $$;
-- 用戶端顯示與判斷用：{ on, env, free_s, used_s, left_s, reset（下次重置，毫秒）, now, unl, card: { on, until, days, dia }, daily: { n, got }, runs }
create or replace function public._hunt_view(p_uid uuid, p_role text, p_env text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := public._hunt_cfg();
    td   date := (now() at time zone 'Asia/Taipei')::date;
    fs   integer := greatest(coalesce((c ->> 'free_s')::integer, 0), 0);
    used integer;
    a    public.hunt_acct;
    d    public.hunt_day;
begin
    select * into a from public.hunt_acct where user_id = p_uid and env = p_env;
    select * into d from public.hunt_day where user_id = p_uid and env = p_env and hunt_day.day = td;
    used := coalesce(d.used_s, 0) + coalesce((select sum(public._hunt_el(hr.at, hr.run)) from public.hunt_runs hr
        where hr.user_id = p_uid and hr.env = p_env and hr.closed_at is null and hr.free and hr.day = td), 0)::integer;
    return jsonb_build_object('on', public._hunt_mode(c, 'on', p_role, p_env), 'env', p_env, 'free_s', fs, 'used_s', least(used, fs), 'left_s', greatest(fs - used, 0),
        'reset', floor(extract(epoch from ((td + 1)::timestamp at time zone 'Asia/Taipei')) * 1000), 'now', floor(extract(epoch from now()) * 1000),
        'unl', public._hunt_mode(c, 'unl', p_role, p_env), 'runs', coalesce(d.runs, 0),
        'card', jsonb_build_object('on', coalesce(a.card_until > now(), false), 'until', case when a.card_until is not null then floor(extract(epoch from a.card_until) * 1000) end,
            'days', coalesce((c -> 'card' ->> 'days')::integer, 30), 'dia', coalesce((c -> 'card' ->> 'dia')::integer, 0)),
        'daily', jsonb_build_object('n', coalesce((c -> 'card' ->> 'dia')::integer, 0),
            'got', exists (select 1 from public.mcard_log l where l.user_id = p_uid and l.ev = 'daily' and l.day = td)));
end $$;

-- 目前的額度與月卡狀態（登入進城、打開討伐委託時問一次）。順便結清沒有回報的場次
create or replace function public.hunt_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('on', false); end if;
    perform public._hunt_close(uid);
    return public._hunt_view(uid, p.role, public._hunt_env(p.role));
end $$;

-- 用自動狩獵開一場。p_form／p_rev／p_key：帶魂魄出征時和 tf_run_start 相同；不帶魂魄時都給 null。
-- 回傳 run_start／tf_run_start 的結果再加上 hunt（最新狀態）；
--   不能開場：{ ok: false, reason: hunt_off | hunt_dg | quota（附 hunt）| run_start／tf_run_start 自己的原因（banned、restart、rslock、ops、dungeon、locked、cls、busy、stale、noscroll…） }
create or replace function public.hunt_run_start(p_dungeon text, p_diff integer, p_cls text, p_form text default null, p_rev integer default null, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._hunt_cfg();
    en  text;
    v   jsonb;
    rs  jsonb;
    rid uuid;
    fr  boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid for update; -- 同一個帳號的開場排隊（額度判斷不會被同時送出的請求繞過）
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    en := public._hunt_env(p.role);
    if not public._hunt_mode(c, 'on', p.role, en) then return jsonb_build_object('ok', false, 'reason', 'hunt_off'); end if;
    if public._ops_gate('hunt', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if jsonb_typeof(c -> 'dg') = 'array' and not (c -> 'dg') ? coalesce(p_dungeon, '') then return jsonb_build_object('ok', false, 'reason', 'hunt_dg'); end if;
    -- 只有這個帳號通關過的副本・難度才能自動狩獵（2026-12-19 創辦人指定；看伺服器的首次通關紀錄 run_firsts，不看用戶端）。手動出征不受影響
    if not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = p_dungeon and f.diff = p_diff) then return jsonb_build_object('ok', false, 'reason', 'hunt_clear'); end if;
    v := public._hunt_view(uid, p.role, en);
    fr := not (coalesce((v -> 'card' ->> 'on')::boolean, false) or coalesce((v ->> 'unl')::boolean, false));
    if fr and coalesce((v ->> 'left_s')::integer, 0) <= 0 then return jsonb_build_object('ok', false, 'reason', 'quota', 'hunt', v); end if;
    rs := case when p_form is null then public.run_start(p_dungeon, p_diff, p_cls) else public.tf_run_start(p_dungeon, p_diff, p_cls, p_form, p_rev, p_key) end;
    if not coalesce((rs ->> 'ok')::boolean, false) then return rs || jsonb_build_object('hunt', v); end if; -- 開場被拒絕：到這裡還沒寫入任何東西
    rid := (rs ->> 'run')::uuid;
    perform public._hunt_close(uid); -- 之前沒回報的場次（剛被這一場取代）在這裡結清
    insert into public.hunt_runs (run, user_id, env, day, free) values (rid, uid, en, (now() at time zone 'Asia/Taipei')::date, fr) on conflict (run) do nothing;
    delete from public.hunt_runs where user_id = uid and at < now() - interval '14 days';
    return rs || jsonb_build_object('hunt', public._hunt_view(uid, p.role, en));
end $$;

-- 結算後回報這一場 AI 實際操作了幾秒（玩家接管的時間不算）。只在場次已經結算或被取代之後接受；同一場只算一次。
-- 回傳 { ok: true, secs, hunt } 或 { ok: false, reason: norun | live, hunt }
create or replace function public.hunt_report(p_run uuid, p_secs integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    h   public.hunt_runs;
    en  text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    en := public._hunt_env(p.role);
    select * into h from public.hunt_runs where run = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun', 'hunt', public._hunt_view(uid, p.role, en)); end if;
    if h.closed_at is null then
        if exists (select 1 from public.runs r where r.id = p_run and r.settled_at is null and r.sup is null) then
            return jsonb_build_object('ok', false, 'reason', 'live', 'hunt', public._hunt_view(uid, p.role, en));
        end if;
        perform public._hunt_charge(p_run, least(greatest(coalesce(p_secs, 0), 0), public._hunt_el(h.at, p_run)));
        select * into h from public.hunt_runs where run = p_run;
    end if;
    return jsonb_build_object('ok', true, 'secs', h.secs, 'hunt', public._hunt_view(uid, p.role, en));
end $$;

-- 使用背包裡的一張冒險者月卡：扣道具、啟用或延長期限，一個交易完成。p_rev：用戶端手上的存檔版本（先把待上傳的進度送出再呼叫）。
-- p_k：mcard（30 天）或 mcard7（封測用七日月卡）；兩種的效果相同（不限時自動狩獵＋每日鑽石），只有天數不同，期限接在一起算。
-- 回傳 { ok: true, rev, data, hunt } 或 { ok: false, reason: banned | restart | ops | off | stale（附 rev）| noitem }
drop function if exists public.mcard_use(integer);
create or replace function public.mcard_use(p_rev integer, p_k text default 'mcard') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._hunt_cfg();
    en   text;
    d    jsonb;
    rv   integer;
    res  jsonb;
    kk   text := case when p_k = 'mcard7' then 'mcard7' else 'mcard' end;
    days integer := greatest(coalesce(case when p_k = 'mcard7' then coalesce((c -> 'card' ->> 'd7')::integer, 7) else (c -> 'card' ->> 'days')::integer end, 0), 0);
    til  timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('hunt', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    en := public._hunt_env(p.role);
    if days <= 0 or not public._hunt_mode(c, 'on', p.role, en) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    res := public._bag_take(d, kk, 1);
    if (res ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    d := res -> 'd';
    insert into public.hunt_acct (user_id, env, card_until, card_n) values (uid, en, now() + make_interval(days => days), 1)
        on conflict (user_id, env) do update set card_until = greatest(coalesce(public.hunt_acct.card_until, now()), now()) + make_interval(days => days), card_n = public.hunt_acct.card_n + 1, updated_at = now()
        returning card_until into til;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.mcard_log (user_id, env, ev, day, n, detail) values (uid, en, 'use', (now() at time zone 'Asia/Taipei')::date, days, jsonb_build_object('until', til, 'k', kk));
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mcard_use', uid, jsonb_build_object('env', en, 'k', kk, 'days', days, 'until', til));
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('k', kk, 'ev', 'use', 'ref', jsonb_build_object('until', til))));
    perform public._econ(uid, jsonb_build_object('mcard_use', 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'hunt', public._hunt_view(uid, p.role, en));
end $$;

-- 月卡的每日登入鑽石：月卡有效、今天（台灣日期）還沒領過才發；一個帳號一天一次（唯一索引擋重複與同時送出）。
-- 回傳 { ok: true, n, rev, data, hunt } 或 { ok: false, reason: banned | restart | ops | off | nocard | done | stale（附 rev） }
create or replace function public.mcard_daily(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._hunt_cfg();
    en  text;
    d   jsonb;
    rv  integer;
    n   integer := greatest(coalesce((c -> 'card' ->> 'dia')::integer, 0), 0);
    td  date := (now() at time zone 'Asia/Taipei')::date;
    got integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('hunt', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    en := public._hunt_env(p.role);
    if n <= 0 or not public._hunt_mode(c, 'on', p.role, en) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if not exists (select 1 from public.hunt_acct a where a.user_id = uid and a.env = en and a.card_until > now()) then return jsonb_build_object('ok', false, 'reason', 'nocard'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    insert into public.mcard_log (user_id, env, ev, day, n) values (uid, en, 'daily', td, n) on conflict do nothing;
    get diagnostics got = row_count;
    if got = 0 then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    d := jsonb_set(d, '{dia}', to_jsonb(coalesce(case when jsonb_typeof(d -> 'dia') = 'number' then floor((d ->> 'dia')::numeric) end, 0) + n));
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mcard_daily', uid, jsonb_build_object('env', en, 'n', n, 'day', td));
    perform public._econ(uid, jsonb_build_object('dia_in:mcard', n));
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d, 'hunt', public._hunt_view(uid, p.role, en));
end $$;

-- GM：查看設定與某個帳號的額度／月卡紀錄（唯讀）
create or replace function public.gm_hunt_get(p_user uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('cfg', public._hunt_cfg(), 'now', now(),
        'acct', coalesce((select jsonb_agg(to_jsonb(a) order by a.env) from public.hunt_acct a where a.user_id = p_user), '[]'::jsonb),
        'days', coalesce((select jsonb_agg(to_jsonb(d) order by d.day desc, d.env) from (select * from public.hunt_day x where x.user_id = p_user order by x.day desc limit 14) d), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(l) order by l.at desc) from (select * from public.mcard_log x where x.user_id = p_user order by x.at desc limit 40) l), '[]'::jsonb),
        'role', (select pr.role from public.profiles pr where pr.id = p_user));
end $$;
-- GM：調整某個帳號在某一站的月卡期限或今天已用的免費時間（測試與客服用；每次都寫稽核紀錄）。
--   p_patch：card_days 數字（0＝立刻到期；其他＝從現在起算幾天，可以有小數，例如 0.001 測試到期）、used_s 今天已用秒數、
--            daily_clear true＝清掉今天的每日鑽石紀錄（會讓今天可以再領一次，所以只能用在測試帳號或 GM 身上）
create or replace function public.gm_hunt_set(p_user uuid, p_env text, p_patch jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    td  date := (now() at time zone 'Asia/Taipei')::date;
    rl  text;
    cd  numeric;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_env not in ('prod', 'beta') or p_patch is null or jsonb_typeof(p_patch) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    select pr.role into rl from public.profiles pr where pr.id = p_user;
    if not found then return jsonb_build_object('ok', false, 'reason', 'nouser'); end if;
    if p_patch ? 'card_days' then
        if jsonb_typeof(p_patch -> 'card_days') <> 'number' or (p_patch ->> 'card_days')::numeric not between 0 and 3660 then return jsonb_build_object('ok', false, 'reason', 'field', 'k', 'card_days'); end if;
        cd := (p_patch ->> 'card_days')::numeric;
        insert into public.hunt_acct (user_id, env, card_until) values (p_user, p_env, now() + make_interval(secs => (cd * 86400)::double precision))
            on conflict (user_id, env) do update set card_until = excluded.card_until, updated_at = now();
    end if;
    if p_patch ? 'used_s' then
        if jsonb_typeof(p_patch -> 'used_s') <> 'number' or (p_patch ->> 'used_s')::numeric not between 0 and 86400 then return jsonb_build_object('ok', false, 'reason', 'field', 'k', 'used_s'); end if;
        insert into public.hunt_day (user_id, env, day, used_s) values (p_user, p_env, td, floor((p_patch ->> 'used_s')::numeric)::integer)
            on conflict (user_id, env, day) do update set used_s = excluded.used_s;
    end if;
    if coalesce((p_patch ->> 'daily_clear')::boolean, false) then
        if rl not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'tester_only'); end if;
        delete from public.mcard_log l where l.user_id = p_user and l.ev = 'daily' and l.day = td;
    end if;
    insert into public.mcard_log (user_id, env, ev, day, detail) values (p_user, p_env, 'gm', td, p_patch || jsonb_build_object('reason', btrim(p_reason)));
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_hunt_set', p_user, jsonb_build_object('env', p_env, 'patch', p_patch, 'reason', btrim(p_reason)));
    return jsonb_build_object('ok', true, 'acct', (select to_jsonb(a) from public.hunt_acct a where a.user_id = p_user and a.env = p_env));
end $$;
-- GM：營運開關（開放對象 on、全員不限時 unl、每日免費秒數 free_s）。月卡天數與鑽石數是定價的一部分，不放在這裡。
--   p_patch 例：{"on":{"beta":"tester","prod":"off"}}、{"unl":{"prod":"all"}}、{"free_s":3600}
create or replace function public.gm_hunt_cfg(p_patch jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    o jsonb;
    n jsonb;
    kk text;
    ss text;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_patch is null or jsonb_typeof(p_patch) <> 'object' or (select count(*) from jsonb_object_keys(p_patch)) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    select gc.v into o from public.game_config gc where gc.k = 'hunt' for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    n := o;
    for kk in select jsonb_object_keys(p_patch) loop
        if kk in ('on', 'unl') then
            if jsonb_typeof(p_patch -> kk) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            for ss in select jsonb_object_keys(p_patch -> kk) loop
                if ss not in ('prod', 'beta') or coalesce(p_patch -> kk ->> ss, '') not in ('off', 'tester', 'all') then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            end loop;
            n := jsonb_set(n, array[kk], coalesce(n -> kk, '{}'::jsonb) || (p_patch -> kk));
        elsif kk = 'free_s' then
            if jsonb_typeof(p_patch -> kk) <> 'number' or (p_patch ->> kk)::numeric not between 0 and 86400 then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            n := jsonb_set(n, array[kk], to_jsonb(floor((p_patch ->> kk)::numeric)::integer));
        else return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk);
        end if;
    end loop;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    update public.game_config set v = n, updated_at = now() where k = 'hunt';
    return jsonb_build_object('ok', true, 'before', o, 'after', n);
end $$;

revoke all on function public._hunt_cfg(), public._hunt_env(text), public._hunt_mode(jsonb, text, text, text), public._hunt_el(timestamptz, uuid), public._hunt_charge(uuid, integer), public._hunt_close(uuid),
    public._hunt_view(uuid, text, text), public.hunt_state(), public.hunt_run_start(text, integer, text, text, integer, text), public.hunt_report(uuid, integer), public.mcard_use(integer, text), public.mcard_daily(integer),
    public.gm_hunt_get(uuid), public.gm_hunt_set(uuid, text, jsonb, text), public.gm_hunt_cfg(jsonb, text) from public, anon, authenticated;
grant execute on function public.hunt_state(), public.hunt_run_start(text, integer, text, text, integer, text), public.hunt_report(uuid, integer), public.mcard_use(integer, text), public.mcard_daily(integer),
    public.gm_hunt_get(uuid), public.gm_hunt_set(uuid, text, jsonb, text), public.gm_hunt_cfg(jsonb, text) to authenticated;
-- @hunt-end
-- @wb-begin
-- ── 世界 BOSS「血月降臨」（PLAN-006；T-W01／T-W02）────────────────────────────────────────────
--   每週一場、全服同一場、最多 cap 人。古龍的生命、階段、貢獻由 VPS 上的伺服器服務（tools/worldboss/wb-server.mjs）決定，
--   資料庫負責：排程、資格、名額與位置代號、金鑰發放、戰鬥結果「只收一次」、獎勵「只擲一次、每人只領一次」。
--   * 服務用專用金鑰（請求標頭 x-ol-wb-key，只存雜湊於 wb_keys）呼叫 wb_svc；玩家不能呼叫它的任何動作。
--   * 服務交來的只有「戰鬥結果」；獎勵內容由這裡依設定擲出。服務的金鑰外洩最多能讓一場的貢獻名單不實，不能直接寫資產。
--   * 參加時記下單一操作權的世代（sg）：後來在別處登入＝這個位置失效（名單回報 ok=false，服務不再收它的輸入）。
--   * 站別：Beta 站的場次是測試場——獎勵只記錄、不寫進存檔（和 Beta 團本一樣）。正式站寫存檔、放不下寄 48 小時信件。
--   * 開關：game_config 'wb'.on = { prod, beta }（off／tester／all），預設正式站關閉。數值全部是候選值（PLAN-006），放在 'wb'。
--   這一段（@wb-begin～@wb-end）可以整段重複執行，也就是更新檔 supabase/patch-wb.sql 的全部內容；還原用 supabase/patch-wb-rollback.sql。
insert into public.game_config (k, v) values ('wb', '{"on":{"prod":"off","beta":"tester"},"dow":0,"hh":20,"mm":0,"pre":3600,"cap":50,"need":{"dg":"goblin","df":0},
  "sim":{"gather":300,"intro":25,"limit":900,"late":600,"perHp":200000,"hpN":20,"hpExp":0.5,"minN":10,"vuCrash":12},"testBots":24,
  "rw":{"dg":"castle","src":"lord","pq":[0,0,55,15,3,0],"ppq":[0,40,15,3,0,0],"fpq":[0,40,15,3,0,0],
        "bag":[[100,[["purse2",1,1,1]]]],"pbag":[[100,[["stone",1,3,5]]]],"fbag":[[100,[["stone",1,2,3]]],[100,[["purse1",1,1,1]]]],"heart":null}}'::jsonb) on conflict (k) do nothing;

-- 2026-12-20 難度基準改為「約 20 名正常裝備的玩家認真打」（創辦人）：生命＝perHp × 20 × (人數 ÷ 20)^0.5，至少按 10 人算；已有設定的資料庫在這裡更新這幾個值
update public.game_config set v = jsonb_set(v, '{sim}', coalesce(v -> 'sim', '{}'::jsonb) || '{"perHp":200000,"hpN":20,"hpExp":0.5,"minN":10,"vuCrash":12}'::jsonb)
    where k = 'wb' and coalesce((v -> 'sim' ->> 'hpN')::integer, 0) <> 20;
-- 2026-12-20 世界 BOSS v2（Beta）：活動時段 20:00～21:00（開戰後 3275 秒；古龍還活著就能進場，最後 75 秒不再收新人）。只給 Beta 站（見 _wb_sim）
update public.game_config set v = v || '{"sim2":{"limit":3275,"late":3200}}'::jsonb where k = 'wb' and not (v ? 'sim2');

create table if not exists public.wb_keys (
    id         bigint generated always as identity primary key,
    label      text not null unique check (label ~ '^[A-Za-z0-9_.-]{1,40}$'),
    hash       bytea not null unique check (length(hash) = 32),
    env        text not null check (env in ('prod', 'beta')),
    created_at timestamptz not null default now(),
    revoked_at timestamptz,
    last_at    timestamptz
);
create table if not exists public.wb_events (
    id        uuid primary key default gen_random_uuid(),
    env       text not null check (env in ('prod', 'beta')),
    kind      text not null default 'weekly' check (kind in ('weekly', 'test')),
    t0        timestamptz not null,                 -- 裂隙開啟（開始集結）的時間
    state     text not null default 'sched' check (state in ('sched', 'open', 'run', 'done', 'void')),
    cfg       jsonb not null default '{}'::jsonb,   -- 這一場的模擬設定（建立時從 'wb'.sim 複製；測試場可以縮短集結）
    secret    text, anchor text, hz integer,
    st        jsonb, st_at timestamptz,             -- 服務回報的即時狀態（階段、生命千分比、人數）
    res       text, result jsonb, heart uuid,
    by        uuid,
    created_at timestamptz not null default now(), ended_at timestamptz,
    unique (env, t0)
);
create table if not exists public.wb_joins (
    ev        uuid not null references public.wb_events (id) on delete cascade,
    user_id   uuid not null references auth.users (id) on delete cascade,
    slot      integer not null,
    name      text not null, cls text, skin text,
    sg        bigint not null default 0,
    joined_at timestamptz not null default now(),
    primary key (ev, user_id), unique (ev, slot)
);
alter table public.wb_joins add column if not exists pots jsonb not null default '{}'::jsonb; -- 結算時從存檔扣掉的藥水（正式站）／回報的藥水（Beta 只記錄）
create table if not exists public.wb_rewards (
    ev        uuid not null references public.wb_events (id) on delete cascade,
    user_id   uuid not null references auth.users (id) on delete cascade,
    tier      integer not null, score numeric not null default 0,
    titles    jsonb not null default '[]'::jsonb,
    gear      jsonb not null default '[]'::jsonb,   -- 擲出的裝備代碼
    bag       jsonb not null default '[]'::jsonb,   -- [[道具, 數量], …]
    heart     boolean not null default false,
    stat      jsonb,
    claimed_at timestamptz, res jsonb,
    primary key (ev, user_id)
);
alter table public.wb_keys enable row level security; alter table public.wb_events enable row level security;
alter table public.wb_joins enable row level security; alter table public.wb_rewards enable row level security;
revoke all on public.wb_keys, public.wb_events, public.wb_joins, public.wb_rewards from public, anon, authenticated;
create index if not exists wb_events_env_t0 on public.wb_events (env, t0 desc);
create index if not exists wb_rewards_user on public.wb_rewards (user_id) where claimed_at is null;

create or replace function public._wb_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'wb'), '{}'::jsonb)
$$;
-- 這一站的開放對象（off／tester／all）
create or replace function public._wb_mode(p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce(case when jsonb_typeof(c -> 'on') = 'object' then c -> 'on' ->> p_env else c ->> 'on' end, 'off') from (select public._wb_cfg() as c) x
$$;
-- 這一站場次的模擬設定：'wb'.sim；Beta 站另外疊上 'wb'.sim2（2026-12-20 世界 BOSS v2：活動時段 20:00～21:00、隨時可以進場——
--   Beta 和內測服共用這個資料庫，內測服還是第一版，所以 v2 的時段只放在 sim2，正式上線時再搬進 sim）
create or replace function public._wb_sim(p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(c -> 'sim', '{}'::jsonb) || case when p_env = 'beta' and jsonb_typeof(c -> 'sim2') = 'object' then c -> 'sim2' else '{}'::jsonb end from (select public._wb_cfg() as c) x
$$;
-- 下一場每週場次的開場時間（台灣時間 dow hh:mm；正在進行的時段內回傳這一場）
create or replace function public._wb_next(p_now timestamptz, p_env text) returns timestamptz
language sql stable security definer set search_path = '' as $$
    with c as (select public._wb_cfg() as v, public._wb_sim(p_env) as s),
         k as (select coalesce((v ->> 'dow')::integer, 0) as dow, coalesce((v ->> 'hh')::integer, 20) as hh, coalesce((v ->> 'mm')::integer, 0) as mm,
                      coalesce((s ->> 'gather')::integer, 300) + coalesce((s ->> 'intro')::integer, 25) + coalesce((s ->> 'limit')::integer, 900) + 300 as span from c),
         d as (select (date_trunc('day', p_now at time zone 'Asia/Taipei') + make_interval(days => g, hours => k.hh, mins => k.mm)) at time zone 'Asia/Taipei' as t, k.span, k.dow, g from k, generate_series(-1, 7) g)
    select min(d.t) from d where extract(dow from d.t at time zone 'Asia/Taipei')::integer = d.dow and d.t + make_interval(secs => d.span) > p_now
$$;
create or replace function public._wb_next(p_now timestamptz) returns timestamptz
language sql stable security definer set search_path = '' as $$ select public._wb_next(p_now, 'prod') $$;
create or replace function public._wb_need(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    with n as (select public._wb_cfg() -> 'need' as v)
    select case when jsonb_typeof(n.v) is distinct from 'object' then true
        else exists (select 1 from public.run_firsts f where f.user_id = p_uid and f.dungeon = n.v ->> 'dg' and f.diff >= coalesce((n.v ->> 'df')::integer, 0)) end from n
$$;
-- 這一站目前相關的場次：還沒結束的最早一場；沒有就 null
create or replace function public._wb_cur(p_env text) returns uuid
language sql stable security definer set search_path = '' as $$
    select e.id from public.wb_events e where e.env = p_env and e.state in ('sched', 'open', 'run') and e.t0 > now() - interval '80 minutes' order by e.t0 limit 1 -- v2 的場次最長約 1 小時
$$;
create or replace function public._wb_hex(p text) returns text
language sql immutable set search_path = '' as $$ select left(encode(sha256(convert_to(p, 'UTF8')), 'hex'), 32) $$;

-- 玩家：活動資訊（唯讀）。回傳 { ok, on, now, next（每週場開場時間，毫秒）, pre（幾秒前開始預告）, cap, can（資格）,
--   ev: { id, t0, kind, state, st, n, joined, gather, intro, late } | null, claim: [未領的場次…], tester }
create or replace function public.wb_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); env0 text := public._raid_env(); md text; e public.wb_events; ev jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    md := public._wb_mode(env0);
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', true, 'on', false, 'chest', public._wb_chest_view(uid, p.role, env0)); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0);
    if found then
        ev := jsonb_build_object('id', e.id, 't0', floor(extract(epoch from e.t0) * 1000), 'kind', e.kind, 'state', e.state, 'st', case when e.st_at > now() - interval '30 seconds' then e.st end,
            'n', (select count(*) from public.wb_joins j where j.ev = e.id), 'joined', exists (select 1 from public.wb_joins j where j.ev = e.id and j.user_id = uid),
            'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'late', coalesce((e.cfg ->> 'late')::integer, 600), 'limit', coalesce((e.cfg ->> 'limit')::integer, 900));
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000), 'next', floor(extract(epoch from public._wb_next(now(), env0)) * 1000),
        'pre', coalesce((c ->> 'pre')::integer, 3600), 'cap', coalesce((c ->> 'cap')::integer, 50), 'can', public._wb_need(uid), 'ev', ev,
        'claim', coalesce((select jsonb_agg(r.ev order by x.t0) from public.wb_rewards r join public.wb_events x on x.id = r.ev where r.user_id = uid and r.claimed_at is null and x.env = env0 and (x.ended_at > now() - interval '7 days' or r.chest > 0)), '[]'::jsonb),
        'tester', env0 = 'beta' and p.role in ('tester', 'gm'), 'chest', public._wb_chest_view(uid, p.role, env0));
end $$;

-- 玩家：走進裂隙。成功回傳 { ok, id, slot, key（自己的輸入金鑰）, tin, tout（頻道）, anchor（快照金鑰鏈的錨點）, hz, t0, now, gather, intro }
--   失敗 reason：banned｜restart｜ops｜off｜need（還沒通關門檻副本）｜none（現在沒有場次）｜early｜late｜full｜wait（服務還沒準備好，稍後再試）
create or replace function public.wb_join() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); env0 text := public._raid_env(); md text; e public.wb_events; j public.wb_joins;
    sl integer; mx integer; nm text; cl text; sk text; late integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    md := public._wb_mode(env0);
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 最低用戶端版本（'wb'.cv = { prod, beta }）：古龍的戰場協定改版時，舊版頁面不能進入新版伺服器的場次
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((c -> 'cv' ->> env0)::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    if not public._wb_need(uid) then return jsonb_build_object('ok', false, 'reason', 'need'); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0) for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if now() < e.t0 then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
    if e.state = 'sched' or e.secret is null then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
    late := coalesce((e.cfg ->> 'gather')::integer, 300) + coalesce((e.cfg ->> 'intro')::integer, 25) + coalesce((e.cfg ->> 'late')::integer, 600);
    select * into j from public.wb_joins where ev = e.id and user_id = uid;
    if not found then
        if now() > e.t0 + make_interval(secs => late) then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
        mx := least(greatest(coalesce((c ->> 'cap')::integer, 50), 1), 200);
        select g into sl from generate_series(0, mx - 1) g where not exists (select 1 from public.wb_joins x where x.ev = e.id and x.slot = g) order by g limit 1;
        if sl is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        select s.data ->> 'name', s.data ->> 'cls', case when p.role = 'gm' and s.data ->> 'skin' = 'royal' and s.data ->> 'cls' = 'knight' then 'royal' else '' end
            into nm, cl, sk from public.saves s where s.user_id = uid;
        insert into public.wb_joins (ev, user_id, slot, name, cls, skin, sg) values (e.id, uid, sl, left(coalesce(nullif(p.name, ''), nm, '勇者'), 20), cl, coalesce(sk, ''), public._seat_gen(uid)) returning * into j;
    else
        update public.wb_joins set sg = public._seat_gen(uid) where ev = e.id and user_id = uid returning * into j; -- 重新進場（重連、換裝置後回來）：同一個位置
    end if;
    return jsonb_build_object('ok', true, 'id', e.id, 'slot', j.slot, 'key', public._wb_hex('oldland-wb-key|' || e.secret || '|' || j.slot || '|' || uid),
        'tin', public._wb_hex('oldland-wb-topic|in|' || e.secret), 'tout', public._wb_hex('oldland-wb-topic|out|' || e.secret), 'anchor', e.anchor, 'hz', e.hz,
        't0', floor(extract(epoch from e.t0) * 1000), 'now', floor(extract(epoch from clock_timestamp()) * 1000),
        'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'kind', e.kind);
end $$;

-- 一位參加者的獎勵（結算時由 _wb_settle 呼叫一次）。回傳 { gear: [代碼…], bag: [[道具, 數量]…] }
create or replace function public._wb_roll(p_res text, p_tier integer, p_brk integer, p_cls text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    rw jsonb := public._wb_cfg() -> 'rw'; lc jsonb := public._cfg(); dg jsonb; pool jsonb; gear jsonb := '[]'::jsonb; bag jsonb := '[]'::jsonb; it text; i integer; n integer;
begin
    if jsonb_typeof(rw) is distinct from 'object' then return jsonb_build_object('gear', gear, 'bag', bag); end if; -- 設定漏填＝不發
    dg := public._gear_g2(lc -> 'dg' -> (rw ->> 'dg'), lc); pool := coalesce(dg -> (rw ->> 'src'), '[]'::jsonb);
    if p_res = 'win' then
        n := least(greatest(p_tier, 0), 3); -- 討伐者 1 次、勇者 2 次、英雄 3 次；0＝只有部位寶箱（血月古龍狩獵寶箱開放後，最高貢獻以外的人：見 _wb_settle）
        for i in 1 .. n loop
            if jsonb_typeof(rw -> 'pq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'pq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        end loop;
        if n > 0 then bag := bag || public._raid_bag(rw -> 'bag'); end if;
    else
        if p_tier >= 2 and jsonb_typeof(rw -> 'fpq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'fpq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        bag := bag || public._raid_bag(rw -> 'fbag');
    end if;
    for i in 1 .. least(greatest(p_brk, 0), 3) loop -- 每斷一個部位，每個人多一個部位寶箱（失敗也照發）
        if jsonb_typeof(rw -> 'ppq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'ppq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        bag := bag || public._raid_bag(rw -> 'pbag');
    end loop;
    select coalesce(jsonb_agg(jsonb_build_array(y.k, y.n2)), '[]'::jsonb) into bag from (select x ->> 0 as k, sum((x ->> 1)::integer) as n2 from jsonb_array_elements(bag) t(x) where (lc -> 'items') ? (x ->> 0) and (x ->> 1)::integer > 0 group by 1) y;
    return jsonb_build_object('gear', gear, 'bag', bag);
end $$;

-- 結算（只做一次）：把服務交來的結果對回 wb_joins（以位置代號對帳號，不採信結果裡的帳號），擲出每個人的獎勵、抽出血月之心。
create or replace function public._wb_settle(p_ev uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    e public.wb_events; r jsonb; j public.wb_joins; res text; tier integer; brk integer; rl jsonb; tt jsonb; hs integer := null; hu uuid; tot numeric := 0; x numeric; lc jsonb := public._cfg();
    beams jsonb := '[]'::jsonb; bq integer; n integer := 0; ins integer; h record; bc bigint; pu jsonb; pt jsonb; sd jsonb; srv integer; put jsonb; pk text; pn integer;
    chs boolean; tops integer; ch integer;
begin
    select * into e from public.wb_events where id = p_ev for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if e.state = 'done' then return jsonb_build_object('ok', true, 'dup', true, 'heart', (select w.slot from public.wb_joins w where w.ev = p_ev and w.user_id = e.heart), 'beams', coalesce(e.result -> 'beams', '[]'::jsonb)); end if;
    if e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    res := case when p_result ->> 'res' = 'win' then 'win' else 'fail' end;
    brk := least(coalesce(jsonb_array_length(case when jsonb_typeof(p_result -> 'brk') = 'array' then p_result -> 'brk' else '[]'::jsonb end), 0), 3);
    -- 血月古龍狩獵寶箱（2026-12-21，'wb'.chest.on 這一站沒關）：討伐成功時，有效貢獻（tier ≥ 1）的每個人一個寶箱（回村莊才能開）；
    --   只有最高貢獻的那一位保留原本的現場掉寶（依階級擲 pq 與錢袋）；部位寶箱、血月之心、光柱照舊。最高貢獻＝分數（四捨五入到 0.01，和服務送給用戶端的一樣）最高、同分取位置小的
    chs := res = 'win' and public._wb_chest_mode(e.env) <> 'off';
    if chs then
        select (y ->> 'slot')::integer into tops from jsonb_array_elements(case when jsonb_typeof(p_result -> 'rows') = 'array' then p_result -> 'rows' else '[]'::jsonb end) t(y)
            where coalesce((y ->> 'tier')::integer, 0) >= 1 and exists (select 1 from public.wb_joins w where w.ev = p_ev and w.slot = (y ->> 'slot')::integer)
            order by round(coalesce((y ->> 'sc')::numeric, 0) * 100) desc, (y ->> 'slot')::integer limit 1;
    end if;
    for r in select y from jsonb_array_elements(case when jsonb_typeof(p_result -> 'rows') = 'array' then p_result -> 'rows' else '[]'::jsonb end) t(y) loop
        tier := least(greatest(coalesce((r ->> 'tier')::integer, 0), 0), 3);
        select * into j from public.wb_joins where ev = p_ev and slot = (r ->> 'slot')::integer;
        continue when not found;
        -- 藥水（2026-12-20 創辦人：由伺服器在場次結算時處理，不能靠不領獎躲掉）：不論有沒有獎勵，正式站直接從存檔扣（最多扣到背包裡有的）；Beta 只記錄
        pu := public._pots_max(null, r -> 'pots', lc);
        if pu <> '{}'::jsonb then
            if e.env = 'prod' then
                pt := '{}'::jsonb;
                select data, rev into sd, srv from public.saves where user_id = j.user_id for update;
                if found then
                    for pk, pn in select t.key, (t.value #>> '{}')::integer from jsonb_each(pu) t order by t.key loop
                        continue when pn <= 0;
                        put := public._bag_take(sd, pk, pn); sd := put -> 'd'; pn := (put ->> 'n')::integer;
                        if pn > 0 then pt := pt || jsonb_build_object(pk, pn); end if;
                    end loop;
                    if pt <> '{}'::jsonb then
                        update public.saves set data = sd, rev = srv + 1, updated_at = now() where user_id = j.user_id;
                        perform public._econ(j.user_id, (select jsonb_object_agg('pot_use:' || t.key || '|wb', t.value) from jsonb_each(pt) t));
                    end if;
                end if;
                pu := pt;
            end if;
            update public.wb_joins set pots = pu where ev = p_ev and user_id = j.user_id;
        end if;
        continue when tier < 1;
        rl := public._wb_roll(res, case when chs and j.slot is distinct from tops then 0 else tier end, brk, j.cls);
        ch := case when chs then 1 else 0 end;
        tt := (select coalesce(jsonb_agg(z.k), '[]'::jsonb) from jsonb_each(case when jsonb_typeof(p_result -> 'titles') = 'object' then p_result -> 'titles' else '{}'::jsonb end) z(k, v) where jsonb_typeof(z.v) = 'number' and (z.v #>> '{}')::integer = j.slot);
        insert into public.wb_rewards (ev, user_id, tier, score, titles, gear, bag, stat, chest, top) values (p_ev, j.user_id, tier, coalesce((r ->> 'sc')::numeric, 0), tt, rl -> 'gear', rl -> 'bag',
            jsonb_build_object('dmg', r -> 'dmg', 'res', r -> 'res', 'bz', r -> 'bz', 'kills', r -> 'kills', 'downs', r -> 'downs', 'act', r -> 'act'), ch, chs and j.slot = tops) on conflict do nothing;
        get diagnostics ins = row_count;
        continue when ins = 0;
        n := n + 1; tot := tot + tier;
        select max(coalesce((lc -> 'items' -> (g #>> '{}') ->> 'q')::integer, 0)) into bq from jsonb_array_elements(rl -> 'gear') t2(g);
        if coalesce(bq, 0) >= 3 then beams := beams || jsonb_build_array(jsonb_build_array(j.slot, bq)); end if; -- 紫色以上：全場看得到光柱
    end loop;
    if res = 'win' and tot > 0 then -- 血月之心：全場一件，權重 討伐者 1：勇者 2：英雄 3
        x := random() * tot;
        for h in select w.slot, w.user_id, rw2.tier from public.wb_rewards rw2 join public.wb_joins w on w.ev = rw2.ev and w.user_id = rw2.user_id where rw2.ev = p_ev order by w.slot loop
            x := x - h.tier; hs := h.slot; hu := h.user_id; exit when x < 0;
        end loop;
        update public.wb_rewards set heart = true where ev = p_ev and user_id = hu;
    end if;
    if res = 'win' and n > 0 then -- 只有演練同伴的演練場（沒有真人得到獎勵）不廣播。全服廣播（world_bc，只有伺服器能寫）：幾個人、多久、血月之心落在誰身上。只在這一場所屬的站顯示；寫不進去不影響結算
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data) values (case when e.env = 'beta' then 'beta' else 'prod' end, 'wb', 'wb:' || p_ev::text, hu,
                jsonb_build_object('c', n, 't', least(greatest(coalesce(floor((p_result ->> 't')::numeric), 0), 0), 86400)::integer, 'n', (select pf.name from public.profiles pf where pf.id = hu)))
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    update public.wb_events set state = 'done', res = res, result = (p_result - 'rows') || jsonb_build_object('beams', beams, 'n_rw', n) || case when chs then jsonb_build_object('top', tops, 'chest', true) else '{}'::jsonb end, heart = hu, ended_at = now(), secret = null where id = p_ev;
    insert into public.audit_log (actor, action, target, detail) values (null, 'wb_end', hu, jsonb_build_object('ev', p_ev, 'env', e.env, 'kind', e.kind, 'res', res, 't', p_result -> 't', 'n', p_result -> 'n', 'rewarded', n, 'brk', brk, 'titles', p_result -> 'titles', 'flags', p_result -> 'flags'));
    return jsonb_build_object('ok', true, 'heart', hs, 'beams', beams, 'n', n, 'bc', bc, 'top', tops, 'chest', chs);
end $$;

-- 伺服器服務的接口（HTTPS＋專用金鑰；玩家沒有金鑰）。p_what：sched｜open｜roster｜end
create or replace function public.wb_svc(p_what text, p_arg jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    h text; k public.wb_keys; c jsonb := public._wb_cfg(); env0 text; e public.wb_events; t timestamptz; id0 uuid;
begin
    begin h := (nullif(current_setting('request.headers', true), '')::jsonb) ->> 'x-ol-wb-key'; exception when others then h := null; end;
    if h is null or h !~ '^olw_[A-Za-z0-9_-]{43}$' then perform set_config('response.status', '401', true); return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    select * into k from public.wb_keys where hash = sha256(convert_to(h, 'UTF8')) and revoked_at is null for update;
    if not found then perform set_config('response.status', '401', true); return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    if k.last_at is null or k.last_at < now() - interval '60 seconds' then update public.wb_keys set last_at = now() where id = k.id; end if;
    env0 := k.env; -- 站別由金鑰決定（不採信請求內容）
    if p_what = 'sched' then
        update public.wb_events set state = 'void', ended_at = now() where env = env0 and ((state = 'sched' and t0 < now() - interval '4 minutes') or (state in ('open', 'run') and coalesce(st_at, t0) < now() - interval '5 minutes' and t0 < now() - interval '5 minutes'));
        if public._wb_mode(env0) <> 'off' then -- 每週場：開場前 10 分鐘建立
            t := public._wb_next(now(), env0);
            if t is not null and t - now() < interval '10 minutes' and t > now() - interval '4 minutes' then
                insert into public.wb_events (env, kind, t0, cfg) values (env0, 'weekly', t, public._wb_sim(env0)) on conflict (env, t0) do nothing;
            end if;
        end if;
        -- 'open' 但還沒有人進場、開場不到 4 分鐘：服務在「登記金鑰鏈 → 裂隙打開」之間重啟（沒有存檔點），可以重新接手，不要讓這一場作廢
        select * into e from public.wb_events w where w.env = env0 and (w.state = 'sched' or (w.state = 'open' and w.t0 > now() - interval '4 minutes' and not exists (select 1 from public.wb_joins j where j.ev = w.id))) order by w.t0 limit 1;
        if not found then return jsonb_build_object('ok', true, 'ev', null); end if;
        return jsonb_build_object('ok', true, 'ev', jsonb_build_object('id', e.id, 'left', round(extract(epoch from e.t0 - clock_timestamp())::numeric, 1), 'kind', e.kind), 'sim', e.cfg);
    end if;
    begin id0 := (p_arg ->> 'id')::uuid; exception when others then id0 := null; end;
    select * into e from public.wb_events where id = id0 and env = env0 for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if p_what = 'open' then
        if e.state <> 'sched' and not (e.state = 'open' and e.t0 > now() - interval '4 minutes' and not exists (select 1 from public.wb_joins j where j.ev = e.id)) then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
        if coalesce(p_arg ->> 'secret', '') !~ '^[0-9a-f]{32,96}$' or coalesce(p_arg ->> 'anchor', '') !~ '^[0-9a-f]{32}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        update public.wb_events set state = 'open', secret = p_arg ->> 'secret', anchor = p_arg ->> 'anchor', hz = least(greatest(coalesce((p_arg ->> 'hz')::integer, 8), 1), 30), st_at = now() where id = e.id;
        return jsonb_build_object('ok', true, 'left', round(extract(epoch from e.t0 - clock_timestamp())::numeric, 1));
    elsif p_what = 'roster' then
        if e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
        update public.wb_events set st = jsonb_build_object('st', p_arg -> 'st', 'hp', p_arg -> 'hp', 'n', p_arg -> 'n', 't', p_arg -> 't'), st_at = now(), state = case when coalesce((p_arg ->> 'st')::integer, 0) >= 3 then 'run' else state end where id = e.id;
        return jsonb_build_object('ok', true, 'rows', coalesce((select jsonb_agg(jsonb_build_object('slot', j.slot, 'uid', j.user_id, 'name', j.name, 'cls', j.cls, 'skin', j.skin,
            'ok', j.sg = public._seat_gen(j.user_id) and not coalesce((select pf.banned from public.profiles pf where pf.id = j.user_id), true)) order by j.slot) from public.wb_joins j where j.ev = e.id), '[]'::jsonb));
    elsif p_what = 'end' then
        if jsonb_typeof(p_arg -> 'result') is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return public._wb_settle(e.id, p_arg -> 'result');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'what');
end $$;

-- 玩家：領取一場的獎勵（每場每人一次）。Beta 站：只回傳內容、不寫存檔。正式站：寫進背包（放不下寄 48 小時信件）。
--   回傳 { ok, res, tier, titles, gear, bag, heart, test, mail, rev, data } 或 { ok:false, reason: banned｜ops｜none｜stale }
-- p_pots：保留給 ?v=289 的用戶端，不使用。藥水改在場次結算（_wb_settle）時由資料庫直接扣，領獎時只顯示扣了多少。
drop function if exists public.wb_claim(uuid, integer);
create or replace function public.wb_claim(p_ev uuid, p_rev integer, p_pots jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); e public.wb_events; w public.wb_rewards; lc jsonb := public._cfg();
    d jsonb; rv integer; put jsonb; mi jsonb := '[]'::jsonb; ml jsonb; it text; bx jsonb; q integer; bec jsonb := '{}'::jsonb; res jsonb; mc jsonb := '[]'::jsonb; cm bigint; i integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 獎勵
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into e from public.wb_events where id = p_ev and env = env0 and state = 'done';
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into w from public.wb_rewards where ev = p_ev and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if w.claimed_at is not null then return w.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv); end if;
    if e.ended_at < now() - interval '7 days' and w.chest <= 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if; -- 有血月古龍狩獵寶箱的獎勵沒有領取期限
    res := jsonb_build_object('res', e.res, 'tier', w.tier, 'titles', w.titles, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart, 'test', env0 = 'beta', 'stat', w.stat, 'chest', w.chest, 'top', w.top);
    if env0 = 'prod' then
        if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        for it in select g #>> '{}' from jsonb_array_elements(w.gear) t(g) loop
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            q := coalesce((lc -> 'items' -> it ->> 'q')::integer, 0);
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('wb', p_ev))));
            bec := bec || jsonb_build_object('gear:q' || q || ':0|wb', coalesce((bec ->> ('gear:q' || q || ':0|wb'))::numeric, 0) + 1);
            if q >= 4 then perform public._bc_add(uid, 'drop', 'wb:' || p_ev || ':' || uid || ':' || it, jsonb_build_object('k', it, 'q', q, 'src', 'wb')); end if;
        end loop;
        for bx in select x from jsonb_array_elements(w.bag) t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|wb', coalesce((bec ->> ('drop_out:' || (bx ->> 0) || '|wb'))::numeric, 0) + (bx ->> 1)::numeric);
        end loop;
        if jsonb_array_length(mi) > 0 then ml := public._loot_mail(uid, p_ev, 'wb', 0, mi); end if;
        -- 血月古龍狩獵寶箱：放進背包（可堆疊）；背包放不下的另外寄一封沒有期限的信（不是 48 小時的戰利品寄存信：寶箱沒開之前不能因為過期而消失）
        if w.chest > 0 then
            put := public._loot_put(d, 'wbchest', w.chest, public._wb_chest_lc(lc), mc); d := put -> 'd'; mc := put -> 'mi';
            if jsonb_array_length(mc) > 0 then
                insert into public.mails (user_id, to_name, sender, title, body, items) values (uid, d ->> 'name', '奧蘭德營運團隊', '血月古龍狩獵寶箱（代為保管）',
                    '背包放不下的血月古龍狩獵寶箱先替你保管在這裡。這封信沒有領取期限；整理好背包後領取，回到村莊就能開啟。', mc) returning id into cm;
            end if;
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', 'wbchest', 'n', w.chest, 'ref', jsonb_build_object('wb', p_ev, 'mail', cm))));
            bec := bec || jsonb_build_object('wbchest_in|wb', w.chest);
        end if;
        if jsonb_array_length(w.gear) > 0 or jsonb_array_length(w.bag) > 0 or w.chest > 0 then d := d || jsonb_build_object('bagNew', true); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
        perform public._econ(uid, jsonb_build_object('wb|' || e.res, 1) || bec);
    elsif w.chest > 0 then -- Beta 站：寶箱記在測試寶箱表（不進存檔；開箱只顯示內容，見 wb_chest_open）
        for i in 1 .. least(w.chest, 5) loop
            insert into public.wb_tchest (user_id, src, ref) values (uid, 'wb', p_ev::text || ':' || i) on conflict do nothing;
        end loop;
    end if;
    res := res || jsonb_build_object('cmail', cm, 'mail', ml, 'pots', (select jj.pots from public.wb_joins jj where jj.ev = p_ev and jj.user_id = uid));
    update public.wb_rewards set claimed_at = now(), res = res where ev = p_ev and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_claim', uid, jsonb_build_object('ev', p_ev, 'env', env0, 'tier', w.tier, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end);
end $$;

-- 測試玩家／GM（只限 Beta 站）：排一場測試場。p_in：幾秒後開裂隙（20～900）；p_gather：集結幾秒（10～300）。同時只能有一場還沒結束的場次。
create or replace function public.wb_test(p_in integer, p_gather integer default 30) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); sm jsonb := public._wb_sim('beta'); e uuid;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') or public._raid_env() <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if public._wb_mode('beta') = 'off' then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    perform pg_advisory_xact_lock(7742006);
    if public._wb_cur('beta') is not null then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    -- 不影響每週的正式場次：演練場整場（集結＋登場＋15 分鐘＋結算）要在下一場正式場次的預告開始前結束
    if public._wb_next(now(), 'beta') - make_interval(secs => coalesce((c ->> 'pre')::integer, 3600)) < now() + make_interval(secs => least(greatest(coalesce(p_in, 60), 20), 900) + least(greatest(coalesce(p_gather, 30), 10), 300) + 25 + coalesce((sm ->> 'limit')::integer, 900) + 120) then
        return jsonb_build_object('ok', false, 'reason', 'soon');
    end if;
    insert into public.wb_events (env, kind, t0, cfg, by) values ('beta', 'test', now() + make_interval(secs => least(greatest(coalesce(p_in, 60), 20), 900)),
        sm || jsonb_build_object('gather', least(greatest(coalesce(p_gather, 30), 10), 300),
            'bots', least(greatest(coalesce((c ->> 'testBots')::integer, 0), 0), 45)), uid) returning id into e; -- bots：演練同伴（服務扮演的玩家，不會有獎勵），人數在設定的 testBots

    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_test', uid, jsonb_build_object('ev', e, 'in', p_in, 'gather', p_gather));
    return jsonb_build_object('ok', true, 'id', e);
end $$;

revoke all on function public._wb_cfg(), public._wb_mode(text), public._wb_sim(text), public._wb_next(timestamptz), public._wb_next(timestamptz, text), public._wb_need(uuid), public._wb_cur(text), public._wb_hex(text), public._wb_roll(text, integer, integer, text), public._wb_settle(uuid, jsonb),
    public.wb_info(), public.wb_join(), public.wb_svc(text, jsonb), public.wb_claim(uuid, integer, jsonb), public.wb_test(integer, integer) from public, anon, authenticated;
grant execute on function public.wb_info(), public.wb_join(), public.wb_claim(uuid, integer, jsonb), public.wb_test(integer, integer) to authenticated;
grant execute on function public.wb_svc(text, jsonb) to anon; -- 伺服器服務用 publishable key 呼叫；真正的身分是請求標頭裡的專用金鑰
do $$
begin
    if has_function_privilege('authenticated', 'public.wb_svc(text, jsonb)', 'execute') or not has_function_privilege('anon', 'public.wb_svc(text, jsonb)', 'execute') then raise exception 'wb_svc 的權限不對（只能 anon）'; end if;
    if has_table_privilege('anon', 'public.wb_keys', 'select') or has_table_privilege('authenticated', 'public.wb_keys', 'select') or has_table_privilege('authenticated', 'public.wb_events', 'select') then raise exception 'wb 資料表開放給了用戶端角色'; end if;
end $$;
-- @wb-end

-- @wbc-begin ───────────────────────── 血月古龍狩獵寶箱（2026-12-21，T-W03） ─────────────────────────
--   世界 BOSS 討伐成功後，有效貢獻（tier ≥ 1）的每位玩家得到一個「血月古龍狩獵寶箱」（道具 wbchest），最高貢獻的玩家另外保留現場掉寶（_wb_settle）。
--   * 寶箱是受管制的道具（和冒險者月卡同一套）：只由伺服器放進背包（領獎、信件），沒有賣價＝不能賣、不能擺攤；存檔上少了會被補回（_bl_keep）；
--     用戶端憑空多出來的會被拿掉（_save_guard：不在 val 裡的道具不能比雲端多）。
--   * 開箱只能用伺服器函式 wb_chest_open（回村莊才能開：用戶端只在城鎮顯示按鈕，伺服器擋「世界 BOSS 場次進行中」）。內容依 'wb'.chest 擲出：
--     pq＝[白, 綠, 藍, 紫, 紅, 金] 的實際機率（%，合計 100＝一定開出一件裝備），bag＝附帶的道具（_raid_bag 格式）。用戶端顯示的機率直接讀這份設定（wb_info.chest）。
--   * 開箱的請求帶一個用戶端產生的編號（p_rid）：同一個編號只會開一次，網路斷線後重送拿到同一份結果（wb_chest_log）。
--   * 背包放不下開出來的東西就不開（寶箱留著，不扣、不寄信）。
--   * Beta 站：寶箱記在 wb_tchest（不進存檔），開箱只顯示內容、不寫存檔（和 Beta 的世界 BOSS 獎勵一樣）。測試玩家可以用 wb_chest_test 領測試寶箱體驗開箱。
--   * 開關：'wb'.chest.on = { prod, beta }（off／tester／all），預設正式站關閉。關閉時 _wb_settle 照舊（每個人依階級現場掉寶）。
--   這一段可以整段重複執行；更新檔 supabase/patch-wbc.sql 由 tools/gen-patch-wbc.mjs 產生（這一段＋被修改的既有函式）。
update public.game_config set v = v || jsonb_build_object('chest', '{"on":{"prod":"off","beta":"tester"},"dg":"castle","src":"lord","pq":[0,10,37.5,45,7.5,0],"bag":[[100,[["stone",1,3,5]]],[100,[["purse2",1,1,1]]]]}'::jsonb)
    where k = 'wb' and not (v ? 'chest');
alter table public.wb_rewards add column if not exists chest integer not null default 0; -- 這一場給了幾個血月古龍狩獵寶箱
alter table public.wb_rewards add column if not exists top boolean not null default false; -- 最高貢獻（保留現場掉寶）
create table if not exists public.wb_tchest ( -- Beta 站的測試寶箱（不進存檔）
    id        bigint generated always as identity primary key,
    user_id   uuid not null references auth.users (id) on delete cascade,
    src       text not null check (src in ('wb', 'test')),
    ref       text not null,
    got_at    timestamptz not null default now(),
    opened_at timestamptz, res jsonb,
    unique (user_id, src, ref)
);
create index if not exists wb_tchest_open on public.wb_tchest (user_id) where opened_at is null;
create table if not exists public.wb_chest_log ( -- 每一次開箱（兩站）：重送用、GM 查核用
    id      bigint generated always as identity primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null, rid text not null, res jsonb not null, rev integer,
    at      timestamptz not null default now(),
    unique (user_id, rid)
);
create table if not exists public.wb_memo ( -- 一次性補發的紀錄（例：首次世界 BOSS 紀念寶箱）：同一個標籤每個帳號只發一次
    tag     text not null, user_id uuid not null references auth.users (id) on delete cascade, env text not null,
    mail_id bigint, evs jsonb not null default '[]'::jsonb, at timestamptz not null default now(),
    primary key (tag, user_id)
);
alter table public.wb_tchest enable row level security; alter table public.wb_chest_log enable row level security; alter table public.wb_memo enable row level security;
revoke all on public.wb_tchest, public.wb_chest_log, public.wb_memo from public, anon, authenticated;

create or replace function public._wb_chest_mode(p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce(case when jsonb_typeof(c -> 'on') = 'object' then c -> 'on' ->> p_env end, 'off') from (select public._wb_cfg() -> 'chest' as c) x
$$;
-- 這一站的這位玩家能不能開箱
create or replace function public._wb_chest_ok(p_role text, p_env text) returns boolean
language sql stable security definer set search_path = '' as $$
    select m = 'all' or (m = 'tester' and p_role in ('tester', 'gm')) from (select public._wb_chest_mode(p_env) as m) x
$$;
-- 掉落設定加上寶箱的堆疊上限（正式的 loot 設定還沒有 wbchest 的時候也能放進背包）
create or replace function public._wb_chest_lc(p_lc jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce(p_lc, '{}'::jsonb) || jsonb_build_object('stack', coalesce(p_lc -> 'stack', '{}'::jsonb) || jsonb_build_object('wbchest', coalesce((p_lc -> 'stack' ->> 'wbchest')::integer, 99)))
$$;
-- 給用戶端看的寶箱資訊：{ on（能不能開）, pq（各品質機率）, bag（附帶道具）, tn（Beta：還沒開的測試寶箱） }
create or replace function public._wb_chest_view(p_uid uuid, p_role text, p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('on', public._wb_chest_ok(p_role, p_env), 'pq', c -> 'pq', 'bag', c -> 'bag',
        'tn', case when p_env = 'beta' then (select count(*) from public.wb_tchest t where t.user_id = p_uid and t.opened_at is null) else 0 end)
    from (select public._wb_cfg() -> 'chest' as c) x where jsonb_typeof(x.c) = 'object'
$$;
-- 擲一個寶箱的內容。回傳 { gear: [代碼…], bag: [[道具, 數量]…] }
create or replace function public._wb_chest_roll(p_cls text, p_lc jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare c jsonb := public._wb_cfg() -> 'chest'; dg jsonb; pool jsonb; it text; gear jsonb := '[]'::jsonb; bag jsonb;
begin
    if jsonb_typeof(c) is distinct from 'object' or jsonb_typeof(c -> 'pq') is distinct from 'array' then return jsonb_build_object('gear', gear, 'bag', '[]'::jsonb); end if; -- 設定漏填＝不發
    dg := public._gear_g2(p_lc -> 'dg' -> (c ->> 'dg'), p_lc); pool := coalesce(dg -> (c ->> 'src'), '[]'::jsonb);
    it := public._gear_pick(pool, dg -> 'all', c -> 'pq', p_lc, p_cls); if it is not null then gear := to_jsonb(array[it]); end if;
    select coalesce(jsonb_agg(jsonb_build_array(y.k, y.n2)), '[]'::jsonb) into bag from (select x ->> 0 as k, sum((x ->> 1)::integer) as n2 from jsonb_array_elements(public._raid_bag(c -> 'bag')) t(x)
        where (p_lc -> 'items') ? (x ->> 0) and (x ->> 1)::integer > 0 group by 1) y;
    return jsonb_build_object('gear', gear, 'bag', bag);
end $$;

-- 玩家：開一個血月古龍狩獵寶箱。p_rev：手上的存檔版本（先把待上傳的進度送出）；p_rid：用戶端產生的這次開箱編號（8～40 個英數字），重送同一個編號拿到同一份結果。
--   回傳 { ok, gear, bag, q（最高品質）, left（還剩幾個）, test, rev, data } 或 { ok:false, reason: banned｜restart｜ops｜off｜bad｜battle｜stale（附 rev）｜noitem｜full（附 need：需要幾格） }
create or replace function public.wb_chest_open(p_rev integer, p_rid text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); lc jsonb; d jsonb; rv integer; lg public.wb_chest_log; tc public.wb_tchest;
    tk jsonb; rl jsonb; inbag boolean; put jsonb; mi jsonb := '[]'::jsonb; it text; bx jsonb; q integer; mq integer := -1; us jsonb := '[]'::jsonb; bec jsonb := '{}'::jsonb; res jsonb; lft integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._wb_chest_ok(p.role, env0) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_rid, '') !~ '^[A-Za-z0-9_-]{8,40}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 寶箱
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into lg from public.wb_chest_log where user_id = uid and rid = p_rid;
    if found then return lg.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv, 'data', case when not coalesce((lg.res ->> 'test')::boolean, false) then d end); end if;
    -- 回村莊才能開：這個帳號在這一站有進行中的世界 BOSS 場次就不開
    if exists (select 1 from public.wb_joins j join public.wb_events e on e.id = j.ev where j.user_id = uid and e.env = env0 and e.state in ('open', 'run')) then
        return jsonb_build_object('ok', false, 'reason', 'battle');
    end if;
    lc := public._wb_chest_lc(public._cfg());
    -- 背包裡的寶箱（正式站，或 Beta 上用 GM 信件寄來的）一律走正式流程：從背包扣、開出來的東西進背包；
    -- Beta 的背包沒有寶箱時，才開 Beta 世界 BOSS 測試場給的測試帳本（只顯示結果）
    inbag := env0 = 'prod' or public._bl_bag(d, 'wbchest') > 0;
    if inbag then
        if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        tk := public._bag_take(d, 'wbchest', 1);
        if coalesce((tk ->> 'n')::integer, 0) < 1 then return jsonb_build_object('ok', false, 'reason', 'noitem', 'rev', rv); end if;
        d := tk -> 'd';
        rl := public._wb_chest_roll(d ->> 'cls', lc);
        for it in select g #>> '{}' from jsonb_array_elements(rl -> 'gear') t(g) loop
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi'; us := us || coalesce(put -> 'us', '[]'::jsonb);
        end loop;
        for bx in select x from jsonb_array_elements(rl -> 'bag') t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
        end loop;
        if jsonb_array_length(mi) > 0 then -- 放不下：整個不開（什麼都不寫，寶箱留在背包）
            return jsonb_build_object('ok', false, 'reason', 'full', 'need', jsonb_array_length(rl -> 'gear') + jsonb_array_length(rl -> 'bag'), 'rev', rv);
        end if;
    else
        select * into tc from public.wb_tchest where user_id = uid and opened_at is null order by id limit 1 for update;
        if not found then return jsonb_build_object('ok', false, 'reason', 'noitem', 'rev', rv); end if;
        rl := public._wb_chest_roll(d ->> 'cls', lc);
    end if;
    select max(coalesce((lc -> 'items' -> (g #>> '{}') ->> 'q')::integer, 0)) into mq from jsonb_array_elements(rl -> 'gear') t(g);
    if inbag then
        lft := public._bl_bag(d, 'wbchest');
        update public.saves set data = d || jsonb_build_object('bagNew', true), rev = rv + 1, updated_at = now() where user_id = uid;
        d := d || jsonb_build_object('bagNew', true); rv := rv + 1;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'use', 'k', 'wbchest', 'ref', jsonb_build_object('rid', p_rid))));
        for it, q in select g #>> '{}', o from jsonb_array_elements(rl -> 'gear') with ordinality t(g, o) loop
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', us -> (q - 1), 'ref', jsonb_build_object('wbc', p_rid))));
            bec := bec || jsonb_build_object('gear:q' || coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) || ':0|wbc', 1);
            if coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) >= 4 then perform public._bc_add(uid, 'drop', 'wbc:' || uid || ':' || p_rid, jsonb_build_object('k', it, 'q', (lc -> 'items' -> it ->> 'q')::integer, 'src', 'wbc')); end if;
        end loop;
        for bx in select x from jsonb_array_elements(rl -> 'bag') t(x) loop
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|wbc', (bx ->> 1)::numeric);
        end loop;
        perform public._econ(uid, jsonb_build_object('wbchest_open', 1) || bec);
    else
        update public.wb_tchest set opened_at = now(), res = rl where id = tc.id;
        lft := (select count(*) from public.wb_tchest t where t.user_id = uid and t.opened_at is null);
    end if;
    res := jsonb_build_object('gear', rl -> 'gear', 'bag', rl -> 'bag', 'q', mq, 'left', lft, 'test', not inbag);
    insert into public.wb_chest_log (user_id, env, rid, res, rev) values (uid, env0, p_rid, res, rv);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_chest_open', uid, jsonb_build_object('env', env0, 'rid', p_rid, 'gear', rl -> 'gear', 'bag', rl -> 'bag', 'test', not inbag));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when inbag then d end);
end $$;

-- 測試玩家／GM（只限 Beta 站）：領 p_n 個測試寶箱（1～5；還沒開的最多 20 個）。只在 wb_tchest，不進存檔
create or replace function public.wb_chest_test(p_n integer default 1) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; n integer := least(greatest(coalesce(p_n, 1), 1), 5); have integer; i integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') or public._raid_env() <> 'beta' or not public._wb_chest_ok(p.role, 'beta') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    perform 1 from public.profiles where id = uid for update;
    have := (select count(*) from public.wb_tchest t where t.user_id = uid and t.opened_at is null);
    n := least(n, greatest(20 - have, 0));
    for i in 1 .. n loop insert into public.wb_tchest (user_id, src, ref) values (uid, 'test', gen_random_uuid()::text); end loop;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_chest_test', uid, jsonb_build_object('n', n));
    return jsonb_build_object('ok', true, 'n', n, 'tn', have + n);
end $$;

-- 一次性補發（只在 SQL Editor 由營運執行，玩家與 GM 介面都呼叫不到）：指定場次裡有效貢獻（wb_rewards，tier ≥ 1）的真人玩家，每人寄一封附一個寶箱的營運信件。
--   p_tag：補發的標籤（同一個標籤每個帳號只發一次，參加好幾場也只一封）；p_evs：場次編號；p_dry = true 只回報名單統計、不寄。
--   排除：停權帳號、已刪除的存檔。回傳 { ok, tag, n（寄出／會寄出幾封）, skip（已經發過）, roles: {角色: 人數}, evs }
create or replace function public._wb_memo_grant(p_tag text, p_evs uuid[], p_title text, p_body text, p_dry boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r record; n integer := 0; sk integer := 0; roles jsonb := '{}'::jsonb; mid bigint; b bigint; its jsonb := '[{"k":"wbchest","n":1}]'::jsonb; env0 text;
begin
    if coalesce(p_tag, '') !~ '^[a-z0-9_-]{3,40}$' or coalesce(array_length(p_evs, 1), 0) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select min(e.env) into env0 from public.wb_events e where e.id = any(p_evs);
    if env0 is null or (select count(distinct e.env) from public.wb_events e where e.id = any(p_evs)) <> 1 then return jsonb_build_object('ok', false, 'reason', 'evs'); end if;
    if not p_dry and env0 = 'prod' and public._wb_chest_mode('prod') = 'off' then return jsonb_build_object('ok', false, 'reason', 'chest_off'); end if; -- 先開放開箱，再補發
    if not p_dry then
        insert into public.mail_batches (sender_id, sender, target, target_name, title, body, items) values (null, '奧蘭德營運團隊', 'all', p_tag, p_title, p_body, its) returning id into b;
    end if;
    for r in select w.user_id, pf.role, pf.name, jsonb_agg(w.ev) evs from public.wb_rewards w join public.profiles pf on pf.id = w.user_id
             where w.ev = any(p_evs) and w.tier >= 1 and not coalesce(pf.banned, false) and exists (select 1 from public.saves s where s.user_id = w.user_id)
             group by w.user_id, pf.role, pf.name order by min(w.ev::text), w.user_id loop
        if exists (select 1 from public.wb_memo m where m.tag = p_tag and m.user_id = r.user_id) then sk := sk + 1; continue; end if;
        n := n + 1; roles := roles || jsonb_build_object(coalesce(r.role, 'player'), coalesce((roles ->> coalesce(r.role, 'player'))::integer, 0) + 1);
        continue when p_dry;
        insert into public.mails (batch_id, user_id, to_name, sender, title, body, items) values (b, r.user_id, r.name, '奧蘭德營運團隊', p_title, p_body, its) returning id into mid;
        insert into public.wb_memo (tag, user_id, env, mail_id, evs) values (p_tag, r.user_id, env0, mid, r.evs);
    end loop;
    if not p_dry then update public.mail_batches set recipients = n where id = b; end if;
    if not p_dry then insert into public.audit_log (actor, action, target, detail) values (null, 'wb_memo_grant', null, jsonb_build_object('tag', p_tag, 'evs', to_jsonb(p_evs), 'n', n, 'skip', sk, 'batch', b, 'roles', roles)); end if;
    return jsonb_build_object('ok', true, 'dry', p_dry, 'tag', p_tag, 'env', env0, 'n', n, 'skip', sk, 'roles', roles, 'batch', b);
end $$;

revoke all on function public._wb_chest_mode(text), public._wb_chest_ok(text, text), public._wb_chest_lc(jsonb), public._wb_chest_view(uuid, text, text), public._wb_chest_roll(text, jsonb),
    public.wb_chest_open(integer, text), public.wb_chest_test(integer), public._wb_memo_grant(text, uuid[], text, text, boolean) from public, anon, authenticated;
grant execute on function public.wb_chest_open(integer, text), public.wb_chest_test(integer) to authenticated;
-- 掉落設定加上寶箱（只合併這兩個鍵，不改寫其他設定；loot.sql 重新產生時也會有）：GM 信件寄送、領取與背包的堆疊都依這個設定
update public.game_config set v = jsonb_set(jsonb_set(v, '{items,wbchest}', coalesce(v -> 'items' -> 'wbchest', '{"q":4}'::jsonb)), '{stack,wbchest}', coalesce(v -> 'stack' -> 'wbchest', '99'::jsonb))
    where k in ('loot', 'loot_beta') and jsonb_typeof(v -> 'items') = 'object' and jsonb_typeof(v -> 'stack') = 'object' and not (v -> 'items' ? 'wbchest' and v -> 'stack' ? 'wbchest');
-- @wbc-end

-- @flow-begin ───────────────────────── 全遊戲共用的尖峰流量等級（2026-12-21，T-W04） ─────────────────────────
--   用戶端（src/flow.js）依這個等級調節「非必要的背景查詢」：0 正常（不加任何延遲）／1 繁忙（背景查詢放慢、錯開）／2 過載（背景查詢暫緩，只留存檔、結算、領獎、交易）。
--   等級＝max(營運手動設定, 自動判斷)，夾在既有的 restart_state 回應裡（每位玩家本來就每 45 秒查一次，不增加任何請求）。
--   自動判斷：目前正在執行的資料庫查詢數（pg_stat_activity 的 active 用戶端連線）≥ a1 → 1、≥ a2 → 2。看不到別的連線（權限不足）時＝0（照常，不會誤判成過載）。
--   手動：game_config 'flow' = { lv: 0～2, until: 時間 }（營運在活動或事故時用；過期自動失效）。
--   門檻依隔離環境的實測（2026-12-21，連線池 15：正在執行的查詢 ≥ 8 時延遲開始上升、≥ 13 幾乎全滿）。誤判成繁忙只會讓背景查詢少問幾輪，代價很小。
insert into public.game_config (k, v) values ('flow', '{"a1":8,"a2":13,"lv":0}'::jsonb) on conflict (k) do nothing;
update public.game_config set v = v || '{"a1":8,"a2":13}'::jsonb where k = 'flow' and v ->> 'a1' = '14' and v ->> 'a2' = '28'; -- 第一版的預設值換成實測後的門檻（營運改過的不動）
create or replace function public._flow_now() returns integer
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb; m integer := 0; a integer := 0;
begin
    select v into c from public.game_config where k = 'flow';
    if c is null then return 0; end if;
    begin m := case when (c ->> 'until')::timestamptz > now() then least(greatest(coalesce((c ->> 'lv')::integer, 0), 0), 2) else 0 end; exception when others then m := 0; end;
    begin
        select count(*) into a from pg_catalog.pg_stat_activity s where s.state = 'active' and s.backend_type = 'client backend' and s.pid <> pg_catalog.pg_backend_pid();
    exception when others then a := 0;
    end;
    return greatest(m, case when a >= coalesce((c ->> 'a2')::integer, 1000000) then 2 when a >= coalesce((c ->> 'a1')::integer, 1000000) then 1 else 0 end);
end $$;
revoke all on function public._flow_now() from public, anon, authenticated;
-- @flow-end

-- @revive-begin ───────────────────────── 死亡復活（第三、四章 BOSS 改版配套，2026-12-22 Beta） ─────────────────────────
-- 單人副本（有伺服器場次的出征）倒下後的 10 秒內，玩家可以花鑽石原地復活：第 1 次 20、第 2 次 50（game_config 'revive' 的 cost），每場最多 max 次（2）。
-- 戰鬥本來就在用戶端計算，所以復活後的生命全滿、立即施放怒技、3 秒無敵由用戶端處理；伺服器只決定「能不能復活、扣多少、這是第幾次」，並記下次數：
--   * 扣款、次數與資格在同一個交易裡判斷與寫入。鎖的順序：存檔 → 場次（和 run_settle 相同）→ Beta 測試錢包。
--   * p_n＝這一場的第幾次復活，必須等於 runs.revives + 1。同一個 p_n 已經成功過（回應遺失後重送、連點兩下、兩個請求同時送到）→ 回 ok＋dup，不再扣款。
--   * 只限：呼叫者自己的、還沒結算、沒有被新場次取代（sup）、不是 GM 測試場次（is_test）、3 小時內開的、終局王還沒倒下（lords = 0）的單人場次。
--     團本、世界 BOSS、Beta 演習、二轉試玩、新手教學本來就沒有 runs 列，伺服器沒有可以復活的場次。
--   * 站別：Beta 站（用戶端頻道 beta 且是測試帳號／GM，同 _hunt_env）只扣 Beta 測試錢包的測試鑽石（soul_tdia.n）；不夠就拒絕，
--     絕不退回去扣存檔裡的真實鑽石（準則〈四〉8：Beta 與內測服共用存檔）。其他一律是正式站：扣存檔的鑽石（data.dia），要帶目前的存檔版本 p_rev。
--     場次開在哪一站（runs.env）就只能在那一站復活：內測服的場次不能改送 Beta 標頭、用測試鑽石復活。
--   * 開關：game_config 'revive' 的 on.prod／on.beta（off／tester／all）；dg（可省略）＝只開放這些副本。發布時 on.prod = off（內測服維持原本的倒下流程）。
--   * 紀錄：audit_log（action = revive）、econ_daily（dia_out:revive 或 tdia_out:revive，revive|副本@難度）、runs.revives；
--     結算時營運觀察 run_obs.rv、全服首殺 dg_sfirst.rv、最快通關 clear_records.rv 都取伺服器記的次數（用戶端改不了）。
--   * 殘餘風險：伺服器已經扣款、回應在網路上遺失，而且倒數結束前都連不上 → 這一場照倒下結算（扣了鑽石卻沒有復活）。
--     用戶端會在倒數內自動重送同一個 p_n（不會重複扣款）；真的發生時，audit_log 的 revive 紀錄＋runs.outcome 可以讓 GM 核對補償。
--   回傳 { ok: true, n, rv, cost, cur: dia｜tdia, bal: 扣款後的餘額, dup?, rev?, data?（正式站才帶存檔） }
--     或 { ok: false, reason: banned｜restart｜ops｜off｜stale｜norun｜won｜env｜dungeon｜limit｜seq｜dia, rv?: 目前次數, bal?, cost?, rev? }
alter table public.runs add column if not exists revives smallint not null default 0; -- 這一場用了幾次死亡復活（只有 run_revive 會寫）
alter table public.run_obs add column if not exists rv smallint;                       -- 營運觀察：這一場用了幾次死亡復活（發布前的場次是 null）
alter table public.dg_sfirst add column if not exists rv smallint not null default 0;  -- 全服首殺：那一場用了幾次死亡復活
alter table public.clear_records add column if not exists rv smallint not null default 0; -- 最快通關：那一筆紀錄的場次用了幾次死亡復活
insert into public.game_config (k, v) values ('revive', '{"on":{"prod":"off","beta":"all"},"cost":[20,50],"max":2}'::jsonb) on conflict (k) do nothing;

-- 這一站的復活規則：{ on, env, max, cost: [第 1 次, 第 2 次…]（只到 max 為止）, dg: 開放的副本（null＝全部） }
create or replace function public._rv_rule(p_role text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c  jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'revive'), '{}'::jsonb);
    ev text := public._hunt_env(p_role);
    mx integer := 0;
    cs jsonb := '[]'::jsonb;
begin
    if jsonb_typeof(c -> 'cost') = 'array' then
        mx := least(greatest(coalesce((c ->> 'max')::integer, 0), 0), jsonb_array_length(c -> 'cost'), 9);
        for i in 0 .. mx - 1 loop
            if jsonb_typeof(c -> 'cost' -> i) <> 'number' or (c -> 'cost' ->> i)::numeric <= 0 then mx := i; exit; end if; -- 設定漏填或填 0：從這一次起不開放（不會變成免費）
            cs := cs || jsonb_build_array((c -> 'cost' ->> i)::numeric);
        end loop;
    end if;
    return jsonb_build_object('on', public._hunt_mode(c, 'on', p_role, ev) and mx > 0, 'env', ev, 'max', mx, 'cost', cs,
        'dg', case when jsonb_typeof(c -> 'dg') = 'array' then c -> 'dg' end);
exception when others then
    return jsonb_build_object('on', false, 'env', 'prod', 'max', 0, 'cost', '[]'::jsonb, 'dg', null); -- 設定格式錯誤：一律不開放
end $$;

create or replace function public.run_revive(p_run uuid, p_n integer, p_rev integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    rl   jsonb;
    ev   text;
    r    public.runs;
    d    jsonb;
    rv   integer;
    mx   integer;
    cost numeric;
    have numeric;
    cur  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端
    if public._ops_gate('play', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查（被取代的裝置 → 例外 moved）；緊急維護、停機維護中不復活
    rl := public._rv_rule(p.role); ev := rl ->> 'env'; cur := case when ev = 'beta' then 'tdia' else 'dia' end;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale'); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    -- 同一次復活重送（已經成功過）：照樣回成功，不再扣款。正式站附上目前的存檔（回應遺失的那一次扣過款，用戶端要換上新的存檔版本）
    if p_n is not null and p_n >= 1 and r.revives >= p_n then
        return jsonb_build_object('ok', true, 'dup', true, 'n', p_n, 'rv', r.revives, 'cost', 0, 'cur', cur,
            'bal', case when ev = 'beta' then coalesce((select t.n from public.soul_tdia t where t.user_id = uid), 0)
                        when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end)
            || case when ev = 'beta' then '{}'::jsonb else jsonb_build_object('rev', rv, 'data', d) end;
    end if;
    if not coalesce((rl ->> 'on')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if r.settled_at is not null or r.sup is not null or r.is_test or r.started_at < now() - interval '3 hours' then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.lords >= 1 then return jsonb_build_object('ok', false, 'reason', 'won'); end if; -- 終局王已經倒下（通關後倒下＝光榮戰死，照原本的結算）
    if (case when r.env = 'beta' then 'beta' else 'prod' end) <> ev then return jsonb_build_object('ok', false, 'reason', 'env'); end if;
    if jsonb_typeof(rl -> 'dg') = 'array' and not ((rl -> 'dg') ? r.dungeon) then return jsonb_build_object('ok', false, 'reason', 'dungeon'); end if;
    mx := coalesce((rl ->> 'max')::integer, 0);
    if r.revives >= mx then return jsonb_build_object('ok', false, 'reason', 'limit', 'rv', r.revives); end if;
    if p_n is null or p_n <> r.revives + 1 then return jsonb_build_object('ok', false, 'reason', 'seq', 'rv', r.revives); end if;
    cost := (rl -> 'cost' ->> (p_n - 1))::numeric;
    if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if ev = 'beta' then
        select t.n into have from public.soul_tdia t where t.user_id = uid for update; -- Beta 測試錢包（沒有領過補給＝沒有這一列＝0）
        have := coalesce(have, 0);
    else
        if p_rev is null or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        have := case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end;
    end if;
    if have < cost then return jsonb_build_object('ok', false, 'reason', 'dia', 'bal', have, 'cost', cost, 'rv', r.revives); end if; -- 不夠：什麼都不扣、次數不變
    update public.runs set revives = p_n, last_at = now() where id = p_run;
    if ev = 'beta' then
        update public.soul_tdia t set n = t.n - cost where t.user_id = uid; -- 存檔不動（版本也不前進：戰鬥中的存檔不必重新同步）
    else
        d := jsonb_set(d, '{dia}', to_jsonb(have - cost));
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
    end if;
    insert into public.audit_log (actor, action, target, detail)
        values (uid, 'revive', uid, jsonb_build_object('run', p_run, 'n', p_n, 'cost', cost, 'cur', cur, 'left', have - cost, 'dg', r.dungeon, 'diff', r.diff, 'env', ev));
    perform public._econ(uid, jsonb_build_object(cur || '_out:revive', cost, 'revive|' || r.dungeon || '@' || r.diff, 1));
    return jsonb_build_object('ok', true, 'n', p_n, 'rv', p_n, 'cost', cost, 'cur', cur, 'bal', have - cost)
        || case when ev = 'beta' then '{}'::jsonb else jsonb_build_object('rev', rv, 'data', d) end;
end $$;

-- 用戶端在城鎮讀一次（戰鬥中不讀）：這一站的復活規則與錢包。{ ok, on, max, cost: [...], dg, cur: dia｜tdia, bal }
create or replace function public.revive_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    rl  jsonb;
begin
    if uid is null then return jsonb_build_object('ok', false); end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', true, 'on', false); end if;
    rl := public._rv_rule(p.role);
    if not coalesce((rl ->> 'on')::boolean, false) then return jsonb_build_object('ok', true, 'on', false); end if;
    return jsonb_build_object('ok', true, 'on', true, 'max', rl -> 'max', 'cost', rl -> 'cost', 'dg', rl -> 'dg',
        'cur', case when rl ->> 'env' = 'beta' then 'tdia' else 'dia' end,
        'bal', case when rl ->> 'env' = 'beta' then coalesce((select t.n from public.soul_tdia t where t.user_id = uid), 0)
                    else coalesce((select case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric else 0 end from public.saves s where s.user_id = uid), 0) end);
end $$;
revoke execute on function public._rv_rule(text) from public, anon, authenticated;
revoke execute on function public.run_revive(uuid, integer, integer), public.revive_info() from public, anon, authenticated;
grant execute on function public.run_revive(uuid, integer, integer), public.revive_info() to authenticated;
-- @revive-end
