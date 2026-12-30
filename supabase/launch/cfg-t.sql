-- 開服設定：條款同意（T-TERMS，2026-12-30）——公開測試服（play.oldland.tw）的資料庫。可以重複執行。
-- 重置之後、cfg-z-open.sql 之前執行；線上的頁面要是有同意視窗的版本（2026-12-30 傍晚以後重做的 ?v=387、?v=388），否則玩家會進不了遊戲；解除維護時最低版本填 388。
-- 版本日期要和官網 terms.html、rules.html、privacy.html 上寫的一致。以後一般改版只改 v；依法需要重新同意時才一起提高 req。
-- 緊急關閉：update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = 'terms';（已經存的同意紀錄不受影響）
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '開服設定：條款同意（cfg-t）', true);
do $$
begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') is distinct from 'OLDLAND 公開測試服' then raise exception '這不是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if not exists (select 1 from public.game_config g where g.k = 'site' and g.v = '"single"'::jsonb) then raise exception '公開測試服沒有設定 site = single（不能相信用戶端回報的站別）：停止，什麼都沒有改'; end if;
    if to_regclass('public.terms_ok') is null then raise exception '還沒有條款同意的資料表：先套新版 schema.sql'; end if;
    update public.game_config set v = '{"on":{"prod":"all"},"v":{"t":"2026-12-31","r":"2026-12-31","p":"2026-12-31"},"req":{"t":"2026-12-31","r":"2026-12-31"}}'::jsonb, updated_at = now()
     where k = 'terms' and v is distinct from '{"on":{"prod":"all"},"v":{"t":"2026-12-31","r":"2026-12-31","p":"2026-12-31"},"req":{"t":"2026-12-31","r":"2026-12-31"}}'::jsonb;
    if (select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'terms') is distinct from 'all' then raise exception '缺少設定 terms：先套新版 schema.sql'; end if;
end $$;
commit;
select v as terms from public.game_config where k = 'terms';
