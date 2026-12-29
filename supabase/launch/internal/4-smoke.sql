-- 內測服＋Beta 共用資料庫：升級後的線上核對。用一個測試者帳號的身分真的操作一遍，最後故意丟出例外，全部回復、不留資料。
-- 結果在錯誤訊息裡（SMOKE {…}）；看到 SMOKE 開頭就是跑完了。不顯示帳號與名字。
do $$
declare u uuid; g text; e text; o jsonb := '{}'; r jsonb; s0 jsonb; s1 jsonb; rv integer; kk text := 'smoke-' || substr(md5(random()::text), 1, 12);
begin
    if (select v #>> '{}' from public.game_config where k = 'env_name') = 'OLDLAND 公開測試服' then raise exception '這是公開測試服的資料庫：停止'; end if;
    select p.id into u from public.profiles p join public.saves s on s.user_id = p.id where p.role = 'tester' and not p.banned and p.name is not null order by s.updated_at desc limit 1;
    if u is null then raise exception '沒有可用的測試者帳號'; end if;
    update public.saves set data = data || '{"gold":200000}' where user_id = u; -- 只在這個交易裡，最後會回復
    foreach e in array array['prod', 'beta'] loop
        g := public._rs_now(e) ->> 'gen';
        perform set_config('request.jwt.sub', u::text, true), set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated', 'session_id', md5(e)::uuid)::text, true),
                set_config('request.headers', jsonb_build_object('x-ol-client', e || '.378.' || g, 'x-ol-ctx', 'smoke.tab.' || e)::text, true);
        set local role authenticated;
        o := o || jsonb_build_object(e || '.boot', (public.account_bootstrap()) - 'data' ? 'ok' or true, e || '.seat', public.seat_claim(true) -> 'ok');
        r := public.act_sync(); o := o || jsonb_build_object(e || '.act', r -> 'on');
        r := public.vw_state(); o := o || jsonb_build_object(e || '.vwheel', r -> 'on');
        r := public.trade_state(); o := o || jsonb_build_object(e || '.trade', coalesce(r -> 'on', r -> 'ok'));
        r := public.stall_list(true); o := o || jsonb_build_object(e || '.stall', coalesce(r -> 'on', r -> 'ok'));
        r := public.raid_state(true); o := o || jsonb_build_object(e || '.raid', r -> 'ok');
        r := public.dg_fast_get(); o := o || jsonb_build_object(e || '.fast', r -> 'ok');
        r := public.hunt_state(); o := o || jsonb_build_object(e || '.hunt', r -> 'ok');
        if e = 'prod' then
            reset role; select rev, data into rv, s0 from public.saves where user_id = u; set local role authenticated;
            r := public.vw_spin(1, rv, kk); o := o || jsonb_build_object('spin', r -> 'ok', 'spin_reason', r -> 'reason', 'spin_res', r -> 'res');
            o := o || jsonb_build_object('spin_dup', public.vw_spin(1, rv, kk) -> 'dup');
            reset role; select data into s1 from public.saves where user_id = u; set local role authenticated;
            o := o || jsonb_build_object('gold', jsonb_build_array(s0 -> 'gold', s1 -> 'gold'), 'dia', jsonb_build_array(s0 -> 'dia', s1 -> 'dia'));
        end if;
        r := public.run_start('goblin', 0, 'knight'); o := o || jsonb_build_object(e || '.run', r -> 'ok', e || '.run_reason', r -> 'reason');
        perform set_config('request.headers', jsonb_build_object('x-ol-client', e || '.377.' || g, 'x-ol-ctx', 'smoke.tab.' || e)::text, true);
        r := public.run_start('goblin', 0, 'knight'); o := o || jsonb_build_object(e || '.old_page', r -> 'reason');
        reset role;
    end loop;
    raise exception 'SMOKE %', o;
end $$;
