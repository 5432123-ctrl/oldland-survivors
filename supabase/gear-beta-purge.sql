-- v1.13.0 Beta 測試裝備清除（由 tools/gen-gear-purge.mjs 產生，請勿手動修改）。⚠ 只在經營者決定正式發布時、正式設定更新之前執行。
-- 範圍：只拿掉代碼完全相同的 41 種新裝備的實體（存檔的背包／裝備欄／暫存箱／倉庫、存檔備份、未領取的信件附件、未結算場次的戰利品，討伐寶箱盤面改成強化石）。
--   其他裝備、道具、金幣、強化石一律不動。被拿掉的實體先完整備份到 bak_v1130_testgear（可以逐件還原），並在 asset_log 記 ev 'gone'。
--   動到的存檔 rev +1：還開著舊畫面的用戶端存檔會被當成過期（stale）重新讀取，不會把裝備寫回去（伺服器也不收不存在的實體）。
--   擺攤中或回收案件裡如果有新裝備，整個交易中止（要先人工處理；Beta 期間賣價 0，正常不會發生）。可以重複執行。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.0 發布前：清除 Beta 測試期間的新裝備', true);
create table if not exists public.bak_v1130_testgear (id bigint generated always as identity primary key, at timestamptz not null default now(), user_id uuid not null, loc text not null, ref text, item jsonb not null);
alter table public.bak_v1130_testgear enable row level security;
revoke all on public.bak_v1130_testgear from anon, authenticated;
do $$
declare
    ks text[] := array['g_sword1b', 'g_blade1b', 'g_body1', 'g_legs1', 'g_neck1', 'c_staff1b', 'c_bow1b', 'c_body1', 'c_head1', 'c_foot1', 'g_body2a', 'g_body2s', 'g_hand2', 'g_foot2', 'g_belt2', 'g_head2', 'c_body2a', 'c_body2s', 'c_hand2', 'c_foot2', 'c_belt2', 'c_legs2', 'g_body3k', 'g_body3m', 'g_legs3', 'g_hand3', 'g_head3', 'g_neck3', 'c_body3k', 'c_body3m', 'c_legs3', 'c_hand3', 'c_foot3b', 'c_belt3', 'c_ring3', 'g_hand4', 'g_foot4', 'g_ring4', 'c_body4', 'c_legs4', 'c_neck4']::text[];
    r record;
    d jsonb; nb jsonb; ne jsonb; nx jsonb; nw jsonb; gone jsonb;
