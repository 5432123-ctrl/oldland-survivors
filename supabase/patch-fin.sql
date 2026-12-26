-- 奧蘭德・冒險的起點：個人封測冒險紀錄（冒險紀念碑）、刪檔前保存最終紀錄
-- 由 tools/gen-patch-fin.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：先套內測服＋Beta 共用的 odnhsczwyzajolgubmgg；公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人驗收後再套。
-- 全部是新增（一張表、一筆設定、五個函式）：不動玩家存檔、裝備、掉落設定與任何既有函式；正式站的開關是 off。

begin;
-- @fin-begin
-- ───────────────────────── 奧蘭德・冒險的起點（封測收尾，T-FIN，2026-12-26 Beta） ─────────────────────────
-- 一、個人封測冒險紀錄：把這個帳號在這一站留下的真實紀錄整理成一份（只讀既有的資料表，不新增任何戰鬥中的寫入）。
--   * 開關：game_config 'fin'.on = { prod, beta }（all／tester／off）；沒有這一列＝關閉。'fin'.ttl＝同一個帳號多久重算一次（秒，預設 60）。
--   * cbt_record()：玩家只讀得到自己的。算好的結果存在 cbt_rec（每個帳號每一站一列），ttl 之內再開只回傳存好的那一份——所以一個帳號每分鐘最多重算一次。
--   * 刪檔前保留最終紀錄：_cbt_rec_freeze('FREEZE RECORD') 替這一站每一個留下紀錄的帳號算最後一次並標成 final（分批，回傳 done:false 就再執行一次），全部完成時把 'fin'.frz.<站別> 寫成凍結時間。
--     凍結之後 cbt_record() 只回傳凍結的那一份，不再重算——資料重置（_season_reset）清掉存檔與戰鬥紀錄之後，玩家仍然看得到自己的封測紀錄。
--     cbt_rec 不在 _season_reset 清除的清單裡；封測結束分支（cbt-end）的 _season_scope 要把 cbt_rec 歸類成「保留」（那一版沒歸類的表會讓重置直接報錯，不會靜靜清掉）。
--   * 沒有的資料不補：戰場內的角色等級沒有記在伺服器，所以紀錄裡只有 JOB 等級；強化紀錄以「目前持有的裝備」與資產履歷的成功紀錄取較大值。
--   * 不涉資產：不發任何東西、不改存檔；唯一的寫入是 cbt_rec。
insert into public.game_config (k, v) values ('fin', jsonb_build_object('on', jsonb_build_object('prod', 'off', 'beta', 'tester'), 'ttl', 60)) on conflict (k) do nothing;
create table if not exists public.cbt_rec (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    data    jsonb not null,
    at      timestamptz not null default now(),
    final   boolean not null default false,
    primary key (user_id, env)
);
alter table public.cbt_rec enable row level security;
revoke all on table public.cbt_rec from public, anon, authenticated;

