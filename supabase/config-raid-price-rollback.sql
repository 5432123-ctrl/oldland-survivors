-- 還原：多人團本鑽石追加價格回到階梯式 20／30／40／50／60。已經扣過的鑽石不退。可重複執行。
begin;
update public.game_config set v = jsonb_set(v, '{price}', '[20,30,40,50,60]'::jsonb), updated_at = now() where k = 'raid';
commit;
