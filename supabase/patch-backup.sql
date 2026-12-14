-- @backup-begin
-- ───────────────────────── 資料庫外備份（待辦 T-B22，2026-12-14） ─────────────────────────
-- 備份程式在 VPS（tools/backup/oldland-backup.sh），每天用 pg_dump 備份整個資料庫、在拋棄式容器實際還原檢查、age 加密後存在 VPS。
-- 資料庫這邊只負責三件事：
--   1. 專用角色 oldland_backup：只能讀（pg_read_all_data＋bypassrls，pg_dump 需要），另外只能呼叫 ops_backup_report。
--      密碼不寫在這裡（公開 repo）：VPS 的安裝程式產生密碼，只把 SCRAM 驗證碼（不是密碼）交給資料庫設定。
--   2. ops_backups：每一次備份的結果（大小、耗時、sha256、筆數比對），失敗＝營運事件中心的緊急事件。
--   3. _backup_watch（pg_cron 每小時）：超過 26 小時沒有成功的備份（VPS 停擺、cron 沒跑、連不上）＝緊急事件；
--      備份事件透過 _ops_notify_push 送到外部通知管道（Vault 的 ops_notify_discord／ops_notify_telegram；沒設定就只留在事件中心）。
-- 不改任何玩家資料、遊戲規則或用戶端。重複執行沒關係。還原檔：patch-backup-rollback.sql。

create table if not exists public.ops_backups (
    id       bigint generated always as identity primary key,
    at       timestamptz not null default now(),
    kind     text not null default 'daily',      -- daily｜pre（版本更新前）｜drill（還原演練）｜manual
    ok       boolean not null,
    label    text,
    host     text,
    bytes    bigint,                              -- 加密後的檔案大小
    total_s  numeric,                             -- 整次耗時（秒）
    sha256   text,                                -- 加密檔的 sha256
    detail   jsonb                                -- manifest（筆數比對、各步驟耗時）或失敗原因；不含玩家資料
);
create index if not exists ops_backups_at on public.ops_backups (at desc);
alter table public.ops_backups enable row level security;
revoke all on public.ops_backups from anon, authenticated;

