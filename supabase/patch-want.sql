-- 攤位收購（T-WANT，搭配 ?v=397 之後的頁面）。由 tools/gen-patch-want.mjs 產生，不要手改。
-- 只能在 7dad354（?v=396）版的資料庫執行一次。套用後正式站的收購是關的（stall.want.prod = off），Beta 只有測試玩家；不動存檔、不需要維護、舊頁面照常運作。
-- 打開正式站：update public.game_config set v = jsonb_set(v, '{want,prod}', '"all"') where k = 'stall';（由創辦人決定）
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    for r in select * from (values
        ('_econ_kind(text)', '60ae22ff935b90a8cbcd0f4c1701807c'),
        ('_mail_give_loot(jsonb,jsonb,jsonb)', 'cc0f5bd03d9a9a701250861f8a44cbbc'),
        ('_season_scope()', '4b7f5f8e1448c29f90ec87b9f961347a'),
        ('_soul_migrate()', '386746424e0f9013c431740055b1a3a2'),
        ('_stall_shut(bigint,text,uuid)', '95940d341c5e328153828b53b7728afe'),
        ('gm_recall_exec(bigint,text)', '617d0d27d0af4fd492ed63bb6f8387e0'),
        ('gm_stalls(uuid,text,integer,integer)', '5acacb64829184e128a54b061e41d992'),
        ('stall_buy(bigint,numeric,integer,text)', '50a0bf4f8547027be589c6397a8caea9'),
        ('stall_list(boolean)', 'a5d63fb6635b765133e2c0c66273a3b8'),
        ('stall_view(bigint)', 'ec7c955d41b726f54cc0339b3e7067ee'),
        ('stall_open(text,integer,integer,integer,jsonb,integer,text)', '8c3e233295b5e1d32edfcd63c89c6926')) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（可能已經套過，或資料庫不是 ?v=396 的版本）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '攤位收購（T-WANT）', true);

-- 重置的範圍（2026-12-24 改寫，T-CBT-END）：public 的每一張資料表都要明確歸類成「清除」或「保留」。
--   * 有任何資料表沒歸類（新功能加了表卻沒有來這裡登記），備份與重置都會直接報錯、什麼都不動——避免新功能的玩家資料在刪檔後殘留。
--   * 清除＝玩家的遊戲資料與由它衍生的紀錄（角色、資產、養成、排名、社交關係、活動、場次、遊戲紀錄）。
--   * 保留＝帳號識別（profiles，只清角色名稱）、權限與處分、營運設定與營運紀錄、每日登入紀錄、封測獎勵資格名單（cbt_roster）、個人封測冒險紀錄（cbt_rec）。
--   * 清除前整份存進 backup.season_snapshot（可查詢）；另外重置前一定要先在 VPS 做完整的 pg_dump 備份（作業流程見 AI自我開發/封測結束/）。
create or replace function public._season_scope() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    wipe text[] := array[
        -- 角色與資產
        'saves', 'save_backups', 'mails', 'stall_want_fills', 'stall_wants', 'stall_sales', 'stall_items', 'stalls', 'soul_bank', 'soul_tdia', 'tf_unlocks', 'awaken_state', 'awaken_log',
        'dyes', 'title_owned', 'title_worn', 'title_pref', 'pets', 'pet_use', 'hunt_acct', 'hunt_day', 'hunt_runs', 'nbpack_credit', 'nbpack_log', 'quest_log', 'job_reach',
        'wb_tchest', 'wb_memo', 'xmas_acct', 'xmas_tree', 'xmas_boss_log', 'xmas_rank_state', 'xmas_rank_final', 'soul_pity', 'legend_events', 'recall_comps', 'recall_items', 'recall_cases',
        -- 場次、紀錄、排名
        'runs', 'run_firsts', 'clear_records', 'dg_sfirst', 'rank_board', 'rank_hist', 'rank_rec', 'rank_meta', 'job_rank', 'job_rank_meta',
        'raid_invites', 'raid_members', 'raid_rooms', 'raid_week', 'wb_joins', 'wb_rewards', 'wb_events', 'world_bc',
        'pvp_replays', 'pvp_battles', 'pvp_day', 'pvp_wk', 'pvp_ladder', 'pvp_week_rw', 'pvp_weeks',
        -- 社交關係與連線狀態
        'friends', 'friend_reqs', 'friend_rl', 'peek_rl', 'pvp_rl', 'play_seats', 'handoffs', 'voice_rooms',
        -- 由遊戲資料衍生的紀錄（留著會和新世代的資產對不上；分析用的完整內容在備份裡）
        'asset_log', 'asset_flags', 'save_anoms', 'bless_log', 'tf_log', 'soul_ops', 'soul_retire_log', 'title_log', 'mcard_log', 'xmas_log', 'wb_chest_log',
        'run_obs', 'play_day', 'econ_daily',
        'dia_log', -- 鑽石逐筆紀錄（P0-19）
        'gm_shown', -- GM 主動顯示角色的登記（沒有＝隱身）
        -- ── 正式開服優化：各開發線的新資料表各自加在自己的標記下面（每行結尾加逗號）
        --
        -- @wipe:asset（asset 開發線的新資料表加在這行下面）
        --
        -- @wipe:act（act 開發線的新資料表加在這行下面）
        'act_weeks', 'act_week', 'act_log',
        --
        -- @wipe:vwheel（vwheel 開發線的新資料表加在這行下面）
        'vw_ops',
        --
        -- @wipe:trade（trade 開發線的新資料表加在這行下面）
        'trades',
        --
        -- @wipe:raidsrv（raidsrv 開發線的新資料表加在這行下面）
        --
        -- @wipe:retain（retain 開發線的新資料表加在這行下面）
        'run_arc', 'res_log', 'res_day', 'res_sum', 'retain_log', -- 場次封存、逐人每日收支、每日依來源彙總、保留與容量紀錄（P0-19）
        --
        -- @wipe:cbtrw（cbtrw 開發線的新資料表加在這行下面）
        'cbt_rw', -- 封測獎勵的領取通知（P0-18）；「發過了沒有」記在保留的 cbt_roster，重置不會讓人再領一次
        'cbt_packs', -- 封測限定寵物禮包（二選一）
        --
        'econ_snap'];
    keep text[] := array[
        'profiles', 'role_grants', 'chat_bans', 'voice_bans', 'voice_ids', 'voice_reports', 'chat_keys', 'bug_reports', 'bug_shots', 'banned_words',
        'game_config', 'config_log', 'audit_log', 'mail_batches', 'restarts', 'ops_backups', 'ops_events', 'ops_keys', 'pvp_keys', 'wb_keys', 'raid_keys', 'enh_items',
        'terms_ok', -- 條款同意紀錄（T-TERMS）：重置不清，同一版不必再同意
        'seen_day', 'cbt_roster', 'cbt_rec']; -- cbt_rec：個人封測冒險紀錄的最終版（T-FIN），刪檔後玩家仍然看得到
    al text[];
begin
    select coalesce(array_agg(c.relname::text order by c.relname), '{}') into al from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p');
    return jsonb_build_object('wipe', to_jsonb(wipe), 'keep', to_jsonb(keep),
        'unknown', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(al) x where x <> all (wipe) and x <> all (keep) and x not like 'bak\_%'), -- bak_ 開頭＝歷次發布留下的備份表，一律保留
        'gone', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe || keep) x where x <> all (al)),
        'both', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe) x where x = any (keep)));
end $$;

-- v1.4.6：寄存信的附件一件一件放進背包（裝備帶著原本的實體編號 u）。放不下的留在信裡，不會消耗或遺失。
--   回傳 { d, got: 放進去的 [{ k, n, u? }], left: 留在信裡的, need: 還差幾格 }
create or replace function public._mail_give_loot(p_d jsonb, p_items jsonb, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    d     jsonb := p_d;
    bag_n integer := public._bagn(p_cfg, p_d);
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
    nu    integer;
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
        elsif e ? 'w' and (p_cfg -> 'stack' ->> (e ->> 'k')) is null then -- 攤位收購到貨的裝備（T-WANT）：放進一個空格、配收件人自己的新編號，強化等級照舊
            bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
            while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
            select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            if i is null then left_ := left_ || jsonb_build_array(e); need := need + 1; continue; end if;
            nu := coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer end, 0) + 1;
            d := d || jsonb_build_object('bag', jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', e ->> 'k')
                || case when jsonb_typeof(e -> 'e') = 'number' and (e ->> 'e')::numeric > 0 then jsonb_build_object('e', least(15, floor((e ->> 'e')::numeric)::integer)) else '{}'::jsonb end), 'uid', nu);
            got := got || jsonb_build_array(e || jsonb_build_object('u', nu));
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
    sit   record;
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
            -- 不在存檔裡（建立案件之後上架，或本來就在攤位上）：找攤位保管中的那一件。鎖的順序和購買相同：存檔 → 攤位 → 商品
            if not hit and it.u is not null then
                sit := null;
                select i.* into sit from public.stall_items i where i.seller = usr and i.u = it.u and i.k = it.k and i.state = 'on' and i.qty is null limit 1;
                if found then
                    perform 1 from public.stalls st where st.id = sit.stall_id for update;
                    update public.stall_items i set state = 'back' where i.id = sit.id and i.state = 'on' returning i.* into sit; -- 下架，不寄回
                    if found then
                        update public.stalls st set left_n = greatest(st.left_n - 1, 0), closed_at = case when st.left_n - 1 <= 0 and st.want_n = 0 then now() else st.closed_at end,
                            close_why = case when st.left_n - 1 <= 0 and st.want_n = 0 then 'recall' else st.close_why end where st.id = sit.stall_id and st.closed_at is null; -- T-WANT：還有收購單的攤位繼續營業
                        v := jsonb_build_object('k', sit.k, 'u', sit.u) || case when sit.e > 0 then jsonb_build_object('e', sit.e) else '{}'::jsonb end;
                        nn := 1; hit := true;
                    end if;
                end if;
            end if;
            -- 收攤寄回、還沒領的那一件（信裡帶著原本的識別碼）
            if not hit and it.u is not null then
                mid := null;
                select m.id, t.x into mid, v from public.mails m cross join lateral jsonb_array_elements(m.items) t(x)
                    where m.user_id = usr and m.kind in ('stall', 'loot') and m.claimed_at is null and m.deleted_at is null and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1 for update of m;
                if mid is not null then
                    update public.mails m set items = (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) from jsonb_array_elements(m.items) with ordinality t(x, i) where not (coalesce(public._ju(t.x), -1) = it.u and t.x ->> 'k' = it.k)) where m.id = mid;
                    v := v - 'n'; nn := 1; hit := true;
                end if;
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

