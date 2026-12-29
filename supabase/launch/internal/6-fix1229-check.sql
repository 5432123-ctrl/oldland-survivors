-- 內測服＋Beta：5-fix1229 的核對。用真實資料跑一遍有變動的函式，最後故意丟出例外，全部回復、不留資料、不推播。
-- 正式套用前的試跑＝把 5-fix1229 的 commit 換成這一段（同一個交易，跟著回復）。結果在錯誤訊息裡（CHECK {…}），不顯示帳號與名字。
do $$
declare o jsonb := '{}'; r public.runs; u uuid; nm text; t timestamptz := clock_timestamp(); c0 bigint; n integer; k text; x jsonb; sid uuid;
begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' then raise exception '這是公開測試服的資料庫：停止'; end if;
    select jsonb_object_agg(d || '@' || f, public._clear_min(public._cfg(), d, f, 2)) into x from unnest(array['goblin', 'crypt', 'castle', 'forge']) d, generate_series(0, 2) f; o := o || jsonb_build_object('min', x);
    select p.id, p.name into u, nm from public.profiles p join public.saves s on s.user_id = p.id where p.role = 'player' and not p.banned and p.name is not null order by p.last_seen desc nulls last limit 1;
    select * into r from public.runs q where q.lord_at is not null and q.dungeon = 'forge' order by q.started_at desc limit 1;
    if r.id is null then select * into r from public.runs q where q.started_at is not null order by q.started_at desc limit 1; end if;
    r.user_id := u; r.dungeon := 'forge'; r.diff := 2; r.pv := 2; r.ng := 0; r.is_test := false; r.env := 'prod';
    delete from public.clear_records z where z.user_id = u and z.dungeon = 'forge' and z.diff = 2;
    r.lord_at := r.started_at + interval '291 seconds'; n := public._clear_put(r);
    o := o || jsonb_build_object('fast_secs', n, 'fast_saved', exists (select 1 from public.clear_records z where z.user_id = u and z.dungeon = 'forge' and z.diff = 2), 'fast_first', public._sfirst(r, 0),
        'fast_flag', (select count(*) from public.asset_flags z where z.user_id = u and z.kind = 'fast_clear'));
    r.lord_at := r.started_at + interval '400 seconds'; n := public._clear_put(r);
    o := o || jsonb_build_object('ok_secs', n, 'ok_saved', exists (select 1 from public.clear_records z where z.user_id = u and z.dungeon = 'forge' and z.diff = 2 and z.sv and z.secs = 400));
    x := public._record_void(u, 'forge', 2, '核對'); o := o || jsonb_build_object('void', x ->> 'fast');
    -- 單一操作權開著：用這位玩家現在的登入工作階段與分頁（沒有就暫時建一筆，跟著回復）
    insert into public.play_seats (user_id, sess, tab, dev, ch) values (u, md5('check')::uuid, 'check', 'check', 'prod') on conflict (user_id) do update set sess = coalesce(play_seats.sess, excluded.sess), tab = coalesce(play_seats.tab, excluded.tab) returning play_seats.sess, play_seats.tab into sid, k;
    perform set_config('request.jwt.sub', u::text, true), set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated', 'session_id', sid)::text, true),
            set_config('request.headers', jsonb_build_object('x-ol-client', 'prod.379.' || (public._rs_now('prod') ->> 'gen'), 'x-ol-ctx', 'check.' || k || '.check')::text, true);
    o := o || jsonb_build_object('fast_get', public.dg_fast_get() ? 'top', 'char_view', (public.char_view(nm) ->> 'ok'), 'submit', coalesce(public.submit_clear('forge', 2, 1, 'knight') ->> 'reason', 'ok'));
    perform set_config('request.jwt.sub', '', true), set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
    o := o || jsonb_build_object('assets', (select coalesce(jsonb_object_agg(q.kind, q.n), '{}') from (select a.kind, count(*) n from public._asset_check() a group by 1) q), 'econ', public._econ_watch());
    x := public.ops_snapshot(); o := o || jsonb_build_object('snap', x ? 'act' or x -> 'game' ? 'act' or x::text like '%"vwheel"%', 'snap_kb', length(x::text) / 1024);
    o := o || jsonb_build_object('would_push', (select count(*) from public.ops_events e where e.kind not in ('backup', 'security', 'asset') and e.notify = 'urgent' and e.actor_kind = 'system' and e.site <> 'beta' and e.state <> 'closed' and e.last_at > now() - interval '2 days'), 'ms', round(extract(epoch from clock_timestamp() - t) * 1000));
    -- P0-12H 綁定的強化材料：拿一份真實存檔（只在記憶體裡加 30 顆強化石、其中 10 顆綁定）檢查可交易數、消耗順序、存檔守恆
    select s.data into x from public.saves s where s.user_id = u;
    x := (public._bag_add(x, 'stone', 30, public._cfg()) -> 'd') || '{"mb":{"stone":10}}'::jsonb; n := public._mat_n(x, 'stone');
    o := o || jsonb_build_object('mat', jsonb_build_object('free', public._mat_free(x, 'stone') = n - 10, 'use', public._mat_use(x, 'stone', 4) -> 'mb' ->> 'stone', 'gone', public._mat_use(x, 'stone', 12) ? 'mb',
        'keep', public._asset_keep(x - 'mb', x, public._cfg()) -> 'd' -> 'mb' ->> 'stone',
        'trade', (select jsonb_agg(public._tr_take(u, x || jsonb_build_object('wh', '[]'::jsonb, 'box', '[]'::jsonb, 'bag', jsonb_build_array(jsonb_build_object('u', 1, 'k', 'stone', 'n', 30))), jsonb_build_object('dia', 0, 'items', '[]'::jsonb, 'stk', jsonb_build_object('stone', q)), (select g.v from public.game_config g where g.k = 'trade')) ->> 'reason' order by q) from unnest(array[20, 21]) q),
        'pub', (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_mat_n', '_mat_b', '_mat_free', '_mat_set', '_mat_use') and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
        'held', (select count(*) from public.saves s where s.data ? 'mb')));
    raise exception 'CHECK %', o;
end $$;
