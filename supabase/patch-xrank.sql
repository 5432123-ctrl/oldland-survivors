-- 聖誕討伐貢獻排行榜：三場黑化聖誕老人的累計貢獻排名、第三場結算後自動鎖榜發獎、紅裝寶箱
-- 由 tools/gen-patch-xrank.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：先套內測服＋Beta 共用的 odnhsczwyzajolgubmgg；公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人驗收後再套（需要是 v1.25.7 的資料庫）。
-- 不動玩家存檔、裝備、掉落設定與既有的貢獻紀錄；正式站的開關是 off（不會發任何排名獎勵）。不要在世界 BOSS 活動進行中套用。

begin;
-- @xrank-begin ───────────────────────── 聖誕討伐貢獻排行榜（2026-12-25，T-XRANK，Beta） ─────────────────────────
-- 本次聖誕活動最前面 n 場（'xmas'.rank.n，預設 3）黑化聖誕老人的個人貢獻值加總排名。
-- 一、不另外存分數：每一場的貢獻值就是 _xmas_settle 寫進 xmas_boss_log.score 的那個數字（公式不變），排行榜只是把它們加起來——
--     所以已經結束的場次自動算進去（回溯），每一場結算完排行榜就是新的，戰鬥中不多任何請求。
-- 二、只算這一站的正式場次（wb_events.kind = 'xmas'、沒有作廢）。Beta 站另外把演練場（kind = 'test'）算進去，而且只算 xmas_rank_state.from_at 之後的——
--     Beta 的排行榜、信件、獎勵都只在 Beta 站（env = 'beta'），不會碰到正式站的排名與獎勵。
-- 三、第 n 場結算（_xmas_settle）的同一筆交易裡，確認每一場的貢獻紀錄都入帳之後自動鎖榜發獎（_xmas_rank_try）：名次寫進 xmas_rank_final、
--     獎勵直接記到玩家的活動錢包（紅裝寶箱 xmas_acct.rbox、聖誕寵物箱 box、聖誕點數 pts；這些箱子本來就不是背包道具，所以不會因為背包滿而卡住）、
--     寄一封通知信（標題「聖誕討伐排行榜獎勵」）。同一站只會發一次：xmas_rank_state.final_at 與 xmas_rank_final 的主鍵擋重複；
--     萬一當下沒發成（紀錄不齊、發生錯誤），世界 BOSS 服務每 20 秒的排程會再試，不需要 GM 操作。
-- 四、排名：累計貢獻值高的在前；同分依序比參戰場次、累計輸出、帳號編號。停權帳號與正式站的 GM 帳號不列入。
-- 開關與數字都在 game_config 'xmas'.rank：on（off／tester／all，分站）、n（場數）、top（上榜名額）、rw（名次獎勵：a～b 名、rb 紅裝寶箱、pb 聖誕寵物箱、pts 聖誕點數）。
alter table public.xmas_acct add column if not exists rbox integer not null default 0 check (rbox >= 0); -- 還沒開的紅裝寶箱（排行榜獎勵）
update public.game_config set v = v || '{"rank":{"on":{"prod":"off","beta":"tester"},"n":3,"top":30,
  "rw":[{"a":1,"b":1,"rb":3,"pb":3},{"a":2,"b":2,"rb":2,"pb":2},{"a":3,"b":3,"rb":1,"pb":1},
        {"a":4,"b":10,"pb":1,"pts":800},{"a":11,"b":20,"pb":1,"pts":400},{"a":21,"b":30,"pts":300}]}}'::jsonb where k = 'xmas' and not (v ? 'rank');
create table if not exists public.xmas_rank_state (
    env      text primary key check (env in ('prod', 'beta')),
    from_at  timestamptz,        -- 只有 Beta 使用：這個時間之後的演練才算（重置測試用）
    final_at timestamptz,        -- 鎖榜發獎的時間（有值＝已經結算，不會再發）
    evs      jsonb, n integer,   -- 算進去的場次、上榜人數
    held_at  timestamptz, note jsonb -- 場數到了但紀錄不齊：暫緩的時間與原因
);
create table if not exists public.xmas_rank_final (
    env     text not null check (env in ('prod', 'beta')),
    rk      integer not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    name    text not null, cls text,
    n       integer not null, total numeric not null, dmg numeric not null default 0,
    sc      jsonb not null default '{}'::jsonb,   -- { 第幾場: 貢獻值 }
    rw      jsonb,                                -- 這個名次的獎勵（沒上榜＝null）
    mail_id bigint,
    at      timestamptz not null default now(),
    primary key (env, user_id), unique (env, rk)
);
alter table public.xmas_rank_state enable row level security; alter table public.xmas_rank_final enable row level security;
revoke all on public.xmas_rank_state, public.xmas_rank_final from public, anon, authenticated;
insert into public.xmas_rank_state (env, from_at) values ('beta', now()) on conflict (env) do nothing;

