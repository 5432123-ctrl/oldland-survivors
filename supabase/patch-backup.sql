-- @backup-begin
-- ───────────────────────── 資料庫外備份（待辦 T-B22，2026-12-14） ─────────────────────────
-- 備份程式在 VPS（tools/backup/oldland-backup.sh），每天用 pg_dump 備份整個資料庫、在拋棄式容器實際還原檢查、age 加密後存在 VPS。
-- 資料庫這邊只負責三件事：
--   1. 專用角色 oldland_backup：只能讀（pg_read_all_data＋bypassrls，pg_dump 需要），另外只能呼叫 ops_backup_report。
--      密碼不寫在這裡（公開 repo）：VPS 的安裝程式產生密碼，只把 SCRAM 驗證碼（不是密碼）交給資料庫設定。
--   2. ops_backups：每一次備份的結果（大小、耗時、sha256、筆數比對），失敗＝營運事件中心的緊急事件。
--   3. _backup_watch（pg_cron 每小時）：超過 26 小時沒有成功的備份（VPS 停擺、cron 沒跑、連不上）＝緊急事件；
--      備份事件透過 _ops_notify_push 送到 Telegram Bot 私訊（Vault 的 ops_notify_telegram；沒設定就只留在事件中心）。
--   2026-12-14 改版：通知管道統一為 Telegram（取消 Discord）；完整性驗證失敗分開成 backup:verify；
--      失敗或逾時之後第一次成功＝「恢復正常」通知，並把相關事件自動結案（紀錄留在事件中心，加註）；
--      送出後檢查 Telegram 的回應（pg_net），沒送到就標成 failed、之後重送（最多 8 次）。成功的備份不推播。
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
-- 通知送出時 pg_net 的請求編號（下一輪檢查 Telegram 有沒有真的收下）
alter table public.ops_events add column if not exists nreq bigint;