-- @want-ddl-begin
-- ── 攤位收購（T-WANT，2027-01）：攤位除了「出售」，也可以掛「收購」單。沿用同一個攤位（租金、時數、位置、幣別、手續費條件都一樣），不另外建立市場。
--   * 開張時把全部收購所需的貨幣（鑽石）一次預存給系統保管（stall_open 的 p_wants）；不夠就不能開張。
--   * 其他玩家走到攤位前，把符合條件的物品直接賣給收購單（stall_want_sell）：不需要收購者在線上、不需要確認；可以分很多次成交，直到數量收滿。
--   * 成交當下賣家直接拿到貨幣（扣掉手續費）；物品用沒有期限的信寄給收購者。取消、收攤、到期時，還沒成交的預存款用信退還。
--   * 每一張收購單恆成立：已成交件數 × 每件付出 ＋ 保管中 ＋ 已退還 ＝ 收購數量 × 每件付出（資料表的 check，任何函式寫錯都會整筆復原）。
--   設定（game_config 'stall'）：want 依站別的開關 { prod, beta }（off／tester／all；沒寫＝不開放）、wmax 一個攤位最多幾張收購單、
--   wqty 裝備每張最多收幾件、wlot 堆疊道具每組最多幾個、wlots 堆疊道具每張最多收幾組。數字是預設提案，由經營者決定。已經有 want 就不覆寫
update public.game_config set v = v || '{"want":{"prod":"off","beta":"tester"},"wmax":4,"wqty":20,"wlot":999,"wlots":99}'::jsonb where k = 'stall' and not v ? 'want';

alter table public.stalls add column if not exists want_n smallint not null default 0; -- 還在收購的單數

-- 收購單。state：on 收購中／done 收滿／cancel 攤主取消／back 收攤或到期（未成交的預存款已退還）
--   裝備：e＝指定的強化等級（完全相同才收）、lot 固定 1；堆疊道具：lot＝每組幾個，price＝每組的價格
--   pay／fee／net＝每件（組）收購者付出、系統回收、賣家實得（開張當時的手續費條件算好，之後不變）；held＝還由系統保管的預存款；refund＝已經退還的
create table if not exists public.stall_wants (
    id          bigint generated always as identity primary key,
    stall_id    bigint not null references public.stalls (id),
    env         text not null,
    cur         text not null check (cur in ('gold', 'dia')),
    buyer       uuid not null,
    k           text not null,
    e           smallint not null default 0,
    q           smallint,
    lot         integer not null default 1 check (lot >= 1),
    price       numeric not null check (price > 0),
    pay         numeric not null check (pay > 0),
    fee         numeric not null check (fee >= 0),
    net         numeric not null check (net >= 0),
    qty         integer not null check (qty >= 1),
    got         integer not null default 0,
    held        numeric not null,
    refund      numeric not null default 0,
    state       text not null default 'on' check (state in ('on', 'done', 'cancel', 'back')),
    at          timestamptz not null default now(),
    done_at     timestamptz,
    mail_id     bigint,                          -- 目前累積到貨的那封信（收購者領完之後，下一次成交會開新的一封）
    refund_mail bigint,                          -- 退還預存款的信
    constraint stall_wants_got_chk check (got between 0 and qty),
    constraint stall_wants_fee_chk check (pay = fee + net),
    constraint stall_wants_held_chk check (held >= 0 and refund >= 0 and got * pay + held + refund = qty * pay),
    constraint stall_wants_done_chk check (state <> 'on' or (got < qty and refund = 0))
);

create index if not exists stall_wants_stall on public.stall_wants (stall_id);

create index if not exists stall_wants_buyer on public.stall_wants (buyer, at desc);

-- 收購的每一筆成交：誰賣給誰、幾件（組）、賣家原本的實體編號、金額（整筆的合計）、到貨的信
create table if not exists public.stall_want_fills (
    id       bigint generated always as identity primary key,
    want_id  bigint not null references public.stall_wants (id),
    stall_id bigint not null references public.stalls (id),
    env      text not null,
    cur      text not null,
    seller   uuid not null,
    buyer    uuid not null,
    k        text not null,
    e        smallint not null default 0,
    q        smallint,
    m        integer not null check (m >= 1),   -- 幾件（組）
    n        integer not null check (n >= 1),   -- 實際幾個（m × lot）
    us       integer[],                         -- 裝備：賣家存檔裡原本的實體編號
    price    numeric not null,                  -- 單價
    pay      numeric not null,
    fee      numeric not null,
    net      numeric not null,
    mail_id  bigint,
    at       timestamptz not null default now(),
    constraint stall_want_fills_fee_chk check (pay = fee + net)
);

create index if not exists stall_want_fills_want on public.stall_want_fills (want_id);

create index if not exists stall_want_fills_seller on public.stall_want_fills (seller, at desc);

create index if not exists stall_want_fills_buyer on public.stall_want_fills (buyer, at desc);

create index if not exists stall_want_fills_at on public.stall_want_fills (at desc);

alter table public.stall_wants enable row level security;

alter table public.stall_want_fills enable row level security;

revoke all on public.stall_wants, public.stall_want_fills from public, anon, authenticated;

-- 內部：收攤。一般攤位：沒賣掉的商品改成 back，用一封沒有期限的信寄回給攤主（裝備帶原本的 u 與強化等級）。
-- GM 供應攤：沒賣掉的庫存直接作廢（不寄給任何人、不進 GM 的資產），只留紀錄。已經收過的攤位不會再做一次。回傳 { n: 寄回幾件, mail }
create or replace function public._stall_shut(p_id bigint, p_why text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    st  public.stalls;
    its jsonb;
    cnt integer;
    mid bigint;
    wr  jsonb;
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
    wr := public._stall_want_back(p_id, null, 'back', p_why); -- T-WANT：還在收購的單一起結束，沒成交的預存款用另一封信退還
    update public.stalls set closed_at = now(), close_why = p_why, back_mail = mid, left_n = 0, want_n = 0 where id = p_id;
    insert into public.audit_log (actor, action, target, detail) values (p_actor, 'stall_close', st.user_id, jsonb_build_object('stall', p_id, 'why', p_why, 'back', its, 'mail', mid)
        || case when (wr ->> 'n')::integer > 0 then jsonb_build_object('wants', wr) else '{}'::jsonb end);
    perform public._econ(st.user_id, jsonb_build_object('stall_close|' || p_why, 1, 'stall_back_n', cnt));
    return jsonb_build_object('n', cnt, 'mail', mid) || case when (wr ->> 'n')::integer > 0 then jsonb_build_object('wn', wr -> 'n', 'wamt', wr -> 'amt', 'wmail', wr -> 'mail') else '{}'::jsonb end;
end $$;

-- 進城：這個站營業中的攤位基本資料。rows = [[id, x, y, 布棚款式, 店名, 是不是自己的, 到期（epoch 秒）, 還剩幾件, 還在收購幾張單], …]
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
        'rows', coalesce((select jsonb_agg(jsonb_build_array(t.id, t.x, t.y, t.tint, t.name, case when t.user_id = uid and t.kind = 'player' then 1 else 0 end, floor(extract(epoch from t.expires_at))::bigint, t.left_n, t.want_n) order by t.y, t.id)
            from public.stalls t where t.env = ch and t.closed_at is null and t.expires_at > now()), '[]'::jsonb))
        || case when coalesce(p_cfg, false) then jsonb_build_object('cfg', s - 'on' - 'env' - 'hi_min' - 'hi_x' - 'lo3' - 'lo4' - 'lo7' - 'lo10' - 'gm_max' - 'gm_qty' - 'gm_hours' - 'want' || jsonb_build_object('cur', public._stall_cur(s), 'want', public._want_on(p.role, s))) else '{}'::jsonb end;
