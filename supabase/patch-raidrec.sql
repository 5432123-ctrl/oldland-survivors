-- 團本招募訊息＋團本最低用戶端版本（團本 1.20，2026-12-14 Beta）的資料庫更新檔：由 tools/gen-patch-raidrec.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：raid_rec_post（隊長在聊天室發招募訊息，伺服器檢查資格與防洗頻）、raid_rec（招募訊息的狀態）、world_bc 的招募索引、
--       game_config 'raid' 的 rec（開關：正式站 off、Beta tester；60 秒／10 分鐘 4 則）與 cv（Beta 最低用戶端版本 213）。
-- 修改：_raid_gate 多一個檢查（raid.cv 這一站的最低用戶端版本；正式站沒有設定＝不限制）。不修改玩家資料、存檔、資產與帳號。
-- 可重複執行。還原：patch-raidrec-rollback.sql
begin;
create or replace function public._raid_gate(p_uid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.profiles;
begin
    if p_uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = p_uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._aw_on(p.role, public._raid_cfg()) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 這一站規定的最低用戶端版本（raid.cv；團本 1.20 起）：同一隊都用同一套傷害規則。沒有設定＝不限制
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((public._raid_cfg() -> 'cv' ->> public._raid_env())::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    return null;
end $$;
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
commit;
notify pgrst, 'reload schema';
