-- 魂魄附體開放到世界 BOSS 與競技場（PLAN-011／T-SOULC，2026-12-24；只在 Beta 開放：'tf'.wb／'tf'.pvp 的 prod 都是 off）
--   由 supabase/schema.sql 的 @wbsoul、@pvpsoul 區塊與 pvp_start 產生；復原：patch-soulwbpvp-rollback.sql
--   套用順序：先把 Beta 的競技場驗證服務換成新的戰鬥核心（pvpcore.js），再套這個檔案——開場資料帶 sc 之後，舊核心重演的結果會和用戶端不同。
--   同時把 Beta 競技場的最低用戶端版本提高到 341（舊版頁面的核心不認得 sc）。
begin;
-- @wbsoul-begin
-- ── 世界 BOSS 帶魂魄（PLAN-011，2026-12-24 Beta）：進場改呼叫 wb_join_soul——先照原本的 wb_join 進場，再在同一個交易裡登記魂魄並扣 1 張招魂幡。
--   * 同一場活動只扣一次（wb_joins.soul）：重新進場、下一輪討伐、重新整理都拿回同一隻，不再扣。
--   * 魂魄種類接在 skin 後面（skin#配色#魂魄），戰場服務原樣轉給其他玩家（服務不用改；舊版頁面只讀前兩段）。
--   * 魂魄這一段失敗（關閉、沒收服、沒招魂幡、存檔版本不對）不影響進場：照常回傳 wb_join 的結果，多一個 tfw＝原因。
--   * 開關：game_config 'tf' 的 wb（各站 off｜tester｜all；沒有設定＝off），而且招魂系統（_tf_on）要對這位玩家開放。開關關閉時＝原本的 wb_join。
alter table public.wb_joins add column if not exists soul text;
update public.game_config set v = v || '{"wb":{"prod":"off","beta":"all"}}'::jsonb where k = 'tf' and not (v ? 'wb');

