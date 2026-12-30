-- 帳號刪除申請：第一步，查這個帳號在哪些資料表有資料（唯讀，不改任何東西）。SOP：營運部受理 → 工程部查證 → 創辦人核准 → 才執行第二步。
-- 用法：把下面的 00000000-… 換成帳號 ID，在 Supabase SQL Editor 執行。換過的檔案不要存回倉庫（公開倉庫）。結果含角色名稱，只給承辦人看。
begin transaction read only;
do $$
declare u constant uuid := '00000000-0000-0000-0000-000000000000'; x record; n bigint; o jsonb := '[]'; p record;
begin
    select f.name, f.role, f.banned, left(to_jsonb(a) ->> 'created_at', 10) as made, left(to_jsonb(a) ->> 'last_sign_in_at', 10) as seen, coalesce(a.email, '') = '' as guest into p from auth.users a left join public.profiles f on f.id = a.id where a.id = u;
    if not found then raise exception '找不到這個帳號'; end if;
    o := jsonb_build_array(jsonb_build_object('t', '（帳號）', 'n', 1, 'how', concat_ws('・', '角色 ' || coalesce(p.name, '（沒有角色）'), '身分 ' || coalesce(p.role, '—'), case when p.guest then '訪客' else 'Google' end, case when p.banned then '停權中' end, '建立 ' || p.made, '最後登入 ' || p.seen)));
    for x in select c.relname t, a.attname c, exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'f' and k.confdeltype = 'c' and k.conkey = array[a.attnum] and k.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass)) cas
               from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.atttypid = 'uuid'::regtype where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by 1, 2 loop
        execute format('select count(*) from public.%I where %I = $1', x.t, x.c) into n using u;
        if n > 0 then o := o || jsonb_build_object('t', x.t || '.' || x.c, 'n', n, 'how', case when x.cas then '跟著帳號一起刪除' else '不會自動刪除' end); end if;
    end loop;
    select count(*) into n from public.stalls s where s.user_id = u and s.closed_at is null; if n > 0 then o := o || jsonb_build_object('t', '⚠ 還開著的攤位', 'n', n, 'how', '先請玩家收攤，或等到期'); end if;
    select count(*) into n from public.trades t where u in (t.a, t.b) and t.st in ('ask', 'open'); if n > 0 then o := o || jsonb_build_object('t', '⚠ 還沒結束的交易', 'n', n, 'how', '先取消或等逾時'); end if;
    select count(*) into n from public.voice_reports r where u in (r.reporter, r.target) and r.state = 'open'; if n > 0 then o := o || jsonb_build_object('t', '⚠ 還沒處理的檢舉', 'n', n, 'how', '刪除帳號會一起刪掉檢舉與證據，先結案或另存'); end if;
    for x in select distinct q.nm t from public.audit_log a, lateral (values (a.detail ->> 'from'), (a.detail ->> 'to'), (a.detail ->> 'name')) q(nm) where a.target = u and a.action in ('claim_name', 'rename', 'rename_item') and q.nm is not null and q.nm is distinct from p.name order by 1 loop
        o := o || jsonb_build_object('t', '用過的舊名稱：' || x.t, 'n', 1, 'how', '第二步會一併找出還有哪些紀錄寫著它');
    end loop;
    perform set_config('ol.del', o::text, true);
end $$;
select r ->> 't' as 資料, (r ->> 'n')::bigint as 筆數, r ->> 'how' as 處理方式 from jsonb_array_elements(current_setting('ol.del')::jsonb) r;
commit;