-- 算進排行榜的場次（依開場時間，最多 n 場；含還沒打完的）
create or replace function public._xmas_rank_evs(p_env text) returns table (i integer, id uuid, t0 timestamptz, state text, res text, n_rw integer)
language sql stable security definer set search_path = '' as $$
    select (row_number() over (order by e.t0))::integer, e.id, e.t0, e.state, e.res, (e.result ->> 'n_rw')::integer
    from public.wb_events e
    where e.env = p_env and e.state <> 'void' and e.cfg ->> 'boss' = 'xmas'
      and case when p_env = 'beta' then e.kind in ('xmas', 'test') and e.t0 >= coalesce((select s.from_at from public.xmas_rank_state s where s.env = 'beta'), 'infinity'::timestamptz)
               else e.kind = 'xmas' end
    order by e.t0 limit greatest(coalesce((public._xmas_cfg() -> 'rank' ->> 'n')::integer, 3), 1)
$$;
-- 目前的排名（只算已經結算的場次）
create or replace function public._xmas_rank_calc(p_env text) returns table (rk integer, user_id uuid, name text, cls text, n integer, total numeric, dmg numeric, sc jsonb)
language sql stable security definer set search_path = '' as $$
    with ev as (select v.i, v.id, v.t0 from public._xmas_rank_evs(p_env) v where v.state = 'done'),
         l as (select b.user_id, ev.i, ev.t0, b.score, coalesce((b.stat ->> 'dmg')::numeric, 0) as dmg, j.name as jn, j.cls as jc
               from public.xmas_boss_log b join ev on ev.id = b.ev left join public.wb_joins j on j.ev = b.ev and j.user_id = b.user_id),
         u as (select l.user_id, count(*)::integer as n, sum(l.score) as total, sum(l.dmg) as dmg, jsonb_object_agg(l.i::text, l.score) as sc,
                      (array_agg(l.jn order by l.t0 desc))[1] as jn, (array_agg(l.jc order by l.t0 desc))[1] as jc from l group by l.user_id)
    select (row_number() over (order by u.total desc, u.n desc, u.dmg desc, u.user_id))::integer, u.user_id,
           left(coalesce(nullif(p.name, ''), u.jn, '勇者'), 20), coalesce(u.jc, (select s.data ->> 'cls' from public.saves s where s.user_id = u.user_id)), u.n, u.total, u.dmg, u.sc
    from u join public.profiles p on p.id = u.user_id
    where not p.banned and (p_env = 'beta' or p.role <> 'gm')
$$;
-- 這個名次的獎勵（沒有＝null）
create or replace function public._xmas_rank_rw(p_rk integer) returns jsonb
language sql stable security definer set search_path = '' as $$
    select t.x from (select public._xmas_cfg() -> 'rank' as rc) c, jsonb_array_elements(case when jsonb_typeof(c.rc -> 'rw') = 'array' then c.rc -> 'rw' else '[]'::jsonb end) t(x)
    where p_rk between (t.x ->> 'a')::integer and (t.x ->> 'b')::integer and p_rk <= coalesce((c.rc ->> 'top')::integer, 30) limit 1
$$;
-- 獎勵的文字（信件內文用）
create or replace function public._xmas_rank_txt(p_rw jsonb) returns text
language sql immutable set search_path = '' as $$
    select array_to_string(array_remove(array[
        case when coalesce((p_rw ->> 'rb')::integer, 0) > 0 then '紅裝寶箱 ×' || (p_rw ->> 'rb') end,
        case when coalesce((p_rw ->> 'pb')::integer, 0) > 0 then '聖誕寵物箱 ×' || (p_rw ->> 'pb') end,
        case when coalesce((p_rw ->> 'pts')::integer, 0) > 0 then '聖誕點數 ×' || (p_rw ->> 'pts') end], null), '、')
$$;