end $$;

drop function if exists public.stall_open(text, integer, integer, integer, jsonb, integer, text); -- 換成有 p_wants 的版本（舊版頁面不帶 p_wants 也找得到）

create or replace function public.stall_open(p_name text, p_x integer, p_y integer, p_tint integer, p_items jsonb, p_rev integer, p_cur text default 'gold', p_wants jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    s     jsonb := public._stall_cfg();
    ch    text := public._client() ->> 'ch';
    cu    text := public._stall_cur(s);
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
    wn    integer := 0;           -- 幾張收購單
    wl    jsonb := '[]'::jsonb;   -- 檢查過的收購單
    wkeys text[] := '{}';
    tm    jsonb;                  -- 這個攤位的手續費條件
    sp    jsonb;
    hold  numeric := 0;           -- 收購要預存多少
    have  numeric;
    qn    integer;
    ln    integer;
    en    integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._stall_staff(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'staff'); end if; -- 正式市集不開放測試帳號與 GM 交易（見「營運管理中心」）
    if p_wants is not null and jsonb_typeof(p_wants) <> 'null' then -- T-WANT：收購單
        if jsonb_typeof(p_wants) <> 'array' or jsonb_array_length(p_wants) > greatest(coalesce((s ->> 'wmax')::integer, 4), 0) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        wn := jsonb_array_length(p_wants);
        if wn > 0 and not public._want_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'want_off'); end if;
    end if;
    if p_cur is distinct from cu then return jsonb_build_object('ok', false, 'reason', 'cur', 'cur', cu); end if; -- 畫面上的幣別和伺服器不同：不能拿來訂價
    if char_length(nm) not between coalesce((s ->> 'name_min')::integer, 2) and coalesce((s ->> 'name_max')::integer, 12) or nm ~ '[[:cntrl:]<>&"\\]' then return jsonb_build_object('ok', false, 'reason', 'name'); end if;
    if exists (select 1 from public.banned_words b where position(b.word in lower(nm)) > 0) then return jsonb_build_object('ok', false, 'reason', 'name_bad'); end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between (case when wn > 0 then 0 else 1 end) and coalesce((s ->> 'max')::integer, 8) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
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
        -- 堆疊道具整包上架 { k, n: 數量, price: 整包售價 }：設定 stk 裡的強化石、破碎精華、祝福強化石（後兩種要祝福強化系統對這個帳號開放；從背包前面的堆疊開始扣）
        if jsonb_typeof(e) = 'object' and jsonb_typeof(e -> 'k') = 'string' and not e ? 'u' then
            k := e ->> 'k';
            if not coalesce(s -> 'stk', '["shard", "bstone"]'::jsonb) ? k or k not in ('stone', 'shard', 'bstone') or not (c -> 'stack') ? k or (k <> 'stone' and not public._bl_real(p.role)) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
            if jsonb_typeof(e -> 'n') is distinct from 'number' or (e ->> 'n') !~ '^[0-9]{1,4}$' or (e ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
            if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
            pr := (e ->> 'price')::numeric;
            if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
            v := public._bag_take(d || jsonb_build_object('bag', bag), k, (e ->> 'n')::integer);
            if (v ->> 'n')::integer <> (e ->> 'n')::integer then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
            if (e ->> 'n')::integer > public._mat_free(d || jsonb_build_object('bag', bag), k) then return jsonb_build_object('ok', false, 'reason', 'mbound', 'k', k, 'free', public._mat_free(d || jsonb_build_object('bag', bag), k)); end if; -- P0-12H：綁定的材料不能上架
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
        if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked'); end if; -- 裝備鎖：上鎖的裝備不能上架（見 gear_lock）
        -- 第一版只開放裝備（有收購價、不可堆疊、品質已開放）；強化石、手記、藥水、沙漏等道具一律不能上架
        if coalesce((c -> 'items' -> k ->> 'sell')::numeric, 0) <= 0 or (c -> 'stack') ? k or (c -> 'val') ? k
           or coalesce((c -> 'items' -> k ->> 'q')::integer, 0) > coalesce((c ->> 'qmax')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        if public._frozen(uid, u) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if;
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'u', u, 'e', case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end,
            'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0), 'price', pr));
    end loop;
    tm := jsonb_build_object('fee', coalesce((s ->> 'fee')::numeric, 5), 'fee_by', case when s ->> 'fee_by' = 'buyer' then 'buyer' else 'seller' end, 'fee_round', coalesce(s ->> 'fee_round', 'ceil'));
    -- T-WANT 收購單：每一張都檢查過才算數；任何一張不合格就整筆不成立。每件（組）的付出、手續費、實得在這裡算好存起來，之後成交不再重算
    for e in select t.x from jsonb_array_elements(case when wn > 0 then p_wants else '[]'::jsonb end) with ordinality t(x, i) order by t.i loop
        if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'k') is distinct from 'string' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        k := e ->> 'k';
        if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
        pr := (e ->> 'price')::numeric;
        if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
        if jsonb_typeof(e -> 'qty') is distinct from 'number' or (e ->> 'qty') !~ '^[0-9]{1,4}$' or coalesce(e ->> 'e', '0') !~ '^[0-9]{1,2}$' or coalesce(e ->> 'lot', '1') !~ '^[0-9]{1,4}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        qn := (e ->> 'qty')::integer; en := coalesce((e ->> 'e')::integer, 0); ln := coalesce((e ->> 'lot')::integer, 1);
        if not (c -> 'items') ? k then return jsonb_build_object('ok', false, 'reason', 'cannot', 'k', k); end if;
        if (c -> 'stack') ? k then -- 堆疊道具：和上架相同的種類（強化石、破碎精華、祝福強化石），一組 lot 個
            if not coalesce(s -> 'stk', '["shard", "bstone"]'::jsonb) ? k or k not in ('stone', 'shard', 'bstone') or (k <> 'stone' and not public._bl_real(p.role)) then return jsonb_build_object('ok', false, 'reason', 'cannot', 'k', k); end if;
            if en <> 0 or ln < 1 or ln > coalesce((s ->> 'wlot')::integer, 999) or qn < 1 or qn > coalesce((s ->> 'wlots')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        else -- 裝備：和上架相同的資格（有收購價、不可堆疊、品質已開放），指定強化等級
            if coalesce((c -> 'items' -> k ->> 'sell')::numeric, 0) <= 0 or (c -> 'val') ? k
               or coalesce((c -> 'items' -> k ->> 'q')::integer, 0) > coalesce((c ->> 'qmax')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cannot', 'k', k); end if;
            if en > 15 or ln <> 1 or qn < 1 or qn > coalesce((s ->> 'wqty')::integer, 20) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        end if;
        if (k || ':' || en) = any(wkeys) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- 同一種東西（含強化等級）只能有一張單
        wkeys := wkeys || (k || ':' || en);
        sp := public._xfer_split(pr, tm);
        hold := hold + qn * (sp ->> 'pay')::numeric;
        wl := wl || jsonb_build_array(jsonb_build_object('k', k, 'e', en, 'lot', ln, 'qty', qn, 'price', pr, 'pay', sp -> 'pay', 'fee', sp -> 'fee', 'net', sp -> 'net', 'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0)));
    end loop;
    have := case when cu = 'gold' then gold - rent when jsonb_typeof(d -> cu) = 'number' then (d ->> cu)::numeric else 0 end; -- 付完租金之後還有多少可以預存
    if hold > have then return jsonb_build_object('ok', false, 'reason', cu, 'need', hold, 'have', have); end if; -- 預存款不夠：不能開張、不扣任何東西
    ex := now() + make_interval(mins => round(greatest(coalesce((s ->> 'hours')::numeric, 48), 0.01) * 60)::integer);
    insert into public.stalls (env, user_id, owner, name, x, y, tint, rent, left_n, want_n, expires_at, cur, terms)
        values (ch, uid, coalesce(p.name, d ->> 'name', '勇者'), nm, p_x, p_y,
            case when coalesce(p_tint, 0) between 0 and coalesce((s ->> 'tints')::integer, 6) - 1 then coalesce(p_tint, 0) else 0 end, rent, jsonb_array_length(rows), jsonb_array_length(wl), ex, cu, tm)
        returning id into sid;
    insert into public.stall_wants (stall_id, env, cur, buyer, k, e, q, lot, price, pay, fee, net, qty, held)
        select sid, ch, cu, uid, t.x ->> 'k', (t.x ->> 'e')::smallint, (t.x ->> 'q')::smallint, (t.x ->> 'lot')::integer, (t.x ->> 'price')::numeric, (t.x ->> 'pay')::numeric, (t.x ->> 'fee')::numeric, (t.x ->> 'net')::numeric,
               (t.x ->> 'qty')::integer, (t.x ->> 'qty')::integer * (t.x ->> 'pay')::numeric
        from jsonb_array_elements(wl) with ordinality t(x, i) order by t.i;
    insert into public.stall_items (stall_id, env, cur, seller, k, u, e, q, price, n)
        select sid, ch, cu, uid, t.x ->> 'k', (t.x ->> 'u')::integer, (t.x ->> 'e')::smallint, (t.x ->> 'q')::smallint, (t.x ->> 'price')::numeric, coalesce((t.x ->> 'n')::integer, 1)
        from jsonb_array_elements(rows) with ordinality t(x, i) order by t.i;
    d := d || jsonb_build_object('bag', bag, 'gold', gold - rent);
    if hold > 0 then -- 收購的預存款交給系統保管（之後只會變成賣家的所得、手續費，或退還給攤主）
        d := d || jsonb_build_object(cu, have - hold);
        if cu = 'dia' then perform public._dia_ref(jsonb_build_object('stall', sid, 'want_hold', hold, 'wants', jsonb_array_length(wl))); end if;
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'stall_on', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', t.x -> 'e', 'ref', jsonb_build_object('stall', sid, 'price', t.x -> 'price', 'cur', cu, 'n', t.x -> 'n'))) from jsonb_array_elements(rows) t(x)));
    perform public._econ(uid, jsonb_build_object('gold_out:stall_rent', rent, 'stall_open', 1, 'stall_list_n', jsonb_array_length(rows))
        || case when hold > 0 then jsonb_build_object(cu || '_out:want_hold', hold, 'want_open_n', jsonb_array_length(wl)) else '{}'::jsonb end);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_open', uid, jsonb_build_object('stall', sid, 'env', ch, 'name', nm, 'x', p_x, 'y', p_y, 'rent', rent, 'cur', cu, 'rev', rv + 1, 'items', rows)
        || case when hold > 0 then jsonb_build_object('wants', wl, 'hold', hold) else '{}'::jsonb end);
    return jsonb_build_object('ok', true, 'stall', sid, 'exp', floor(extract(epoch from ex))::bigint, 'rev', rv + 1, 'data', d) || case when hold > 0 then jsonb_build_object('hold', hold) else '{}'::jsonb end;
end $$;

-- 點開攤位：完整商品。items = [{ id, k, e, n（每次買到幾個）, qty（GM 供應攤的剩餘庫存）, price, st }]；自己的攤位另外帶成交實得與時間。
--   wants（T-WANT）= 收購單 [{ id, k, e, lot, price, net 賣家每件實得, qty, got, st }]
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
        'exp', floor(extract(epoch from st.expires_at))::bigint, 'now', floor(extract(epoch from now()) * 1000)::bigint, 'cur', st.cur,
        'fee', coalesce((st.terms ->> 'fee')::numeric, (s ->> 'fee')::numeric, 5), 'fee_by', coalesce(st.terms ->> 'fee_by', 'seller'), 'fee_round', coalesce(st.terms ->> 'fee_round', 'floor'),
        'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'k', i.k, 'e', i.e, 'price', i.price, 'st', i.state)
                || case when i.qty is not null then jsonb_build_object('n', i.n, 'qty', i.qty) when i.u is null then jsonb_build_object('n', i.n) else '{}'::jsonb end
                || case when mine and i.state = 'sold' then jsonb_build_object('net', i.net, 'at', i.sold_at) else '{}'::jsonb end order by i.id)
            from public.stall_items i where i.stall_id = st.id and (i.qty is null or i.state = 'on')), '[]'::jsonb),
        -- T-WANT 收購單：別人只看得到還在收的；自己的攤位連收滿、取消的也看得到，另外帶保管中的預存款
        'want_on', public._want_on(p.role, s),
        'wants', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'k', w.k, 'e', w.e, 'lot', w.lot, 'price', w.price, 'net', w.net, 'qty', w.qty, 'got', w.got, 'st', w.state)
                || case when mine then jsonb_build_object('pay', w.pay, 'held', w.held, 'refund', w.refund) else '{}'::jsonb end order by w.id)
            from public.stall_wants w where w.stall_id = st.id and (mine or w.state = 'on')), '[]'::jsonb));
