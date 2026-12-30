-- 帳號刪除申請：第二步，執行刪除。無法復原（只能從備份找回）。創辦人核准這一件之後才可以執行；一次一個帳號。
--   先由 GM 把帳號停權（鎖住帳號，不是處分），做一份備份，再填三個值：帳號 ID、第一步看到的角色名稱（沒有角色填空字串）、案件編號。換過的檔案不要存回倉庫。
-- 做的事：登入帳號與跟著它的資料全部刪除；排行榜紀錄刪除；全服首殺保留名次；其他紀錄裡的角色名稱改成「已刪除玩家」、信箱清空。
-- 會留下（只剩帳號代碼，沒有名稱與信箱）：裝備履歷、鑽石與資源收支、每日遊玩統計、擺攤與交易、強化／祝福／招魂紀錄、場次封存、異常與操作紀錄。操作紀錄的內容若曾寫入名稱，會列在結果裡，由承辦人判斷。
begin;
do $$
declare
    u    constant uuid := '00000000-0000-0000-0000-000000000000';
    nm   constant text := '在這裡填角色名稱';
    kase constant text := '在這裡填案件編號';
    gone constant text := '已刪除玩家';
    old text[]; p record; n bigint; o jsonb := '{}'; t text; c text; pair text[];
begin
    if kase !~ '^[A-Z]{2,6}-[0-9]{8}-[0-9]{2,3}$' then raise exception '案件編號格式不對（例：DEL-20270105-01）：什麼都沒有改'; end if;
    select f.name, f.role, f.banned, lower(nullif(a.email, '')) as mail into p from auth.users a left join public.profiles f on f.id = a.id where a.id = u for update of a;
    if not found then raise exception '找不到這個帳號：什麼都沒有改'; end if;
    if coalesce(p.name, '') <> nm then raise exception '角色名稱不符：什麼都沒有改'; end if;
    if coalesce(p.role, 'player') <> 'player' then raise exception '這是營運或測試帳號：什麼都沒有改'; end if;
    if exists (select 1 from public.stalls s where s.user_id = u and s.closed_at is null) then raise exception '還有開著的攤位，先收攤：什麼都沒有改'; end if;
    if exists (select 1 from public.trades x where u in (x.a, x.b) and x.st in ('ask', 'open')) then raise exception '還有沒結束的交易，先取消或等逾時：什麼都沒有改'; end if;
    if p.banned is false then raise exception '先由 GM 停權鎖住帳號，刪除時才不會還在遊戲中：什麼都沒有改'; end if;
    select coalesce(array_agg(distinct q.nm), '{}') into old from public.audit_log a, lateral (values (nm), (a.detail ->> 'from'), (a.detail ->> 'to'), (a.detail ->> 'name')) q(nm) where a.target = u and a.action in ('claim_name', 'rename', 'rename_item') and char_length(q.nm) > 1; -- 用過的每一個名稱
    if char_length(nm) > 1 and not nm = any (old) then old := old || nm; end if;
    perform set_config('ol.actor', 'tool', true), set_config('ol.reason', '帳號刪除申請 ' || kase, true);
    -- 玩家看得到的排行：整筆刪除
    foreach t in array array['rank_board', 'rank_rec', 'job_rank'] loop
        execute format('delete from public.%I where user_id = $1', t) using u; get diagnostics n = row_count; if n > 0 then o := o || jsonb_build_object(t || ' 刪除', n); end if;
    end loop;
    -- 留下的紀錄：名稱改掉（資料表、帳號欄位、名稱欄位）
    foreach pair slice 1 in array array[['dg_sfirst', 'user_id', 'name'], ['stalls', 'user_id', 'owner'], ['stalls', 'user_id', 'name'], ['raid_members', 'user_id', 'name'], ['mail_batches', 'target_user', 'target_name'], ['trades', 'a', 'an'], ['trades', 'b', 'bn']] loop
        execute format('update public.%I set %I = $2 where %I = $1 and %I is distinct from $2', pair[1], pair[3], pair[2], pair[3]) using u, gone; get diagnostics n = row_count; if n > 0 then o := o || jsonb_build_object(pair[1] || '.' || pair[3] || ' 去名稱', n); end if;
    end loop;
    update public.cbt_roster set email = null where user_id = u and email is not null;
    delete from public.world_bc where user_id = u; -- 全服廣播的暫存，內容有名稱
    delete from auth.users where id = u;
    if exists (select 1 from auth.users where id = u) or exists (select 1 from public.profiles where id = u) or exists (select 1 from public.saves where user_id = u) then raise exception '帳號沒有刪乾淨：整筆取消'; end if;
    -- 核對：還有哪些表的內容出現這個信箱（必須沒有）或用過的名稱（可能是別人的同名內容，由承辦人判斷）
    for t in select r.relname from pg_class r where r.relnamespace = 'public'::regnamespace and r.relkind = 'r' order by 1 loop
        if p.mail is not null then execute format('select count(*) from public.%I x where strpos(lower(x::text), $1) > 0', t) into n using p.mail; if n > 0 then raise exception '% 還有這個信箱：整筆取消', t; end if; end if;
        if cardinality(old) > 0 then execute format('select count(*) from public.%I x where exists (select 1 from unnest($1) q(nm) where strpos(x::text, q.nm) > 0)', t) into n using old; if n > 0 then o := o || jsonb_build_object(t || ' 仍出現名稱（含舊名稱）', n); end if; end if;
    end loop;
    insert into public.audit_log (action, target, detail) values ('account_delete', u, jsonb_build_object('case', kase, 'done', o));
    perform set_config('ol.del', o::text, true);
end $$;
select key as 處理, value as 筆數 from jsonb_each(current_setting('ol.del')::jsonb) order by 1;
commit;
