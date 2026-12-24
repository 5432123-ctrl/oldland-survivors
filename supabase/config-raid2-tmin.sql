-- 第二章團本「巫妖王」最短通關時間 120 → 75 秒（和哥布林王一致），並把因此被誤判的「過早回報通關」異常結案（T-RAID2b；2026-12-24 創辦人決定）。
-- 哪個資料庫有開放巫妖王就套哪個（共用庫、公開測試服的庫）。可重複執行。
-- 緣由：兩場正常通關在開戰後 91／97 秒打倒王，伺服器要等到 120 秒才收，結算卡了約 23～28 秒，期間的自動重送被記成 raid_early。
-- 內容：
--   * raid.boss.lichlord.tmin → 75（只有原本是 120 時才改；其他設定不動，game_config_log 會留下修改前後的值）；
--   * 異常結案的條件：raid_early、還沒處理、那一場是巫妖王而且最後由伺服器判定通關、記錄時的秒數在 75～120 之間。
--     只改狀態為 ok 並寫備註與處理時間；筆數、秒數、發生時間都保留，另外每一筆寫一列 audit_log（flag_set），不刪除任何紀錄。
-- 還原：config-raid2-tmin-rollback.sql（只還原門檻；已結案的紀錄可以在 GM 介面改回）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '巫妖王最短通關時間 120 → 75 秒，誤判的異常結案', true);
update public.game_config set v = jsonb_set(v, '{boss,lichlord,tmin}', '75'::jsonb), updated_at = now()
 where k = 'raid' and (v -> 'boss' -> 'lichlord' ->> 'tmin')::numeric = 120;
with done as (
    update public.asset_flags f
       set state = 'ok', handled_at = now(), note = '誤判結案：巫妖王最短通關時間原設 120 秒過高，正常擊殺後的自動重送被擋下；門檻已改為 75 秒（2026-12-24）'
      from public.raid_rooms r
     where f.kind = 'raid_early' and f.state = 'open' and r.id::text = f.dkey and r.boss = 'lichlord' and r.result = 'win'
       and (f.detail ->> 'el')::numeric >= 75 and (f.detail ->> 'el')::numeric < 120
       and (select (v -> 'boss' -> 'lichlord' ->> 'tmin')::numeric from public.game_config where k = 'raid') <= 75
    returning f.id, f.kind, f.user_id, f.note, f.n)
insert into public.audit_log (actor, action, target, detail)
select null, 'flag_set', d.user_id, jsonb_build_object('id', d.id, 'kind', d.kind, 'state', 'ok', 'note', d.note, 'n', d.n, 'by', 'config-raid2-tmin.sql') from done d;
commit;
select jsonb_build_object('tmin', (select jsonb_build_object('gob', v -> 'boss' -> 'gobking' -> 'tmin', 'lich', v -> 'boss' -> 'lichlord' -> 'tmin') from public.game_config where k = 'raid'),
    'flags', (select jsonb_object_agg(z.state, z.c) from (select state, count(*) c from public.asset_flags where kind = 'raid_early' group by 1) z),
    'audit', (select count(*) from public.audit_log where action = 'flag_set' and detail ->> 'by' = 'config-raid2-tmin.sql')) as r;