-- 備份程式回報結果（只有 oldland_backup 能呼叫）。p = manifest：{ ok, kind, label, host, bytes, sha256, total_s, … } 或 { ok: false, step, err }
create or replace function public.ops_backup_report(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    ok  boolean := coalesce((p ->> 'ok')::boolean, false);
    k   text := case when p ->> 'kind' in ('daily', 'pre', 'drill', 'manual') then p ->> 'kind' else 'manual' end;
    rid bigint;
begin
    if jsonb_typeof(p) <> 'object' or octet_length(p::text) > 20000 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    insert into public.ops_backups (kind, ok, label, host, bytes, total_s, sha256, detail)
        values (k, ok, left(p ->> 'label', 40), left(p ->> 'host', 40),
                case when p ->> 'bytes' ~ '^\d{1,15}$' then (p ->> 'bytes')::bigint end,
                case when p ->> 'total_s' ~ '^\d{1,7}(\.\d+)?$' then (p ->> 'total_s')::numeric end,
                case when p ->> 'sha256' ~ '^[0-9a-f]{64}$' then p ->> 'sha256' end, p)
        returning id into rid;
    if not ok then
        perform public._event('backup', 4, '資料庫外備份失敗', jsonb_build_object('id', rid, 'kind', k, 'host', p ->> 'host', 'step', p ->> 'step', 'err', left(p ->> 'err', 400)),
                              'backup:fail', 'urgent', 'all', 'tool');
        perform public._ops_notify_push();
    end if;
    delete from public.ops_backups where at < now() - interval '400 days';
    return jsonb_build_object('ok', true, 'id', rid);
end $$;

-- 每小時：已經開始備份（表裡有紀錄）之後，超過 26 小時沒有成功的每日／版本前備份 → 緊急事件（同一個 dkey 合併；通知最多每 6 小時重送一次，見 _event）
create or replace function public._backup_watch() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    last timestamptz;
    late boolean := false;
begin
    if exists (select 1 from public.ops_backups) then
        select max(b.at) into last from public.ops_backups b where b.ok and b.kind in ('daily', 'pre');
        if last is null or last < now() - interval '26 hours' then
            late := true;
            perform public._event('backup', 4, '資料庫外備份逾時：超過 26 小時沒有成功的備份',
                                  jsonb_build_object('last_ok', last, 'checked', now()), 'backup:stale', 'urgent', 'all', 'system');
        end if;
    end if;
    perform public._ops_notify_push();
    return jsonb_build_object('late', late, 'last_ok', last);
end $$;

-- 把待送的備份事件送到外部通知管道（pg_net，交易結束後才真的送出）。管道放在 Vault（經營者自己加，不進程式碼）：
--   ops_notify_discord  ＝ Discord webhook 網址
--   ops_notify_telegram ＝「bot token|chat id」
-- 兩個都沒有：事件留在事件中心（待送），每日營運檢查會列在最上面。目前只送 kind = 'backup'；其他事件要不要接，由經營者決定。
create or replace function public._ops_notify_push() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    dc  text;
    tg  text;
    e   record;
    msg text;
    n   integer := 0;
begin
    if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return 0; end if;
    begin
        execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 order by created_at desc limit 1' into dc using 'ops_notify_discord';
        execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 order by created_at desc limit 1' into tg using 'ops_notify_telegram';
    exception when others then dc := null; tg := null;
    end;
    dc := nullif(btrim(coalesce(dc, '')), ''); tg := nullif(btrim(coalesce(tg, '')), '');
    if dc !~ '^https://(discord\.com|discordapp\.com)/api/webhooks/' then dc := null; end if;
    if tg !~ '^[0-9]+:[A-Za-z0-9_-]{20,}\|-?[0-9]+$' then tg := null; end if;
    if dc is null and tg is null then return 0; end if;
    for e in select x.id, x.title, x.detail, x.n, x.last_at from public.ops_events x
             where x.kind = 'backup' and x.state <> 'closed' and x.nstate in ('pending', 'failed') and x.ntries < 8 order by x.id limit 5 loop
        msg := '[OLDLAND 營運] ' || e.title || '（第 ' || e.n || ' 次，' || to_char(e.last_at at time zone 'Asia/Taipei', 'MM-DD HH24:MI') || ' 台灣時間）'
               || coalesce('：' || left(coalesce(e.detail ->> 'err', e.detail ->> 'last_ok'), 200), '') || '。請看營運管理 → 事件中心。';
        if dc is not null then
            execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 5000)'
                using dc, jsonb_build_object('content', msg), jsonb_build_object('Content-Type', 'application/json');
        end if;
        if tg is not null then
            execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 5000)'
                using 'https://api.telegram.org/bot' || split_part(tg, '|', 1) || '/sendMessage',
                      jsonb_build_object('chat_id', split_part(tg, '|', 2), 'text', msg), jsonb_build_object('Content-Type', 'application/json');
        end if;
        update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null where id = e.id;
        n := n + 1;
    end loop;
    return n;
end $$;

revoke execute on function public.ops_backup_report(jsonb), public._backup_watch(), public._ops_notify_push() from public, anon, authenticated;

-- 專用備份角色（密碼另外設定：VPS 安裝程式產生的 SCRAM 驗證碼）。沒有權限建立角色的環境（本機測試資料庫）就略過。
do $b$
begin
    if not exists (select 1 from pg_roles where rolname = 'oldland_backup') then
        create role oldland_backup login bypassrls connection limit 3;
    end if;
    alter role oldland_backup set statement_timeout = '20min';
    alter role oldland_backup set idle_in_transaction_session_timeout = '5min';
    if exists (select 1 from pg_roles where rolname = 'pg_read_all_data') then
        grant pg_read_all_data to oldland_backup;
    end if;
    grant usage on schema public to oldland_backup;
    grant execute on function public.ops_backup_report(jsonb) to oldland_backup;
exception when insufficient_privilege then
    raise notice '沒有權限建立備份角色（本機測試環境）：略過';
end $b$;

-- 每小時檢查一次（pg_cron；沒有 pg_cron 的環境略過）。同名排程會覆蓋。
do $c$
begin
    if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
        create extension if not exists pg_cron;
        perform cron.schedule('backup-watch', '7 * * * *', 'select public._backup_watch()');
    end if;
end $c$;
-- @backup-end