create or replace function public.wb_join_soul(p_form text, p_rev integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   jsonb := public.wb_join();
    p   public.profiles;
    c   jsonb := public._cfg();
    k   text;
    j   public.wb_joins;
    d   jsonb;
    rv  integer;
    res jsonb;
    tf  text;
    why text;
    sk  text;
begin
    if not coalesce((r ->> 'ok')::boolean, false) then return r; end if;
    select * into p from public.profiles where id = uid;
    if not public._tf_on(p.role)
       or not coalesce(public._aw_on(p.role, jsonb_build_object('on', (select gc.v -> 'wb' from public.game_config gc where gc.k = 'tf'))), false) then
        return r;
    end if;
    select * into j from public.wb_joins x where x.ev = (r ->> 'id')::uuid and x.user_id = uid for update;
    if not found then return r; end if;
    if j.soul is not null then tf := j.soul; -- 這一場活動已經入體過：不再扣
    elsif p_form is not null then
        k := c -> 'tf' ->> 'scroll';
        select data, rev into d, rv from public.saves where user_id = uid for update;
        if k is null or not (c -> 'tf' -> 'forms') ? p_form or p_form !~ '^[a-z0-9_]{1,16}$' then why := 'bad';
        elsif rv is null or rv is distinct from p_rev then why := 'stale';
        elsif not exists (select 1 from public.tf_unlocks u where u.user_id = uid and u.form = p_form and u.env = public._soul_env()) then why := 'tflock';
        elsif public._soul_env() = 'beta' then
            update public.soul_tdia t set sc = t.sc - 1 where t.user_id = uid and t.sc >= 1;
            if not found then why := 'noscroll'; end if;
        else
            res := public._bag_take(d, k, 1);
            if (res ->> 'n')::integer < 1 then why := 'noscroll'; res := null;
            else d := res -> 'd'; rv := rv + 1; update public.saves set data = d, rev = rv, updated_at = now() where user_id = uid; end if;
        end if;
        if why is null then
            tf := p_form;
            update public.wb_joins x set soul = tf where x.ev = j.ev and x.user_id = uid;
            perform public._tf_log(uid, 'wb', tf, (c -> 'tf' -> 'forms' -> tf ->> 'q')::integer, 1, null, null, 0, jsonb_build_object('ev', j.ev));
            perform public._econ(uid, jsonb_build_object('tf_scroll_use', 1, 'tf_wb|' || tf, 1));
        end if;
    end if;
    if tf is not null then
        sk := split_part(coalesce(j.skin, ''), '#', 1) || '#' || split_part(coalesce(j.skin, ''), '#', 2) || '#' || tf;
        if j.skin is distinct from sk then update public.wb_joins x set skin = sk where x.ev = j.ev and x.user_id = uid; end if;
    end if;
    r := r || jsonb_build_object('tf', tf, 'tfw', why, 'tw', public._soul_tw(uid));
    if res is not null then r := r || jsonb_build_object('rev', rv, 'data', d); end if;
    return r;
end $$;
revoke execute on function public.wb_join_soul(text, integer) from public, anon;
grant execute on function public.wb_join_soul(text, integer) to authenticated;
-- @wbsoul-end

create or replace function public.pvp_start(p_name text, p_key text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    t     public.profiles;
    ev    text := public._soul_env();
    c     jsonb := public._pvp_cfg();
    tmax  integer := public._pvp_num(c, 'tmax', 60, 10, 600)::integer;
    grace integer := public._pvp_num(c, 'grace', 45, 5, 600)::integer;
    dayn  integer := public._pvp_num(c, 'day', 5, 0, 100)::integer;
    me    public.pvp_ladder;
    b     public.pvp_battles;
    used  integer;
    trk   integer;
    sa    jsonb;
    sd    jsonb;
    hx    text;
    ini   jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('pvp', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._pvp_role_ok(ev, p.role) then return jsonb_build_object('ok', false, 'reason', case when public._pvp_see(ev, p.role) then 'staff' else 'off' end); end if;
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((c -> 'cv' ->> ev)::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    if coalesce(p_key, '') !~ '^[A-Za-z0-9_-]{8,40}$' or coalesce(p_name, '') = '' or char_length(p_name) > 20 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    perform public._pvp_lock(ev);
    perform public._pvp_tick(ev);
    select * into me from public.pvp_ladder l where l.env = ev and l.user_id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'join'); end if;
    select * into b from public.pvp_battles x where x.atk = uid and x.env = ev and x.st = 'open';
    if found and b.t0 < now() - make_interval(secs => tmax + grace) then perform public._pvp_expire(b.id); b := null; end if;
    used := coalesce((select d.n from public.pvp_day d where d.env = ev and d.user_id = uid and d.day = public._today()), 0);
    if b.id is not null then
        if b.key = p_key then return jsonb_build_object('ok', true, 'again', true, 'id', b.id, 'seed', b.seed, 'init', b.init, 't0', b.t0, 'left', greatest(dayn - used, 0)); end if;
        return jsonb_build_object('ok', false, 'reason', 'busy', 'id', b.id);
    end if;
    if exists (select 1 from public.pvp_battles x where x.atk = uid and x.key = p_key) then return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    -- 開場次數上限（10 分鐘 12 場；每日次數本來就遠低於此，這是設定被調大或出錯時的保險）
    if (select count(*) from public.pvp_battles x where x.atk = uid and x.t0 > now() - interval '10 minutes') >= 12 then
        perform public._flag(uid, 'pvp_rate', 1, public._today(), jsonb_build_object('env', ev));
        return jsonb_build_object('ok', false, 'reason', 'slow');
    end if;
    if used >= dayn then return jsonb_build_object('ok', false, 'reason', 'left'); end if;
    select * into t from public.profiles q where lower(q.name) = lower(p_name);
    if not found or t.banned then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if t.id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    select g.t_rk into trk from public._pvp_targets(ev, uid) g where g.t_uid = t.id;
    if trk is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    sa := public._pvp_snap(uid, ev) || jsonb_build_object('rk', me.rk);
    sd := public._pvp_snap(t.id, ev) || jsonb_build_object('rk', trk);
    hx := replace(gen_random_uuid()::text, '-', '');
    ini := jsonb_build_object('v', 1, 'tmax', tmax, 'bal', case when jsonb_typeof(c -> 'bal') = 'object' then c -> 'bal' else '{}'::jsonb end, 'a', sa, 'd', sd);
    -- 魂魄附體（PLAN-011，2026-12-24 Beta）：'tf'.pvp 對這一站、這位挑戰者開放時，開場資料多帶 sc（'tf'.pvpc）。戰鬥核心只在有 sc 時讓雙方的出征魂魄附體；競技場不消耗招魂幡
    if public._tf_on(p.role) and coalesce(public._aw_on(p.role, jsonb_build_object('on', (select gc.v -> 'pvp' from public.game_config gc where gc.k = 'tf'))), false) then
        ini := ini || jsonb_build_object('sc', coalesce((select case when jsonb_typeof(gc.v -> 'pvpc') = 'object' then gc.v -> 'pvpc' end from public.game_config gc where gc.k = 'tf'), '{"r":{"3":0.15,"4":0.23},"reso":2,"resoT":4}'::jsonb));
    end if;
    insert into public.pvp_battles (env, atk, def, an, dn, ac, dc, alv, dlv, ark, drk, seed, init, key, cv, sg)
        values (ev, uid, t.id, sa ->> 'n', sd ->> 'n', sa ->> 'c', sd ->> 'c', (sa ->> 'lv')::integer, (sd ->> 'lv')::integer, me.rk, trk,
            ('x' || substr(hx, 21, 12) || substr(hx, 1, 1))::bit(52)::bigint + 1, -- 1～2^52 的亂數（JavaScript 的整數範圍內）
            ini, p_key, coalesce((public._client() ->> 'v')::integer, 0), public._seat_gen(uid))
        returning * into b;
    insert into public.pvp_day as d (env, user_id, day, n) values (ev, uid, public._today(), 1) on conflict (env, user_id, day) do update set n = d.n + 1;
    insert into public.pvp_wk as k (env, user_id, wk, n) values (ev, uid, public._raid_wk(), 1) on conflict (env, user_id, wk) do update set n = k.n + 1;
    perform public._pvp_econ(ev, p.role, jsonb_build_object('pvp_start', 1));
    return jsonb_build_object('ok', true, 'again', false, 'id', b.id, 'seed', b.seed, 'init', b.init, 't0', b.t0, 'left', greatest(dayn - used - 1, 0));
end $$;

-- @pvpsoul-begin
-- 競技場的魂魄附體（PLAN-011，2026-12-24 Beta）：開關 'tf'.pvp（各站 off｜tester｜all；沒有設定＝off）；數值 'tf'.pvpc
--   r：{ 魂魄品質: 靈魂追擊比例 }（普攻命中時追加「這一擊實際傷害 × 比例」；3＝紫、4＝紅）　reso／resoT：施放能量技之後 resoT 秒內，追擊 × reso（共鳴）
update public.game_config set v = v || '{"pvp":{"prod":"off","beta":"all"},"pvpc":{"r":{"3":0.15,"4":0.23},"reso":2,"resoT":4}}'::jsonb where k = 'tf' and not (v ? 'pvp');
-- @pvpsoul-end

update public.game_config set v = v || jsonb_build_object('cv', coalesce(v -> 'cv', '{}'::jsonb) || '{"beta":341}'::jsonb) where k = 'pvp';
commit;
