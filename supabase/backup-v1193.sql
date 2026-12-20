-- v1.19.3（單一操作權，T-A32～T-A35）發布前的資料庫備份：
--   1. public 底下所有資料表各複製一份到 bak_v1193（不在 API 公開的 schema；開 RLS、撤銷權限）——含結構與資料（存檔、裝備、金幣、鑽石、場次、操作權紀錄）
--   2. 所有 public 函式的完整定義存進 bak_v1193.fn_defs，連同權限（proacl）。
-- 內測服＋Beta：patch-seat.sql 已在 Beta 驗證期間套用，這份是開放正式站（release-1193.sql）之前的快照。
-- 公開測試服：在套用 patch-seat.sql 之前執行。
-- 可重複執行（已經有的表不覆蓋，保留第一次的快照）。最後回傳比對用的摘要。
begin;
create schema if not exists bak_v1193;
revoke all on schema bak_v1193 from public, anon, authenticated;
do $$
declare t record;
begin
    for t in select tablename from pg_tables where schemaname = 'public' order by tablename loop
        if to_regclass('bak_v1193.' || quote_ident(t.tablename)) is null then
            execute format('create table bak_v1193.%I as table public.%I', t.tablename, t.tablename);
            execute format('alter table bak_v1193.%I enable row level security', t.tablename);
            execute format('revoke all on bak_v1193.%I from public, anon, authenticated', t.tablename);
        end if;
    end loop;
    if to_regclass('bak_v1193.fn_defs') is null then
        create table bak_v1193.fn_defs as
            select p.oid::regprocedure::text as sig, pg_get_functiondef(p.oid) as def, p.proacl::text as acl, now() as taken_at
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.prokind = 'f';
        alter table bak_v1193.fn_defs enable row level security;
        revoke all on bak_v1193.fn_defs from public, anon, authenticated;
    end if;
end $$;
commit;
select (select count(*) from pg_tables where schemaname = 'bak_v1193') as tables,
       (select count(*) from bak_v1193.fn_defs) as fn_defs,
       (select count(*) from bak_v1193.saves) as saves_bak, (select count(*) from public.saves) as saves_live,
       (select md5(string_agg(user_id::text || md5(data::text), ',' order by user_id)) from bak_v1193.saves) as md5_bak,
       (select md5(string_agg(user_id::text || md5(data::text), ',' order by user_id)) from public.saves) as md5_live;