begin
    -- 正式設定已經有新裝備（gn）＝已正式發布，這些裝備是玩家的合法資產：一律不清除（重複執行發布檔也安全）
    if exists (select 1 from public.game_config g where g.k = 'loot' and g.v ? 'gn') then raise notice '已正式發布（loot 有 gn），不清除'; return; end if;
    if exists (select 1 from public.stall_items where state = 'on' and k = any (ks)) then raise exception '擺攤中有測試裝備，請先人工收攤'; end if;
    if exists (select 1 from public.recall_items where k = any (ks)) then raise exception '回收案件裡有測試裝備，請先人工處理'; end if;
    -- 1. 存檔
    for r in select s.user_id, s.data from public.saves s where exists (select 1 from public._inv_all(s.data) t(x) where t.x ->> 'k' = any (ks)) for update loop
        d := r.data;
        select jsonb_agg(case when jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks) then 'null'::jsonb else x end order by i) into nb from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]' end) with ordinality t(x, i);
        select coalesce(jsonb_object_agg(kk, x), '{}') into ne from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}' end) e(kk, x) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        select coalesce(jsonb_agg(x order by i), '[]') into nx from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]' end) with ordinality t(x, i) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        select coalesce(jsonb_agg(x order by i), '[]') into nw from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]' end) with ordinality t(x, i) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        insert into public.bak_v1130_testgear (user_id, loc, item) select r.user_id, 'save', t.x from public._inv_all(d) t(x) where t.x ->> 'k' = any (ks);
        insert into public.asset_log (user_id, ev, k, u, q, e, env, role, ref)
            select r.user_id, 'gone', t.x ->> 'k', (t.x ->> 'u')::numeric::integer, (select (g.v -> 'items' -> (t.x ->> 'k') ->> 'q')::smallint from public.game_config g where g.k = 'loot_beta'),
                   coalesce((t.x ->> 'e')::numeric::integer, 0), 'beta', (select p.role from public.profiles p where p.id = r.user_id), '{"why": "v1.13.0 Beta 測試裝備清除"}'::jsonb
            from public._inv_all(d) t(x) where t.x ->> 'k' = any (ks);
        if d ? 'bag' and jsonb_typeof(d -> 'bag') = 'array' then d := jsonb_set(d, '{bag}', coalesce(nb, '[]')); end if;
        if d ? 'eq' then d := jsonb_set(d, '{eq}', ne); end if;
        if d ? 'box' then d := jsonb_set(d, '{box}', nx); end if;
        if d ? 'wh' then d := jsonb_set(d, '{wh}', nw); end if;
        update public.saves set data = d, rev = rev + 1, updated_at = now() where user_id = r.user_id;
    end loop;
    -- 2. 存檔備份（避免之後用備份還原把測試裝備帶回來）
    for r in select b.id, b.user_id, b.data from public.save_backups b where exists (select 1 from public._inv_all(b.data) t(x) where t.x ->> 'k' = any (ks)) loop
        d := r.data;
        select jsonb_agg(case when jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks) then 'null'::jsonb else x end order by i) into nb from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]' end) with ordinality t(x, i);
        select coalesce(jsonb_object_agg(kk, x), '{}') into ne from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}' end) e(kk, x) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        select coalesce(jsonb_agg(x order by i), '[]') into nx from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]' end) with ordinality t(x, i) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        select coalesce(jsonb_agg(x order by i), '[]') into nw from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]' end) with ordinality t(x, i) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        insert into public.bak_v1130_testgear (user_id, loc, ref, item) select r.user_id, 'backup', r.id::text, t.x from public._inv_all(d) t(x) where t.x ->> 'k' = any (ks);
        if d ? 'bag' and jsonb_typeof(d -> 'bag') = 'array' then d := jsonb_set(d, '{bag}', coalesce(nb, '[]')); end if;
        if d ? 'eq' then d := jsonb_set(d, '{eq}', ne); end if;
        if d ? 'box' then d := jsonb_set(d, '{box}', nx); end if;
        if d ? 'wh' then d := jsonb_set(d, '{wh}', nw); end if;
        update public.save_backups set data = d where id = r.id;
    end loop;
    -- 3. 未領取的信件：只拿掉新裝備的附件，其他附件保留
    for r in select m.id, m.user_id, m.items from public.mails m where m.claimed_at is null and m.deleted_at is null and exists (select 1 from jsonb_array_elements(m.items) x where x ->> 'k' = any (ks)) for update loop
        insert into public.bak_v1130_testgear (user_id, loc, ref, item) select r.user_id, 'mail', r.id::text, x from jsonb_array_elements(r.items) x where x ->> 'k' = any (ks);
        update public.mails set items = (select coalesce(jsonb_agg(x order by i), '[]') from jsonb_array_elements(r.items) with ordinality t(x, i) where not (x ->> 'k' = any (ks))) where id = r.id;
    end loop;
    -- 4. 未結算的場次：戰利品拿掉新裝備；討伐寶箱盤面的新裝備格改成 1 顆強化石（格數與機率不變）
    for r in select x.id, x.user_id, x.loot, x.board from public.runs x where x.settled_at is null
             and (exists (select 1 from jsonb_array_elements(x.loot) l where l ->> 0 = any (ks)) or exists (select 1 from jsonb_array_elements(coalesce(x.board, '[]')) b where b ->> 0 = any (ks))) for update loop
        insert into public.bak_v1130_testgear (user_id, loc, ref, item) select r.user_id, 'run', r.id::text, l from jsonb_array_elements(r.loot) l where l ->> 0 = any (ks)
            union all select r.user_id, 'board', r.id::text, b from jsonb_array_elements(coalesce(r.board, '[]')) b where b ->> 0 = any (ks);
        update public.runs set loot = (select coalesce(jsonb_agg(l order by i), '[]') from jsonb_array_elements(r.loot) with ordinality t(l, i) where not (l ->> 0 = any (ks))),
            board = case when r.board is null then null else (select jsonb_agg(case when b ->> 0 = any (ks) then jsonb_set(jsonb_set(b, '{0}', '"stone"'), '{1}', '1') else b end order by i) from jsonb_array_elements(r.board) with ordinality t(b, i)) end
            where id = r.id;
    end loop;
end $$;
select loc, count(*) n, count(distinct user_id) users from public.bak_v1130_testgear group by loc order by loc;
commit;
