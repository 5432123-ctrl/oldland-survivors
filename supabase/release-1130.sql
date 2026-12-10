-- v1.13.0 裝備池擴充・正式發布（由 tools/gen-release-1130.mjs 產生，請勿手動修改）
-- 先執行 supabase/gear-beta-audit-readonly.sql 確認沒有非預期的污染，再執行這個檔；之後才部署 v=148 用戶端。不重啟、不停止進場、不改 min_v。
-- 一個交易：① 清除 Beta 測試期間的 41 種新裝備（備份到 bak_v1130_testgear、asset_log 記 gone；擺攤中或回收案件裡有就整筆中止）
--           ② loot／loot_beta 換成 v20（新裝備、g2 掉落池、gn.cv 146；賣價照常）③ obs_rel 記錄 v1.13.0。可以重複執行（清除只會找到 0 件）。
-- 舊版用戶端（快取版本 < 146）繼續用舊掉落池，讀檔丟掉的新裝備由 _keep_new 放回暫存箱。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.0 正式發布：清除 Beta 測試裝備、開放新裝備與新掉落池', true);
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
insert into public.game_config (k, v) values ('loot', '{"v":20,"qmax":4,"pe":[[10,1,0,0,0,0],[2,0.3,0.05,0,0,0],[0,0,0.1,0,0,0]],"pk":[[0,3,0.5,0,0,0],[0,2,1,0.1,0,0],[0,0,2,0.3,0,0]],"pl":[[0,5,1,0,0,0],[0,0,3,0.3,0,0],[0,0,5,0.6,0.1,0]],"nofb":true,"lock":true,"wear":{"archer":"mage","swordsman":"knight"},"respin":1,"reroll":null,"dia":{"on":"all","n":2},"items":{"g_sword1":{"q":1,"w":1,"sell":1200,"c":"knight"},"g_staff1":{"q":1,"w":1,"sell":1200,"c":"mage"},"g_head1":{"q":1,"w":0,"sell":1200},"g_foot1":{"q":1,"w":0,"sell":1200},"g_ring1":{"q":1,"w":0,"sell":1200},"g_hand1":{"q":1,"w":0,"sell":1200},"g_belt1":{"q":1,"w":0,"sell":1200},"g_sword2":{"q":2,"w":1,"sell":3200,"c":"knight"},"g_staff2":{"q":2,"w":1,"sell":3200,"c":"mage"},"g_body2k":{"q":2,"w":0,"sell":3200,"c":"knight"},"g_body2m":{"q":2,"w":0,"sell":3200,"c":"mage"},"g_legs2":{"q":2,"w":0,"sell":3200},"g_neck2":{"q":2,"w":0,"sell":3200},"g_ring2":{"q":2,"w":0,"sell":3200},"g_sword3":{"q":3,"w":1,"sell":8800,"c":"knight"},"g_staff3":{"q":3,"w":1,"sell":8800,"c":"mage"},"g_ring3":{"q":3,"w":0,"sell":8800},"g_belt3":{"q":3,"w":0,"sell":8800},"g_foot3":{"q":3,"w":0,"sell":8800},"g_sword4":{"q":4,"w":1,"sell":22000,"c":"knight"},"g_staff4":{"q":4,"w":1,"sell":22000,"c":"mage"},"g_head4":{"q":4,"w":0,"sell":22000},"g_hand5":{"q":5,"w":0,"sell":100000},"g_neck5":{"q":5,"w":0,"sell":100000},"g_legs5":{"q":5,"w":0,"sell":100000},"g_ring5":{"q":5,"w":0,"sell":100000},"c_sword1":{"q":1,"w":1,"sell":1200,"c":"knight"},"c_staff1":{"q":1,"w":1,"sell":1200,"c":"mage"},"c_belt1":{"q":1,"w":0,"sell":1200},"c_hand1":{"q":1,"w":0,"sell":1200},"c_legs1":{"q":1,"w":0,"sell":1200},"c_ring1":{"q":1,"w":0,"sell":1200},"c_neck1":{"q":1,"w":0,"sell":1200},"c_sword2":{"q":2,"w":1,"sell":3200,"c":"knight"},"c_staff2":{"q":2,"w":1,"sell":3200,"c":"mage"},"c_body2k":{"q":2,"w":0,"sell":3200,"c":"knight"},"c_body2m":{"q":2,"w":0,"sell":3200,"c":"mage"},"c_neck2":{"q":2,"w":0,"sell":3200},"c_ring2":{"q":2,"w":0,"sell":3200},"c_head2":{"q":2,"w":0,"sell":3200},"c_sword3":{"q":3,"w":1,"sell":8800,"c":"knight"},"c_staff3":{"q":3,"w":1,"sell":8800,"c":"mage"},"c_head3":{"q":3,"w":0,"sell":8800},"c_neck3":{"q":3,"w":0,"sell":8800},"c_foot3":{"q":3,"w":0,"sell":8800},"c_sword4":{"q":4,"w":1,"sell":22000,"c":"knight"},"c_staff4":{"q":4,"w":1,"sell":22000,"c":"mage"},"c_belt4":{"q":4,"w":0,"sell":22000},"c_head5":{"q":5,"w":0,"sell":100000},"c_hand5":{"q":5,"w":0,"sell":100000},"c_body5k":{"q":5,"w":0,"sell":100000,"c":"knight"},"c_body5m":{"q":5,"w":0,"sell":100000,"c":"mage"},"c_ring5":{"q":5,"w":0,"sell":100000},"g_bow1":{"q":1,"w":1,"sell":1200,"c":"archer"},"g_bow2":{"q":2,"w":1,"sell":3200,"c":"archer"},"g_bow3":{"q":3,"w":1,"sell":8800,"c":"archer"},"g_bow4":{"q":4,"w":1,"sell":22000,"c":"archer"},"g_blade1":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"g_blade2":{"q":2,"w":1,"sell":3200,"c":"swordsman"},"g_blade3":{"q":3,"w":1,"sell":8800,"c":"swordsman"},"g_blade4":{"q":4,"w":1,"sell":22000,"c":"swordsman"},"c_bow1":{"q":1,"w":1,"sell":1200,"c":"archer"},"c_bow2":{"q":2,"w":1,"sell":3200,"c":"archer"},"c_bow3":{"q":3,"w":1,"sell":8800,"c":"archer"},"c_bow4":{"q":4,"w":1,"sell":22000,"c":"archer"},"c_blade1":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"c_blade2":{"q":2,"w":1,"sell":3200,"c":"swordsman"},"c_blade3":{"q":3,"w":1,"sell":8800,"c":"swordsman"},"c_blade4":{"q":4,"w":1,"sell":22000,"c":"swordsman"},"w_sword1":{"q":0,"w":1,"sell":50,"c":"knight"},"w_sword2":{"q":0,"w":1,"sell":200,"c":"knight"},"w_staff1":{"q":0,"w":1,"sell":50,"c":"mage"},"w_staff2":{"q":0,"w":1,"sell":200,"c":"mage"},"w_bow1":{"q":0,"w":1,"sell":50,"c":"archer"},"w_bow2":{"q":0,"w":1,"sell":200,"c":"archer"},"w_blade1":{"q":0,"w":1,"sell":50,"c":"swordsman"},"w_blade2":{"q":0,"w":1,"sell":200,"c":"swordsman"},"w_head1":{"q":0,"w":0,"sell":50},"w_head2":{"q":0,"w":0,"sell":200},"w_body1":{"q":0,"w":0,"sell":50},"w_body2":{"q":0,"w":0,"sell":200},"w_hand1":{"q":0,"w":0,"sell":50},"w_hand2":{"q":0,"w":0,"sell":200},"w_legs1":{"q":0,"w":0,"sell":50},"w_legs2":{"q":0,"w":0,"sell":200},"w_foot1":{"q":0,"w":0,"sell":50},"w_foot2":{"q":0,"w":0,"sell":200},"w_belt1":{"q":0,"w":0,"sell":50},"w_belt2":{"q":0,"w":0,"sell":200},"g_sword1b":{"q":1,"w":1,"sell":1200,"c":"knight"},"g_blade1b":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"g_body1":{"q":1,"w":0,"sell":1200},"g_legs1":{"q":1,"w":0,"sell":1200},"g_neck1":{"q":1,"w":0,"sell":1200},"c_staff1b":{"q":1,"w":1,"sell":1200,"c":"mage"},"c_bow1b":{"q":1,"w":1,"sell":1200,"c":"archer"},"c_body1":{"q":1,"w":0,"sell":1200},"c_head1":{"q":1,"w":0,"sell":1200},"c_foot1":{"q":1,"w":0,"sell":1200},"g_body2a":{"q":2,"w":0,"sell":3200,"c":"archer"},"g_body2s":{"q":2,"w":0,"sell":3200,"c":"swordsman"},"g_hand2":{"q":2,"w":0,"sell":3200},"g_foot2":{"q":2,"w":0,"sell":3200},"g_belt2":{"q":2,"w":0,"sell":3200},"g_head2":{"q":2,"w":0,"sell":3200},"c_body2a":{"q":2,"w":0,"sell":3200,"c":"archer"},"c_body2s":{"q":2,"w":0,"sell":3200,"c":"swordsman"},"c_hand2":{"q":2,"w":0,"sell":3200},"c_foot2":{"q":2,"w":0,"sell":3200},"c_belt2":{"q":2,"w":0,"sell":3200},"c_legs2":{"q":2,"w":0,"sell":3200},"g_body3k":{"q":3,"w":0,"sell":8800,"c":"knight"},"g_body3m":{"q":3,"w":0,"sell":8800,"c":"mage"},"g_legs3":{"q":3,"w":0,"sell":8800},"g_hand3":{"q":3,"w":0,"sell":8800},"g_head3":{"q":3,"w":0,"sell":8800},"g_neck3":{"q":3,"w":0,"sell":8800},"c_body3k":{"q":3,"w":0,"sell":8800,"c":"knight"},"c_body3m":{"q":3,"w":0,"sell":8800,"c":"mage"},"c_legs3":{"q":3,"w":0,"sell":8800},"c_hand3":{"q":3,"w":0,"sell":8800},"c_foot3b":{"q":3,"w":0,"sell":8800},"c_belt3":{"q":3,"w":0,"sell":8800},"c_ring3":{"q":3,"w":0,"sell":8800},"g_hand4":{"q":4,"w":0,"sell":22000},"g_foot4":{"q":4,"w":0,"sell":22000},"g_ring4":{"q":4,"w":0,"sell":22000},"c_body4":{"q":4,"w":0,"sell":22000},"c_legs4":{"q":4,"w":0,"sell":22000},"c_neck4":{"q":4,"w":0,"sell":22000},"t_blade":{"q":2,"w":1,"sell":0},"t_guard":{"q":2,"w":0,"sell":0},"stone":{"q":1},"jobbook":{"q":2},"jobreset":{"q":3},"purse":{"q":0},"purse2":{"q":2},"pot_r":{"q":0},"pot_o":{"q":1},"pot_w":{"q":2},"tc_slime":{"q":0,"tc":"slime"},"tc_rabbit":{"q":0,"tc":"rabbit"},"tc_skel":{"q":0,"tc":"skel"},"tc_goblin":{"q":1,"tc":"goblin"},"tc_archer":{"q":1,"tc":"archer"},"tc_ghoul":{"q":1,"tc":"ghoul"},"tc_warrior":{"q":2,"tc":"warrior"},"tc_necro":{"q":2,"tc":"necro"},"tc_cguard":{"q":2,"tc":"cguard"},"tc_gking":{"q":3,"tc":"gking"},"tc_warden":{"q":3,"tc":"warden"},"tc_glord":{"q":4,"tc":"glord"},"tc_lich":{"q":4,"tc":"lich"},"tfscroll":{"q":1},"shard":{"q":2},"bstone":{"q":3}},"dg":{"goblin":{"pre":"g_","all":["g_sword1","g_staff1","g_head1","g_foot1","g_ring1","g_hand1","g_belt1","g_sword2","g_staff2","g_body2k","g_body2m","g_legs2","g_neck2","g_ring2","g_sword3","g_staff3","g_ring3","g_belt3","g_foot3","g_sword4","g_staff4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5","g_bow1","g_bow2","g_bow3","g_bow4","g_blade1","g_blade2","g_blade3","g_blade4","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2","g_sword1b","g_blade1b","g_body1","g_legs1","g_neck1","g_body2a","g_body2s","g_hand2","g_foot2","g_belt2","g_head2","g_body3k","g_body3m","g_legs3","g_hand3","g_head3","g_neck3","g_hand4","g_foot4","g_ring4"],"nd":3,"coin":[8,16,32],"clear":[100,200,400],"first":[300,600,1200],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[1,2,2],"sf":3,"se":[0.2,0.15,0.06],"sb":[0,0,0],"kmax":[1,1,2],"kt":180,"lt":360,"ef":[[90,1],[270,3]],"ew":[[0,2],[36,3],[72,3.4],[108,4.6],[162,5.4],[216,6.5],[288,7.5],[330,8.5]],"ewg":0,"p2":{"cv":144,"kt":150,"lt":300,"es":45,"ee":300,"ef":[[75,1],[225,3]],"ew":[[0,2],[30,3],[60,3.4],[90,4.6],[135,5.4],[180,6.5],[240,7.5],[275,8.5]],"ep":[0,0.00228,0.00336]},"en":[1,1.5,2],"ep":[0,0.0019,0.0028],"es":54,"ee":360,"mobs":{"slime":[["g_ring1",100],["g_belt1",40],["g_ring2",30],["g_neck2",10],["g_legs2",10]],"rabbit":[["g_foot1",100],["g_ring2",40],["g_legs2",20],["g_neck2",10]],"goblin":[["g_head1",100],["g_belt1",80],["g_sword1",50],["g_staff1",50],["g_bow1",50],["g_blade1",50],["g_legs2",30],["g_ring2",10],["g_neck2",10]],"archer":[["g_hand1",100],["g_staff1",40],["g_bow1",40],["g_neck2",40],["g_legs2",30],["g_ring2",10]],"warrior":[["g_sword1",100],["g_blade1",100],["g_head1",60],["g_neck2",20],["g_legs2",20],["g_ring2",10]]},"king":[["g_sword1",20],["g_staff1",20],["g_bow1",20],["g_blade1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_bow2",30],["g_blade2",30],["g_body2k",25],["g_body2m",25],["g_ring3",30],["g_belt3",25],["g_foot3",25]],"lord":[["g_sword1",20],["g_staff1",20],["g_bow1",20],["g_blade1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_bow2",30],["g_blade2",30],["g_body2k",25],["g_body2m",25],["g_sword3",50],["g_staff3",50],["g_bow3",50],["g_blade3",50],["g_sword4",35],["g_staff4",35],["g_bow4",35],["g_blade4",35],["g_head4",30],["g_hand5",1],["g_neck5",1],["g_legs5",1],["g_ring5",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",2,26],["purse",1,18],["jobbook",1,12],["stone",3,16],["purse2",1,4],["stone",5,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",3,30],["purse",1,20],["jobbook",1,15],["stone",5,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",5,28],["purse2",1,14],["jobbook",1,14],["stone",8,18],["jobbook",2,6],["stone",12,14]]}],"wheel":["g_sword1","g_staff1","g_bow1","g_blade1","g_head1","g_hand1","g_belt1","g_foot1","g_ring1","g_sword2","g_staff2","g_bow2","g_blade2","g_body2k","g_body2m","g_ring3","g_belt3","g_foot3","g_sword3","g_staff3","g_bow3","g_blade3","g_sword4","g_staff4","g_bow4","g_blade4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5"],"g2":{"mobs":{"slime":[["g_ring1",100],["g_belt1",40],["g_neck1",40],["g_ring2",30],["g_neck2",10],["g_legs2",10],["g_belt2",10]],"rabbit":[["g_foot1",100],["g_legs1",60],["g_ring2",40],["g_legs2",20],["g_neck2",10],["g_foot2",10]],"goblin":[["g_head1",100],["g_belt1",80],["g_body1",60],["g_sword1",50],["g_staff1",50],["g_bow1",50],["g_blade1",50],["g_legs2",30],["g_ring2",10],["g_neck2",10],["g_head2",10]],"archer":[["g_hand1",100],["g_staff1",40],["g_bow1",40],["g_neck1",40],["g_neck2",40],["g_legs2",30],["g_ring2",10],["g_hand2",10]],"warrior":[["g_sword1",100],["g_blade1",100],["g_sword1b",60],["g_blade1b",60],["g_head1",60],["g_body1",40],["g_neck2",20],["g_legs2",20],["g_ring2",10],["g_head2",10]]},"king":[["g_sword1",15],["g_staff1",15],["g_bow1",15],["g_blade1",15],["g_sword1b",10],["g_blade1b",10],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_body1",15],["g_foot1",10],["g_ring1",10],["g_legs1",10],["g_neck1",10],["g_sword2",25],["g_staff2",25],["g_bow2",25],["g_blade2",25],["g_body2k",20],["g_body2m",20],["g_body2a",20],["g_body2s",20],["g_hand2",25],["g_foot2",25],["g_belt2",20],["g_head2",20],["g_legs2",15],["g_neck2",15],["g_ring2",15],["g_ring3",30],["g_belt3",25],["g_foot3",25],["g_head3",30],["g_hand3",30],["g_legs3",30],["g_neck3",25]],"lord":[["g_sword1",15],["g_staff1",15],["g_bow1",15],["g_blade1",15],["g_sword1b",10],["g_blade1b",10],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_body1",15],["g_foot1",10],["g_ring1",10],["g_legs1",10],["g_neck1",10],["g_sword2",25],["g_staff2",25],["g_bow2",25],["g_blade2",25],["g_body2k",20],["g_body2m",20],["g_body2a",20],["g_body2s",20],["g_hand2",25],["g_foot2",25],["g_belt2",20],["g_head2",20],["g_legs2",15],["g_neck2",15],["g_ring2",15],["g_sword3",30],["g_staff3",30],["g_bow3",30],["g_blade3",30],["g_body3k",30],["g_body3m",30],["g_neck3",25],["g_hand3",25],["g_sword4",35],["g_staff4",35],["g_bow4",35],["g_blade4",35],["g_head4",30],["g_hand4",30],["g_foot4",30],["g_ring4",30],["g_hand5",1],["g_neck5",1],["g_legs5",1],["g_ring5",1]],"wheel":["g_sword1","g_staff1","g_bow1","g_blade1","g_sword1b","g_blade1b","g_head1","g_hand1","g_belt1","g_body1","g_foot1","g_ring1","g_legs1","g_neck1","g_sword2","g_staff2","g_bow2","g_blade2","g_body2k","g_body2m","g_body2a","g_body2s","g_hand2","g_foot2","g_belt2","g_head2","g_legs2","g_neck2","g_ring2","g_ring3","g_belt3","g_foot3","g_head3","g_hand3","g_legs3","g_neck3","g_sword3","g_staff3","g_bow3","g_blade3","g_body3k","g_body3m","g_sword4","g_staff4","g_bow4","g_blade4","g_head4","g_hand4","g_foot4","g_ring4","g_hand5","g_neck5","g_legs5","g_ring5"]}},"crypt":{"pre":"c_","all":["c_sword1","c_staff1","c_belt1","c_hand1","c_legs1","c_ring1","c_neck1","c_sword2","c_staff2","c_body2k","c_body2m","c_neck2","c_ring2","c_head2","c_sword3","c_staff3","c_head3","c_neck3","c_foot3","c_sword4","c_staff4","c_belt4","c_head5","c_hand5","c_body5k","c_body5m","c_ring5","c_bow1","c_bow2","c_bow3","c_bow4","c_blade1","c_blade2","c_blade3","c_blade4","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2","c_staff1b","c_bow1b","c_body1","c_head1","c_foot1","c_body2a","c_body2s","c_hand2","c_foot2","c_belt2","c_legs2","c_body3k","c_body3m","c_legs3","c_hand3","c_foot3b","c_belt3","c_ring3","c_body4","c_legs4","c_neck4"],"nd":3,"need":"goblin","coin":[8,16,32],"clear":[150,300,600],"first":[450,900,1800],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[1,3,3],"sf":3,"se":[0.2,0.15,0.06],"sb":[0,0,0],"jm":1.1,"kmax":[1,1,2],"kt":180,"lt":360,"ef":[[90,1],[270,3]],"ew":[[0,2.2],[36,3],[72,3.6],[108,4.6],[162,5.4],[216,6.4],[288,7.4],[330,8.4]],"ewg":0,"p2":{"cv":144,"kt":150,"lt":300,"es":45,"ee":300,"ef":[[75,1],[225,3]],"ew":[[0,2.2],[30,3],[60,3.6],[90,4.6],[135,5.4],[180,6.4],[240,7.4],[275,8.4]],"ep":[0,0.00228,0.00336]},"en":[1,1.5,2],"ep":[0,0.0019,0.0028],"es":54,"ee":360,"mobs":{"skel":[["c_sword1",100],["c_blade1",100],["c_ring1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]],"ghoul":[["c_hand1",100],["c_belt1",80],["c_neck1",50],["c_neck2",20],["c_ring2",20],["c_head2",20]],"necro":[["c_staff1",100],["c_bow1",100],["c_neck1",60],["c_neck2",40],["c_ring2",40],["c_head2",10]],"cguard":[["c_sword1",80],["c_blade1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]]},"king":[["c_sword1",20],["c_staff1",20],["c_bow1",20],["c_blade1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_bow2",30],["c_blade2",30],["c_body2k",25],["c_body2m",25],["c_head3",35],["c_foot3",30]],"lord":[["c_sword1",20],["c_staff1",20],["c_bow1",20],["c_blade1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_bow2",30],["c_blade2",30],["c_body2k",25],["c_body2m",25],["c_sword3",35],["c_staff3",35],["c_bow3",35],["c_blade3",35],["c_neck3",30],["c_sword4",35],["c_staff4",35],["c_bow4",35],["c_blade4",35],["c_belt4",30],["c_head5",1],["c_hand5",1],["c_ring5",1],["c_body5k",1],["c_body5m",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",3,26],["purse",1,18],["jobbook",1,12],["stone",4,16],["purse2",1,4],["stone",6,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",4,30],["purse",1,20],["jobbook",1,15],["stone",6,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",6,30],["purse2",1,15],["jobbook",1,15],["stone",10,20],["stone",15,14]]}],"wheel":["c_sword1","c_staff1","c_bow1","c_blade1","c_legs1","c_hand1","c_belt1","c_neck1","c_ring1","c_sword2","c_staff2","c_bow2","c_blade2","c_body2k","c_body2m","c_head3","c_foot3","c_sword3","c_staff3","c_bow3","c_blade3","c_neck3","c_sword4","c_staff4","c_bow4","c_blade4","c_belt4","c_head5","c_hand5","c_ring5","c_body5k","c_body5m"],"g2":{"mobs":{"skel":[["c_sword1",100],["c_blade1",100],["c_ring1",80],["c_legs1",60],["c_body1",40],["c_head2",40],["c_ring2",10],["c_neck2",10],["c_legs2",10]],"ghoul":[["c_hand1",100],["c_belt1",80],["c_neck1",50],["c_foot1",40],["c_neck2",20],["c_ring2",20],["c_head2",20],["c_hand2",10]],"necro":[["c_staff1",100],["c_bow1",100],["c_staff1b",60],["c_bow1b",60],["c_neck1",60],["c_head1",40],["c_neck2",40],["c_ring2",40],["c_head2",10],["c_belt2",10]],"cguard":[["c_sword1",80],["c_blade1",80],["c_legs1",60],["c_body1",40],["c_foot1",30],["c_head2",40],["c_ring2",10],["c_neck2",10],["c_foot2",10]]},"king":[["c_sword1",15],["c_staff1",15],["c_bow1",15],["c_blade1",15],["c_staff1b",10],["c_bow1b",10],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_body1",15],["c_head1",10],["c_foot1",10],["c_sword2",25],["c_staff2",25],["c_bow2",25],["c_blade2",25],["c_body2k",20],["c_body2m",20],["c_body2a",20],["c_body2s",20],["c_hand2",25],["c_foot2",25],["c_belt2",20],["c_legs2",20],["c_neck2",15],["c_ring2",15],["c_head2",15],["c_head3",30],["c_foot3",25],["c_hand3",30],["c_legs3",30],["c_foot3b",25],["c_belt3",30],["c_ring3",25]],"lord":[["c_sword1",15],["c_staff1",15],["c_bow1",15],["c_blade1",15],["c_staff1b",10],["c_bow1b",10],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_body1",15],["c_head1",10],["c_foot1",10],["c_sword2",25],["c_staff2",25],["c_bow2",25],["c_blade2",25],["c_body2k",20],["c_body2m",20],["c_body2a",20],["c_body2s",20],["c_hand2",25],["c_foot2",25],["c_belt2",20],["c_legs2",20],["c_neck2",15],["c_ring2",15],["c_head2",15],["c_sword3",30],["c_staff3",30],["c_bow3",30],["c_blade3",30],["c_neck3",30],["c_body3k",30],["c_body3m",30],["c_sword4",35],["c_staff4",35],["c_bow4",35],["c_blade4",35],["c_belt4",30],["c_body4",30],["c_legs4",30],["c_neck4",30],["c_head5",1],["c_hand5",1],["c_ring5",1],["c_body5k",1],["c_body5m",1]],"wheel":["c_sword1","c_staff1","c_bow1","c_blade1","c_staff1b","c_bow1b","c_legs1","c_hand1","c_belt1","c_neck1","c_ring1","c_body1","c_head1","c_foot1","c_sword2","c_staff2","c_bow2","c_blade2","c_body2k","c_body2m","c_body2a","c_body2s","c_hand2","c_foot2","c_belt2","c_legs2","c_neck2","c_ring2","c_head2","c_head3","c_foot3","c_hand3","c_legs3","c_foot3b","c_belt3","c_ring3","c_sword3","c_staff3","c_bow3","c_blade3","c_neck3","c_body3k","c_body3m","c_sword4","c_staff4","c_bow4","c_blade4","c_belt4","c_body4","c_legs4","c_neck4","c_head5","c_hand5","c_ring5","c_body5k","c_body5m"]}}},"val":{"purse":200,"purse2":1000,"rename":300,"nb_box":200,"potion":20},"stack":{"stone":99,"purse":99,"purse2":99,"jobbook":99,"jobreset":99,"rename":99,"pot_r":999,"pot_o":999,"pot_w":999,"tc_slime":99,"tc_rabbit":99,"tc_skel":99,"tc_goblin":99,"tc_archer":99,"tc_ghoul":99,"tc_warrior":99,"tc_necro":99,"tc_cguard":99,"tc_gking":99,"tc_warden":99,"tc_glord":99,"tc_lich":99,"tfscroll":99,"shard":999,"bstone":99},"pot":{"cd":1,"max":999,"list":["pot_r","pot_o","pot_w"],"heal":{"pot_r":5,"pot_o":10,"pot_w":20},"buy":{"pot_r":20,"pot_o":60,"pot_w":180},"drop":[["pot_r",0.35,3],["pot_o",0.2,2],["pot_w",0.05,1]],"gift":200},"job":{"rate":1,"kill":{"mob":0.08,"elite":3,"king":30,"lord":60},"df":[1,0.85,0.6],"cap":[5000,7000,10000],"mps":[9,13,18],"clear":[300,600,850],"book":300,"curve":[60,110,0.75],"max":50,"xv":2,"nodes":{"knight":{"flame":[1,0],"flame_m":[5,1],"flame_a":[3,1],"flame_b":[3,1],"flame_x":[1,3],"kice":[1,0],"kice_m":[5,1],"kice_a":[3,1],"kice_b":[3,1],"kice_x":[1,3],"guard":[1,0],"guard_m":[5,1],"guard_a":[3,1],"guard_b":[3,1],"guard_x":[1,3],"giant":[1,1],"giant_m":[5,1],"giant_a":[3,1],"giant_b":[3,1],"giant_x":[1,3],"gold":[1,1],"gold_m":[5,1],"gold_a":[3,1],"gold_b":[3,1],"gold_x":[1,3],"judge":[1,1],"judge_m":[5,1],"judge_a":[3,1],"judge_b":[3,1],"judge_x":[1,3],"kp_vit":[5,1],"kp_fury":[5,1],"kp_sword":[3,1],"kp_roll":[3,1],"kp_storm":[1,3],"kp_iron":[1,3]},"mage":{"chain":[1,0],"chain_m":[5,1],"chain_a":[3,1],"chain_b":[3,1],"chain_x":[1,3],"ice":[1,0],"ice_m":[5,1],"ice_a":[3,1],"ice_b":[3,1],"ice_x":[1,3],"meteor":[1,0],"meteor_m":[5,1],"meteor_a":[3,1],"meteor_b":[3,1],"meteor_x":[1,3],"poison":[1,1],"poison_m":[5,1],"poison_a":[3,1],"poison_b":[3,1],"poison_x":[1,3],"laser":[1,1],"laser_m":[5,1],"laser_a":[3,1],"laser_b":[3,1],"laser_x":[1,3],"hole":[1,1],"hole_m":[5,1],"hole_a":[3,1],"hole_b":[3,1],"hole_x":[1,3],"mp_cd":[5,1],"mp_shield":[5,1],"mp_orb":[3,1],"mp_blink":[3,1],"mp_over":[1,3],"mp_surge":[1,3]},"archer":{"multi":[1,0],"multi_m":[5,1],"multi_a":[3,1],"multi_b":[3,1],"multi_x":[1,3],"rain":[1,0],"rain_m":[5,1],"rain_a":[3,1],"rain_b":[3,1],"rain_x":[1,3],"bomb":[1,0],"bomb_m":[5,1],"bomb_a":[3,1],"bomb_b":[3,1],"bomb_x":[1,3],"snipe":[1,1],"snipe_m":[5,1],"snipe_a":[3,1],"snipe_b":[3,1],"snipe_x":[1,3],"frost":[1,1],"frost_m":[5,1],"frost_a":[3,1],"frost_b":[3,1],"frost_x":[1,3],"gale":[1,1],"gale_m":[5,1],"gale_a":[3,1],"gale_b":[3,1],"gale_x":[1,3],"ap_eye":[5,1],"ap_focus":[5,1],"ap_bow":[3,1],"ap_roll":[3,1],"ap_storm":[1,3],"ap_dead":[1,3]},"swordsman":{"wave":[1,0],"wave_m":[5,1],"wave_a":[3,1],"wave_b":[3,1],"wave_x":[1,3],"thrust":[1,0],"thrust_m":[5,1],"thrust_a":[3,1],"thrust_b":[3,1],"thrust_x":[1,3],"iai":[1,0],"iai_m":[5,1],"iai_a":[3,1],"iai_b":[3,1],"iai_x":[1,3],"parry":[1,1],"parry_m":[5,1],"parry_a":[3,1],"parry_b":[3,1],"parry_x":[1,3],"dance":[1,1],"dance_m":[5,1],"dance_a":[3,1],"dance_b":[3,1],"dance_x":[1,3],"sever":[1,1],"sever_m":[5,1],"sever_a":[3,1],"sever_b":[3,1],"sever_x":[1,3],"sp_edge":[5,1],"sp_will":[5,1],"sp_blade":[3,1],"sp_step":[3,1],"sp_thousand":[1,3],"sp_final":[1,3]}}},"bag":48,"box":60,"town":{"on":"all"},"wh":96,"shop":{"buy":{"w_sword1":150,"w_sword2":600,"w_staff1":150,"w_staff2":600,"w_bow1":150,"w_bow2":600,"w_blade1":150,"w_blade2":600,"w_head1":100,"w_head2":400,"w_body1":120,"w_body2":480,"w_hand1":80,"w_hand2":320,"w_legs1":100,"w_legs2":400,"w_foot1":80,"w_foot2":320,"w_belt1":80,"w_belt2":320},"sell":{"g_sword1":1200,"g_staff1":1200,"g_head1":1200,"g_foot1":1200,"g_ring1":1200,"g_hand1":1200,"g_belt1":1200,"g_sword2":3200,"g_staff2":3200,"g_body2k":3200,"g_body2m":3200,"g_legs2":3200,"g_neck2":3200,"g_ring2":3200,"g_sword3":8800,"g_staff3":8800,"g_ring3":8800,"g_belt3":8800,"g_foot3":8800,"g_sword4":22000,"g_staff4":22000,"g_head4":22000,"g_hand5":100000,"g_neck5":100000,"g_legs5":100000,"g_ring5":100000,"c_sword1":1200,"c_staff1":1200,"c_belt1":1200,"c_hand1":1200,"c_legs1":1200,"c_ring1":1200,"c_neck1":1200,"c_sword2":3200,"c_staff2":3200,"c_body2k":3200,"c_body2m":3200,"c_neck2":3200,"c_ring2":3200,"c_head2":3200,"c_sword3":8800,"c_staff3":8800,"c_head3":8800,"c_neck3":8800,"c_foot3":8800,"c_sword4":22000,"c_staff4":22000,"c_belt4":22000,"c_head5":100000,"c_hand5":100000,"c_body5k":100000,"c_body5m":100000,"c_ring5":100000,"g_bow1":1200,"g_bow2":3200,"g_bow3":8800,"g_bow4":22000,"g_blade1":1200,"g_blade2":3200,"g_blade3":8800,"g_blade4":22000,"c_bow1":1200,"c_bow2":3200,"c_bow3":8800,"c_bow4":22000,"c_blade1":1200,"c_blade2":3200,"c_blade3":8800,"c_blade4":22000,"w_sword1":50,"w_sword2":200,"w_staff1":50,"w_staff2":200,"w_bow1":50,"w_bow2":200,"w_blade1":50,"w_blade2":200,"w_head1":50,"w_head2":200,"w_body1":50,"w_body2":200,"w_hand1":50,"w_hand2":200,"w_legs1":50,"w_legs2":200,"w_foot1":50,"w_foot2":200,"w_belt1":50,"w_belt2":200,"g_sword1b":1200,"g_blade1b":1200,"g_body1":1200,"g_legs1":1200,"g_neck1":1200,"c_staff1b":1200,"c_bow1b":1200,"c_body1":1200,"c_head1":1200,"c_foot1":1200,"g_body2a":3200,"g_body2s":3200,"g_hand2":3200,"g_foot2":3200,"g_belt2":3200,"g_head2":3200,"c_body2a":3200,"c_body2s":3200,"c_hand2":3200,"c_foot2":3200,"c_belt2":3200,"c_legs2":3200,"g_body3k":8800,"g_body3m":8800,"g_legs3":8800,"g_hand3":8800,"g_head3":8800,"g_neck3":8800,"c_body3k":8800,"c_body3m":8800,"c_legs3":8800,"c_hand3":8800,"c_foot3b":8800,"c_belt3":8800,"c_ring3":8800,"g_hand4":22000,"g_foot4":22000,"g_ring4":22000,"c_body4":22000,"c_legs4":22000,"c_neck4":22000}},"tf":{"scroll":"tfscroll","price":100,"max":99,"sum":{"n":{"cur":"gold","cost":10000,"p":[85,14.5,0.5]},"h":{"cur":"dia","cost":100,"n10":1000,"p":[65,29,5.7,0.29,0.01]}},"forms":{"slime":{"q":0,"dg":"goblin"},"rabbit":{"q":0,"dg":"goblin"},"skel":{"q":0,"dg":"crypt"},"goblin":{"q":1,"dg":"goblin"},"archer":{"q":1,"dg":"goblin"},"ghoul":{"q":1,"dg":"crypt"},"warrior":{"q":2,"dg":"goblin"},"necro":{"q":2,"dg":"crypt"},"cguard":{"q":2,"dg":"crypt"},"gking":{"q":3,"dg":"goblin"},"warden":{"q":3,"dg":"crypt"},"glord":{"q":4,"dg":"goblin"},"lich":{"q":4,"dg":"crypt"}},"fuse":{"n":4,"up":[0.2,0.1,0.05,0.03],"fee":[100,300,1000,3000]},"sets":{"forest":{"name":"森林的住民","f":["slime","rabbit","goblin"],"b":{"hp":10}},"legion":{"name":"哥布林軍團","f":["goblin","archer","warrior","gking"],"b":{"atk":2}},"crypt":{"name":"亡骨墓穴","f":["skel","ghoul","necro","cguard"],"b":{"def":2}},"undead":{"name":"不死族","f":["skel","ghoul","necro","lich"],"b":{"crit":0.01}},"elite":{"name":"百戰精英","f":["warrior","necro","cguard"],"b":{"aspd":0.02}},"novice":{"name":"初心收藏家","f":["slime","rabbit","skel"],"b":{"spd":0.02}},"hunter":{"name":"遠征獵人","f":["rabbit","archer","ghoul","cguard"],"b":{"hp":10}},"boss":{"name":"王者的證明","f":["gking","warden","glord","lich"],"b":{"atk":3,"hp":20}}},"cap":{"hp":100,"atk":12,"def":8,"aspd":0.08,"spd":0.06,"crit":0.05}},"bless":{"sh":{"base":[2,3,5,8,12],"lv":[0,0,0,0,0,2,3,4,5,6,8,10,13,16,20]},"craft":{"st":5,"sh":10,"g":500,"max":99}},"gn":{"cv":146,"k":["g_sword1b","g_blade1b","g_body1","g_legs1","g_neck1","c_staff1b","c_bow1b","c_body1","c_head1","c_foot1","g_body2a","g_body2s","g_hand2","g_foot2","g_belt2","g_head2","c_body2a","c_body2s","c_hand2","c_foot2","c_belt2","c_legs2","g_body3k","g_body3m","g_legs3","g_hand3","g_head3","g_neck3","c_body3k","c_body3m","c_legs3","c_hand3","c_foot3b","c_belt3","c_ring3","g_hand4","g_foot4","g_ring4","c_body4","c_legs4","c_neck4"]}}'::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
delete from public.game_config where k = 'loot_beta'; -- 正式公開：測試設定併入正式設定
insert into public.enh_items (k, kind) values
    ('g_sword1', 'weapon'),
    ('g_staff1', 'weapon'),
    ('g_head1', 'armor'),
    ('g_foot1', 'armor'),
    ('g_ring1', 'armor'),
    ('g_hand1', 'armor'),
    ('g_belt1', 'armor'),
    ('g_sword2', 'weapon'),
    ('g_staff2', 'weapon'),
    ('g_body2k', 'armor'),
    ('g_body2m', 'armor'),
    ('g_legs2', 'armor'),
    ('g_neck2', 'armor'),
    ('g_ring2', 'armor'),
    ('g_sword3', 'weapon'),
    ('g_staff3', 'weapon'),
    ('g_ring3', 'armor'),
    ('g_belt3', 'armor'),
    ('g_foot3', 'armor'),
    ('g_sword4', 'weapon'),
    ('g_staff4', 'weapon'),
    ('g_head4', 'armor'),
    ('g_hand5', 'armor'),
    ('g_neck5', 'armor'),
    ('g_legs5', 'armor'),
    ('g_ring5', 'armor'),
    ('c_sword1', 'weapon'),
    ('c_staff1', 'weapon'),
    ('c_belt1', 'armor'),
    ('c_hand1', 'armor'),
    ('c_legs1', 'armor'),
    ('c_ring1', 'armor'),
    ('c_neck1', 'armor'),
    ('c_sword2', 'weapon'),
    ('c_staff2', 'weapon'),
    ('c_body2k', 'armor'),
    ('c_body2m', 'armor'),
    ('c_neck2', 'armor'),
    ('c_ring2', 'armor'),
    ('c_head2', 'armor'),
    ('c_sword3', 'weapon'),
    ('c_staff3', 'weapon'),
    ('c_head3', 'armor'),
    ('c_neck3', 'armor'),
    ('c_foot3', 'armor'),
    ('c_sword4', 'weapon'),
    ('c_staff4', 'weapon'),
    ('c_belt4', 'armor'),
    ('c_head5', 'armor'),
    ('c_hand5', 'armor'),
    ('c_body5k', 'armor'),
    ('c_body5m', 'armor'),
    ('c_ring5', 'armor'),
    ('g_bow1', 'weapon'),
    ('g_bow2', 'weapon'),
    ('g_bow3', 'weapon'),
    ('g_bow4', 'weapon'),
    ('g_blade1', 'weapon'),
    ('g_blade2', 'weapon'),
    ('g_blade3', 'weapon'),
    ('g_blade4', 'weapon'),
    ('c_bow1', 'weapon'),
    ('c_bow2', 'weapon'),
    ('c_bow3', 'weapon'),
    ('c_bow4', 'weapon'),
    ('c_blade1', 'weapon'),
    ('c_blade2', 'weapon'),
    ('c_blade3', 'weapon'),
    ('c_blade4', 'weapon'),
    ('w_sword1', 'weapon'),
    ('w_sword2', 'weapon'),
    ('w_staff1', 'weapon'),
    ('w_staff2', 'weapon'),
    ('w_bow1', 'weapon'),
    ('w_bow2', 'weapon'),
    ('w_blade1', 'weapon'),
    ('w_blade2', 'weapon'),
    ('w_head1', 'armor'),
    ('w_head2', 'armor'),
    ('w_body1', 'armor'),
    ('w_body2', 'armor'),
    ('w_hand1', 'armor'),
    ('w_hand2', 'armor'),
    ('w_legs1', 'armor'),
    ('w_legs2', 'armor'),
    ('w_foot1', 'armor'),
    ('w_foot2', 'armor'),
    ('w_belt1', 'armor'),
    ('w_belt2', 'armor'),
    ('g_sword1b', 'weapon'),
    ('g_blade1b', 'weapon'),
    ('g_body1', 'armor'),
    ('g_legs1', 'armor'),
    ('g_neck1', 'armor'),
    ('c_staff1b', 'weapon'),
    ('c_bow1b', 'weapon'),
    ('c_body1', 'armor'),
    ('c_head1', 'armor'),
    ('c_foot1', 'armor'),
    ('g_body2a', 'armor'),
    ('g_body2s', 'armor'),
    ('g_hand2', 'armor'),
    ('g_foot2', 'armor'),
    ('g_belt2', 'armor'),
    ('g_head2', 'armor'),
    ('c_body2a', 'armor'),
    ('c_body2s', 'armor'),
    ('c_hand2', 'armor'),
    ('c_foot2', 'armor'),
    ('c_belt2', 'armor'),
    ('c_legs2', 'armor'),
    ('g_body3k', 'armor'),
    ('g_body3m', 'armor'),
    ('g_legs3', 'armor'),
    ('g_hand3', 'armor'),
    ('g_head3', 'armor'),
    ('g_neck3', 'armor'),
    ('c_body3k', 'armor'),
    ('c_body3m', 'armor'),
    ('c_legs3', 'armor'),
    ('c_hand3', 'armor'),
    ('c_foot3b', 'armor'),
    ('c_belt3', 'armor'),
    ('c_ring3', 'armor'),
    ('g_hand4', 'armor'),
    ('g_foot4', 'armor'),
    ('g_ring4', 'armor'),
    ('c_body4', 'armor'),
    ('c_legs4', 'armor'),
    ('c_neck4', 'armor')
    on conflict (k) do update set kind = excluded.kind;
select public._qlock() as qlock_saves;
insert into public.game_config (k, v) values ('loot_beta', '{"v":20,"qmax":4,"pe":[[10,1,0,0,0,0],[2,0.3,0.05,0,0,0],[0,0,0.1,0,0,0]],"pk":[[0,3,0.5,0,0,0],[0,2,1,0.1,0,0],[0,0,2,0.3,0,0]],"pl":[[0,5,1,0,0,0],[0,0,3,0.3,0,0],[0,0,5,0.6,0.1,0]],"nofb":true,"lock":true,"wear":{"archer":"mage","swordsman":"knight"},"respin":1,"reroll":null,"dia":{"on":"all","n":2},"items":{"g_sword1":{"q":1,"w":1,"sell":1200,"c":"knight"},"g_staff1":{"q":1,"w":1,"sell":1200,"c":"mage"},"g_head1":{"q":1,"w":0,"sell":1200},"g_foot1":{"q":1,"w":0,"sell":1200},"g_ring1":{"q":1,"w":0,"sell":1200},"g_hand1":{"q":1,"w":0,"sell":1200},"g_belt1":{"q":1,"w":0,"sell":1200},"g_sword2":{"q":2,"w":1,"sell":3200,"c":"knight"},"g_staff2":{"q":2,"w":1,"sell":3200,"c":"mage"},"g_body2k":{"q":2,"w":0,"sell":3200,"c":"knight"},"g_body2m":{"q":2,"w":0,"sell":3200,"c":"mage"},"g_legs2":{"q":2,"w":0,"sell":3200},"g_neck2":{"q":2,"w":0,"sell":3200},"g_ring2":{"q":2,"w":0,"sell":3200},"g_sword3":{"q":3,"w":1,"sell":8800,"c":"knight"},"g_staff3":{"q":3,"w":1,"sell":8800,"c":"mage"},"g_ring3":{"q":3,"w":0,"sell":8800},"g_belt3":{"q":3,"w":0,"sell":8800},"g_foot3":{"q":3,"w":0,"sell":8800},"g_sword4":{"q":4,"w":1,"sell":22000,"c":"knight"},"g_staff4":{"q":4,"w":1,"sell":22000,"c":"mage"},"g_head4":{"q":4,"w":0,"sell":22000},"g_hand5":{"q":5,"w":0,"sell":100000},"g_neck5":{"q":5,"w":0,"sell":100000},"g_legs5":{"q":5,"w":0,"sell":100000},"g_ring5":{"q":5,"w":0,"sell":100000},"c_sword1":{"q":1,"w":1,"sell":1200,"c":"knight"},"c_staff1":{"q":1,"w":1,"sell":1200,"c":"mage"},"c_belt1":{"q":1,"w":0,"sell":1200},"c_hand1":{"q":1,"w":0,"sell":1200},"c_legs1":{"q":1,"w":0,"sell":1200},"c_ring1":{"q":1,"w":0,"sell":1200},"c_neck1":{"q":1,"w":0,"sell":1200},"c_sword2":{"q":2,"w":1,"sell":3200,"c":"knight"},"c_staff2":{"q":2,"w":1,"sell":3200,"c":"mage"},"c_body2k":{"q":2,"w":0,"sell":3200,"c":"knight"},"c_body2m":{"q":2,"w":0,"sell":3200,"c":"mage"},"c_neck2":{"q":2,"w":0,"sell":3200},"c_ring2":{"q":2,"w":0,"sell":3200},"c_head2":{"q":2,"w":0,"sell":3200},"c_sword3":{"q":3,"w":1,"sell":8800,"c":"knight"},"c_staff3":{"q":3,"w":1,"sell":8800,"c":"mage"},"c_head3":{"q":3,"w":0,"sell":8800},"c_neck3":{"q":3,"w":0,"sell":8800},"c_foot3":{"q":3,"w":0,"sell":8800},"c_sword4":{"q":4,"w":1,"sell":22000,"c":"knight"},"c_staff4":{"q":4,"w":1,"sell":22000,"c":"mage"},"c_belt4":{"q":4,"w":0,"sell":22000},"c_head5":{"q":5,"w":0,"sell":100000},"c_hand5":{"q":5,"w":0,"sell":100000},"c_body5k":{"q":5,"w":0,"sell":100000,"c":"knight"},"c_body5m":{"q":5,"w":0,"sell":100000,"c":"mage"},"c_ring5":{"q":5,"w":0,"sell":100000},"g_bow1":{"q":1,"w":1,"sell":1200,"c":"archer"},"g_bow2":{"q":2,"w":1,"sell":3200,"c":"archer"},"g_bow3":{"q":3,"w":1,"sell":8800,"c":"archer"},"g_bow4":{"q":4,"w":1,"sell":22000,"c":"archer"},"g_blade1":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"g_blade2":{"q":2,"w":1,"sell":3200,"c":"swordsman"},"g_blade3":{"q":3,"w":1,"sell":8800,"c":"swordsman"},"g_blade4":{"q":4,"w":1,"sell":22000,"c":"swordsman"},"c_bow1":{"q":1,"w":1,"sell":1200,"c":"archer"},"c_bow2":{"q":2,"w":1,"sell":3200,"c":"archer"},"c_bow3":{"q":3,"w":1,"sell":8800,"c":"archer"},"c_bow4":{"q":4,"w":1,"sell":22000,"c":"archer"},"c_blade1":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"c_blade2":{"q":2,"w":1,"sell":3200,"c":"swordsman"},"c_blade3":{"q":3,"w":1,"sell":8800,"c":"swordsman"},"c_blade4":{"q":4,"w":1,"sell":22000,"c":"swordsman"},"w_sword1":{"q":0,"w":1,"sell":50,"c":"knight"},"w_sword2":{"q":0,"w":1,"sell":200,"c":"knight"},"w_staff1":{"q":0,"w":1,"sell":50,"c":"mage"},"w_staff2":{"q":0,"w":1,"sell":200,"c":"mage"},"w_bow1":{"q":0,"w":1,"sell":50,"c":"archer"},"w_bow2":{"q":0,"w":1,"sell":200,"c":"archer"},"w_blade1":{"q":0,"w":1,"sell":50,"c":"swordsman"},"w_blade2":{"q":0,"w":1,"sell":200,"c":"swordsman"},"w_head1":{"q":0,"w":0,"sell":50},"w_head2":{"q":0,"w":0,"sell":200},"w_body1":{"q":0,"w":0,"sell":50},"w_body2":{"q":0,"w":0,"sell":200},"w_hand1":{"q":0,"w":0,"sell":50},"w_hand2":{"q":0,"w":0,"sell":200},"w_legs1":{"q":0,"w":0,"sell":50},"w_legs2":{"q":0,"w":0,"sell":200},"w_foot1":{"q":0,"w":0,"sell":50},"w_foot2":{"q":0,"w":0,"sell":200},"w_belt1":{"q":0,"w":0,"sell":50},"w_belt2":{"q":0,"w":0,"sell":200},"g_sword1b":{"q":1,"w":1,"sell":1200,"c":"knight"},"g_blade1b":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"g_body1":{"q":1,"w":0,"sell":1200},"g_legs1":{"q":1,"w":0,"sell":1200},"g_neck1":{"q":1,"w":0,"sell":1200},"c_staff1b":{"q":1,"w":1,"sell":1200,"c":"mage"},"c_bow1b":{"q":1,"w":1,"sell":1200,"c":"archer"},"c_body1":{"q":1,"w":0,"sell":1200},"c_head1":{"q":1,"w":0,"sell":1200},"c_foot1":{"q":1,"w":0,"sell":1200},"g_body2a":{"q":2,"w":0,"sell":3200,"c":"archer"},"g_body2s":{"q":2,"w":0,"sell":3200,"c":"swordsman"},"g_hand2":{"q":2,"w":0,"sell":3200},"g_foot2":{"q":2,"w":0,"sell":3200},"g_belt2":{"q":2,"w":0,"sell":3200},"g_head2":{"q":2,"w":0,"sell":3200},"c_body2a":{"q":2,"w":0,"sell":3200,"c":"archer"},"c_body2s":{"q":2,"w":0,"sell":3200,"c":"swordsman"},"c_hand2":{"q":2,"w":0,"sell":3200},"c_foot2":{"q":2,"w":0,"sell":3200},"c_belt2":{"q":2,"w":0,"sell":3200},"c_legs2":{"q":2,"w":0,"sell":3200},"g_body3k":{"q":3,"w":0,"sell":8800,"c":"knight"},"g_body3m":{"q":3,"w":0,"sell":8800,"c":"mage"},"g_legs3":{"q":3,"w":0,"sell":8800},"g_hand3":{"q":3,"w":0,"sell":8800},"g_head3":{"q":3,"w":0,"sell":8800},"g_neck3":{"q":3,"w":0,"sell":8800},"c_body3k":{"q":3,"w":0,"sell":8800,"c":"knight"},"c_body3m":{"q":3,"w":0,"sell":8800,"c":"mage"},"c_legs3":{"q":3,"w":0,"sell":8800},"c_hand3":{"q":3,"w":0,"sell":8800},"c_foot3b":{"q":3,"w":0,"sell":8800},"c_belt3":{"q":3,"w":0,"sell":8800},"c_ring3":{"q":3,"w":0,"sell":8800},"g_hand4":{"q":4,"w":0,"sell":22000},"g_foot4":{"q":4,"w":0,"sell":22000},"g_ring4":{"q":4,"w":0,"sell":22000},"c_body4":{"q":4,"w":0,"sell":22000},"c_legs4":{"q":4,"w":0,"sell":22000},"c_neck4":{"q":4,"w":0,"sell":22000},"t_blade":{"q":2,"w":1,"sell":0},"t_guard":{"q":2,"w":0,"sell":0},"stone":{"q":1},"jobbook":{"q":2},"jobreset":{"q":3},"purse":{"q":0},"purse2":{"q":2},"pot_r":{"q":0},"pot_o":{"q":1},"pot_w":{"q":2},"tc_slime":{"q":0,"tc":"slime"},"tc_rabbit":{"q":0,"tc":"rabbit"},"tc_skel":{"q":0,"tc":"skel"},"tc_goblin":{"q":1,"tc":"goblin"},"tc_archer":{"q":1,"tc":"archer"},"tc_ghoul":{"q":1,"tc":"ghoul"},"tc_warrior":{"q":2,"tc":"warrior"},"tc_necro":{"q":2,"tc":"necro"},"tc_cguard":{"q":2,"tc":"cguard"},"tc_gking":{"q":3,"tc":"gking"},"tc_warden":{"q":3,"tc":"warden"},"tc_glord":{"q":4,"tc":"glord"},"tc_lich":{"q":4,"tc":"lich"},"tfscroll":{"q":1},"shard":{"q":2},"bstone":{"q":3}},"dg":{"goblin":{"pre":"g_","all":["g_sword1","g_staff1","g_head1","g_foot1","g_ring1","g_hand1","g_belt1","g_sword2","g_staff2","g_body2k","g_body2m","g_legs2","g_neck2","g_ring2","g_sword3","g_staff3","g_ring3","g_belt3","g_foot3","g_sword4","g_staff4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5","g_bow1","g_bow2","g_bow3","g_bow4","g_blade1","g_blade2","g_blade3","g_blade4","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2","g_sword1b","g_blade1b","g_body1","g_legs1","g_neck1","g_body2a","g_body2s","g_hand2","g_foot2","g_belt2","g_head2","g_body3k","g_body3m","g_legs3","g_hand3","g_head3","g_neck3","g_hand4","g_foot4","g_ring4"],"nd":3,"coin":[8,16,32],"clear":[100,200,400],"first":[300,600,1200],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[1,2,2],"sf":3,"se":[0.2,0.15,0.06],"sb":[0,0,0],"kmax":[1,1,2],"kt":180,"lt":360,"ef":[[90,1],[270,3]],"ew":[[0,2],[36,3],[72,3.4],[108,4.6],[162,5.4],[216,6.5],[288,7.5],[330,8.5]],"ewg":0,"p2":{"cv":144,"kt":150,"lt":300,"es":45,"ee":300,"ef":[[75,1],[225,3]],"ew":[[0,2],[30,3],[60,3.4],[90,4.6],[135,5.4],[180,6.5],[240,7.5],[275,8.5]],"ep":[0,0.00228,0.00336]},"en":[1,1.5,2],"ep":[0,0.0019,0.0028],"es":54,"ee":360,"mobs":{"slime":[["g_ring1",100],["g_belt1",40],["g_ring2",30],["g_neck2",10],["g_legs2",10]],"rabbit":[["g_foot1",100],["g_ring2",40],["g_legs2",20],["g_neck2",10]],"goblin":[["g_head1",100],["g_belt1",80],["g_sword1",50],["g_staff1",50],["g_bow1",50],["g_blade1",50],["g_legs2",30],["g_ring2",10],["g_neck2",10]],"archer":[["g_hand1",100],["g_staff1",40],["g_bow1",40],["g_neck2",40],["g_legs2",30],["g_ring2",10]],"warrior":[["g_sword1",100],["g_blade1",100],["g_head1",60],["g_neck2",20],["g_legs2",20],["g_ring2",10]]},"king":[["g_sword1",20],["g_staff1",20],["g_bow1",20],["g_blade1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_bow2",30],["g_blade2",30],["g_body2k",25],["g_body2m",25],["g_ring3",30],["g_belt3",25],["g_foot3",25]],"lord":[["g_sword1",20],["g_staff1",20],["g_bow1",20],["g_blade1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_bow2",30],["g_blade2",30],["g_body2k",25],["g_body2m",25],["g_sword3",50],["g_staff3",50],["g_bow3",50],["g_blade3",50],["g_sword4",35],["g_staff4",35],["g_bow4",35],["g_blade4",35],["g_head4",30],["g_hand5",1],["g_neck5",1],["g_legs5",1],["g_ring5",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",2,26],["purse",1,18],["jobbook",1,12],["stone",3,16],["purse2",1,4],["stone",5,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",3,30],["purse",1,20],["jobbook",1,15],["stone",5,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",5,28],["purse2",1,14],["jobbook",1,14],["stone",8,18],["jobbook",2,6],["stone",12,14]]}],"wheel":["g_sword1","g_staff1","g_bow1","g_blade1","g_head1","g_hand1","g_belt1","g_foot1","g_ring1","g_sword2","g_staff2","g_bow2","g_blade2","g_body2k","g_body2m","g_ring3","g_belt3","g_foot3","g_sword3","g_staff3","g_bow3","g_blade3","g_sword4","g_staff4","g_bow4","g_blade4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5"],"g2":{"mobs":{"slime":[["g_ring1",100],["g_belt1",40],["g_neck1",40],["g_ring2",30],["g_neck2",10],["g_legs2",10],["g_belt2",10]],"rabbit":[["g_foot1",100],["g_legs1",60],["g_ring2",40],["g_legs2",20],["g_neck2",10],["g_foot2",10]],"goblin":[["g_head1",100],["g_belt1",80],["g_body1",60],["g_sword1",50],["g_staff1",50],["g_bow1",50],["g_blade1",50],["g_legs2",30],["g_ring2",10],["g_neck2",10],["g_head2",10]],"archer":[["g_hand1",100],["g_staff1",40],["g_bow1",40],["g_neck1",40],["g_neck2",40],["g_legs2",30],["g_ring2",10],["g_hand2",10]],"warrior":[["g_sword1",100],["g_blade1",100],["g_sword1b",60],["g_blade1b",60],["g_head1",60],["g_body1",40],["g_neck2",20],["g_legs2",20],["g_ring2",10],["g_head2",10]]},"king":[["g_sword1",15],["g_staff1",15],["g_bow1",15],["g_blade1",15],["g_sword1b",10],["g_blade1b",10],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_body1",15],["g_foot1",10],["g_ring1",10],["g_legs1",10],["g_neck1",10],["g_sword2",25],["g_staff2",25],["g_bow2",25],["g_blade2",25],["g_body2k",20],["g_body2m",20],["g_body2a",20],["g_body2s",20],["g_hand2",25],["g_foot2",25],["g_belt2",20],["g_head2",20],["g_legs2",15],["g_neck2",15],["g_ring2",15],["g_ring3",30],["g_belt3",25],["g_foot3",25],["g_head3",30],["g_hand3",30],["g_legs3",30],["g_neck3",25]],"lord":[["g_sword1",15],["g_staff1",15],["g_bow1",15],["g_blade1",15],["g_sword1b",10],["g_blade1b",10],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_body1",15],["g_foot1",10],["g_ring1",10],["g_legs1",10],["g_neck1",10],["g_sword2",25],["g_staff2",25],["g_bow2",25],["g_blade2",25],["g_body2k",20],["g_body2m",20],["g_body2a",20],["g_body2s",20],["g_hand2",25],["g_foot2",25],["g_belt2",20],["g_head2",20],["g_legs2",15],["g_neck2",15],["g_ring2",15],["g_sword3",30],["g_staff3",30],["g_bow3",30],["g_blade3",30],["g_body3k",30],["g_body3m",30],["g_neck3",25],["g_hand3",25],["g_sword4",35],["g_staff4",35],["g_bow4",35],["g_blade4",35],["g_head4",30],["g_hand4",30],["g_foot4",30],["g_ring4",30],["g_hand5",1],["g_neck5",1],["g_legs5",1],["g_ring5",1]],"wheel":["g_sword1","g_staff1","g_bow1","g_blade1","g_sword1b","g_blade1b","g_head1","g_hand1","g_belt1","g_body1","g_foot1","g_ring1","g_legs1","g_neck1","g_sword2","g_staff2","g_bow2","g_blade2","g_body2k","g_body2m","g_body2a","g_body2s","g_hand2","g_foot2","g_belt2","g_head2","g_legs2","g_neck2","g_ring2","g_ring3","g_belt3","g_foot3","g_head3","g_hand3","g_legs3","g_neck3","g_sword3","g_staff3","g_bow3","g_blade3","g_body3k","g_body3m","g_sword4","g_staff4","g_bow4","g_blade4","g_head4","g_hand4","g_foot4","g_ring4","g_hand5","g_neck5","g_legs5","g_ring5"]}},"crypt":{"pre":"c_","all":["c_sword1","c_staff1","c_belt1","c_hand1","c_legs1","c_ring1","c_neck1","c_sword2","c_staff2","c_body2k","c_body2m","c_neck2","c_ring2","c_head2","c_sword3","c_staff3","c_head3","c_neck3","c_foot3","c_sword4","c_staff4","c_belt4","c_head5","c_hand5","c_body5k","c_body5m","c_ring5","c_bow1","c_bow2","c_bow3","c_bow4","c_blade1","c_blade2","c_blade3","c_blade4","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2","c_staff1b","c_bow1b","c_body1","c_head1","c_foot1","c_body2a","c_body2s","c_hand2","c_foot2","c_belt2","c_legs2","c_body3k","c_body3m","c_legs3","c_hand3","c_foot3b","c_belt3","c_ring3","c_body4","c_legs4","c_neck4"],"nd":3,"need":"goblin","coin":[8,16,32],"clear":[150,300,600],"first":[450,900,1800],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[1,3,3],"sf":3,"se":[0.2,0.15,0.06],"sb":[0,0,0],"jm":1.1,"kmax":[1,1,2],"kt":180,"lt":360,"ef":[[90,1],[270,3]],"ew":[[0,2.2],[36,3],[72,3.6],[108,4.6],[162,5.4],[216,6.4],[288,7.4],[330,8.4]],"ewg":0,"p2":{"cv":144,"kt":150,"lt":300,"es":45,"ee":300,"ef":[[75,1],[225,3]],"ew":[[0,2.2],[30,3],[60,3.6],[90,4.6],[135,5.4],[180,6.4],[240,7.4],[275,8.4]],"ep":[0,0.00228,0.00336]},"en":[1,1.5,2],"ep":[0,0.0019,0.0028],"es":54,"ee":360,"mobs":{"skel":[["c_sword1",100],["c_blade1",100],["c_ring1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]],"ghoul":[["c_hand1",100],["c_belt1",80],["c_neck1",50],["c_neck2",20],["c_ring2",20],["c_head2",20]],"necro":[["c_staff1",100],["c_bow1",100],["c_neck1",60],["c_neck2",40],["c_ring2",40],["c_head2",10]],"cguard":[["c_sword1",80],["c_blade1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]]},"king":[["c_sword1",20],["c_staff1",20],["c_bow1",20],["c_blade1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_bow2",30],["c_blade2",30],["c_body2k",25],["c_body2m",25],["c_head3",35],["c_foot3",30]],"lord":[["c_sword1",20],["c_staff1",20],["c_bow1",20],["c_blade1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_bow2",30],["c_blade2",30],["c_body2k",25],["c_body2m",25],["c_sword3",35],["c_staff3",35],["c_bow3",35],["c_blade3",35],["c_neck3",30],["c_sword4",35],["c_staff4",35],["c_bow4",35],["c_blade4",35],["c_belt4",30],["c_head5",1],["c_hand5",1],["c_ring5",1],["c_body5k",1],["c_body5m",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",3,26],["purse",1,18],["jobbook",1,12],["stone",4,16],["purse2",1,4],["stone",6,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",4,30],["purse",1,20],["jobbook",1,15],["stone",6,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",6,30],["purse2",1,15],["jobbook",1,15],["stone",10,20],["stone",15,14]]}],"wheel":["c_sword1","c_staff1","c_bow1","c_blade1","c_legs1","c_hand1","c_belt1","c_neck1","c_ring1","c_sword2","c_staff2","c_bow2","c_blade2","c_body2k","c_body2m","c_head3","c_foot3","c_sword3","c_staff3","c_bow3","c_blade3","c_neck3","c_sword4","c_staff4","c_bow4","c_blade4","c_belt4","c_head5","c_hand5","c_ring5","c_body5k","c_body5m"],"g2":{"mobs":{"skel":[["c_sword1",100],["c_blade1",100],["c_ring1",80],["c_legs1",60],["c_body1",40],["c_head2",40],["c_ring2",10],["c_neck2",10],["c_legs2",10]],"ghoul":[["c_hand1",100],["c_belt1",80],["c_neck1",50],["c_foot1",40],["c_neck2",20],["c_ring2",20],["c_head2",20],["c_hand2",10]],"necro":[["c_staff1",100],["c_bow1",100],["c_staff1b",60],["c_bow1b",60],["c_neck1",60],["c_head1",40],["c_neck2",40],["c_ring2",40],["c_head2",10],["c_belt2",10]],"cguard":[["c_sword1",80],["c_blade1",80],["c_legs1",60],["c_body1",40],["c_foot1",30],["c_head2",40],["c_ring2",10],["c_neck2",10],["c_foot2",10]]},"king":[["c_sword1",15],["c_staff1",15],["c_bow1",15],["c_blade1",15],["c_staff1b",10],["c_bow1b",10],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_body1",15],["c_head1",10],["c_foot1",10],["c_sword2",25],["c_staff2",25],["c_bow2",25],["c_blade2",25],["c_body2k",20],["c_body2m",20],["c_body2a",20],["c_body2s",20],["c_hand2",25],["c_foot2",25],["c_belt2",20],["c_legs2",20],["c_neck2",15],["c_ring2",15],["c_head2",15],["c_head3",30],["c_foot3",25],["c_hand3",30],["c_legs3",30],["c_foot3b",25],["c_belt3",30],["c_ring3",25]],"lord":[["c_sword1",15],["c_staff1",15],["c_bow1",15],["c_blade1",15],["c_staff1b",10],["c_bow1b",10],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_body1",15],["c_head1",10],["c_foot1",10],["c_sword2",25],["c_staff2",25],["c_bow2",25],["c_blade2",25],["c_body2k",20],["c_body2m",20],["c_body2a",20],["c_body2s",20],["c_hand2",25],["c_foot2",25],["c_belt2",20],["c_legs2",20],["c_neck2",15],["c_ring2",15],["c_head2",15],["c_sword3",30],["c_staff3",30],["c_bow3",30],["c_blade3",30],["c_neck3",30],["c_body3k",30],["c_body3m",30],["c_sword4",35],["c_staff4",35],["c_bow4",35],["c_blade4",35],["c_belt4",30],["c_body4",30],["c_legs4",30],["c_neck4",30],["c_head5",1],["c_hand5",1],["c_ring5",1],["c_body5k",1],["c_body5m",1]],"wheel":["c_sword1","c_staff1","c_bow1","c_blade1","c_staff1b","c_bow1b","c_legs1","c_hand1","c_belt1","c_neck1","c_ring1","c_body1","c_head1","c_foot1","c_sword2","c_staff2","c_bow2","c_blade2","c_body2k","c_body2m","c_body2a","c_body2s","c_hand2","c_foot2","c_belt2","c_legs2","c_neck2","c_ring2","c_head2","c_head3","c_foot3","c_hand3","c_legs3","c_foot3b","c_belt3","c_ring3","c_sword3","c_staff3","c_bow3","c_blade3","c_neck3","c_body3k","c_body3m","c_sword4","c_staff4","c_bow4","c_blade4","c_belt4","c_body4","c_legs4","c_neck4","c_head5","c_hand5","c_ring5","c_body5k","c_body5m"]}}},"val":{"purse":200,"purse2":1000,"rename":300,"nb_box":200,"potion":20},"stack":{"stone":99,"purse":99,"purse2":99,"jobbook":99,"jobreset":99,"rename":99,"pot_r":999,"pot_o":999,"pot_w":999,"tc_slime":99,"tc_rabbit":99,"tc_skel":99,"tc_goblin":99,"tc_archer":99,"tc_ghoul":99,"tc_warrior":99,"tc_necro":99,"tc_cguard":99,"tc_gking":99,"tc_warden":99,"tc_glord":99,"tc_lich":99,"tfscroll":99,"shard":999,"bstone":99},"pot":{"cd":1,"max":999,"list":["pot_r","pot_o","pot_w"],"heal":{"pot_r":5,"pot_o":10,"pot_w":20},"buy":{"pot_r":20,"pot_o":60,"pot_w":180},"drop":[["pot_r",0.35,3],["pot_o",0.2,2],["pot_w",0.05,1]],"gift":200},"job":{"rate":1,"kill":{"mob":0.08,"elite":3,"king":30,"lord":60},"df":[1,0.85,0.6],"cap":[5000,7000,10000],"mps":[9,13,18],"clear":[300,600,850],"book":300,"curve":[60,110,0.75],"max":50,"xv":2,"nodes":{"knight":{"flame":[1,0],"flame_m":[5,1],"flame_a":[3,1],"flame_b":[3,1],"flame_x":[1,3],"kice":[1,0],"kice_m":[5,1],"kice_a":[3,1],"kice_b":[3,1],"kice_x":[1,3],"guard":[1,0],"guard_m":[5,1],"guard_a":[3,1],"guard_b":[3,1],"guard_x":[1,3],"giant":[1,1],"giant_m":[5,1],"giant_a":[3,1],"giant_b":[3,1],"giant_x":[1,3],"gold":[1,1],"gold_m":[5,1],"gold_a":[3,1],"gold_b":[3,1],"gold_x":[1,3],"judge":[1,1],"judge_m":[5,1],"judge_a":[3,1],"judge_b":[3,1],"judge_x":[1,3],"kp_vit":[5,1],"kp_fury":[5,1],"kp_sword":[3,1],"kp_roll":[3,1],"kp_storm":[1,3],"kp_iron":[1,3]},"mage":{"chain":[1,0],"chain_m":[5,1],"chain_a":[3,1],"chain_b":[3,1],"chain_x":[1,3],"ice":[1,0],"ice_m":[5,1],"ice_a":[3,1],"ice_b":[3,1],"ice_x":[1,3],"meteor":[1,0],"meteor_m":[5,1],"meteor_a":[3,1],"meteor_b":[3,1],"meteor_x":[1,3],"poison":[1,1],"poison_m":[5,1],"poison_a":[3,1],"poison_b":[3,1],"poison_x":[1,3],"laser":[1,1],"laser_m":[5,1],"laser_a":[3,1],"laser_b":[3,1],"laser_x":[1,3],"hole":[1,1],"hole_m":[5,1],"hole_a":[3,1],"hole_b":[3,1],"hole_x":[1,3],"mp_cd":[5,1],"mp_shield":[5,1],"mp_orb":[3,1],"mp_blink":[3,1],"mp_over":[1,3],"mp_surge":[1,3]},"archer":{"multi":[1,0],"multi_m":[5,1],"multi_a":[3,1],"multi_b":[3,1],"multi_x":[1,3],"rain":[1,0],"rain_m":[5,1],"rain_a":[3,1],"rain_b":[3,1],"rain_x":[1,3],"bomb":[1,0],"bomb_m":[5,1],"bomb_a":[3,1],"bomb_b":[3,1],"bomb_x":[1,3],"snipe":[1,1],"snipe_m":[5,1],"snipe_a":[3,1],"snipe_b":[3,1],"snipe_x":[1,3],"frost":[1,1],"frost_m":[5,1],"frost_a":[3,1],"frost_b":[3,1],"frost_x":[1,3],"gale":[1,1],"gale_m":[5,1],"gale_a":[3,1],"gale_b":[3,1],"gale_x":[1,3],"ap_eye":[5,1],"ap_focus":[5,1],"ap_bow":[3,1],"ap_roll":[3,1],"ap_storm":[1,3],"ap_dead":[1,3]},"swordsman":{"wave":[1,0],"wave_m":[5,1],"wave_a":[3,1],"wave_b":[3,1],"wave_x":[1,3],"thrust":[1,0],"thrust_m":[5,1],"thrust_a":[3,1],"thrust_b":[3,1],"thrust_x":[1,3],"iai":[1,0],"iai_m":[5,1],"iai_a":[3,1],"iai_b":[3,1],"iai_x":[1,3],"parry":[1,1],"parry_m":[5,1],"parry_a":[3,1],"parry_b":[3,1],"parry_x":[1,3],"dance":[1,1],"dance_m":[5,1],"dance_a":[3,1],"dance_b":[3,1],"dance_x":[1,3],"sever":[1,1],"sever_m":[5,1],"sever_a":[3,1],"sever_b":[3,1],"sever_x":[1,3],"sp_edge":[5,1],"sp_will":[5,1],"sp_blade":[3,1],"sp_step":[3,1],"sp_thousand":[1,3],"sp_final":[1,3]}}},"bag":48,"box":60,"town":{"on":"all"},"wh":96,"shop":{"buy":{"w_sword1":150,"w_sword2":600,"w_staff1":150,"w_staff2":600,"w_bow1":150,"w_bow2":600,"w_blade1":150,"w_blade2":600,"w_head1":100,"w_head2":400,"w_body1":120,"w_body2":480,"w_hand1":80,"w_hand2":320,"w_legs1":100,"w_legs2":400,"w_foot1":80,"w_foot2":320,"w_belt1":80,"w_belt2":320},"sell":{"g_sword1":1200,"g_staff1":1200,"g_head1":1200,"g_foot1":1200,"g_ring1":1200,"g_hand1":1200,"g_belt1":1200,"g_sword2":3200,"g_staff2":3200,"g_body2k":3200,"g_body2m":3200,"g_legs2":3200,"g_neck2":3200,"g_ring2":3200,"g_sword3":8800,"g_staff3":8800,"g_ring3":8800,"g_belt3":8800,"g_foot3":8800,"g_sword4":22000,"g_staff4":22000,"g_head4":22000,"g_hand5":100000,"g_neck5":100000,"g_legs5":100000,"g_ring5":100000,"c_sword1":1200,"c_staff1":1200,"c_belt1":1200,"c_hand1":1200,"c_legs1":1200,"c_ring1":1200,"c_neck1":1200,"c_sword2":3200,"c_staff2":3200,"c_body2k":3200,"c_body2m":3200,"c_neck2":3200,"c_ring2":3200,"c_head2":3200,"c_sword3":8800,"c_staff3":8800,"c_head3":8800,"c_neck3":8800,"c_foot3":8800,"c_sword4":22000,"c_staff4":22000,"c_belt4":22000,"c_head5":100000,"c_hand5":100000,"c_body5k":100000,"c_body5m":100000,"c_ring5":100000,"g_bow1":1200,"g_bow2":3200,"g_bow3":8800,"g_bow4":22000,"g_blade1":1200,"g_blade2":3200,"g_blade3":8800,"g_blade4":22000,"c_bow1":1200,"c_bow2":3200,"c_bow3":8800,"c_bow4":22000,"c_blade1":1200,"c_blade2":3200,"c_blade3":8800,"c_blade4":22000,"w_sword1":50,"w_sword2":200,"w_staff1":50,"w_staff2":200,"w_bow1":50,"w_bow2":200,"w_blade1":50,"w_blade2":200,"w_head1":50,"w_head2":200,"w_body1":50,"w_body2":200,"w_hand1":50,"w_hand2":200,"w_legs1":50,"w_legs2":200,"w_foot1":50,"w_foot2":200,"w_belt1":50,"w_belt2":200,"g_sword1b":1200,"g_blade1b":1200,"g_body1":1200,"g_legs1":1200,"g_neck1":1200,"c_staff1b":1200,"c_bow1b":1200,"c_body1":1200,"c_head1":1200,"c_foot1":1200,"g_body2a":3200,"g_body2s":3200,"g_hand2":3200,"g_foot2":3200,"g_belt2":3200,"g_head2":3200,"c_body2a":3200,"c_body2s":3200,"c_hand2":3200,"c_foot2":3200,"c_belt2":3200,"c_legs2":3200,"g_body3k":8800,"g_body3m":8800,"g_legs3":8800,"g_hand3":8800,"g_head3":8800,"g_neck3":8800,"c_body3k":8800,"c_body3m":8800,"c_legs3":8800,"c_hand3":8800,"c_foot3b":8800,"c_belt3":8800,"c_ring3":8800,"g_hand4":22000,"g_foot4":22000,"g_ring4":22000,"c_body4":22000,"c_legs4":22000,"c_neck4":22000}},"tf":{"scroll":"tfscroll","price":100,"max":99,"sum":{"n":{"cur":"gold","cost":10000,"p":[85,14.5,0.5]},"h":{"cur":"dia","cost":100,"n10":1000,"p":[65,29,5.7,0.29,0.01]}},"forms":{"slime":{"q":0,"dg":"goblin"},"rabbit":{"q":0,"dg":"goblin"},"skel":{"q":0,"dg":"crypt"},"goblin":{"q":1,"dg":"goblin"},"archer":{"q":1,"dg":"goblin"},"ghoul":{"q":1,"dg":"crypt"},"warrior":{"q":2,"dg":"goblin"},"necro":{"q":2,"dg":"crypt"},"cguard":{"q":2,"dg":"crypt"},"gking":{"q":3,"dg":"goblin"},"warden":{"q":3,"dg":"crypt"},"glord":{"q":4,"dg":"goblin"},"lich":{"q":4,"dg":"crypt"}},"fuse":{"n":4,"up":[0.2,0.1,0.05,0.03],"fee":[100,300,1000,3000]},"sets":{"forest":{"name":"森林的住民","f":["slime","rabbit","goblin"],"b":{"hp":10}},"legion":{"name":"哥布林軍團","f":["goblin","archer","warrior","gking"],"b":{"atk":2}},"crypt":{"name":"亡骨墓穴","f":["skel","ghoul","necro","cguard"],"b":{"def":2}},"undead":{"name":"不死族","f":["skel","ghoul","necro","lich"],"b":{"crit":0.01}},"elite":{"name":"百戰精英","f":["warrior","necro","cguard"],"b":{"aspd":0.02}},"novice":{"name":"初心收藏家","f":["slime","rabbit","skel"],"b":{"spd":0.02}},"hunter":{"name":"遠征獵人","f":["rabbit","archer","ghoul","cguard"],"b":{"hp":10}},"boss":{"name":"王者的證明","f":["gking","warden","glord","lich"],"b":{"atk":3,"hp":20}}},"cap":{"hp":100,"atk":12,"def":8,"aspd":0.08,"spd":0.06,"crit":0.05}},"bless":{"sh":{"base":[2,3,5,8,12],"lv":[0,0,0,0,0,2,3,4,5,6,8,10,13,16,20]},"craft":{"st":5,"sh":10,"g":500,"max":99}},"gn":{"cv":146,"k":["g_sword1b","g_blade1b","g_body1","g_legs1","g_neck1","c_staff1b","c_bow1b","c_body1","c_head1","c_foot1","g_body2a","g_body2s","g_hand2","g_foot2","g_belt2","g_head2","c_body2a","c_body2s","c_hand2","c_foot2","c_belt2","c_legs2","g_body3k","g_body3m","g_legs3","g_hand3","g_head3","g_neck3","c_body3k","c_body3m","c_legs3","c_hand3","c_foot3b","c_belt3","c_ring3","g_hand4","g_foot4","g_ring4","c_body4","c_legs4","c_neck4"]}}'::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
insert into public.enh_items (k, kind) values
    ('g_sword1', 'weapon'),
    ('g_staff1', 'weapon'),
    ('g_head1', 'armor'),
    ('g_foot1', 'armor'),
    ('g_ring1', 'armor'),
    ('g_hand1', 'armor'),
    ('g_belt1', 'armor'),
    ('g_sword2', 'weapon'),
    ('g_staff2', 'weapon'),
    ('g_body2k', 'armor'),
    ('g_body2m', 'armor'),
    ('g_legs2', 'armor'),
    ('g_neck2', 'armor'),
    ('g_ring2', 'armor'),
    ('g_sword3', 'weapon'),
    ('g_staff3', 'weapon'),
    ('g_ring3', 'armor'),
    ('g_belt3', 'armor'),
    ('g_foot3', 'armor'),
    ('g_sword4', 'weapon'),
    ('g_staff4', 'weapon'),
    ('g_head4', 'armor'),
    ('g_hand5', 'armor'),
    ('g_neck5', 'armor'),
    ('g_legs5', 'armor'),
    ('g_ring5', 'armor'),
    ('c_sword1', 'weapon'),
    ('c_staff1', 'weapon'),
    ('c_belt1', 'armor'),
    ('c_hand1', 'armor'),
    ('c_legs1', 'armor'),
    ('c_ring1', 'armor'),
    ('c_neck1', 'armor'),
    ('c_sword2', 'weapon'),
    ('c_staff2', 'weapon'),
    ('c_body2k', 'armor'),
    ('c_body2m', 'armor'),
    ('c_neck2', 'armor'),
    ('c_ring2', 'armor'),
    ('c_head2', 'armor'),
    ('c_sword3', 'weapon'),
    ('c_staff3', 'weapon'),
    ('c_head3', 'armor'),
    ('c_neck3', 'armor'),
    ('c_foot3', 'armor'),
    ('c_sword4', 'weapon'),
    ('c_staff4', 'weapon'),
    ('c_belt4', 'armor'),
    ('c_head5', 'armor'),
    ('c_hand5', 'armor'),
    ('c_body5k', 'armor'),
    ('c_body5m', 'armor'),
    ('c_ring5', 'armor'),
    ('g_bow1', 'weapon'),
    ('g_bow2', 'weapon'),
    ('g_bow3', 'weapon'),
    ('g_bow4', 'weapon'),
    ('g_blade1', 'weapon'),
    ('g_blade2', 'weapon'),
    ('g_blade3', 'weapon'),
    ('g_blade4', 'weapon'),
    ('c_bow1', 'weapon'),
    ('c_bow2', 'weapon'),
    ('c_bow3', 'weapon'),
    ('c_bow4', 'weapon'),
    ('c_blade1', 'weapon'),
    ('c_blade2', 'weapon'),
    ('c_blade3', 'weapon'),
    ('c_blade4', 'weapon'),
    ('w_sword1', 'weapon'),
    ('w_sword2', 'weapon'),
    ('w_staff1', 'weapon'),
    ('w_staff2', 'weapon'),
    ('w_bow1', 'weapon'),
    ('w_bow2', 'weapon'),
    ('w_blade1', 'weapon'),
    ('w_blade2', 'weapon'),
    ('w_head1', 'armor'),
    ('w_head2', 'armor'),
    ('w_body1', 'armor'),
    ('w_body2', 'armor'),
    ('w_hand1', 'armor'),
    ('w_hand2', 'armor'),
    ('w_legs1', 'armor'),
    ('w_legs2', 'armor'),
    ('w_foot1', 'armor'),
    ('w_foot2', 'armor'),
    ('w_belt1', 'armor'),
    ('w_belt2', 'armor'),
    ('g_sword1b', 'weapon'),
    ('g_blade1b', 'weapon'),
    ('g_body1', 'armor'),
    ('g_legs1', 'armor'),
    ('g_neck1', 'armor'),
    ('c_staff1b', 'weapon'),
    ('c_bow1b', 'weapon'),
    ('c_body1', 'armor'),
    ('c_head1', 'armor'),
    ('c_foot1', 'armor'),
    ('g_body2a', 'armor'),
    ('g_body2s', 'armor'),
    ('g_hand2', 'armor'),
    ('g_foot2', 'armor'),
    ('g_belt2', 'armor'),
    ('g_head2', 'armor'),
    ('c_body2a', 'armor'),
    ('c_body2s', 'armor'),
    ('c_hand2', 'armor'),
    ('c_foot2', 'armor'),
    ('c_belt2', 'armor'),
    ('c_legs2', 'armor'),
    ('g_body3k', 'armor'),
    ('g_body3m', 'armor'),
    ('g_legs3', 'armor'),
    ('g_hand3', 'armor'),
    ('g_head3', 'armor'),
    ('g_neck3', 'armor'),
    ('c_body3k', 'armor'),
    ('c_body3m', 'armor'),
    ('c_legs3', 'armor'),
    ('c_hand3', 'armor'),
    ('c_foot3b', 'armor'),
    ('c_belt3', 'armor'),
    ('c_ring3', 'armor'),
    ('g_hand4', 'armor'),
    ('g_foot4', 'armor'),
    ('g_ring4', 'armor'),
    ('c_body4', 'armor'),
    ('c_legs4', 'armor'),
    ('c_neck4', 'armor')
    on conflict (k) do update set kind = excluded.kind;
select public._qlock() as qlock_saves;
insert into public.game_config (k, v) values ('obs_rel', jsonb_build_object('1.13.0', '{"v":"1.13.0","cv":148,"loot":20,"gn":{"cv":146,"n":41},"rules":{"pools":"dg.g2（品質機率 pe／pk／pl 與判定次數不變）","qmax":4},"watch":["品質產出","武器／防具／飾品比例","可穿比例","職業配裝","BOSS 專屬裝備與副本選擇","擺攤成交與價格","紅裝產出","戰鬥平衡","掉落光束效能"],"prev":{"1.12.0":{"cv":144,"at":"2026-12-10T10:04:19Z"}}}'::jsonb || jsonb_build_object('sql_at', now())))
    on conflict (k) do update set v = public.game_config.v || case when public.game_config.v ? '1.13.0' then '{}'::jsonb else excluded.v end, updated_at = now();
commit;
