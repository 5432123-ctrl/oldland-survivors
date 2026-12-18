-- T-I09 新手階段禮包 Beta 手機驗收：把「指定角色名的新建帳號」設成驗收帳號，並設定它目前職業的 JOB 等級。
-- 在 OLDLAND Survivors 專用 Supabase 專案（odnhsczwyzajolgubmgg，內測服＋Beta 共用）的 SQL Editor 整份執行。
-- 只改這一個帳號：role 設成 tester（原本是 player 才改）、加進 game_config 'nbpack' 的 only 清單、存檔的 JOB 等級。
-- 找帳號的條件：角色名完全相同、48 小時內建立、role 是 player 或 tester、已經建好角色；找不到或不只一個就整份不做。
-- 執行前：手機上的遊戲先「返回標題」或關掉（存檔版本會 +1，遊戲重新進入時讀伺服器的存檔）。
-- 用法：改下面 nm（角色名）與 lv（JOB 等級，1～99）兩個值。第一次用 lv 1；要驗收 Lv 5／10／15／20 時改 lv 再執行一次。
-- 清理：supabase/nbpack-qa-cleanup.sql。
begin;
select set_config('ol.reason', 'T-I09 Beta 手機驗收帳號設定（nbpack-qa.sql）', true);
create temp table _qa_arg on commit drop as select '手機禮包'::text as nm, 1::integer as lv;
create temp table _qa on commit drop as
    select p.id from public.profiles p, _qa_arg a
    where p.name = a.nm and p.created_at > now() - interval '48 hours' and p.role in ('player', 'tester')
      and exists (select 1 from public.saves s where s.user_id = p.id and jsonb_typeof(s.data -> 'job') = 'object' and s.data ? 'cls');
do $$ begin
    if (select count(*) from _qa) <> 1 then raise exception '找不到唯一的驗收帳號：角色名要完全相同、48 小時內建立、已建好角色（找到 % 個）', (select count(*) from _qa); end if;
    if (select lv from _qa_arg) not between 1 and 99 then raise exception 'lv 要在 1～99'; end if;
end $$;
update public.profiles set role = 'tester' where id = (select id from _qa) and role = 'player';
update public.game_config set v = jsonb_set(v, '{only}', coalesce(v -> 'only', '[]'::jsonb) || to_jsonb((select id::text from _qa)))
    where k = 'nbpack' and not (coalesce(v -> 'only', '[]'::jsonb) ? (select id::text from _qa));
update public.saves s set data = jsonb_set(s.data, array['job', s.data ->> 'cls'], coalesce(s.data -> 'job' -> (s.data ->> 'cls'), '{}'::jsonb) || jsonb_build_object('lv', a.lv)), rev = s.rev + 1
    from _qa_arg a
    where s.user_id = (select id from _qa) and coalesce((s.data -> 'job' -> (s.data ->> 'cls') ->> 'lv')::integer, 1) <> a.lv;
select p.name, p.role, s.data ->> 'cls' as cls, s.data -> 'job' -> (s.data ->> 'cls') ->> 'lv' as job_lv, s.rev,
       (select v -> 'only' ? p.id::text from public.game_config where k = 'nbpack') as in_only,
       (select jsonb_agg(l.stage order by l.stage) from public.nbpack_log l where l.user_id = p.id) as claimed
    from public.profiles p join public.saves s on s.user_id = p.id where p.id = (select id from _qa);
commit;