end $$;

create or replace function public.stall_buy(p_item bigint, p_price numeric, p_rev integer, p_cur text default 'gold') returns jsonb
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
    bag_n integer; -- 這個角色的背包格數（讀到存檔之後才算，見 _bagn）
    bag   jsonb;
    cu    text;       -- 這件商品的計價幣別（也是存檔裡的欄位名稱：gold／dia）
    sy    text;       -- 信件裡的貨幣符號
    have  numeric;    -- 買家持有多少
    pay   numeric;    -- 買家實際付出（手續費由付款方負擔時＝售價＋手續費）
    tm    jsonb;      -- 開張時講好的手續費條件
    sp    jsonb;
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
    bag_n := public._bagn(c, d);
    select i2.stall_id into sid from public.stall_items i2 where i2.id = p_item;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into st from public.stalls where id = sid for update;
    if not found or st.env <> ch then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into it from public.stall_items where id = p_item for update;
    if it.state = 'sold' then return jsonb_build_object('ok', false, 'reason', 'sold'); end if;
    if it.state <> 'on' or st.closed_at is not null or st.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'closed'); end if; -- 到期但還沒收的攤位也不能成交
    if st.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'own'); end if;
    if p_price is null or p_price <> it.price then return jsonb_build_object('ok', false, 'reason', 'price', 'price', it.price); end if;
    if p_cur is distinct from it.cur then return jsonb_build_object('ok', false, 'reason', 'cur', 'cur', it.cur); end if; -- 買家看到的幣別和這件商品的不同：不成交
    if not (c -> 'items') ? it.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    if it.u is not null and it.qty is null and public._frozen(st.user_id, it.u) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if; -- 回收案件凍結中的商品不能成交
    cu := it.cur; sy := case when cu = 'dia' then '◆ ' else '◉ ' end; pay := it.price;
    have := case when jsonb_typeof(d -> cu) = 'number' then (d ->> cu)::numeric else 0 end;
    if cu = 'dia' then perform public._dia_ref(jsonb_build_object('stall', st.id, 'item', it.id, 'k', it.k, 'price', it.price)); end if; -- 鑽石逐筆紀錄的附註
    if st.kind = 'gm' then
        -- GM 供應攤：庫存由伺服器建立（不來自任何玩家）；成交貨幣全額由系統回收，不進 GM 的資產、不寄所得信、沒有手續費
        if coalesce(it.qty, 0) <= 0 then return jsonb_build_object('ok', false, 'reason', 'sold'); end if;
        if have < it.price then return jsonb_build_object('ok', false, 'reason', cu); end if;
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
        d := d || jsonb_build_object(cu, have - it.price, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        update public.stall_items set qty = qty - 1, sold_n = sold_n + 1, sold_at = now(), state = case when qty - 1 <= 0 then 'sold' else 'on' end where id = it.id;
        insert into public.stall_sales (item_id, stall_id, env, cur, buyer, buyer_u, k, e, n, price) values (it.id, st.id, ch, cu, uid, nu, it.k, it.e, it.n, it.price) returning id into sale;
        if it.qty - 1 <= 0 then
            lft := greatest(st.left_n - 1, 0);
            update public.stalls set left_n = lft, closed_at = case when lft = 0 and st.want_n = 0 then now() end, close_why = case when lft = 0 and st.want_n = 0 then 'sold' end where id = st.id;
        end if;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'sale', sale, 'price', it.price, 'cur', cu, 'n', it.n, 'gm', true))));
        perform public._econ(uid, jsonb_build_object(cu || '_out:gm_stall', it.price, 'gm_stall_n', 1, 'gm_stall|' || it.k, it.n));
        insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_buy', st.user_id,
            jsonb_build_object('stall', st.id, 'item', it.id, 'sale', sale, 'env', ch, 'k', it.k, 'e', it.e, 'n', it.n, 'to_u', nu, 'price', it.price, 'cur', cu, 'left', it.qty - 1, 'rev', rv + 1));
        return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'n', it.n, 'u', nu, 'cur', cu, 'price', it.price, 'pay', it.price, 'left', it.qty - 1, 'rev', rv + 1, 'data', d);
    end if;
    -- 手續費依開張時講好的條件；pay = v_fee + v_net 恆成立（GM 轉成供應的攤位沒有手續費，付出的全額回收）
    tm := coalesce(st.terms, jsonb_build_object('fee', coalesce((s ->> 'fee')::numeric, 5), 'fee_by', 'seller', 'fee_round', 'floor'));
    sp := public._xfer_split(it.price, tm);
    if not st.sink then pay := (sp ->> 'pay')::numeric; end if;
    v_fee := (sp ->> 'fee')::numeric; v_net := (sp ->> 'net')::numeric;
    if have < pay then return jsonb_build_object('ok', false, 'reason', cu); end if;
    if it.u is null then
        -- 整包的堆疊道具（強化石、破碎精華、祝福強化石）：整包都放得進背包才成交（不放暫存箱、不折金幣）
        if not (c -> 'stack') ? it.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        r2 := public._bag_add(d, it.k, it.n, c || '{"box": 0}'::jsonb);
        if coalesce((r2 ->> 'left')::integer, 0) > 0 or coalesce((r2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        nu := null;
        d := (r2 -> 'd') || jsonb_build_object(cu, have - pay, 'bagNew', true);
    else
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if; -- 背包沒有空格：不成交、不扣任何東西
    -- 買家：扣款、裝備進背包（買家自己的新編號，強化等級照舊）
    nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
    d := d || jsonb_build_object('bag', bag, 'uid', nu, cu, have - pay, 'bagNew', true);
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    if st.sink then
        -- 經營者授權的經濟調控（GM 的一般攤位轉成 GM 供應，見 gm_stall_sink）：成交貨幣全額由系統回收，不寄所得給 GM、沒有手續費；
        -- 商品是 GM 原本保管在這裡的那一件（保留原本的識別碼與履歷，不另外生成），買家拿到自己帳號的新識別碼，兩邊的履歷互相指向
        update public.stall_items set state = 'sold', buyer = uid, buyer_u = nu, sold_at = now(), fee = it.price, net = 0 where id = it.id;
        lft := greatest(st.left_n - 1, 0);
        update public.stalls set left_n = lft, closed_at = case when lft = 0 and st.want_n = 0 then now() end, close_why = case when lft = 0 and st.want_n = 0 then 'sold' end where id = st.id;
        perform public._alog(st.user_id, jsonb_build_array(jsonb_build_object('ev', 'stall_sold', 'k', it.k, 'u', it.u, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'cur', cu, 'sink', true, 'to', uid, 'to_u', nu))));
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'cur', cu, 'from', st.user_id, 'from_u', it.u, 'gm', true))));
        perform public._econ(uid, jsonb_build_object(cu || '_out:gm_stall', it.price, 'gm_stall_n', 1, 'gm_stall|' || it.k, 1));
        insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_buy', st.user_id,
            jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'to_u', nu, 'price', it.price, 'cur', cu, 'sink', true, 'rev', rv + 1));
        return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'u', nu, 'cur', cu, 'price', it.price, 'pay', pay, 'rev', rv + 1, 'data', d);
    end if;
    -- 賣家：所得用沒有期限的信寄出
    insert into public.mails (user_id, to_name, sender, title, body, items, kind)
        select st.user_id, (select coalesce(pp.name, sv.data ->> 'name') from public.profiles pp left join public.saves sv on sv.user_id = pp.id where pp.id = st.user_id),
            '奧蘭德市集', '攤位成交通知',
            '你的攤位「' || st.name || '」賣出了 {{item:' || it.k || ':' || it.e || '}}' || case when it.u is null and it.n > 1 then ' ×' || it.n else '' end || E'。\n\n售價　　　　' || sy || to_char(it.price, 'FM999,999,999,990')
            || E'\n市集手續費　' || sy || to_char(v_fee, 'FM999,999,999,990') || '（' || coalesce(tm ->> 'fee', '5') || case when tm ->> 'fee_by' = 'buyer' then '%，由買家另外支付' else '%' end || E'）\n實得　　　　' || sy || to_char(v_net, 'FM999,999,999,990')
            || E'\n\n所得隨這封信寄上，沒有領取期限。',
            case when v_net > 0 then jsonb_build_array(jsonb_build_object('k', cu, 'n', v_net)) else '[]'::jsonb end, 'stall'
        returning id into mid;
    update public.stall_items set state = 'sold', buyer = uid, buyer_u = nu, sold_at = now(), fee = v_fee, net = v_net, mail_id = mid where id = it.id;
    lft := greatest(st.left_n - 1, 0);
    update public.stalls set left_n = lft, closed_at = case when lft = 0 and st.want_n = 0 then now() end, close_why = case when lft = 0 and st.want_n = 0 then 'sold' end where id = st.id; -- 全部賣完就自動收攤，把空地讓出來
    -- 履歷：賣家與買家各一筆，互相指向對方（帳號＋實體編號），GM 可以一路追到最初的取得來源
    perform public._alog(st.user_id, jsonb_build_array(jsonb_build_object('ev', 'stall_sold', 'k', it.k, 'u', it.u, 'e', it.e,
        'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'cur', cu, 'fee', v_fee, 'net', v_net, 'to', uid, 'to_u', nu, 'mail', mid))));
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
        'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'cur', cu, 'from', st.user_id, 'from_u', it.u))));
    perform public._econ(uid, jsonb_build_object(cu || '_out:stall_buy', pay, 'stall_buy_n', 1, case when cu = 'dia' then 'dia_fee:stall' else 'stall_fee' end, v_fee)
        || case when it.u is null then jsonb_build_object('stall_stack|' || it.k, it.n, 'stall_stack_' || cu || '|' || it.k, it.price) else jsonb_build_object('stall_sold|q' || coalesce(it.q, 0), 1) end);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_buy', st.user_id,
        jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'n', it.n, 'to_u', nu, 'price', it.price, 'cur', cu, 'pay', pay, 'fee', v_fee, 'net', v_net, 'mail', mid, 'rev', rv + 1));
    -- 監控（只記錄，不擋交易、不自動處分）：異常高價、高階裝備低價、同一對買賣雙方 24 小時內多次交易。
    --   鑽石成交：高價＝售價 ≥ hi_min；低價＝低於品質／強化等級的門檻（_gear_lo）。金幣成交（舊攤位）沿用商人收購價比較
    if cu = 'dia' then ref := public._gear_lo(it.q, it.e, s); else
    ref := coalesce((c -> 'shop' -> 'sell' ->> it.k)::numeric, (c -> 'items' -> it.k ->> 'sell')::numeric, 0);
    end if;
    if it.price >= (case when cu = 'dia' then coalesce((s ->> 'hi_min')::numeric, 20000) else greatest(100000, ref * coalesce((s ->> 'hi_x')::numeric, 30)) end) then
        perform public._flag(uid, 'stall_price', 2, 'i' || it.id, jsonb_build_object('item', it.id, 'stall', st.id, 'seller', st.user_id, 'buyer', uid, 'k', it.k, 'e', it.e, 'price', it.price, 'cur', cu, 'ref', ref));
    elsif it.u is not null and (coalesce(it.q, 0) >= 3 or it.e >= 7) and it.price < ref then
        perform public._flag(st.user_id, 'stall_cheap', 1, 'i' || it.id, jsonb_build_object('item', it.id, 'stall', st.id, 'seller', st.user_id, 'buyer', uid, 'k', it.k, 'e', it.e, 'price', it.price, 'cur', cu, 'ref', ref));
    end if;
    if (select count(*) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours') >= 5 then
        perform public._flag(uid, 'stall_pair', 1, st.user_id::text || '@' || public._today(), jsonb_build_object('seller', st.user_id, 'buyer', uid,
            'n', (select count(*) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours'),
            'gold', coalesce((select sum(x.price) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.cur = 'gold' and x.sold_at > now() - interval '24 hours'), 0),
            'dia', coalesce((select sum(x.price) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.cur = 'dia' and x.sold_at > now() - interval '24 hours'), 0)));
    end if;
    return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'n', it.n, 'u', nu, 'cur', cu, 'price', it.price, 'pay', pay, 'rev', rv + 1, 'data', d);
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
                'role', p.role, 'sink', t.sink, 'cur', t.cur, 'wants', t.want_n) as j
            from public.stalls t left join public.profiles p on p.id = t.user_id
            where t.closed_at is null and (p_user is null or t.user_id = p_user) and (coalesce(p_env, 'all') = 'all' or t.env = p_env) order by t.id desc limit 200) x), '[]'::jsonb),
        'rows', coalesce((select jsonb_agg(x.j order by x.ord desc, x.id desc) from (
            select i.id, coalesce(i.sold_at, i.at) as ord, jsonb_build_object('id', i.id, 'stall', i.stall_id, 'sname', t.name, 'kind', t.kind, 'env', i.env, 'st', i.state, 'k', i.k, 'e', i.e, 'q', i.q, 'u', i.u, 'bu', i.buyer_u,
                'n', i.n, 'qty', i.qty, 'sold_n', i.sold_n, 'cur', i.cur, 'price', i.price, 'fee', i.fee, 'net', i.net, 'at', i.at, 'sold', i.sold_at, 'why', t.close_why,
                'seller', i.seller, 'sn', case when t.kind = 'gm' then t.owner || '（GM：' || coalesce(ps.name, '?') || '）' else coalesce(ps.name, t.owner) end, 'buyer', i.buyer, 'bn', pb.name, 'mail', i.mail_id,
                'claimed', (select m.claimed_at from public.mails m where m.id = i.mail_id),
                'flag', exists (select 1 from public.asset_flags f where f.kind in ('stall_price', 'stall_cheap') and f.dkey = 'i' || i.id)) as j
            from public.stall_items i join public.stalls t on t.id = i.stall_id left join public.profiles ps on ps.id = i.seller left join public.profiles pb on pb.id = i.buyer
            where (p_user is null or i.seller = p_user or i.buyer = p_user or exists (select 1 from public.stall_sales z where z.item_id = i.id and z.buyer = p_user)) and (coalesce(p_env, 'all') = 'all' or i.env = p_env)
            order by coalesce(i.sold_at, i.at) desc, i.id desc limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb),
        'sales', coalesce((select jsonb_agg(x.j order by x.id desc) from (
            select z.id, jsonb_build_object('id', z.id, 'at', z.at, 'env', z.env, 'stall', z.stall_id, 'item', z.item_id, 'k', z.k, 'e', z.e, 'n', z.n, 'cur', z.cur, 'price', z.price,
                'buyer', z.buyer, 'bn', pb.name, 'bu', z.buyer_u) as j
            from public.stall_sales z left join public.profiles pb on pb.id = z.buyer
            where (p_user is null or z.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or z.env = p_env) order by z.id desc limit 200) x), '[]'::jsonb),
        -- T-WANT：收購單（新的在前）與收購的每一筆成交
        'wants', coalesce((select jsonb_agg(x.j order by x.id desc) from (
            select w.id, jsonb_build_object('id', w.id, 'stall', w.stall_id, 'sname', t.name, 'env', w.env, 'st', w.state, 'k', w.k, 'e', w.e, 'q', w.q, 'lot', w.lot, 'cur', w.cur, 'price', w.price,
                'pay', w.pay, 'qty', w.qty, 'got', w.got, 'held', w.held, 'refund', w.refund, 'at', w.at, 'done', w.done_at, 'buyer', w.buyer, 'bn', coalesce(pb.name, t.owner), 'mail', w.mail_id, 'rmail', w.refund_mail) as j
            from public.stall_wants w join public.stalls t on t.id = w.stall_id left join public.profiles pb on pb.id = w.buyer
            where (p_user is null or w.buyer = p_user or exists (select 1 from public.stall_want_fills f where f.want_id = w.id and f.seller = p_user)) and (coalesce(p_env, 'all') = 'all' or w.env = p_env)
            order by w.id desc limit 200) x), '[]'::jsonb),
        'fills', coalesce((select jsonb_agg(x.j order by x.id desc) from (
            select f.id, jsonb_build_object('id', f.id, 'at', f.at, 'env', f.env, 'stall', f.stall_id, 'want', f.want_id, 'k', f.k, 'e', f.e, 'q', f.q, 'm', f.m, 'n', f.n, 'us', to_jsonb(f.us), 'cur', f.cur,
                'price', f.price, 'pay', f.pay, 'fee', f.fee, 'net', f.net, 'seller', f.seller, 'sn', ps.name, 'buyer', f.buyer, 'bn', pb.name, 'mail', f.mail_id,
                'flag', exists (select 1 from public.asset_flags fl where fl.kind in ('stall_price', 'stall_cheap') and fl.dkey = 'w' || f.id)) as j
            from public.stall_want_fills f left join public.profiles ps on ps.id = f.seller left join public.profiles pb on pb.id = f.buyer
            where (p_user is null or f.seller = p_user or f.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or f.env = p_env) order by f.id desc limit 200) x), '[]'::jsonb),
        'wsum', (select jsonb_build_object('held', coalesce(sum(w.held) filter (where w.state = 'on' and w.cur = 'dia'), 0), 'held_gold', coalesce(sum(w.held) filter (where w.state = 'on' and w.cur = 'gold'), 0), 'on', count(*) filter (where w.state = 'on'))
            from public.stall_wants w where (p_user is null or w.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or w.env = p_env))
            || (select jsonb_build_object('n', count(*), 'dia', coalesce(sum(f.pay) filter (where f.cur = 'dia'), 0), 'dfee', coalesce(sum(f.fee) filter (where f.cur = 'dia'), 0)) from public.stall_want_fills f
                where f.at > now() - interval '7 days' and (p_user is null or f.seller = p_user or f.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or f.env = p_env)),
        'sum', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(i.price) filter (where i.cur = 'gold'), 0), 'fee', coalesce(sum(i.fee) filter (where i.cur = 'gold'), 0), 'max', coalesce(max(i.price) filter (where i.cur = 'gold'), 0),
                'dia', coalesce(sum(i.price) filter (where i.cur = 'dia'), 0), 'dfee', coalesce(sum(i.fee) filter (where i.cur = 'dia'), 0), 'dmax', coalesce(max(i.price) filter (where i.cur = 'dia'), 0))
            from public.stall_items i where i.state = 'sold' and i.qty is null and i.sold_at > now() - interval '7 days' and (p_user is null or i.seller = p_user or i.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or i.env = p_env))
            || (select jsonb_build_object('gm_n', count(*), 'gm_gold', coalesce(sum(z.price) filter (where z.cur = 'gold'), 0), 'gm_dia', coalesce(sum(z.price) filter (where z.cur = 'dia'), 0)) from public.stall_sales z
                where z.at > now() - interval '7 days' and (p_user is null or z.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or z.env = p_env)));
