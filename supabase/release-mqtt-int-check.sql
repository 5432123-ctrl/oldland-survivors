-- 內測服切換自架 MQTT 前後的唯讀檢查（不改任何資料）。
-- ① 進行中或剛結束的團本（內測服 prod 與 Beta 分開列）：state = 'run' 的房間＝正在打；切換要等到 0。
select m.env, r.state, count(distinct r.id) as rooms, count(*) filter (where m.live) as live_members,
       max(r.started_at) as last_started
  from public.raid_rooms r join public.raid_members m on m.room = r.id
 where r.state in ('open', 'run') or r.started_at > now() - interval '30 minutes'
 group by m.env, r.state order by m.env, r.state;
-- ② 目前的團本版本要求與無獎勵挑戰開關
select v -> 'cv' as raid_cv, v -> 'norw' as raid_norw, v -> 'on' as raid_on from public.game_config where k = 'raid';
-- ③ 最近 2 小時的團本結算（切換後比對：成功／失敗、有沒有異常標記）
select m.env, r.result, count(distinct r.id) as rooms from public.raid_rooms r join public.raid_members m on m.room = r.id
 where r.started_at > now() - interval '2 hours' group by m.env, r.result order by m.env, r.result;