-- 鎖榜發獎（只會成功一次）。_xmas_settle 在每一場結算的最後呼叫；世界 BOSS 服務的排程也會呼叫（當下沒發成時補上）。
--   { ok:true, n, rewarded, batch }｜{ ok:true, dup:true }（已經結算過）｜{ ok:false, reason: off｜wait（場數還沒到）｜hold（紀錄不齊，暫緩） }
create or replace function public._xmas_rank_try(p_env text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    xc jsonb := public._xmas_cfg(); rc jsonb := xc -> 'rank'; n0 integer; dn integer; bad integer; evs jsonb; r record; rw jsonb; b bigint; mid bigint; cnt integer := 0; tot integer := 0;
    rb integer; pb integer; pt integer; got integer; tb jsonb := '[]'::jsonb; t2 text; ttl text := '聖誕討伐排行榜獎勵';
begin
    if jsonb_typeof(rc) is distinct from 'object' or coalesce(rc -> 'on' ->> p_env, 'off') = 'off' or jsonb_typeof(rc -> 'rw') is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'off'); end if; -- 設定漏填＝不發
    if exists (select 1 from public.xmas_rank_state s where s.env = p_env and s.final_at is not null) then return jsonb_build_object('ok', true, 'dup', true); end if;
    n0 := greatest(coalesce((rc ->> 'n')::integer, 3), 1);
    select count(*) filter (where v.state = 'done') into dn from public._xmas_rank_evs(p_env) v;
    if dn < n0 then return jsonb_build_object('ok', false, 'reason', 'wait', 'done', dn); end if;
    perform pg_advisory_xact_lock(7742031, case when p_env = 'beta' then 1 else 0 end);
    if exists (select 1 from public.xmas_rank_state s where s.env = p_env and s.final_at is not null) then return jsonb_build_object('ok', true, 'dup', true); end if;
    -- 每一場的貢獻紀錄都要入帳完整（紀錄筆數＝那一場結算時寫下的人數）才結算
    select count(*) filter (where v.state = 'done'), count(*) filter (where v.state = 'done' and coalesce(v.n_rw, -1) <> (select count(*) from public.xmas_boss_log l where l.ev = v.id)),
           jsonb_agg(jsonb_build_object('i', v.i, 'id', v.id, 't0', v.t0, 'res', v.res, 'n', v.n_rw) order by v.i)
        into dn, bad, evs from public._xmas_rank_evs(p_env) v;
    if dn < n0 then return jsonb_build_object('ok', false, 'reason', 'wait', 'done', dn); end if;
    if bad > 0 then
        insert into public.xmas_rank_state as s (env, held_at, note) values (p_env, now(), jsonb_build_object('bad', bad, 'evs', evs))
            on conflict (env) do update set held_at = now(), note = excluded.note where s.held_at is null or s.held_at < now() - interval '10 minutes';
        get diagnostics got = row_count;
        if got > 0 then insert into public.audit_log (actor, action, target, detail) values (null, 'xmas_rank_hold', null, jsonb_build_object('env', p_env, 'bad', bad, 'evs', evs)); end if;
        return jsonb_build_object('ok', false, 'reason', 'hold', 'bad', bad);
    end if;
    insert into public.xmas_rank_state as s (env, final_at, evs) values (p_env, now(), evs)
        on conflict (env) do update set final_at = now(), evs = excluded.evs, held_at = null, note = null where s.final_at is null;
    get diagnostics got = row_count;
    if got = 0 then return jsonb_build_object('ok', true, 'dup', true); end if;
    begin t2 := to_char((xc ->> 't2')::timestamptz at time zone 'Asia/Taipei', 'FMMM 月 FMDD 日 HH24:MI'); exception when others then t2 := null; end;
    insert into public.mail_batches (sender_id, sender, target, target_name, title, body, items)
        values (null, '聖誕老人', 'all', 'xmas-rank-' || p_env, ttl, '聖誕討伐貢獻排行榜的名次獎勵（每位上榜玩家的信件內文標明自己的名次與獎勵）', '[]'::jsonb) returning id into b;
    for r in select * from public._xmas_rank_calc(p_env) c order by c.rk loop
        tot := tot + 1; rw := public._xmas_rank_rw(r.rk); mid := null;
        if rw is not null then
            rb := greatest(coalesce((rw ->> 'rb')::integer, 0), 0); pb := greatest(coalesce((rw ->> 'pb')::integer, 0), 0); pt := greatest(coalesce((rw ->> 'pts')::integer, 0), 0);
            insert into public.xmas_acct as a (user_id, env, rbox, box, pts) values (r.user_id, p_env, rb, pb, pt)
                on conflict (user_id, env) do update set rbox = a.rbox + excluded.rbox, box = a.box + excluded.box, pts = a.pts + excluded.pts, updated_at = now();
            insert into public.xmas_log (user_id, env, ev, n, ref) values (r.user_id, p_env, 'rank', pt, jsonb_build_object('rk', r.rk, 'rb', rb, 'pb', pb, 'pts', pt, 'total', r.total));
            insert into public.mails (batch_id, user_id, to_name, sender, title, body, items) values (b, r.user_id, r.name, '聖誕老人', ttl,
                '恭喜你在「聖誕討伐貢獻排行榜」獲得第 ' || r.rk || ' 名！' || chr(10) || chr(10)
                || '累計貢獻值：' || round(r.total * 1000) || '（參戰 ' || r.n || ' 場）' || chr(10)
                || '名次獎勵：' || public._xmas_rank_txt(rw) || chr(10) || chr(10)
                || '獎勵已經送到聖誕老人那裡——回村莊找聖誕老人：' || case when rb > 0 then '在「排行榜」開啟紅裝寶箱' || case when pb > 0 then '、' else '' end else '' end
                || case when pb > 0 then '在「寵物」開啟聖誕寵物箱' else '' end || case when pt > 0 then case when rb + pb > 0 then '，' else '' end || '聖誕點數可以在「兌換」使用' else '' end || '。' || chr(10)
                || case when t2 is not null then '請在 ' || t2 || ' 活動結束前開啟與兌換。' else '' end
                || case when p_env = 'beta' then chr(10) || chr(10) || '※ 這是 Beta 測試站的測試信件，獎勵只存在 Beta 測試站。' else '' end, '[]'::jsonb) returning id into mid;
            perform public._econ(r.user_id, jsonb_build_object('xmas_rank|rbox', rb, 'xmas_rank|pbox', pb, 'xmas_rank|pts', pt));
            cnt := cnt + 1;
        end if;
        insert into public.xmas_rank_final (env, rk, user_id, name, cls, n, total, dmg, sc, rw, mail_id) values (p_env, r.rk, r.user_id, r.name, r.cls, r.n, r.total, r.dmg, r.sc, rw, mid);
        tb := tb || jsonb_build_array(jsonb_build_object('rk', r.rk, 'uid', r.user_id, 'total', r.total, 'n', r.n, 'rw', rw, 'mail', mid));
    end loop;
    update public.mail_batches set recipients = cnt where id = b;
    update public.xmas_rank_state set n = tot where env = p_env;
    insert into public.audit_log (actor, action, target, detail) values (null, 'xmas_rank_final', null, jsonb_build_object('env', p_env, 'evs', evs, 'players', tot, 'rewarded', cnt, 'batch', b, 'rows', tb));
    return jsonb_build_object('ok', true, 'n', tot, 'rewarded', cnt, 'batch', b);