-- 備份程式回報結果（只有 oldland_backup 能呼叫）。p = manifest：{ ok, kind, label, host, bytes, sha256, total_s, … } 或 { ok: false, step, err }
create or replace function public.ops_backup_report(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    ok  boolean := coalesce((p ->> 'ok')::boolean, false);
    k   text := case when p ->> 'kind' in ('daily', 'pre', 'drill', 'manual') then p ->> 'kind' else 'manual' end;
    rid bigint;
    rec boolean := false;
begin
    if jsonb_typeof(p) <> 'object' or octet_length(p::text) > 20000 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    insert into public.ops_backups (kind, ok, label, host, bytes, total_s, sha256, detail)
        values (k, ok, left(p ->> 'label', 40), left(p ->> 'host', 40),
                case when p ->> 'bytes' ~ '^\d{1,15}$' then (p ->> 'bytes')::bigint end,
                case when p ->> 'total_s' ~ '^\d{1,7}(\.\d+)?$' then (p ->> 'total_s')::numeric end,
                case when p ->> 'sha256' ~ '^[0-9a-f]{64}$' then p ->> 'sha256' end, p)
        returning id into rid;
    if not ok then
        if p ->> 'step' in ('toc', 'verify_restore') then        -- 備份檔做出來了，但完整性檢查沒過（缺表、還原錯誤、筆數不符）
            perform public._event('backup', 4, '資料庫外備份完整性驗證失敗', jsonb_build_object('id', rid, 'kind', k, 'host', p ->> 'host', 'step', p ->> 'step', 'err', left(p ->> 'err', 400)),
                                  'backup:verify', 'urgent', 'all', 'tool');
        else
            perform public._event('backup', 4, '資料庫外備份失敗', jsonb_build_object('id', rid, 'kind', k, 'host', p ->> 'host', 'step', p ->> 'step', 'err', left(p ->> 'err', 400)),
                                  'backup:fail', 'urgent', 'all', 'tool');
        end if;
        perform public._ops_notify_push();
    elsif k in ('daily', 'pre') then
        rec := public._backup_recover(rid, k, p ->> 'host');
    end if;
    delete from public.ops_backups where at < now() - interval '400 days';
    return jsonb_build_object('ok', true, 'id', rid, 'recovered', rec);   -- recovered：資料庫已處理恢復（VPS 就不用再自己通知）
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
    perform public._ops_notify_push();                 -- 也會檢查上一輪送出的有沒有真的送到
    return jsonb_build_object('late', late, 'last_ok', last);
end $$;

-- 失敗、驗證失敗或逾時之後的第一次成功備份：送一則「恢復正常」，把還開著的備份事件自動結案（紀錄留著，加註）。
-- 只有之前真的送出過警報時才推播恢復（沒推播過的失敗，恢復也不吵人）；結案時把待送的舊警報取消，之後再失敗會重新通知。
create or replace function public._backup_recover(p_id bigint, p_kind text, p_host text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    keys   jsonb;
    alerted boolean;
    eid    bigint;
begin
    select jsonb_agg(e.dkey order by e.id), bool_or(e.nsent_at is not null) into keys, alerted
      from public.ops_events e where e.kind = 'backup' and e.dkey in ('backup:fail', 'backup:verify', 'backup:stale') and e.state <> 'closed';
    if keys is null then return false; end if;
    eid := public._event('backup', 1, '資料庫外備份恢復正常', jsonb_build_object('id', p_id, 'kind', p_kind, 'host', p_host, 'resolved', keys),
                         'backup:ok:' || p_id, case when alerted then 'urgent' else 'none' end, 'all', 'tool');
    update public.ops_events e set state = 'closed', handled_at = now(),
           note = left(coalesce(e.note || ' ／ ', '') || '自動結案：' || to_char(now() at time zone 'Asia/Taipei', 'MM-DD HH24:MI') || ' 台灣時間備份成功（ops_backups #' || p_id || '）', 500),
           nstate = 'none', ntries = 0     -- 待送的舊警報取消；之後再失敗會重新通知（不受 6 小時合併影響）；nsent_at 留著當紀錄
     where e.kind = 'backup' and e.dkey in ('backup:fail', 'backup:verify', 'backup:stale') and e.state <> 'closed';
    perform public._ops_notify_push();
    update public.ops_events set state = 'closed', handled_at = now(), note = '自動：恢復通知' where id = eid;
    return true;
end $$;

-- Telegram 的 Bot token 與 chat id（Vault 的 ops_notify_telegram ＝「token|chat id」；經營者自己在儀表板輸入，不進程式碼）。格式不對＝沒設定。
create or replace function public._ops_tg() returns text
language plpgsql stable security definer set search_path = '' as $$
declare tg text;
begin
    begin
        execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 order by created_at desc limit 1' into tg using 'ops_notify_telegram';
    exception when others then return null;
    end;
    tg := btrim(coalesce(tg, ''));
    return case when tg ~ '^[0-9]{5,15}:[A-Za-z0-9_-]{30,}\|-?[0-9]{3,20}$' then tg end;
end $$;

-- 送一則 Telegram 私訊（pg_net，交易結束後才真的送出）。回傳 pg_net 的請求編號；沒設定或沒有 pg_net 回傳 null。
create or replace function public._ops_tg_send(p_text text) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
    tg  text := public._ops_tg();
    req bigint;
begin
    if tg is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return null; end if;
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 8000)' into req
        using 'https://api.telegram.org/bot' || split_part(tg, '|', 1) || '/sendMessage',
              jsonb_build_object('chat_id', split_part(tg, '|', 2), 'text', left(p_text, 3500), 'disable_web_page_preview', true),
              jsonb_build_object('Content-Type', 'application/json');
    return req;
end $$;

-- 把待送的備份事件送到 Telegram。先檢查上一輪送出的回應：Telegram 沒回 2xx（token 錯、對方封鎖 bot、逾時）→ 標成 failed，這一輪重送（最多 8 次）。
-- 沒設定 Telegram：事件留在事件中心（待送），每日營運檢查會列在最上面。目前只送 kind = 'backup'；其他營運異常要接，另外決定。
create or replace function public._ops_notify_push() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    e   record;
    msg text;
    req bigint;
    n   integer := 0;
    tw  text;
begin
    if to_regclass('net._http_response') is not null then
        execute $q$
            update public.ops_events x set nstate = 'failed',
                   nerr = left(coalesce('HTTP ' || r.status_code, '') || coalesce(' ' || r.error_msg, '') || case when r.timed_out then ' timeout' else '' end, 200)
              from net._http_response r
             where x.nstate = 'sent' and x.nreq = r.id and (r.status_code is null or r.status_code not between 200 and 299)
        $q$;
    end if;
    if public._ops_tg() is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return 0; end if;
    for e in select x.id, x.dkey, x.title, x.detail, x.n, x.last_at, x.state from public.ops_events x
             where x.kind = 'backup' and x.notify <> 'none' and x.state <> 'closed' and (x.nstate = 'pending' or (x.nstate = 'failed' and x.ntries < 8)) order by x.id limit 5 loop
        tw := to_char(e.last_at at time zone 'Asia/Taipei', 'MM-DD HH24:MI');
        msg := case when e.dkey like 'backup:ok:%' then '🟢 ' when e.dkey = 'backup:stale' then '🟠 ' else '🔴 ' end || 'OLDLAND ' || e.title
            || E'\n時間：' || tw || '（台灣）'
            || case when e.n > 1 then E'\n累計：第 ' || e.n || ' 次' else '' end
            || coalesce(E'\n步驟：' || (e.detail ->> 'step'), '')
            || coalesce(E'\n原因：' || left(e.detail ->> 'err', 300), '')
            || case when e.dkey = 'backup:stale' then E'\n最後一次成功：' || coalesce(to_char((e.detail ->> 'last_ok')::timestamptz at time zone 'Asia/Taipei', 'MM-DD HH24:MI') || '（台灣）', '沒有紀錄') else '' end
            || case when e.dkey like 'backup:ok:%' then E'\n已自動結案：' || coalesce((select string_agg(case v when 'backup:fail' then '備份失敗' when 'backup:verify' then '完整性驗證失敗' else '逾時' end, '、')
                                                                          from jsonb_array_elements_text(e.detail -> 'resolved') v), '')
                    else E'\n處理：營運管理 → 事件中心；VPS 紀錄 /var/log/oldland-backup.log' end;
        req := public._ops_tg_send(msg);
        update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = e.id;
        n := n + 1;
    end loop;
    return n;
end $$;

-- 經營者手動測試（SQL Editor：select public._ops_notify_test();）：送一則測試私訊，回傳 pg_net 請求編號。
-- 幾秒後看結果（只看狀態碼，不要把回應內容貼出來）：select status_code, timed_out, error_msg from net._http_response where id = <編號>;
create or replace function public._ops_notify_test() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare req bigint;
begin
    if public._ops_tg() is null then return jsonb_build_object('ok', false, 'reason', 'Vault 沒有 ops_notify_telegram，或格式不是「token|chat id」'); end if;
    req := public._ops_tg_send('🔔 OLDLAND 營運通知測試（資料庫端）' || E'\n時間：' || to_char(now() at time zone 'Asia/Taipei', 'MM-DD HH24:MI:SS') || '（台灣）'
                               || E'\n收到這則＝資料庫的逾時監控與恢復通知可以送到這裡。');
    return jsonb_build_object('ok', req is not null, 'req', req);
end $$;

revoke execute on function public.ops_backup_report(jsonb), public._backup_watch(), public._ops_notify_push(), public._backup_recover(bigint, text, text),
    public._ops_tg(), public._ops_tg_send(text), public._ops_notify_test() from public, anon, authenticated;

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
