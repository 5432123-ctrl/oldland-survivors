-- 啟用（只在公開服 hgtxlzpjnnsxakbiwycr 執行；先套 auto-open.sql）。rid 2＝封測結束那一次維護
insert into public.launch_auto (id, at, until, rid, min_v, page, api, apikey, relay)
values (1, '2026-12-31 12:00+08', '2026-12-31 12:10+08', 2, 395, 'https://play.oldland.tw/', 'https://hgtxlzpjnnsxakbiwycr.supabase.co', 'sb_publishable_BKeYA4OggIG3uJbAovr1rQ_Leiq1Siy', 'https://mqtt.oldland.tw/pub')
on conflict (id) do update set at = excluded.at, until = excluded.until, rid = excluded.rid, min_v = excluded.min_v, page = excluded.page, api = excluded.api, apikey = excluded.apikey, relay = excluded.relay, st = 'armed', req = '{}', chk = null, chk_at = null, warned = null, opened_at = null;
select cron.schedule('launch-open', '* * * * *', 'select public._launch_tick()');