end $$;

-- 玩家：聖誕討伐排行榜（打開分頁時讀一次；唯讀）。
--   { ok, on, n（場數）, top, now, fin（鎖榜時間｜null）, evs: [{ i, t0, st: done｜run｜soon, res }]（共 n 筆，還沒開的是預定時間）,
--     rows: [{ r, name, cls, n, sc: { 場: 貢獻值 }, tot }]（前 top 名）, me: 同一種格式｜null, rw: 名次獎勵表, rbox: 還沒開的紅裝寶箱, t2 }
create or replace function public.xmas_rank() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); rc jsonb := xc -> 'rank'; env0 text; n0 integer; tp integer; fin timestamptz; evs jsonb := '[]'::jsonb; k integer; cur timestamptz; t timestamptz;
    rows jsonb; me jsonb; v record;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    env0 := public._hunt_env(p.role);
    if jsonb_typeof(rc) is distinct from 'object' or not public._hunt_mode(rc, 'on', p.role, env0) or not public._xmas_on(p.role, env0) or public._xmas_ph(xc) not in (1, 2) then return jsonb_build_object('ok', true, 'on', false); end if;
    n0 := greatest(coalesce((rc ->> 'n')::integer, 3), 1); tp := least(greatest(coalesce((rc ->> 'top')::integer, 30), 1), 100);
    select s.final_at into fin from public.xmas_rank_state s where s.env = env0;
    k := 0; cur := now();
    for v in select * from public._xmas_rank_evs(env0) x order by x.i loop
        k := v.i; cur := greatest(cur, v.t0 + interval '30 minutes');
        evs := evs || jsonb_build_array(jsonb_build_object('i', v.i, 't0', floor(extract(epoch from v.t0) * 1000), 'st', case when v.state = 'done' then 'done' else 'run' end, 'res', v.res));
    end loop;
    while k < n0 loop -- 還沒開的場次：預定時間（沒有排定＝null）
        k := k + 1; t := case when fin is null then public._xmas_boss_t(cur, env0) end;
        evs := evs || jsonb_build_array(jsonb_build_object('i', k, 't0', floor(extract(epoch from t) * 1000), 'st', 'soon'));
        if t is not null then cur := t + interval '30 minutes'; end if;
    end loop;
    if fin is not null then
        select coalesce(jsonb_agg(jsonb_build_object('r', f.rk, 'name', f.name, 'cls', f.cls, 'n', f.n, 'sc', f.sc, 'tot', f.total) order by f.rk) filter (where f.rk <= tp), '[]'::jsonb),
               (jsonb_agg(jsonb_build_object('r', f.rk, 'name', f.name, 'cls', f.cls, 'n', f.n, 'sc', f.sc, 'tot', f.total)) filter (where f.user_id = uid)) -> 0
            into rows, me from public.xmas_rank_final f where f.env = env0;
    else
        select coalesce(jsonb_agg(jsonb_build_object('r', c.rk, 'name', c.name, 'cls', c.cls, 'n', c.n, 'sc', c.sc, 'tot', c.total) order by c.rk) filter (where c.rk <= tp), '[]'::jsonb),
               (jsonb_agg(jsonb_build_object('r', c.rk, 'name', c.name, 'cls', c.cls, 'n', c.n, 'sc', c.sc, 'tot', c.total)) filter (where c.user_id = uid)) -> 0
            into rows, me from public._xmas_rank_calc(env0) c;
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'n', n0, 'top', tp, 'now', floor(extract(epoch from clock_timestamp()) * 1000), 'fin', floor(extract(epoch from fin) * 1000),
        'evs', evs, 'rows', rows, 'me', me, 'rw', rc -> 'rw', 'rbox', coalesce((select a.rbox from public.xmas_acct a where a.user_id = uid and a.env = env0), 0),
        't2', floor(extract(epoch from (xc ->> 't2')::timestamptz) * 1000), 'tester', env0 = 'beta' and p.role in ('tester', 'gm'));
