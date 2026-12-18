-- T-I09 新手階段禮包 Beta 驗收結束後的清理：驗收帳號不能再領禮包、不能再進遊戲；紀錄全部保留。
-- 在 OLDLAND Survivors 專用 Supabase 專案（odnhsczwyzajolgubmgg）的 SQL Editor 整份執行（可重複執行）。
-- 做的事：
--   1. 把驗收帳號從 game_config 'nbpack' 的 only 清單拿掉（only 清單變空＝Beta 上沒有人能領；要開放給所有測試帳號再另外拿掉 only）。
--   2. 驗收帳號停權（profiles.banned）：不能再登入遊戲，道具不會流進交易；進度與道具保留在原處，之後要查都還在。
-- 不做的事：不刪帳號、不刪存檔、不刪 nbpack_log／asset_log／audit_log（刪了會失去稽核紀錄；永久刪除由創辦人另外決定）。
-- 驗收帳號清單：下面 ids，手機驗收帳號的 id 由 nbpack-qa.sql 的角色名查出來後加進去（或在 names 填角色名）。
begin;
select set_config('ol.reason', 'T-I09 Beta 驗收帳號清理（nbpack-qa-cleanup.sql）', true);
create temp table _qa_ids on commit drop as
    select p.id from public.profiles p
    where p.id in ('7b93bac9-50e2-4daf-a776-4b4fe386e456', '888a9bfe-e6e3-4795-972b-5407f77445dd')
       or (p.name = any (array['手機禮包', '引導驗收', '引導驗收二', '引導驗收三']::text[]) and p.created_at > now() - interval '30 days' and p.role in ('player', 'tester'));
update public.game_config set v = jsonb_set(v, '{only}', coalesce((select jsonb_agg(x) from jsonb_array_elements_text(v -> 'only') x where x not in (select id::text from _qa_ids)), '[]'::jsonb))
    where k = 'nbpack' and jsonb_typeof(v -> 'only') = 'array';
update public.profiles set banned = true where id in (select id from _qa_ids) and not banned and role <> 'gm';
select p.name, p.role, p.banned, (select jsonb_agg(l.stage order by l.stage) from public.nbpack_log l where l.user_id = p.id) as claimed,
       (select v -> 'only' from public.game_config where k = 'nbpack') as only_now
    from public.profiles p where p.id in (select id from _qa_ids);
commit;