end $$;

revoke execute on function public._stall_cur(jsonb), public._xfer_fee(numeric, jsonb), public._xfer_split(numeric, jsonb), public._gear_lo(integer, integer, jsonb), public._stall_tick(), public._stall_cfg(), public._stall_on(text, jsonb), public._stall_spot(integer, integer, jsonb), public._stall_shut(bigint, text, uuid), public._stall_sweep(uuid, integer), public._stall_near(integer, integer, text, jsonb),
    public.stall_list(boolean), public.stall_open(text, integer, integer, integer, jsonb, integer, text, jsonb), public.stall_view(bigint), public.stall_buy(bigint, numeric, integer, text), public.stall_close(),
    public.gm_stalls(uuid, text, integer, integer), public.gm_stall_close(bigint, text), public.gm_stall_open(text, text, integer, integer, integer, numeric, jsonb, text) from public, anon, authenticated;

grant execute on function public.stall_list(boolean), public.stall_open(text, integer, integer, integer, jsonb, integer, text, jsonb), public.stall_view(bigint), public.stall_buy(bigint, numeric, integer, text), public.stall_close(),
    public.gm_stalls(uuid, text, integer, integer), public.gm_stall_close(bigint, text), public.gm_stall_open(text, text, integer, integer, integer, numeric, jsonb, text) to authenticated;

