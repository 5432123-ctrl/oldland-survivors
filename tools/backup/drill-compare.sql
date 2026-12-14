-- 災難復原演練的一致性比對（唯讀）。同一段在「演練環境」與「正式服 SQL Editor」各跑一次，逐行比對雜湊。
-- :cut ＝ 備份開始的時間（UTC）。存檔、信件只比對這個時間之前就沒再變過的（之後玩家照常遊玩，會變是正常的）。
-- 輸出：項目|雜湊|筆數；不含任何玩家資料本身。
-- search_path 固定，政策條件裡的 auth.uid() 兩邊才會印成一樣的文字。
set search_path = public;
select 'functions_acl|' || md5(string_agg(p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, '-') || ' ' || p.prosecdef::text || ' ' || md5(p.prosrc), E'\n' order by p.oid::regprocedure::text)) || '|' || count(*)
  from pg_proc p where p.pronamespace = 'public'::regnamespace
union all
select 'tables_acl_rls|' || md5(string_agg(c.relname || ' ' || coalesce(c.relacl::text, '-') || ' ' || c.relrowsecurity::text, E'\n' order by c.relname)) || '|' || count(*)
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v')
union all
select 'policies|' || coalesce(md5(string_agg(p.tablename || ' ' || p.policyname || ' ' || array_to_string(p.roles, ',') || ' ' || p.cmd || ' ' || coalesce(p.qual, '') || ' ' || coalesce(p.with_check, ''), E'\n' order by p.tablename, p.policyname)), '-') || '|' || count(*)
  from pg_policies p where p.schemaname = 'public'
union all
select 'game_config|' || md5(string_agg(g.k || ' ' || g.v::text, E'\n' order by g.k)) || '|' || count(*) from public.game_config g
union all
select 'saves_before_cut|' || md5(string_agg(s.user_id::text || ' ' || s.rev || ' ' || md5(s.data::text), E'\n' order by s.user_id)) || '|' || count(*)
  from public.saves s where s.updated_at < :'cut'::timestamptz
union all
select 'profiles|' || md5(string_agg(p.id::text || ' ' || coalesce(p.name, '') || ' ' || p.role || ' ' || p.banned::text, E'\n' order by p.id)) || '|' || count(*)
  from public.profiles p where p.created_at < :'cut'::timestamptz
union all
select 'auth_users|' || md5(string_agg(u.id::text || ' ' || coalesce(u.is_anonymous::text, '') || ' ' || coalesce(u.created_at::text, ''), E'\n' order by u.id)) || '|' || count(*)
  from auth.users u where u.created_at < :'cut'::timestamptz
union all
select 'auth_identities|' || md5(string_agg(i.provider || ' ' || i.provider_id || ' ' || i.user_id::text, E'\n' order by i.provider, i.provider_id)) || '|' || count(*)
  from auth.identities i where i.created_at < :'cut'::timestamptz
union all
select 'mails_before_cut|' || coalesce(md5(string_agg(m.id::text || ' ' || md5(to_jsonb(m)::text), E'\n' order by m.id)), '-') || '|' || count(*)
  from public.mails m where m.created_at < :'cut'::timestamptz and greatest(m.read_at, m.claimed_at, m.deleted_at, m.expired_at, m.created_at) < :'cut'::timestamptz
union all
select 'stalls|' || coalesce(md5(string_agg(s.id::text || ' ' || s.user_id::text || ' ' || coalesce(s.name, '') || ' ' || s.opened_at::text, E'\n' order by s.id)), '-') || '|' || count(*)
  from public.stalls s where s.opened_at < :'cut'::timestamptz
union all
select 'raid_rooms|' || coalesce(md5(string_agg(r.id::text, E'\n' order by r.id)), '-') || '|' || count(*)
  from public.raid_rooms r where r.created_at < :'cut'::timestamptz;