end $$;

-- 玩家：打開一個紅裝寶箱（排行榜獎勵）。和兌換商店的紅色裝備箱同一個開法：目前職業穿得上的紅色裝備一件、綁定（nb = 2）。
--   { ok, got: [[裝備, 1]], u, rbox, rev, data }；Beta 站 { …, test: true }（只回傳內容、不寫存檔）。失敗 reason：banned｜restart｜ops｜stale｜none｜bad｜full
create or replace function public.xmas_rbox_open(p_rev integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._cfg(); env0 text; a public.xmas_acct; d jsonb; rv integer; k text; res jsonb; i integer; u integer; lid bigint; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    env0 := public._hunt_env(p.role);
    if c is null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    -- 先鎖存檔、再鎖活動錢包（和兌換、狩獵結算的順序一樣）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or (env0 <> 'beta' and rv is distinct from p_rev) then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into a from public.xmas_acct x where x.user_id = uid and x.env = env0 for update;
    if not found or a.rbox < 1 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    k := public._xmas_red(case when coalesce(d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then d ->> 'cls' else 'knight' end, c);
    if k is null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if env0 <> 'beta' then
        res := public._bag_add(d, k, 1, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := res -> 'd'; u := (d ->> 'uid')::integer;
        select (t.o - 1)::integer into i from jsonb_array_elements(d -> 'bag') with ordinality t(x, o) where t.x ->> 'u' = d ->> 'uid' and t.x ->> 'k' = k limit 1;
        d := jsonb_set(d, array['bag', i::text, 'nb'], '2'::jsonb) || jsonb_build_object('bagNew', true);
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('k', k, 'ev', 'xmas', 'u', u, 'ref', jsonb_build_object('id', 'rank'))));
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    end if;
    update public.xmas_acct x set rbox = x.rbox - 1, updated_at = now() where x.user_id = uid and x.env = env0 returning * into a;
    insert into public.xmas_log (user_id, env, ev, n, ref) values (uid, env0, 'rbox', 1, jsonb_build_object('k', k, 'u', u)) returning id into lid;
    if public._bc_new() and coalesce((c -> 'items' -> k ->> 'q')::integer, 0) >= 3 then
        bc := public._bc_add(uid, 'drop', 'xm:' || lid, jsonb_build_object('k', k, 'q', (c -> 'items' -> k ->> 'q')::integer, 'src', 'xbox'));
    end if;
    perform public._econ(uid, jsonb_build_object('xmas_out:' || k, 1, 'xmas_rank|rbox_open', 1));
    return jsonb_build_object('ok', true, 'got', jsonb_build_array(jsonb_build_array(k, 1)), 'u', u, 'rbox', a.rbox, 'bc', bc)
        || case when env0 = 'beta' then jsonb_build_object('test', true) else jsonb_build_object('rev', rv + 1, 'data', d) end;
end $$;

revoke all on function public._xmas_rank_evs(text), public._xmas_rank_calc(text), public._xmas_rank_rw(integer), public._xmas_rank_txt(jsonb), public._xmas_rank_try(text),
    public.xmas_rank(), public.xmas_rbox_open(integer) from public, anon, authenticated;
grant execute on function public.xmas_rank(), public.xmas_rbox_open(integer) to authenticated;
do $$
begin
    if has_table_privilege('authenticated', 'public.xmas_rank_final', 'select') or has_table_privilege('anon', 'public.xmas_rank_state', 'select')
        or has_function_privilege('authenticated', 'public._xmas_rank_try(text)', 'execute') or has_function_privilege('anon', 'public.xmas_rbox_open(integer)', 'execute') then raise exception 'xrank 的權限不對'; end if;
end $$;
-- @xrank-end

create or replace function public._xmas_settle(p_ev uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    e public.wb_events; r jsonb; j public.wb_joins; res text; tier integer; b jsonb := public._xmas_cfg() -> 'boss'; lc jsonb := public._cfg(); n integer := 0; ins integer; pts integer; bx integer;
    pu jsonb; pt jsonb; sd jsonb; srv integer; put jsonb; pk text; pn integer; bc bigint;
begin
    select * into e from public.wb_events where id = p_ev for update;
    if not found or e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    res := case when p_result ->> 'res' = 'win' then 'win' else 'fail' end;
    for r in select y from jsonb_array_elements(case when jsonb_typeof(p_result -> 'rows') = 'array' then p_result -> 'rows' else '[]'::jsonb end) t(y) loop
        tier := least(greatest(coalesce((r ->> 'tier')::integer, 0), 0), 3);
        select * into j from public.wb_joins where ev = p_ev and slot = (r ->> 'slot')::integer;
        continue when not found;
        -- 藥水：和血月古龍一樣由伺服器在結算時處理（正式站從存檔扣，Beta 只記錄）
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
                        perform public._econ(j.user_id, (select jsonb_object_agg('pot_use:' || t.key || '|xmas', t.value) from jsonb_each(pt) t));
                    end if;
                end if;
                pu := pt;
            end if;
            update public.wb_joins set pots = pu where ev = p_ev and user_id = j.user_id;
        end if;
        continue when tier < 1;
        pts := greatest(coalesce(public._at(case when res = 'win' then b -> 'pts' else b -> 'fpts' end, tier), 0), 0)::integer;
        bx := case when res = 'win' then 1 else 0 end;
        insert into public.xmas_boss_log (ev, user_id, tier, score, pts, box, stat) values (p_ev, j.user_id, tier, coalesce((r ->> 'sc')::numeric, 0), pts, bx,
            jsonb_build_object('dmg', r -> 'dmg', 'res', r -> 'res', 'bz', r -> 'bz', 'downs', r -> 'downs', 'act', r -> 'act', 'bell', r -> 'bell')) on conflict do nothing;
        get diagnostics ins = row_count;
        continue when ins = 0;
        insert into public.xmas_acct as a (user_id, env, pts, box) values (j.user_id, e.env, pts, bx)
            on conflict (user_id, env) do update set pts = a.pts + excluded.pts, box = a.box + excluded.box, updated_at = now();
        insert into public.xmas_log (user_id, env, ev, n, ref) values (j.user_id, e.env, 'boss', pts, jsonb_build_object('ev', p_ev, 'tier', tier, 'box', bx, 'res', res));
        n := n + 1;
    end loop;
    if res = 'win' and n > 0 then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data) values (case when e.env = 'beta' then 'beta' else 'prod' end, 'xmas', 'xmasb:' || p_ev::text, null,
                jsonb_build_object('b', 1, 'c', n, 't', least(greatest(coalesce(floor((p_result ->> 't')::numeric), 0), 0), 86400)::integer)) on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    update public.wb_events set state = 'done', res = res, result = (p_result - 'rows') || jsonb_build_object('beams', '[]'::jsonb, 'n_rw', n), ended_at = now(), secret = null where id = p_ev;
    insert into public.audit_log (actor, action, target, detail) values (null, 'wb_end', null, jsonb_build_object('ev', p_ev, 'env', e.env, 'kind', e.kind, 'boss', 'xmas', 'res', res, 't', p_result -> 't', 'n', p_result -> 'n', 'rewarded', n, 'flags', p_result -> 'flags'));
    -- 聖誕討伐排行榜：這一場是最後一場的話，同一筆交易裡鎖榜發獎（見 @xrank）；失敗不影響這一場的結算，排程會再試
    begin perform public._xmas_rank_try(e.env);
    exception when others then insert into public.audit_log (actor, action, target, detail) values (null, 'xmas_rank_err', null, jsonb_build_object('env', e.env, 'ev', p_ev, 'err', sqlerrm));
    end;
    return jsonb_build_object('ok', true, 'heart', null, 'beams', '[]'::jsonb, 'n', n, 'bc', bc);
end $$;

create or replace function public._xmas_sched(p_env text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare xc jsonb := public._xmas_cfg(); t timestamptz;
begin
    begin perform public._xmas_rank_try(p_env); exception when others then null; end; -- 聖誕討伐排行榜：結算當下沒發成的話在這裡補上（已經結算＝一次主鍵查詢就返回）
    if coalesce(xc -> 'on' ->> p_env, 'off') = 'off' or public._xmas_ph(xc) <> 1 then return; end if;
    t := public._xmas_boss_t(now(), p_env);
    if t is not null and t - now() < interval '10 minutes' and t > now() - interval '4 minutes' then
        insert into public.wb_events (env, kind, t0, cfg) values (p_env, 'xmas', t, public._xmas_sim(p_env)) on conflict (env, t0) do nothing;
    end if;
end $$;

create or replace function public.xmas_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); env0 text; ph integer; a public.xmas_acct; tr public.xmas_tree; pv jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    env0 := public._hunt_env(p.role); pv := public._pet_view(uid, env0); ph := public._xmas_ph(xc);
    if not public._xmas_on(p.role, env0) or ph not in (1, 2) then return jsonb_build_object('ok', true, 'on', false, 'pets', pv); end if;
    select * into a from public.xmas_acct x where x.user_id = uid and x.env = env0;
    select * into tr from public.xmas_tree x where x.env = env0;
    return jsonb_build_object('ok', true, 'on', true, 'ph', ph, 'now', floor(extract(epoch from clock_timestamp()) * 1000),
        't0', floor(extract(epoch from (xc ->> 't0')::timestamptz) * 1000), 't1', floor(extract(epoch from (xc ->> 't1')::timestamptz) * 1000), 't2', floor(extract(epoch from (xc ->> 't2')::timestamptz) * 1000),
        'orn', coalesce(a.orn, 0), 'pts', coalesce(a.pts, 0), 'got', coalesce(a.got, 0), 'given', coalesce(a.given, 0), 'box', coalesce(a.box, 0), 'buys', coalesce(a.buys, '{}'::jsonb),
        'rbox', coalesce(a.rbox, 0), 'rank', public._hunt_mode(xc -> 'rank', 'on', p.role, env0), -- 聖誕討伐排行榜（@xrank）：還沒開的紅裝寶箱、這一站有沒有開放
        'tree', jsonb_build_object('total', coalesce(tr.total, 0), 'goal', coalesce((xc ->> 'goal')::bigint, 0), 'st', xc -> 'st', 'stage', public._xmas_stage(xc, coalesce(tr.total, 0)), 'done', tr.done_at is not null),
        'drop', xc -> 'drop', 'shop', xc -> 'shop', 'pick', xc -> 'pick',
        'boss', jsonb_build_object('at', floor(extract(epoch from public._xmas_boss_t(now(), env0)) * 1000), 'pts', xc -> 'boss' -> 'pts',
            'wins', (select count(*) from public.xmas_boss_log l join public.wb_events w on w.id = l.ev where l.user_id = uid and w.env = env0 and l.box > 0)),
        'pets', pv, 'tester', env0 = 'beta' and p.role in ('tester', 'gm'));
end $$;

create or replace function public.xmas_test(p_what text, p_n integer default 0) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); wc jsonb := public._wb_cfg(); e uuid; goal bigint := coalesce((xc ->> 'goal')::bigint, 0); v integer; span integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') or public._raid_env() <> 'beta' or not public._xmas_on(p.role, 'beta') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_what = 'boss' then
        if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
        if public._wb_mode('beta') = 'off' then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        perform pg_advisory_xact_lock(7742006);
        if public._wb_cur('beta') is not null then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
        v := least(greatest(coalesce(p_n, 60), 20), 900);
        span := v + 30 + 25 + coalesce((public._xmas_sim('beta') ->> 'limit')::integer, 900) + 120;
        if public._wb_next(now(), 'beta') - make_interval(secs => coalesce((wc ->> 'pre')::integer, 3600)) < now() + make_interval(secs => span)
            or coalesce(public._xmas_boss_t(now(), 'beta') - interval '15 minutes' < now() + make_interval(secs => span), false) then
            return jsonb_build_object('ok', false, 'reason', 'soon');
        end if;
        insert into public.wb_events (env, kind, t0, cfg, by) values ('beta', 'test', now() + make_interval(secs => v),
            public._xmas_sim('beta') || jsonb_build_object('gather', 30, 'bots', least(greatest(coalesce((xc -> 'boss' ->> 'testBots')::integer, 0), 0), 45)), uid) returning id into e;
        insert into public.audit_log (actor, action, target, detail) values (uid, 'xmas_test', uid, jsonb_build_object('what', 'boss', 'ev', e, 'in', v));
        return jsonb_build_object('ok', true, 'id', e);
    elsif p_what = 'tree' then
        v := least(greatest(coalesce(p_n, 0), 0), (goal * 2)::integer);
        insert into public.xmas_tree as t (env, total, done_at) values ('beta', v, case when goal > 0 and v >= goal then now() end)
            on conflict (env) do update set total = excluded.total, done_at = case when goal > 0 and excluded.total >= goal then coalesce(t.done_at, now()) end;
    elsif p_what in ('orn', 'pts', 'box') then
        v := least(greatest(coalesce(p_n, 0), 1), case when p_what = 'box' then 20 else 5000 end);
        insert into public.xmas_acct as a (user_id, env, orn, pts, box) values (uid, 'beta', case when p_what = 'orn' then v else 0 end, case when p_what = 'pts' then v else 0 end, case when p_what = 'box' then v else 0 end)
            on conflict (user_id, env) do update set orn = a.orn + excluded.orn, pts = a.pts + excluded.pts, box = a.box + excluded.box, updated_at = now();
    elsif p_what = 'rbox' then -- 聖誕討伐排行榜的測試：自己加紅裝寶箱
        v := least(greatest(coalesce(p_n, 0), 1), 20);
        insert into public.xmas_acct as a (user_id, env, rbox) values (uid, 'beta', v) on conflict (user_id, env) do update set rbox = a.rbox + excluded.rbox, updated_at = now();
    elsif p_what = 'rankev' then -- 模擬「一場黑化聖誕老人剛結算」：一筆已結束的演練場＋自己的貢獻紀錄（隨機貢獻值），然後照正式流程試著鎖榜發獎
        if not public._hunt_mode(xc -> 'rank', 'on', p.role, 'beta') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        insert into public.wb_events (env, kind, t0, state, cfg, res, result, ended_at, by) values ('beta', 'test', clock_timestamp(), 'done', '{"boss":"xmas","fake":true}'::jsonb, 'win', '{"n_rw":1,"t":300,"fake":true}'::jsonb, now(), uid) returning id into e;
        insert into public.xmas_boss_log (ev, user_id, tier, score, pts, box, stat) values (e, uid, 2, round((2 + random() * 5)::numeric, 3), 0, 0, jsonb_build_object('dmg', floor(random() * 2000000), 'fake', true));
        perform public._xmas_rank_try('beta');
    elsif p_what = 'rankreset' then -- 重置 Beta 的排行榜：之前的演練不再計入、解除鎖榜（已經發到 Beta 測試錢包的測試獎勵不收回）
        delete from public.xmas_rank_final f where f.env = 'beta';
        insert into public.xmas_rank_state as s (env, from_at) values ('beta', clock_timestamp()) on conflict (env) do update set from_at = excluded.from_at, final_at = null, evs = null, n = null, held_at = null, note = null;
    elsif p_what = 'reset' then
        delete from public.xmas_acct a where a.user_id = uid and a.env = 'beta';
        delete from public.pet_use a where a.user_id = uid and a.env = 'beta';
        delete from public.pets a where a.user_id = uid and a.env = 'beta';
    else
        return jsonb_build_object('ok', false, 'reason', 'what');
    end if;
    insert into public.xmas_log (user_id, env, ev, n, ref) values (uid, 'beta', 'test', coalesce(v, 0), jsonb_build_object('what', p_what));
    return jsonb_build_object('ok', true);
end $$;

commit;
