-- 資產守恆（patch-keep）套用前的備份：玩家存檔整份＋將被替換的兩個函式（save_put、_save_track）的現行定義。
-- 放在獨立的 bak_keep schema（不在 API 公開的 public 底下）；可重複執行（已經有就不再覆蓋，保留第一次的快照）。
begin;
create schema if not exists bak_keep;
revoke all on schema bak_keep from public, anon, authenticated;
do $$ begin
    if to_regclass('bak_keep.saves') is null then
        create table bak_keep.saves as table public.saves;
    end if;
    if to_regclass('bak_keep.fns') is null then
        create table bak_keep.fns as
            select p.proname, pg_get_functiondef(p.oid) as def, md5(replace(p.prosrc, chr(13), '')) as src_md5, now() as at
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('save_put', '_save_track');
    end if;
end $$;
commit;
select (select count(*) from bak_keep.saves) as saves, (select count(*) from public.saves) as live,
       (select string_agg(proname || ':' || src_md5, ', ' order by proname) from bak_keep.fns) as fns;
