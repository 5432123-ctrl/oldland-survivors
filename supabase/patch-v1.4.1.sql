-- OLDLAND Survivors 資料庫更新 v1.4.1：世界廣播、JOB 勇者榜、觀戰金鑰；舊版最速通關榜退場。由 tools/gen-patch-141.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或掉落設定：
--   新增資料表 world_bc（世界廣播，保留 3 天）、job_rank／job_rank_meta（勇者榜每小時的共用快照）；game_config 'spec'（觀戰金鑰，已存在就不動）。
--   新增函式：_bc_add、bc_list、_job_rank_build、_job_rank_refresh、job_rank_get、_spec_rs、spec_join
--   變更的函式：enhance_item、run_start、_run_drop、_run_finish（掉落／強化結果完全不變，只多寫一筆廣播、多回傳廣播編號；run_start 多回傳這一場的觀戰密鑰）
--   刪除：dungeon_records()（舊版最速通關榜的公開查詢）。clear_records 資料表與 submit_clear 保留（資產監控仍在用）。
-- 回退：執行 supabase/patch-v1.4.1-rollback.sql。
begin;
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

-- JOB 勇者榜：所有人共用同一份快照（job_rank），每小時最多重算一次（整點後第一個開榜的人觸發；沒人開就不算）。
--   * 分榜 b：all（全職業：每人只取累積經驗最高的職業）、knight、mage、archer、swordsman。
--   * 排序：JOB 等級高到低 → 實際累積 JOB 經驗（升級用掉的＋目前經驗，同 _job_sum）高到低；完全相同為並列（rk 相同），
--     列表順序再用帳號編號固定（ord），前 10 筆公開。累積經驗 0 的職業不上榜。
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
        select sv.user_id, coalesce(p.name, sv.data ->> 'name', '勇者') as name, public._job_sum(sv.data, c) as js
        from public.saves sv join public.profiles p on p.id = sv.user_id
        where p.role = 'player' and not p.banned),
    x as (
        select s.user_id, s.name, e.key as cls, (e.value ->> 'lv')::integer as lv, (e.value ->> 'cum')::bigint as cum
        from s, jsonb_each(s.js -> 'cls') e where (e.value ->> 'cum')::bigint > 0),
    a as (
        select distinct on (x.user_id) x.* from x
        order by x.user_id, x.cum desc, x.lv desc, array_position(array['knight', 'mage', 'archer', 'swordsman'], x.cls)),
    u as (select 'all' as b, a.* from a union all select x.cls as b, x.* from x)
    insert into public.job_rank (b, user_id, rk, ord, name, cls, lv, cum)
        select u.b, u.user_id, rank() over (partition by u.b order by u.lv desc, u.cum desc),
               row_number() over (partition by u.b order by u.lv desc, u.cum desc, u.user_id), left(u.name, 20), u.cls, u.lv, u.cum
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
begin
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
    return jsonb_build_object('ok', true, 'u', uid, 'n', nm, 'k', encode(sha256(convert_to(public._spec_rs(p_run) || '|' || uid::text || '|' || nm, 'UTF8')), 'hex'));
end $$;

-- 舊版勇者榜退場（v1.4.1）：最速通關榜的公開查詢不再使用。clear_records 與 submit_clear 保留（資產監控的「異常快速通關」檢查仍在用）。
drop function if exists public.dungeon_records();

revoke execute on function public._bc_add(uuid, text, text, jsonb), public._job_rank_build(), public._job_rank_refresh(), public._spec_rs(uuid) from public, anon, authenticated;
revoke execute on function public.bc_list(bigint), public.job_rank_get(), public.spec_join(uuid) from public, anon;
grant execute on function public.bc_list(bigint), public.job_rank_get(), public.spec_join(uuid) to authenticated;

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
    -- 世界廣播（v1.4.1）：挑戰 +8 以上（不論成功或失敗）。失敗時裝備已在上面刪除（gone）
    if e + 1 >= 8 then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', tk, 'to', e + 1, 'ok', win, 'gone', not win));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'rev', r + 1, 'data', d, 'bc', bc);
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
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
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
    pt    jsonb := null; -- 精英掉落的治癒藥水 [藥水, 瓶數]
    pr    numeric;
    pe    jsonb;
    bc    bigint;
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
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
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board),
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
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl, 'pot', pt, 'bc', bc);
end $$;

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
        if gn > pn then -- 撿到的比用掉的多：多的放進背包
            res := public._bag_add(d, pk, gn - pn, c);
            d := res -> 'd'; boxed := boxed + (res ->> 'boxed')::integer; sold := sold + (res ->> 'sold')::numeric;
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
    for e, ei in select t2.x, t2.i from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
        res := public._bag_add(d, e ->> 0, (e ->> 1)::integer, c);
        d := res -> 'd'; boxed := boxed + (res ->> 'boxed')::integer; sold := sold + (res ->> 'sold')::numeric;
        -- 世界廣播（v1.4.1）：小瑪莉（討伐寶箱與再轉）轉到、實際入帳（沒有折成金幣）的藍色以上裝備
        if (e ->> 2)::integer > 0 and (c -> 'items' -> (e ->> 0)) ? 'sell' and coalesce((c -> 'items' -> (e ->> 0) ->> 'q')::integer, 0) >= 2 and (res ->> 'sold')::numeric = 0 then
            bc := coalesce(public._bc_add(r.user_id, 'wheel', 'w:' || r.id || ':' || ei, jsonb_build_object('k', e ->> 0, 'q', (c -> 'items' -> (e ->> 0) ->> 'q')::integer, 'src', 'wheel', 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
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
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc));
end $$;

commit;