-- @want-fn-begin
-- ── 攤位收購（T-WANT）的函式。資料表與設定在上面的 @want-ddl。
-- 這個請求能不能建立收購單、賣東西給收購單（角色＋來自哪個站）。取消與收攤不看這個開關：開關關掉之後，已經預存的錢照樣拿得回來
create or replace function public._want_on(p_role text, p_s jsonb) returns boolean
language sql stable set search_path = '' as $$
    with c as (select coalesce(p_s -> 'want' ->> (public._client() ->> 'ch'), 'off') as o)
    select coalesce(c.o = 'all' or (c.o = 'tester' and p_role in ('tester', 'gm')), false) from c
$$;

-- 內部：把這個攤位還在收購的單（p_want = null：全部）結束掉，沒成交的預存款用一封沒有期限的信退還給攤主。
--   呼叫的人要先鎖住攤位。p_state：cancel 攤主取消／back 收攤或到期。回傳 { n: 幾張, amt: 退還多少, cur, mail, rows }
create or replace function public._stall_want_back(p_stall bigint, p_want bigint, p_state text, p_why text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    st   public.stalls;
    rows jsonb;
    amt  numeric;
    cnt  integer;
    mid  bigint;
begin
    select * into st from public.stalls where id = p_stall;
    if not found then return jsonb_build_object('n', 0, 'amt', 0); end if;
    with up as (update public.stall_wants w set state = p_state, refund = w.held, held = 0, done_at = now()
                where w.stall_id = p_stall and w.state = 'on' and (p_want is null or w.id = p_want) returning w.id, w.k, w.e, w.lot, w.qty, w.got, w.price, w.refund)
        select coalesce(jsonb_agg(jsonb_build_object('want', up.id, 'k', up.k, 'e', up.e, 'lot', up.lot, 'qty', up.qty, 'got', up.got, 'price', up.price, 'refund', up.refund) order by up.id), '[]'::jsonb),
               coalesce(sum(up.refund), 0), count(*)::integer into rows, amt, cnt from up;
    if cnt = 0 then return jsonb_build_object('n', 0, 'amt', 0); end if;
    if amt > 0 then
        insert into public.mails (user_id, to_name, sender, title, body, items, kind)
            select st.user_id, (select coalesce(p.name, s.data ->> 'name') from public.profiles p left join public.saves s on s.user_id = p.id where p.id = st.user_id),
                '奧蘭德市集', '收購預存款退還',
                '你的攤位「' || st.name || '」' || case p_why when 'expire' then '營業時間已經結束' when 'gm' then '已由營運團隊收攤' when 'cancel' then '取消了收購' else '已經收攤' end
                || E'。\n' || (select string_agg('{{item:' || (t.x ->> 'k') || ':' || (t.x ->> 'e') || '}}' || case when (t.x ->> 'lot')::integer > 1 then ' ×' || (t.x ->> 'lot') else '' end
                    || '　已收 ' || (t.x ->> 'got') || '／' || (t.x ->> 'qty') || '　退還 ' || case when st.cur = 'dia' then '◆ ' else '◉ ' end || to_char((t.x ->> 'refund')::numeric, 'FM999,999,999,990'), E'\n' order by (t.x ->> 'want')::bigint)
                    from jsonb_array_elements(rows) t(x))
                || E'\n\n還沒成交的預存款隨這封信退還，沒有領取期限。',
                jsonb_build_array(jsonb_build_object('k', st.cur, 'n', amt)), 'stall'
            returning id into mid;
        update public.stall_wants w set refund_mail = mid where w.id in (select (t.x ->> 'want')::bigint from jsonb_array_elements(rows) t(x));
    end if;
    perform public._econ(st.user_id, jsonb_build_object('want_back_n', cnt, 'want_back_' || st.cur, amt));
    return jsonb_build_object('n', cnt, 'amt', amt, 'cur', st.cur, 'mail', mid, 'rows', rows);
end $$;

-- 把物品賣給收購單。裝備：p_us = 背包裡要賣的實體編號（每一件都要符合種類與強化等級）；堆疊道具：p_n = 賣幾組。
--   p_price = 賣家在確認畫面看到的單價、p_cur = 看到的幣別（和伺服器的不一樣就不成交）。可以只賣一部分，超過剩餘數量就整筆不成立。
--   成交當下：物品離開賣家的背包、賣家拿到實得（單價扣手續費）× 件數；物品用沒有期限的信寄給收購者（收購者不必在線上）。
-- 回傳 { ok: true, k, e, m, n, cur, price, fee, net, left, rev, data }
--   或 { ok: false, reason: banned | restart | ops | off | staff | stale | gone | closed | full | own | price | cur | bad | over（left）| noitem | mismatch | bound | locked | frozen | cannot | mbound }
create or replace function public.stall_want_sell(p_want bigint, p_us integer[], p_n integer, p_price numeric, p_rev integer, p_cur text) returns jsonb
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
    w     public.stall_wants;
    bag   jsonb;
    v     jsonb;
    u     integer;
    idx   integer;
    m     integer;      -- 這次成交幾件（組）
    cnt   integer;      -- 實際幾個
    lft   integer;      -- 成交後還要收幾件（組）
    cu    text;
    sy    text;
    have  numeric;
    t_pay numeric;
    t_fee numeric;
    t_net numeric;
    its   jsonb := '[]'::jsonb;
    mid   bigint;
    fid   bigint;
    ref   numeric;
    wn    integer;
    pn    integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._stall_on(p.role, s) or not public._want_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._stall_staff(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'staff'); end if;
    -- 鎖的順序和購買相同：賣家存檔 → 攤位 → 收購單 →（收購者的到貨信）。不鎖收購者的存檔
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select w2.stall_id into sid from public.stall_wants w2 where w2.id = p_want;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into st from public.stalls where id = sid for update;
    if not found or st.env <> ch then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into w from public.stall_wants where id = p_want for update;
    if w.state = 'done' then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    if w.state <> 'on' or st.closed_at is not null or st.expires_at <= now() or st.kind <> 'player' then return jsonb_build_object('ok', false, 'reason', 'closed'); end if; -- 到期但還沒收的攤位也不能成交
    if st.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'own'); end if;
    if p_price is null or p_price <> w.price then return jsonb_build_object('ok', false, 'reason', 'price', 'price', w.price); end if;
    if p_cur is distinct from w.cur then return jsonb_build_object('ok', false, 'reason', 'cur', 'cur', w.cur); end if;
    if not (c -> 'items') ? w.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    cu := w.cur; sy := case when cu = 'dia' then '◆ ' else '◉ ' end;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    if (c -> 'stack') ? w.k then
        -- 堆疊道具：和上架相同的資格（設定 stk 裡的強化石、破碎精華、祝福強化石；綁定的材料不能賣）
        if not coalesce(s -> 'stk', '["shard", "bstone"]'::jsonb) ? w.k or w.k not in ('stone', 'shard', 'bstone') or (w.k <> 'stone' and not public._bl_real(p.role)) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        m := p_n;
        if m is null or m < 1 or m > 9999 or coalesce(cardinality(p_us), 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if m > w.qty - w.got then return jsonb_build_object('ok', false, 'reason', 'over', 'left', w.qty - w.got); end if;
        cnt := m * w.lot;
        v := public._bag_take(d, w.k, cnt);
        if (v ->> 'n')::integer <> cnt then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        if cnt > public._mat_free(d, w.k) then return jsonb_build_object('ok', false, 'reason', 'mbound', 'k', w.k, 'free', public._mat_free(d, w.k)); end if;
        bag := v -> 'd' -> 'bag';
        its := jsonb_build_array(jsonb_build_object('k', w.k, 'n', cnt));
    else
        -- 裝備：每一件都要在背包裡、種類相同、強化等級完全相同，而且沒有綁定、沒有上鎖、沒有被回收案件凍結
        m := coalesce(cardinality(p_us), 0);
        if m < 1 or m > 50 or p_n is distinct from m or (select count(distinct x) from unnest(p_us) x where x is not null) <> m then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if m > w.qty - w.got then return jsonb_build_object('ok', false, 'reason', 'over', 'left', w.qty - w.got); end if;
        if coalesce((c -> 'items' -> w.k ->> 'sell')::numeric, 0) <= 0 or (c -> 'val') ? w.k
           or coalesce((c -> 'items' -> w.k ->> 'q')::integer, 0) > coalesce((c ->> 'qmax')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        foreach u in array p_us loop
            idx := null;
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
                where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = u::text order by t.i limit 1; -- 只找背包：穿在身上、放在倉庫的不能直接賣
            if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem', 'u', u); end if;
            if v ->> 'k' is distinct from w.k or greatest(0, least(15, public._ge(v))) <> w.e then return jsonb_build_object('ok', false, 'reason', 'mismatch', 'u', u); end if;
            if v ? 'nb' then return jsonb_build_object('ok', false, 'reason', 'bound', 'u', u); end if;
            if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked', 'u', u); end if;
            if public._frozen(uid, u) then return jsonb_build_object('ok', false, 'reason', 'frozen', 'u', u); end if;
            bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
            its := its || jsonb_build_array(jsonb_build_object('k', w.k, 'n', 1, 'e', w.e, 'w', w.id));
        end loop;
        cnt := m;
    end if;
    t_pay := m * w.pay; t_fee := m * w.fee; t_net := m * w.net;
    if w.held < t_pay then raise exception 'want % escrow short', w.id; end if; -- 不會發生（資料表的 check 保證）；真的發生就整筆復原
    -- 賣家：物品離開背包、實得立刻入帳
    have := case when jsonb_typeof(d -> cu) = 'number' then (d ->> cu)::numeric else 0 end;
    d := d || jsonb_build_object('bag', bag, cu, have + t_net);
    if cu = 'dia' then perform public._dia_ref(jsonb_build_object('stall', st.id, 'want', w.id, 'k', w.k, 'm', m, 'price', w.price)); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    -- 收購單：件數與保管中的預存款一起更新（同一列、同一個鎖；超收會被 check 擋下）
    lft := w.qty - w.got - m;
    update public.stall_wants set got = got + m, held = held - t_pay, state = case when lft = 0 then 'done' else 'on' end, done_at = case when lft = 0 then now() end where id = w.id;
    -- 收購者：物品放進到貨信。還沒領完的那一封繼續累加（不會每成交一次就多一封），領完之後開新的一封
    if w.mail_id is not null then
        update public.mails ml set read_at = null,
            items = case when (c -> 'stack') ? w.k
                then jsonb_build_array(jsonb_build_object('k', w.k, 'n', cnt + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(ml.items) t(x) where t.x ->> 'k' = w.k), 0)))
                else ml.items || its end
            where ml.id = w.mail_id and ml.user_id = st.user_id and ml.kind = 'stall' and ml.claimed_at is null and ml.deleted_at is null and ml.expired_at is null
            returning ml.id into mid;
    end if;
    if mid is null then
        insert into public.mails (user_id, to_name, sender, title, body, items, kind)
            select st.user_id, (select coalesce(pp.name, sv.data ->> 'name') from public.profiles pp left join public.saves sv on sv.user_id = pp.id where pp.id = st.user_id),
                '奧蘭德市集', '收購到貨通知',
                '你的攤位「' || st.name || '」收購的 {{item:' || w.k || ':' || w.e || '}}' || case when w.lot > 1 then ' ×' || w.lot else '' end || E' 到貨了。\n\n收購單價　' || sy || to_char(w.price, 'FM999,999,999,990')
                || E'（開張時已經預存）\n\n物品隨這封信寄上，沒有領取期限；在你領取之前，之後成交的也會放進這一封。背包放不下時，放得下的先領，其餘繼續留在信裡。',
                its, 'stall'
            returning id into mid;
        update public.stall_wants set mail_id = mid where id = w.id;
    end if;
    insert into public.stall_want_fills (want_id, stall_id, env, cur, seller, buyer, k, e, q, m, n, us, price, pay, fee, net, mail_id)
        values (w.id, st.id, ch, cu, uid, st.user_id, w.k, w.e, w.q, m, cnt, case when (c -> 'stack') ? w.k then null else p_us end, w.price, t_pay, t_fee, t_net, mid) returning id into fid;
    -- 收滿的單不再佔名額；攤位上沒有東西在賣、也沒有東西在收，就自動收攤把空地讓出來
    if lft = 0 then
        wn := greatest(st.want_n - 1, 0);
        update public.stalls set want_n = wn, closed_at = case when wn = 0 and st.left_n = 0 then now() end, close_why = case when wn = 0 and st.left_n = 0 then 'sold' end where id = st.id;
    end if;
    -- 履歷：賣家這邊每一件記一筆（指向收購者與到貨信）；收購者領信時由 mail_claim 記入帳的新編號
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'want_sold', 'k', w.k, 'u', x.u, 'e', w.e,
        'ref', jsonb_build_object('stall', st.id, 'want', w.id, 'fill', fid, 'price', w.price, 'cur', cu, 'n', case when x.u is null then cnt end, 'to', st.user_id, 'mail', mid)))
        from (select unnest(case when (c -> 'stack') ? w.k then array[null::integer] else p_us end) as u) x));
    perform public._econ(uid, jsonb_build_object(cu || '_in:want_sell', t_net, 'want_fill_n', 1, case when cu = 'dia' then 'dia_fee:want' else 'stall_fee' end, t_fee)
        || case when (c -> 'stack') ? w.k then jsonb_build_object('want_stack|' || w.k, cnt, 'want_stack_' || cu || '|' || w.k, t_pay) else jsonb_build_object('want_sold|q' || coalesce(w.q, 0), m) end);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'want_sell', st.user_id,
        jsonb_build_object('stall', st.id, 'want', w.id, 'fill', fid, 'env', ch, 'k', w.k, 'e', w.e, 'm', m, 'n', cnt, 'us', to_jsonb(p_us), 'price', w.price, 'cur', cu, 'pay', t_pay, 'fee', t_fee, 'net', t_net, 'mail', mid, 'left', lft, 'rev', rv + 1));
    -- 監控（只記錄，不擋交易、不自動處分）：異常高價、高階裝備低價、同一對買賣雙方 24 小時內多次交易（和出售同一套門檻與標記）
    if cu = 'dia' then ref := public._gear_lo(w.q, w.e, s); else ref := coalesce((c -> 'shop' -> 'sell' ->> w.k)::numeric, (c -> 'items' -> w.k ->> 'sell')::numeric, 0); end if;
    if w.price >= (case when cu = 'dia' then coalesce((s ->> 'hi_min')::numeric, 20000) else greatest(100000, ref * coalesce((s ->> 'hi_x')::numeric, 30)) end) then
        perform public._flag(st.user_id, 'stall_price', 2, 'w' || fid, jsonb_build_object('want', w.id, 'fill', fid, 'stall', st.id, 'seller', uid, 'buyer', st.user_id, 'k', w.k, 'e', w.e, 'm', m, 'price', w.price, 'cur', cu, 'ref', ref));
    elsif not (c -> 'stack') ? w.k and (coalesce(w.q, 0) >= 3 or w.e >= 7) and w.price < ref then
        perform public._flag(uid, 'stall_cheap', 1, 'w' || fid, jsonb_build_object('want', w.id, 'fill', fid, 'stall', st.id, 'seller', uid, 'buyer', st.user_id, 'k', w.k, 'e', w.e, 'm', m, 'price', w.price, 'cur', cu, 'ref', ref));
    end if;
    select count(*) into pn from public.stall_want_fills f where f.seller = uid and f.buyer = st.user_id and f.at > now() - interval '24 hours';
    if pn >= 5 then
        perform public._flag(st.user_id, 'stall_pair', 1, uid::text || '@' || public._today() || 'w', jsonb_build_object('seller', uid, 'buyer', st.user_id, 'want', true, 'n', pn,
            'gold', coalesce((select sum(f.pay) from public.stall_want_fills f where f.seller = uid and f.buyer = st.user_id and f.cur = 'gold' and f.at > now() - interval '24 hours'), 0),
            'dia', coalesce((select sum(f.pay) from public.stall_want_fills f where f.seller = uid and f.buyer = st.user_id and f.cur = 'dia' and f.at > now() - interval '24 hours'), 0)));
    end if;
    return jsonb_build_object('ok', true, 'k', w.k, 'e', w.e, 'm', m, 'n', cnt, 'cur', cu, 'price', w.price, 'fee', t_fee, 'net', t_net, 'left', lft, 'rev', rv + 1, 'data', d);
