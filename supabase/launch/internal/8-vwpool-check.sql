-- 內測服＋Beta：7-vwpool 套用後的核對。用一位測試者的身分真的轉（內測服 30 次十連、Beta 測試錢包 5 次十連），逐筆對帳，最後故意丟出例外，全部回復、不留資料。
-- 結果在錯誤訊息裡（VWCHECK {…}）；gold／dia／stone 三個差額都要是 0。不顯示帳號與名字。
do $$
declare u uuid; o jsonb := '{}'; r jsonb; s0 jsonb; s1 jsonb; x jsonb; e text; i integer; rv integer; g numeric; d numeric; st numeric; ml numeric; tg numeric; td numeric; c jsonb;
begin
    if (select v #>> '{}' from public.game_config where k = 'env_name') = 'OLDLAND 公開測試服' then raise exception '這是公開測試服的資料庫：停止'; end if;
    select v into c from public.game_config where k = 'vwheel'; o := jsonb_build_object('n', jsonb_array_length(c -> 'pool'), 'bad', public._vw_bad(c), 'th', public._vw_theory(c -> 'pool') - 'var', 'cost', c -> 'cost', 'on', c -> 'on');
    select p.id into u from public.profiles p join public.saves s on s.user_id = p.id where p.role = 'tester' and not p.banned and p.name is not null order by s.updated_at limit 1; -- 最久沒上線的，避開正在玩的人
    if u is null then raise exception '沒有可用的測試者帳號'; end if;
    update public.saves set data = data || '{"gold":50000000}' where user_id = u;
    insert into public.soul_tdia (user_id) values (u) on conflict (user_id) do nothing; update public.soul_tdia set g = 5000000 where user_id = u;
    foreach e in array array['prod', 'beta'] loop
        perform set_config('request.jwt.sub', u::text, true), set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated', 'session_id', md5(e)::uuid)::text, true),
                set_config('request.headers', jsonb_build_object('x-ol-client', e || '.381.' || (public._rs_now(e) ->> 'gen'), 'x-ol-ctx', 'vwcheck.tab.' || e)::text, true);
        set local role authenticated; perform public.seat_claim(true); reset role;
        select data into s0 from public.saves where user_id = u; select t.g, public._soul_tdia(u) into tg, td from public.soul_tdia t where t.user_id = u; g := 0; d := 0; st := 0;
        select coalesce(max(id), 0) into ml from public.mails;
        for i in 1 .. case e when 'prod' then 30 else 5 end loop
            select rev into rv from public.saves where user_id = u; set local role authenticated;
            r := public.vw_spin(10, rv, 'vwcheck-' || e || '-' || lpad(i::text, 4, '0')); reset role;
            if not coalesce((r ->> 'ok')::boolean, false) then raise exception 'VWCHECK 轉動失敗 % %', e, r; end if;
            g := g - 100000;
            for x in select q.v from jsonb_array_elements(r -> 'res') q(v) loop
                if x ->> 1 = 'gold' then g := g + (x ->> 2)::numeric; elsif x ->> 1 = 'dia' then d := d + (x ->> 2)::numeric; elsif x ->> 1 = 'stone' then st := st + (x ->> 2)::numeric; end if;
            end loop;
        end loop;
        if e = 'prod' then
            select data into s1 from public.saves where user_id = u; select coalesce(sum((m.v ->> 'n')::numeric), 0) into ml from public.mails z, jsonb_array_elements(z.items) m(v) where z.id > ml and z.user_id = u and m.v ->> 'k' = 'stone';
            o := o || jsonb_build_object('prod', jsonb_build_object('gold', (s1 ->> 'gold')::numeric - (s0 ->> 'gold')::numeric - g, 'dia', coalesce((s1 ->> 'dia')::numeric, 0) - coalesce((s0 ->> 'dia')::numeric, 0) - d, 'stone', public._stone_n(s1) + ml - public._stone_n(s0) - st,
                'got', jsonb_build_array(g + 3000000, d, st), 'bound', coalesce(s1 -> 'mb', '{}'::jsonb) = coalesce(s0 -> 'mb', '{}'::jsonb)));
        else
            select data into s1 from public.saves where user_id = u;
            o := o || jsonb_build_object('beta', jsonb_build_object('gold', (select t.g from public.soul_tdia t where t.user_id = u) - tg - g, 'dia', public._soul_tdia(u) - td - d, 'save_same', s1 = s0));
        end if;
    end loop;
    raise exception 'VWCHECK %', o;
end $$;