-- 算一份紀錄（不寫入）。沒有帳號、或這一站什麼都沒留下（沒有存檔也沒有任何一場戰鬥）＝null
create or replace function public._cbt_rec_build(p_uid uuid, p_env text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    p   public.profiles;
    d   jsonb;
    lc  jsonb := (select g.v from public.game_config g where g.k = 'loot');
    c   jsonb := coalesce(public._cfg(), lc);
    j   jsonb;
    cl  text;
    jb  jsonb := '{}'::jsonb;
    jk  text;
    jr  jsonb;
    x   jsonb;
    st  jsonb;
    mx  integer;
    top jsonb := null;
    pl  jsonb;
    hu  jsonb;
    eh  jsonb := null;
    le  jsonb;
    gk  jsonb;
begin
    select * into p from public.profiles where id = p_uid;
    if not found then return null; end if;
    select s.data into d from public.saves s where s.user_id = p_uid;
    if jsonb_typeof(d) is distinct from 'object' then d := null; end if;
    select jsonb_build_object('runs', coalesce(sum(t.runs), 0), 'wins', coalesce(sum(t.wins), 0), 'secs', coalesce(sum(t.play_s), 0), 'kills', coalesce(sum(t.kills), 0), 'days', count(*))
        into pl from public.play_day t where t.user_id = p_uid and t.env = p_env;
    if d is null and (pl ->> 'runs')::numeric = 0 then return null; end if;
    d := coalesce(d, '{}'::jsonb);
    j := coalesce(c -> 'job', lc -> 'job');
    cl := case when coalesce(d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then d ->> 'cls' else 'knight' end;
    -- JOB：玩過的職業（等級 > 1 或目前的職業）{ 職業: [等級, 滿級 1/0, 轉職階段] }；top＝階段最高、其次等級最高的那一個
    if j is not null and jsonb_typeof(d -> 'job') = 'object' then
        for jk, jr in select t.k, t.x from jsonb_each(d -> 'job') t(k, x) order by t.k loop
            continue when not coalesce(j -> 'nodes' ? jk, false) or jsonb_typeof(jr) <> 'object';
            x := public._job_lvxp(jr, public._job_j(j, jk));
            continue when (x ->> 'lv')::integer <= 1 and jk <> cl;
            st := public._job_stage(j, jk);
            mx := coalesce((public._job_j(j, jk) ->> 'max')::integer, 50);
            jb := jb || jsonb_build_object(jk, jsonb_build_array((x ->> 'lv')::integer, case when (x ->> 'lv')::integer >= mx then 1 else 0 end, (st ->> 's')::integer));
            if top is null or (st ->> 's')::integer > (top ->> 2)::integer or ((st ->> 's')::integer = (top ->> 2)::integer and (x ->> 'lv')::integer > (top ->> 1)::integer) then
                top := jsonb_build_array(jk, (x ->> 'lv')::integer, (st ->> 's')::integer);
            end if;
        end loop;
    end if;
    select jsonb_build_object('secs', coalesce(sum(t.used_s + t.card_s), 0), 'runs', coalesce(sum(t.runs), 0)) into hu from public.hunt_day t where t.user_id = p_uid and t.env = p_env;
    -- 最高強化：目前持有的裝備（背包、身上、暫存箱、倉庫）與資產履歷的強化成功紀錄，取較大的那一個 [等級, 道具]
    gk := public._gear_keys(c);
    select jsonb_build_array(z.e, z.k) into eh from (
        select least(floor((l.x ->> 'e')::numeric)::integer, 15) as e, l.x ->> 'k' as k from public._inv_loc(d) l
        where gk ? (l.x ->> 'k') and jsonb_typeof(l.x -> 'e') = 'number' and (l.x ->> 'e')::numeric >= 1 order by 1 desc, 2 limit 1) z;
    select jsonb_build_array(a.e, a.k) into le from public.asset_log a
        where a.user_id = p_uid and a.ev = 'enh_ok' and coalesce(a.env, 'prod') = p_env order by a.e desc, a.id limit 1;
    if le is not null and (eh is null or (le ->> 0)::integer > (eh ->> 0)::integer) then eh := le; end if;
    return jsonb_build_object(
        'name', p.name, 'cls', cl, 'gm', case when p.role = 'gm' then 1 else 0 end,
        'since', floor(extract(epoch from p.created_at) * 1000)::bigint,
        'no', (select count(*) from public.profiles q where q.created_at < p.created_at) + 1,
        'days', (select count(*) from public.seen_day s where s.user_id = p_uid and s.env = p_env),
        'play', pl, 'hunt', hu, 'job', jb, 'top', top, 'enh', eh,
        -- 打到的稀有裝備（資產履歷的掉落紀錄：副本、團本、世界 BOSS 寶箱；品質 3 紫、4 紅、5 金）
        'gear', coalesce((select jsonb_object_agg(z.q, z.n) from (select a.q, count(*) as n from public.asset_log a
            where a.user_id = p_uid and a.ev = 'drop' and a.u is not null and a.q >= 3 and coalesce(a.env, 'prod') = p_env group by a.q) z), '{}'::jsonb),
        -- 多人團本：參加並結算過的場次、通關場次、各首領的通關次數
        'raid', (select jsonb_build_object('n', coalesce(sum(z.n), 0), 'wins', coalesce(sum(z.w), 0), 'boss', coalesce(jsonb_object_agg(z.boss, z.w) filter (where z.w > 0), '{}'::jsonb))
                 from (select r.boss, count(*) as n, count(*) filter (where m.res ->> 'win' = 'true') as w from public.raid_members m join public.raid_rooms r on r.id = m.room
                       where m.user_id = p_uid and m.env = p_env and m.res is not null group by r.boss) z),
        'wb', (select jsonb_build_object('n', count(*), 'dmg', coalesce(sum(nullif(w.stat ->> 'dmg', '')::numeric), 0), 'best', coalesce(max(nullif(w.stat ->> 'dmg', '')::numeric), 0),
                    'top', count(*) filter (where w.top), 'win', count(*) filter (where e.res = 'win'))
               from public.wb_rewards w join public.wb_events e on e.id = w.ev where w.user_id = p_uid and e.env = p_env and e.kind = 'weekly'),
        'xb', (select jsonb_build_object('n', count(*), 'dmg', coalesce(sum(nullif(b.stat ->> 'dmg', '')::numeric), 0), 'best', coalesce(max(nullif(b.stat ->> 'dmg', '')::numeric), 0),
                    'win', count(*) filter (where e.res = 'win'),
                    'rk', (select f.rk from public.xmas_rank_final f where f.env = p_env and f.user_id = p_uid))
               from public.xmas_boss_log b join public.wb_events e on e.id = b.ev where b.user_id = p_uid and e.env = p_env and e.kind = 'xmas'
                 and coalesce(b.stat ->> 'fake', '') <> 'true'),
        'souls', coalesce((select jsonb_agg(u.form order by u.at, u.form) from public.tf_unlocks u where u.user_id = p_uid and u.env = p_env), '[]'::jsonb),
        'pets', coalesce((select jsonb_agg(t.k order by t.got_at, t.k) from public.pets t where t.user_id = p_uid and t.env = p_env), '[]'::jsonb),
        'titles', (select count(*) from public.title_owned t where t.user_id = p_uid and t.env = p_env and (t.exp_at is null or t.exp_at > now())),
        'clr', coalesce((select jsonb_object_agg(f.dungeon, f.df) from (select r.dungeon, max(r.diff) as df from public.run_firsts r where r.user_id = p_uid group by r.dungeon) f), '{}'::jsonb),
        'pvp', (select jsonb_build_object('best', l.best, 'w', l.w + l.dw) from public.pvp_ladder l where l.user_id = p_uid and l.env = p_env));
end $$;

-- 玩家讀自己的紀錄。回傳 { ok: true, rec, at, final } 或 { ok: false, reason: banned | off | none }
create or replace function public.cbt_record() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    me  public.profiles;
    fc  jsonb := (select g.v from public.game_config g where g.k = 'fin');
    ev  text := public._raid_env();
    r   public.cbt_rec;
    rec jsonb;
    frz boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into me from public.profiles where id = uid;
    if not found or me.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not coalesce(public._aw_on(me.role, fc), false) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    frz := coalesce(fc -> 'frz' ->> ev, '') <> '';
    select * into r from public.cbt_rec t where t.user_id = uid and t.env = ev;
    if found and (r.final or frz or r.at > now() - make_interval(secs => case when jsonb_typeof(fc -> 'ttl') = 'number' then greatest((fc ->> 'ttl')::numeric, 5) else 60 end)) then
        return jsonb_build_object('ok', true, 'rec', r.data, 'at', floor(extract(epoch from r.at) * 1000)::bigint, 'final', r.final);
    end if;
    if frz then return jsonb_build_object('ok', false, 'reason', 'none'); end if; -- 凍結之後才出現的帳號：沒有封測紀錄
    rec := public._cbt_rec_build(uid, ev);
    if rec is null then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    insert into public.cbt_rec as t (user_id, env, data, at) values (uid, ev, rec, now())
        on conflict (user_id, env) do update set data = excluded.data, at = excluded.at where not t.final;
    return jsonb_build_object('ok', true, 'rec', rec, 'at', floor(extract(epoch from now()) * 1000)::bigint, 'final', false);
end $$;

-- 刪檔前凍結（只給 SQL Editor）：替這一站每一個留下紀錄的帳號算最後一次、標成 final。
--   p_confirm 必須是 'FREEZE RECORD'。要在資料重置之前、而且最後一場活動結算完成之後執行（維護中，玩家資料不再變動）。
--   分批：一次最多處理 p_limit 個帳號（預設 200，SQL Editor 不會逾時），進度記在 'fin'.frzc.<站別>；回傳 done:false 就再執行一次，直到 done:true。
--   全部處理完才把 'fin'.frz.<站別> 寫成凍結時間——從那一刻起 cbt_record() 只回傳保存的那一份。已經 done 之後再執行＝什麼都不做。
--   回傳 { ok, env, n 這次保存的筆數, skip 這次沒有紀錄的帳號數, done, total 這一站的 final 筆數 }
drop function if exists public._cbt_rec_freeze(text, text);
create or replace function public._cbt_rec_freeze(p_confirm text, p_env text default 'prod', p_limit integer default 200) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    u    record;
    rec  jsonb;
    fc   jsonb;
    cur  uuid;
    last uuid;
    n    integer := 0;
    skip integer := 0;
    seen integer := 0;
    lim  integer := greatest(coalesce(p_limit, 200), 1);
    done boolean;
begin
    if p_confirm is distinct from 'FREEZE RECORD' then raise exception '確認字串不符：請輸入 FREEZE RECORD' using errcode = '22023'; end if;
    if p_env not in ('prod', 'beta') then raise exception 'env' using errcode = '22023'; end if;
    insert into public.game_config (k, v) values ('fin', jsonb_build_object('on', jsonb_build_object('prod', 'off', 'beta', 'tester'))) on conflict (k) do nothing;
    select g.v into fc from public.game_config g where g.k = 'fin' for update; -- 同時執行兩次：第二次等第一次做完
    done := coalesce(fc -> 'frz' ->> p_env, '') <> '';
    if not done then
        cur := nullif(fc -> 'frzc' ->> p_env, '')::uuid;
        for u in select pr.id from public.profiles pr where cur is null or pr.id > cur order by pr.id limit lim loop
            seen := seen + 1; last := u.id;
            if exists (select 1 from public.cbt_rec t where t.user_id = u.id and t.env = p_env and t.final) then continue; end if;
            rec := public._cbt_rec_build(u.id, p_env);
            if rec is null then skip := skip + 1; continue; end if;
            insert into public.cbt_rec as t (user_id, env, data, at, final) values (u.id, p_env, rec, now(), true)
                on conflict (user_id, env) do update set data = excluded.data, at = excluded.at, final = true;
            n := n + 1;
        end loop;
        done := seen < lim;
        if done then
            update public.game_config g set v = jsonb_set(g.v #- array['frzc', p_env], '{frz}', coalesce(g.v -> 'frz', '{}'::jsonb) || jsonb_build_object(p_env, to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))), updated_at = now() where g.k = 'fin';
        else
            update public.game_config g set v = jsonb_set(g.v, '{frzc}', coalesce(g.v -> 'frzc', '{}'::jsonb) || jsonb_build_object(p_env, last::text)), updated_at = now() where g.k = 'fin';
        end if;
        insert into public.audit_log (actor, action, target, detail) values (null, 'cbt_rec_freeze', null, jsonb_build_object('env', p_env, 'n', n, 'skip', skip, 'done', done));
    end if;
    return jsonb_build_object('ok', true, 'env', p_env, 'n', n, 'skip', skip, 'done', done, 'total', (select count(*) from public.cbt_rec t where t.env = p_env and t.final));
end $$;
-- 開放狀態（只在城鎮讀：進城一次、之後每 5 分鐘）。on:false＝村莊沒有紀念碑、所有掛鉤都不動作。
--   frz＝這一站的最終紀錄已經保存；sch＝最終夜的時程（'fin'.sch.<站別>，由營運設定，這裡原樣帶出，沒有就是 null）；now＝伺服器時間（毫秒）
create or replace function public.fin_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    me  public.profiles;
    fc  jsonb := (select g.v from public.game_config g where g.k = 'fin');
    ev  text := public._raid_env();
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into me from public.profiles where id = uid;
    if not found or me.banned or not coalesce(public._aw_on(me.role, fc), false) then return jsonb_build_object('ok', true, 'on', false); end if;
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
        'frz', coalesce(fc -> 'frz' ->> ev, '') <> '', 'sch', fc -> 'sch' -> ev,
        'demo', ev = 'beta' and me.role in ('tester', 'gm')); -- 測試玩家在 Beta 可以預覽倒數演出（只在自己的畫面）
end $$;

-- 最終夜的時程（只給 SQL Editor）：設定之後，城鎮裡的玩家 60 秒內開始看到集合邀請與倒數；只是畫面演出，不關服、不動任何資料。
--   要在最後一場活動結算與發獎都確認完成之後才設定（順序見 AI自我開發/封測結束/封測最終夜流程）。
--   select public._fin_sch('prod', '2026-12-27 22:00+08');      -- 22:00 結束，結束前 5 分鐘開始邀請集合
--   select public._fin_sch('prod', '2026-12-27 22:10+08', 5);   -- 延後（直接重設）
--   select public._fin_sch('prod', null);                        -- 取消
create or replace function public._fin_sch(p_env text, p_end timestamptz, p_photo_min integer default 5) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v jsonb;
begin
    if p_env not in ('prod', 'beta') then raise exception 'env' using errcode = '22023'; end if;
    if p_end is not null and (p_end < now() - interval '1 minute' or p_end > now() + interval '3 days') then raise exception '結束時間要在現在到三天內（記得帶時區，例如 2026-12-27 22:00+08）' using errcode = '22023'; end if;
    if p_end is null then
        update public.game_config g set v = g.v #- array['sch', p_env], updated_at = now() where g.k = 'fin';
    else
        update public.game_config g set v = jsonb_set(g.v, '{sch}', coalesce(g.v -> 'sch', '{}'::jsonb) || jsonb_build_object(p_env, jsonb_build_object(
            'photo', floor(extract(epoch from p_end - make_interval(mins => least(greatest(coalesce(p_photo_min, 5), 1), 60))) * 1000)::bigint,
            'end', floor(extract(epoch from p_end) * 1000)::bigint))), updated_at = now() where g.k = 'fin';
    end if;
    select g.v into v from public.game_config g where g.k = 'fin';
    if v is null then raise exception '還沒有 fin 設定（先套 patch-fin.sql）' using errcode = '22023'; end if;
    insert into public.audit_log (actor, action, target, detail) values (null, 'fin_sch', null, jsonb_build_object('env', p_env, 'end', p_end));
    return jsonb_build_object('ok', true, 'env', p_env, 'sch', v -> 'sch' -> p_env, 'now', now());
end $$;
revoke execute on function public._cbt_rec_build(uuid, text), public._cbt_rec_freeze(text, text, integer), public._fin_sch(text, timestamptz, integer), public.cbt_record(), public.fin_info() from public, anon, authenticated;
grant execute on function public.fin_info() to authenticated;
grant execute on function public.cbt_record() to authenticated;
-- @fin-end
commit;
select v from public.game_config where k = 'fin';
