-- 存檔資產守恆（2026-12-12）的資料庫更新檔：由 tools/gen-patch-keep.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：save_anoms 資料表（只在存檔被修正時寫）、8 個內部函式、設定 keep（先寫 "tester"）；修改：save_put（裝備逐件守恆）、_save_track（消失紀錄附上用戶端資訊）。
-- 不改任何玩家資料；可重複執行。還原：patch-keep-rollback.sql
begin;
-- 正式服先只對測試玩家與 GM 開啟（Beta 驗證）；確認後執行：update public.game_config set v = '"all"'::jsonb where k = 'keep';
insert into public.game_config (k, v) values ('keep', '"tester"'::jsonb) on conflict (k) do nothing;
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
        select coalesce(t.x ->> 'u', '?') || ':' || (t.x ->> 'k') || ':' || case when jsonb_typeof(t.x -> 'e') = 'number' then floor((t.x ->> 'e')::numeric)::text else '0' end as s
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
            if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'bag:' || i)); end if;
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
                if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'eq:' || key)); end if;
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
            if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'box:' || i)); end if;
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
    if public._ops_gate(null, null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護：不接受存檔（丟出錯誤，用戶端照網路錯誤退避重試、保留本機進度）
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
        perform public._econ(uid, jsonb_build_object('save_conflict', 1)); -- 資產守恆（patch-keep）：版本衝突的次數（每日彙總，多分頁／多裝置的線索）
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
    if diafix or eqfix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
end $$;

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
commit;
notify pgrst, 'reload schema';
