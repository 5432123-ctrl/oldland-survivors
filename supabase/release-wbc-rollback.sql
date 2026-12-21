-- 還原 release-wbc.sql：正式站寶箱關閉（領獎回到舊的規則）、世界 BOSS 最低用戶端版本回 295。已經發出的寶箱與補發信件不收回。
begin;
update public.game_config
   set v = jsonb_set(v, '{chest,on,prod}', '"off"') || jsonb_build_object('cv', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":295}'::jsonb),
       updated_at = now()
 where k = 'wb' and v ? 'chest';
commit;
select v -> 'chest' -> 'on' as chest_on, v -> 'cv' as cv from public.game_config where k = 'wb';
