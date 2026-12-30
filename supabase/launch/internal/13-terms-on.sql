-- 內測服＋Beta：打開條款同意（T-TERMS）。先套 12-terms.sql、兩站頁面都換成 ?v=386、官網 terms.html 與 rules.html 打得開之後才執行。可以重複執行。
-- 同時把兩站的最低頁面版本提高到 386：舊頁面沒有同意視窗，會讓玩家卡在「暫時不能使用」。
-- 關閉：update public.game_config set v = jsonb_set(v, '{on}', '{}') where k = 'terms';
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '打開條款同意（內測服、Beta）', true);
do $$
begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if to_regclass('public.terms_ok') is null then raise exception '先套 12-terms.sql'; end if;
    update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"}}'::jsonb, updated_at = now() where k = 'terms';
    update public.game_config g set v = jsonb_set(g.v, '{minv}', jsonb_build_object('prod', greatest(coalesce((g.v #>> '{minv,prod}')::integer, 0), 386), 'beta', greatest(coalesce((g.v #>> '{minv,beta}')::integer, 0), 386))), updated_at = now() where g.k = 'seat';
end $$;
commit;
select k, v from public.game_config where k in ('terms', 'seat') order by k;
