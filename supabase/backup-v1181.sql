-- v1.18.1 正式發布（loot.sql 新手禮包、release-1181.sql）前的正式資料庫備份：public 底下所有資料表各複製一份到 bak_v1181（不在 API 公開的 schema；開 RLS、撤銷權限）。
-- 可重複執行（已經有的表不覆蓋，保留第一次的快照）。最後回傳比對用的摘要。
begin;
create schema if not exists bak_v1181;
revoke all on schema bak_v1181 from public, anon, authenticated;
do $$
declare t record;
begin
    for t in select tablename from pg_tables where schemaname = 'public' order by tablename loop
        if to_regclass('bak_v1181.' || quote_ident(t.tablename)) is null then
            execute format('create table bak_v1181.%I as table public.%I', t.tablename, t.tablename);
            execute format('alter table bak_v1181.%I enable row level security', t.tablename);
            execute format('revoke all on bak_v1181.%I from public, anon, authenticated', t.tablename);
        end if;
    end loop;
end $$;
commit;
select (select count(*) from pg_tables where schemaname = 'bak_v1181') as tables,
       (select count(*) from bak_v1181.saves) as saves_bak, (select count(*) from public.saves) as saves_live,
       (select md5(string_agg(user_id::text || md5(data::text), ',' order by user_id)) from bak_v1181.saves) as md5_bak,
       (select md5(string_agg(user_id::text || md5(data::text), ',' order by user_id)) from public.saves) as md5_live;