end $$;

-- 取消一張收購單：還沒成交的預存款用信退還（已經成交的不受影響）。攤位上沒有東西在賣、也沒有其他收購單時，順便收攤。
-- 回傳 { ok: true, amt: 退還多少, cur, mail, closed } 或 { ok: false, reason: banned | off | ops | none | done | closed }
create or replace function public.stall_want_cancel(p_want bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    s   jsonb := public._stall_cfg();
    ch  text := public._client() ->> 'ch';
    p   public.profiles;
    sid bigint;
    st  public.stalls;
    w   public.stall_wants;
    r   jsonb;
    wn  integer;
    shut boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    select w2.stall_id into sid from public.stall_wants w2 where w2.id = p_want and w2.buyer = uid and w2.env = ch;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into st from public.stalls where id = sid for update; -- 和成交同一個鎖：取消和成交不會交錯
    select * into w from public.stall_wants where id = p_want for update;
    if st.user_id <> uid then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if w.state <> 'on' then return jsonb_build_object('ok', false, 'reason', case when st.closed_at is not null then 'closed' else 'done' end); end if;
    r := public._stall_want_back(st.id, w.id, 'cancel', 'cancel');
    wn := greatest(st.want_n - 1, 0);
    update public.stalls set want_n = wn where id = st.id;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'want_cancel', uid, jsonb_build_object('stall', st.id, 'want', w.id, 'env', ch, 'k', w.k, 'e', w.e, 'qty', w.qty, 'got', w.got, 'refund', r -> 'amt', 'cur', st.cur, 'mail', r -> 'mail'));
    if wn = 0 and st.left_n = 0 and st.closed_at is null then perform public._stall_shut(st.id, 'owner', uid); shut := true; end if;
    return jsonb_build_object('ok', true, 'amt', r -> 'amt', 'cur', st.cur, 'mail', r -> 'mail', 'closed', shut);
