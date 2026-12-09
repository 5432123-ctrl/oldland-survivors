-- v1.11.0 技能隨機成長・正式發布：營運觀察資料（2026-12-09）
-- 內容：新增 run_obs（逐場戰鬥摘要）與 _run_obs；run_settle 多一個選填參數 p_sg（用戶端回報的分析摘要），run_claim 也寫一列。
-- 相容：舊版用戶端（v=132 以前）不帶 p_sg，照樣呼叫到新函式；結算內容（掉落、金幣、經驗、藥水、通關）完全沒有改。
-- 必須在 v1.11.0 用戶端（v=136）部署之前套用。回復：patch-v1.11.0-rollback.sql。
-- 內容和 schema.sql 的同名段落逐字相同（run_obs 段落、run_settle、run_claim）。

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
create index if not exists run_obs_at on public.run_obs (at);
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
        insert into public.run_obs (run, user_id, env, role, cv, dungeon, diff, cls, tf, started_at, outcome, play_s, elites, kings, lords,
                                    gold, clear, stones, loot, pots, potgold, jobxp, job_lv, c)
            values (r.id, p_uid, r.env, (select pp.role from public.profiles pp where pp.id = p_uid), r.cv, r.dungeon, r.diff, r.cls, r.tf, r.started_at, r.outcome, r.play_s,
                    r.elites, r.kings, r.lords,
                    nullif(p_sum ->> 'gold', '')::numeric, coalesce(nullif(p_sum ->> 'clear', '')::numeric, 0) + coalesce(nullif(p_sum ->> 'first', '')::numeric, 0),
                    nullif(p_sum ->> 'stones', '')::integer, r.loot, p_sum -> 'pots', nullif(p_sum ->> 'potgold', '')::numeric,
                    nullif(p_sum -> 'job' ->> 'xp', '')::numeric, nullif(p_sum -> 'job' ->> 'lv1', '')::integer, c)
            on conflict (run) do nothing;
        if random() < 0.02 then delete from public.run_obs where at < now() - interval '120 days'; end if;
    exception when others then null;
    end;
end $$;
revoke execute on function public._run_obs(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;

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
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不結算（場次保留，恢復營運後照下面的規則結算）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.settled_at is not null then
        perform public._flag(uid, 'dup_settle', 1, public._today(), jsonb_build_object('run', p_run)); -- 資產監控（v1.0.5）：同一場重複要求結算（多半是網路重送；已擋下）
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
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不補領（場次保留）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for r in select * from public.runs where user_id = uid and settled_at is null order by started_at loop
        if r.is_test or jsonb_array_length(r.loot) = 0 and r.stones = 0 and r.lords = 0 and r.elites = 0 and r.kings = 0 and r.pots is null and r.pgot is null then
            update public.runs set settled_at = now(), outcome = coalesce(outcome, 'void') where id = r.id; -- 沒有任何紀錄就結束的場次（開場就斷線）
        else
            res := public._run_finish(r.id, d, 0, 0, r.lords >= 1, true, 0, null, null);
            perform public._play_note(uid, r, 'claim', 0, res -> 'sum'); -- 補領：一般怪的擊殺數不明，只算精英／王／終局王與通關；途中回報過的藥水消耗（runs.pots）與撿到的藥水（runs.pgot）照算
            perform public._run_obs(uid, r.id, null, res -> 'sum');
            d := res -> 'd'; n := n + 1;
            if jsonb_typeof(res -> 'sum' -> 'mail') = 'object' then ml := ml + 1; end if;
        end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', true, 'n', 0); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d, 'mailed', ml);
end $$;

revoke execute on function public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb, text, jsonb), public.run_claim(integer) from public, anon, authenticated;
grant execute on function public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb, text, jsonb), public.run_claim(integer) to authenticated;
