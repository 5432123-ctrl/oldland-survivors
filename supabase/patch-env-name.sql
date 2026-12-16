-- 公開測試服（hgtxlzpjnnsxakbiwycr）專用：營運通知標題帶環境名稱（2026-12-16）。
-- 套用前確認 SQL Editor 網址是公開測試服的專案。內測服不需要套用（沒有 env_name 設定時行為完全相同；下次整份更新時自然帶上）。
-- 可重複執行。

-- 送一則 Telegram 私訊（pg_net，交易結束後才真的送出）。回傳 pg_net 的請求編號；沒設定或沒有 pg_net 回傳 null。
-- 多套資料庫共用同一個 Telegram（2026-12-16 起）：game_config 'env_name'（例："OLDLAND 公開測試服"）取代訊息裡第一個「OLDLAND」，
--   一眼看出是哪一套伺服器；沒有這個設定（內測服）＝照舊。
create or replace function public._ops_tg_send(p_text text) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
    tg  text := public._ops_tg();
    req bigint;
    nm  text := left(btrim((select gc.v #>> '{}' from public.game_config gc where gc.k = 'env_name' and jsonb_typeof(gc.v) = 'string')), 40);
begin
    if tg is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return null; end if;
    if coalesce(nm, '') <> '' and strpos(p_text, 'OLDLAND') > 0 then p_text := overlay(p_text placing nm from strpos(p_text, 'OLDLAND') for 7); end if;
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 8000)' into req
        using 'https://api.telegram.org/bot' || split_part(tg, '|', 1) || '/sendMessage',
              jsonb_build_object('chat_id', split_part(tg, '|', 2), 'text', left(p_text, 3500), 'disable_web_page_preview', true),
              jsonb_build_object('Content-Type', 'application/json');
    return req;
end $$;

revoke execute on function public._ops_tg_send(text) from public, anon, authenticated;

insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"'::jsonb) on conflict (k) do update set v = excluded.v, updated_at = now();

select (select v #>> '{}' from public.game_config where k = 'env_name') env_name,
       (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '_ops_tg_send' and p.prosrc like '%env_name%') fn_ok,
       has_function_privilege('authenticated', 'public._ops_tg_send(text)', 'execute') auth_can_exec;