end $$;

revoke execute on function public._want_on(text, jsonb), public._stall_want_back(bigint, bigint, text, text),
    public.stall_want_sell(bigint, integer[], integer, numeric, integer, text), public.stall_want_cancel(bigint) from public, anon, authenticated;

grant execute on function public.stall_want_sell(bigint, integer[], integer, numeric, integer, text), public.stall_want_cancel(bigint) to authenticated;

-- ── 經濟統計口徑（GM 經濟頁、營運總覽、經濟健康檢查共用同一份；改口徑只改這裡）
--   faucet 產出（副本、商人收購、用戶端回報…）／sink 回收（強化、商店、藥水、轉盤、擺攤租金、成交手續費、GM 供應成交）
--   xfer 玩家之間的流通（擺攤成交本金：買家付出、賣家領到所得，不是產出也不是消耗）／gm 經營者發放（GM 郵件：補償、贈送、活動）
--   test 開發測試資源（測試補給，只有 Beta）／other 不是金幣的指標
--   鑽石另外一組，前面加 dia_（不和金幣加總）：dia_xfer 玩家之間的流通（擺攤成交、即時交易與贈送）／dia_sink 回收（手續費 dia_fee:*、商店、GM 供應成交…）／
--   dia_gm 信件發放（GM、活動、獎勵信）／dia_faucet 其他產出
create or replace function public._econ_kind(p_m text) returns text
language sql immutable set search_path = '' as $$
    select case
        when p_m in ('gold_out:stall_buy', 'gold_in:stall', 'gold_out:want_hold', 'gold_in:want_sell') then 'xfer'
        when p_m in ('dia_out:stall_buy', 'dia_in:stall', 'dia_out:trade', 'dia_in:trade', 'dia_out:want_hold', 'dia_in:want_sell') then 'dia_xfer' -- want_*：攤位收購的預存與賣家實得（T-WANT）
        when p_m = 'dia_in:mail' then 'dia_gm'
        when p_m like 'dia_in:%' then 'dia_faucet'
        when p_m like 'dia_out:%' or p_m like 'dia_fee:%' then 'dia_sink'
        when p_m = 'gold_in:supply' then 'test'
        when p_m = 'gold_in:mail' then 'gm'
        when p_m in ('stall_fee', 'wheel_in:gold') then 'sink'
        when p_m like 'gold_in:%' then 'faucet'
        when p_m like 'nbpack_out:%' then 'faucet' -- T-I09：新手階段禮包發出的道具
        when p_m like 'gold_out:%' then 'sink'
        else 'other' end
$$;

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
            update public.stalls st set closed_at = now(), close_why = 'soul' where st.id = it.stall_id and st.closed_at is null and st.left_n = 0 and st.want_n = 0;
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
commit;
select 'ok' as patch, (select v -> 'want' from public.game_config where k = 'stall') as want, (select count(*) from public.stall_wants) as wants;
