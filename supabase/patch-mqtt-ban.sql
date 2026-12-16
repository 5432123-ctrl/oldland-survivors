-- v1.18.5 T-A29：自架 MQTT 連線時的停權檢查（tools/mqtt/oldland-mqtt-auth.py 用玩家自己的登入憑證呼叫）。
-- 兩個資料庫（內測服＋Beta、公開測試服）都要套；只新增一個唯讀函式，不改資料。可重複執行。還原：patch-mqtt-ban-rollback.sql
begin;
create or replace function public.mqtt_ok() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select not p.banned from public.profiles p where p.id = auth.uid()), auth.uid() is not null)
$$;
revoke execute on function public.mqtt_ok() from public, anon;
grant execute on function public.mqtt_ok() to authenticated;
commit;
notify pgrst, 'reload schema';
