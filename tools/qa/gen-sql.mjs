// 產生「把已建好的驗收帳號換成指定階段」的 SQL（內測服＋Beta 共用資料庫）。node tools/qa/gen-sql.mjs [角色名:階段:職業 …] > 檔案；不給參數＝全部預設帳號
//   真人測試者自己登入取名後也能套：node tools/qa/gen-sql.mjs 小明:lich:cleric
// 裝備、金幣、鑽石、藥水一律走信件領取（有履歷、鑽石帳對得上）；JOB、通關解鎖、職業直接寫。每個帳號只能套一次。
import { ACCOUNTS, build } from './presets.mjs'
import { pathToFileURL } from 'node:url'
export function sql(list) {
    return `-- 創辦人驗收帳號配置（tools/qa/gen-sql.mjs 產生）。只在內測服資料庫執行；公開測試服會直接停下。
begin;
set local lock_timeout = '5s';
do $qa$
declare L jsonb := $j$${JSON.stringify(list)}$j$; a jsonb; u uuid; n integer; s public.saves; sid uuid := md5('qa-accept')::uuid; ma bigint; mb_ bigint; r jsonb; d jsonb; b jsonb; e record; i integer; o jsonb := '[]'; old_seat public.play_seats;
begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止'; end if;
    perform set_config('ol.reason', '創辦人驗收帳號配置（tools/qa）', true);
    for a in select x from jsonb_array_elements(L) x loop
        select count(*) into n from public.profiles p join public.saves z on z.user_id = p.id where p.name = a ->> 'name' and p.role in ('player', 'tester') and not p.banned and p.created_at > now() - interval '5 days';
        if n <> 1 then raise exception '找不到唯一的新帳號「%」（要 5 天內建立、已取名進過村）：%', a ->> 'name', n; end if;
        select p.id into u from public.profiles p where p.name = a ->> 'name';
        if exists (select 1 from public.audit_log l where l.target = u and l.action = 'qa_preset') then raise exception '「%」已經配置過', a ->> 'name'; end if;
        select * into s from public.saves z where z.user_id = u for update;
        if coalesce((s.data ->> 'gold')::numeric, 0) > 20000 or jsonb_array_length(coalesce(s.data -> 'wh', '[]')) > 0 then raise exception '「%」不是新角色', a ->> 'name'; end if;
        update public.profiles set role = 'tester' where id = u;
        insert into public.run_firsts (user_id, dungeon, diff) select u, x ->> 0, (x ->> 1)::integer from jsonb_array_elements(a -> 'firsts') x on conflict do nothing;
        insert into public.mails (user_id, to_name, sender, title, body, items) values (u, a ->> 'name', '工程部門', '驗收用補給', '創辦人驗收帳號：' || (a ->> 't'), a -> 'give') returning id into ma;
        insert into public.mails (user_id, to_name, sender, title, body, items, kind) values (u, a ->> 'name', '工程部門', '驗收用裝備', '創辦人驗收帳號：' || (a ->> 't'), a -> 'items', 'loot') returning id into mb_;
        select * into old_seat from public.play_seats z where z.user_id = u;
        insert into public.play_seats (user_id, sess, tab, dev, ch) values (u, sid, 'qa', 'qa', 'prod') on conflict (user_id) do update set sess = excluded.sess, tab = excluded.tab;
        perform set_config('request.jwt.sub', u::text, true), set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated', 'session_id', sid)::text, true),
                set_config('request.headers', jsonb_build_object('x-ol-client', 'prod.9999.' || (public._rs_now('prod') ->> 'gen'), 'x-ol-ctx', 'qa.qa.qa')::text, true);
        r := public.mail_claim(array[ma, mb_], s.rev);
        perform set_config('request.jwt.sub', '', true), set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
        if not coalesce((r ->> 'ok')::boolean, false) or exists (select 1 from public.mails m where m.id in (ma, mb_) and m.claimed_at is null) then raise exception '「%」領取失敗：%', a ->> 'name', r - 'data'; end if;
        delete from public.play_seats z where z.user_id = u and z.sess = sid;
        if old_seat.user_id is not null then insert into public.play_seats select (old_seat).*; end if;
        select z.data into d from public.saves z where z.user_id = u;
        -- 穿上：背包 → 身上（原本身上的新手裝備放回同一格）
        for e in select * from jsonb_each(a -> 'eq') loop
            select t.i - 1 into i from jsonb_array_elements(d -> 'bag') with ordinality t(x, i) where t.x -> 'u' = e.value;
            b := d -> 'bag' -> i;
            d := jsonb_set(d, array['bag', i::text], coalesce(d -> 'eq' -> e.key, 'null'::jsonb));
            d := d || jsonb_build_object('eq', coalesce(d -> 'eq', '{}'::jsonb) || jsonb_build_object(e.key, b));
        end loop;
        d := d || jsonb_build_object('cls', a -> 'cls', 'job', a -> 'job');
        update public.saves z set data = d, rev = z.rev + 1, updated_at = now() where z.user_id = u returning * into s;
        insert into public.soul_tdia as t (user_id, n, g, sc) values (u, 10000, 2000000, 20) on conflict (user_id) do update set n = greatest(t.n, 10000), g = greatest(t.g, 2000000), sc = greatest(t.sc, 20); -- Beta 測試錢包（小瑪莉、招魂、活躍；不是真的資產）
        insert into public.audit_log (actor, action, target, detail) values (null, 'qa_preset', u, jsonb_build_object('preset', a ->> 'preset', 'cls', a ->> 'cls'));
        o := o || jsonb_build_array(jsonb_build_object('n', a ->> 'name', 'rev', s.rev, 'eq', (select count(*) from jsonb_each(d -> 'eq')), 'gold', d -> 'gold', 'dia', d -> 'dia'));
    end loop;
    perform set_config('ol.qa', o::text, false);
end $qa$;
commit;
select current_setting('ol.qa') as r;
`
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const A = process.argv.slice(2); console.log(sql((A.length ? A.map((x) => x.split(':')) : ACCOUNTS).map((x) => build(...x))))
}
