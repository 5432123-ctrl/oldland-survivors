// v1.16.0 正式發布前：Beta 測試期間的新裝備（CFG.kn.k（王城裝備））盤點與清除。產生兩個檔：
//   supabase/castle-beta-audit-readonly.sql  唯讀盤點：各存放位置的件數（依帳號角色彙總，不列玩家）、衍生資源（精華、金幣、擺攤、信件）有沒有流出
//   supabase/castle-beta-purge.sql           清除：把這 31 種代碼的實體從所有存放位置拿掉，先備份到 bak_v1160_testgear，留 asset_log（ev 'gone'）
//   node tools/gen-castle-purge.mjs
// 只認代碼完全相同的 31 種新裝備；正式設定（loot）在發布前沒有這些代碼，一般玩家不可能合法持有，所以不會誤刪正式裝備或其他資產。
// 清除要在「正式發布的同一個交易、更新掉落設定之前」執行（正式設定已有 dg.castle 時自動跳過）（之後才能讓新裝備合法掉落）；只有經營者說要發布時才套用。tools/test-gear-purge.mjs 驗證。
import fs from 'node:fs'
import '../src/loot.js'
const K = globalThis.OL_LOOT.CFG.kn.k
const arr = `array[${K.map((k) => `'${k}'`).join(', ')}]::text[]`
const audit = `-- v1.16.0 Beta 測試裝備盤點（唯讀；由 tools/gen-castle-purge.mjs 產生）。只彙總件數，依角色（player／tester／gm）分組，不列出玩家。
-- 正常結果：player 全部是 0；衍生資源（賣出金幣、擺攤、破碎精華、寄給一般玩家）全部是 0。
with keys as (select unnest(${arr}) k),
role_of as (select p.id, coalesce(p.role, 'player') r from public.profiles p),
inst as (
    select s.user_id, 'bag' loc, x from public.saves s, jsonb_array_elements(case when jsonb_typeof(s.data -> 'bag') = 'array' then s.data -> 'bag' else '[]' end) x
    union all select s.user_id, 'eq', x from public.saves s, jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}' end) e(kk, x)
    union all select s.user_id, 'box', x from public.saves s, jsonb_array_elements(case when jsonb_typeof(s.data -> 'box') = 'array' then s.data -> 'box' else '[]' end) x
    union all select s.user_id, 'wh', x from public.saves s, jsonb_array_elements(case when jsonb_typeof(s.data -> 'wh') = 'array' then s.data -> 'wh' else '[]' end) x
    union all select b.user_id, 'backup', x from public.save_backups b, lateral (
        select x from jsonb_array_elements(case when jsonb_typeof(b.data -> 'bag') = 'array' then b.data -> 'bag' else '[]' end) x
        union all select x from jsonb_each(case when jsonb_typeof(b.data -> 'eq') = 'object' then b.data -> 'eq' else '{}' end) e(kk, x)
        union all select x from jsonb_array_elements(case when jsonb_typeof(b.data -> 'box') = 'array' then b.data -> 'box' else '[]' end) x
        union all select x from jsonb_array_elements(case when jsonb_typeof(b.data -> 'wh') = 'array' then b.data -> 'wh' else '[]' end) x) t
    union all select m.user_id, 'mail', x from public.mails m, jsonb_array_elements(m.items) x where m.claimed_at is null and m.deleted_at is null
    union all select r.user_id, 'run', jsonb_build_object('k', x ->> 0) from public.runs r, jsonb_array_elements(r.loot) x where r.settled_at is null
    union all select r.user_id, 'board', jsonb_build_object('k', x ->> 0) from public.runs r, jsonb_array_elements(coalesce(r.board, '[]')) x where r.settled_at is null
    union all select si.seller, 'stall', jsonb_build_object('k', si.k) from public.stall_items si where si.state = 'on'
    union all select ri.user_id, 'recall', jsonb_build_object('k', ri.k) from public.recall_items ri
)
select 'holdings' sec, i.loc, coalesce(ro.r, 'player') role, count(*) n, count(distinct i.user_id) users, max(coalesce((i.x ->> 'e')::numeric::int, 0)) max_e,
       count(*) filter (where coalesce((i.x ->> 'e')::numeric, 0) > 0) enhanced
    from inst i join keys on keys.k = i.x ->> 'k' left join role_of ro on ro.id = i.user_id group by 1, 2, 3
union all
select 'leak:' || a.ev, a.env, coalesce(a.role, 'player'), count(*), count(distinct a.user_id), null, null from public.asset_log a join keys on keys.k = a.k
    where a.ev in ('sell', 'stall_on', 'stall_sold', 'stall_buy', 'mail', 'supply') group by 1, 2, 3
union all
select 'enh:' || b.ev || ':' || coalesce(b.mode, ''), b.env, coalesce(b.role, 'player'), count(*), count(distinct b.user_id), sum(b.sh)::int, sum(b.st)::int from public.bless_log b join keys on keys.k = b.k group by 1, 2, 3
order by 1, 2, 3;
`
const purge = `-- v1.16.0 Beta 測試裝備清除（由 tools/gen-castle-purge.mjs 產生，請勿手動修改）。⚠ 只在經營者決定正式發布時、正式設定更新之前執行。
-- 範圍：只拿掉代碼完全相同的 31 種新裝備的實體（存檔的背包／裝備欄／暫存箱／倉庫、存檔備份、未領取的信件附件、未結算場次的戰利品，討伐寶箱盤面改成強化石）。
--   其他裝備、道具、金幣、強化石一律不動。被拿掉的實體先完整備份到 bak_v1160_testgear（可以逐件還原），並在 asset_log 記 ev 'gone'。
--   動到的存檔 rev +1：還開著舊畫面的用戶端存檔會被當成過期（stale）重新讀取，不會把裝備寫回去（伺服器也不收不存在的實體）。
--   擺攤中或回收案件裡如果有新裝備，整個交易中止（要先人工處理；Beta 期間賣價 0，正常不會發生）。可以重複執行。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.16.0 發布前：清除 Beta 測試期間的新裝備', true);
create table if not exists public.bak_v1160_testgear (id bigint generated always as identity primary key, at timestamptz not null default now(), user_id uuid not null, loc text not null, ref text, item jsonb not null);
alter table public.bak_v1160_testgear enable row level security;
revoke all on public.bak_v1160_testgear from anon, authenticated;
do $$
declare
    ks text[] := ${arr};
    r record;
    d jsonb; nb jsonb; ne jsonb; nx jsonb; nw jsonb; gone jsonb;
begin
    -- 正式設定已經有王城（dg.castle）＝已正式發布，這些裝備是玩家的合法資產：一律不清除（重複執行發布檔也安全）
    if exists (select 1 from public.game_config g where g.k = 'loot' and g.v -> 'dg' ? 'castle') then raise notice '已正式發布（loot 有 dg.castle），不清除'; return; end if;
    if exists (select 1 from public.stall_items where state = 'on' and k = any (ks)) then raise exception '擺攤中有測試裝備，請先人工收攤'; end if;
    if exists (select 1 from public.recall_items where k = any (ks)) then raise exception '回收案件裡有測試裝備，請先人工處理'; end if;
    -- 1. 存檔
    for r in select s.user_id, s.data from public.saves s where exists (select 1 from public._inv_all(s.data) t(x) where t.x ->> 'k' = any (ks)) for update loop
        d := r.data;
        select jsonb_agg(case when jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks) then 'null'::jsonb else x end order by i) into nb from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]' end) with ordinality t(x, i);
        select coalesce(jsonb_object_agg(kk, x), '{}') into ne from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}' end) e(kk, x) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        select coalesce(jsonb_agg(x order by i), '[]') into nx from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]' end) with ordinality t(x, i) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        select coalesce(jsonb_agg(x order by i), '[]') into nw from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]' end) with ordinality t(x, i) where not (jsonb_typeof(x) = 'object' and x ->> 'k' = any (ks));
        insert into public.bak_v1160_testgear (user_id, loc, item) select r.user_id, 'save', t.x from public._inv_all(d) t(x) where t.x ->> 'k' = any (ks);
        insert into public.asset_log (user_id, ev, k, u, q, e, env, role, ref)
            select r.user_id, 'gone', t.x ->> 'k', (t.x ->> 'u')::numeric::integer, (select (g.v -> 'items' -> (t.x ->> 'k') ->> 'q')::smallint from public.game_config g where g.k = 'loot_beta'),
                   coalesce((t.x ->> 'e')::numeric::integer, 0), 'beta', (select p.role from public.profiles p where p.id = r.user_id), '{"why": "v1.16.0 Beta 測試裝備清除"}'::jsonb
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
        insert into public.bak_v1160_testgear (user_id, loc, ref, item) select r.user_id, 'backup', r.id::text, t.x from public._inv_all(d) t(x) where t.x ->> 'k' = any (ks);
        if d ? 'bag' and jsonb_typeof(d -> 'bag') = 'array' then d := jsonb_set(d, '{bag}', coalesce(nb, '[]')); end if;
        if d ? 'eq' then d := jsonb_set(d, '{eq}', ne); end if;
        if d ? 'box' then d := jsonb_set(d, '{box}', nx); end if;
        if d ? 'wh' then d := jsonb_set(d, '{wh}', nw); end if;
        update public.save_backups set data = d where id = r.id;
    end loop;
    -- 3. 未領取的信件：只拿掉新裝備的附件，其他附件保留
    for r in select m.id, m.user_id, m.items from public.mails m where m.claimed_at is null and m.deleted_at is null and exists (select 1 from jsonb_array_elements(m.items) x where x ->> 'k' = any (ks)) for update loop
        insert into public.bak_v1160_testgear (user_id, loc, ref, item) select r.user_id, 'mail', r.id::text, x from jsonb_array_elements(r.items) x where x ->> 'k' = any (ks);
        update public.mails set items = (select coalesce(jsonb_agg(x order by i), '[]') from jsonb_array_elements(r.items) with ordinality t(x, i) where not (x ->> 'k' = any (ks))) where id = r.id;
    end loop;
    -- 4. 未結算的場次：戰利品拿掉新裝備；討伐寶箱盤面的新裝備格改成 1 顆強化石（格數與機率不變）
    for r in select x.id, x.user_id, x.loot, x.board from public.runs x where x.settled_at is null
             and (exists (select 1 from jsonb_array_elements(x.loot) l where l ->> 0 = any (ks)) or exists (select 1 from jsonb_array_elements(coalesce(x.board, '[]')) b where b ->> 0 = any (ks))) for update loop
        insert into public.bak_v1160_testgear (user_id, loc, ref, item) select r.user_id, 'run', r.id::text, l from jsonb_array_elements(r.loot) l where l ->> 0 = any (ks)
            union all select r.user_id, 'board', r.id::text, b from jsonb_array_elements(coalesce(r.board, '[]')) b where b ->> 0 = any (ks);
        update public.runs set loot = (select coalesce(jsonb_agg(l order by i), '[]') from jsonb_array_elements(r.loot) with ordinality t(l, i) where not (l ->> 0 = any (ks))),
            board = case when r.board is null then null else (select jsonb_agg(case when b ->> 0 = any (ks) then jsonb_set(jsonb_set(b, '{0}', '"stone"'), '{1}', '1') else b end order by i) from jsonb_array_elements(r.board) with ordinality t(b, i)) end
            where id = r.id;
    end loop;
end $$;
select loc, count(*) n, count(distinct user_id) users from public.bak_v1160_testgear group by loc order by loc;
commit;
`
fs.writeFileSync(new URL('../supabase/castle-beta-audit-readonly.sql', import.meta.url), audit)
fs.writeFileSync(new URL('../supabase/castle-beta-purge.sql', import.meta.url), purge)
console.log('keys', K.length, 'audit', audit.length, 'purge', purge.length)
