-- OLDLAND Survivors 資料庫更新：新手階段禮包第一步之後的修正（Beta 新手引導卡關）。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。可重複執行。
-- 問題：Beta 的新手任務一律用新獎勵（qbeta：nb1 只發 ◉200，武器改由禮包發），但禮包只開放 only 清單裡的帳號；
--   不在清單裡的新測試帳號兩邊都拿不到（沒有武器、沒有補給箱），新手引導卡在「打開初心者補給箱」。
-- 修正：qbeta 只給看得到禮包的帳號（其他帳號照舊：新手武器＋補給箱）；nbpack 加上 fresh（第一步上線之後建立的帳號也算在 only 裡）。
-- 只換 _nbpack_on、quest_claim 兩個函式＋設定 fresh；不改存檔、不補發、不收回。正式站（內測服）不受影響：qbeta 只在 Beta 頻道、禮包 on.prod off。
-- 回退：supabase/patch-nbpack-gate-rollback.sql。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：Beta 新手任務與禮包同一個開放判斷', true);
create or replace function public._nbpack_on(p_uid uuid, p_role text, p_c jsonb) returns boolean
language sql stable set search_path = '' as $$
    select public._quest_on(p_role, p_c) and (jsonb_typeof(p_c -> 'only') is distinct from 'array' or (p_c -> 'only') ? p_uid::text
        or (jsonb_typeof(p_c -> 'fresh') = 'string' and exists (select 1 from public.profiles pf where pf.id = p_uid and pf.created_at >= (p_c ->> 'fresh')::timestamptz)))
$$;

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

update public.game_config set v = v || jsonb_build_object('fresh', '2026-12-18T03:25:46Z') where k = 'nbpack';
select v - 'st' as nbpack from public.game_config where k = 'nbpack';
commit;
