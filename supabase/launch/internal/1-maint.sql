-- 內測服＋Beta 共用資料庫（odnhsczwyzajolgubmgg）升級到候選版：第 1 步，兩站進入停機維護。公開測試服會停下來。
-- 整個順序：1-maint → schema.sql（tools/split-sql.mjs 分段）→ loot.sql → cfg-a、b、c、d、e、n → 2-open → 部署頁面 → 3-end。
begin;
do $$ begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if exists (select 1 from public.restarts r where r.cancelled_at is null and r.maint_eta is not null and r.ended_at is null) then raise exception '已經在維護中（或已排定維護）：停止'; end if;
    insert into public.restarts (ch, at, reason, msg, min_v, lock_s, maint_eta)
        select c, now(), '版本更新：正式開服候選版', '正在更新到新版本，完成後重新整理就能繼續遊戲。角色、裝備與進度都會保留。', 0, 0, now() + interval '60 minutes' from unnest(array['prod', 'beta']) c;
    insert into public.audit_log (actor, action, detail) values (null, 'maint_tool', jsonb_build_object('why', '候選版升級'));
end $$;
commit;
select id, ch, at, maint_eta from public.restarts where ended_at is null and maint_eta is not null and cancelled_at is null order by id;
