-- 正式開服設定・開發線 D（交易：P0-12 即時交易與贈送、P0-13 擺攤改用鑽石）。
-- 線上的 game_config 'stall' 早就存在，schema.sql 的 on conflict do nothing 不會改到它，所以要另外執行這一份。
-- 執行時機：schema.sql 套用之後、新版用戶端上線的同時（舊版頁面看不懂鑽石攤位，會被伺服器回「幣別不符」而不成交）。可以重複執行，結果相同。
-- 不動的東西：開放對象（on／env）、位置規則（area／no／ell／road…）、已經開張的攤位與歷史成交（各自記著開張時的幣別與手續費條件，金幣攤位照金幣成交、收攤）。
-- 標「待裁定」的是工程暫定值，裁定後改這裡的數字再執行一次即可。
begin;
select set_config('ol.reason', '正式開服：擺攤改以鑽石計價（P0-13）、即時交易與贈送預設值（P0-12）', true);

-- 擺攤：鑽石計價、租金 500 金幣、48 小時、手續費 5%
update public.game_config set v = v || jsonb_build_object(
    'cur', 'dia', 'rent', 500, 'hours', 48, 'fee', 5,
    'fee_by', 'seller',      -- 定案（2026-12-29）：手續費由收款方（賣家）負擔
    'fee_round', 'ceil',     -- 定案（2026-12-29）：無條件進位
    'pmin', 20,              -- 待裁定：最低售價 20 鑽
    'pmax', 9999999,
    'stk', '["stone","shard","bstone"]'::jsonb,  -- 強化石、破碎精華、祝福強化石可以整包上架
    'hi_min', 20000,         -- 監控：高價成交（只標記）；以下低價門檻都待校正
    'lo3', 100, 'lo4', 1000, 'lo7', 100, 'lo10', 500), updated_at = now()
where k = 'stall';

-- 即時交易與贈送：schema.sql 已經建立這一列（正式站 off、Beta 只給測試玩家）。這裡只補缺少的欄位，不改已經調整過的值，也不開放。
-- 開放給所有玩家要經營者另外授權：update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now() where k = 'trade';
update public.game_config set v = '{"fee":5,"fee_by":"seller","fee_round":"ceil","dmin":2,"dmax":9999999,"max":12,"stk":["stone","shard","bstone"],"ask":30,"ttl":300,"gone":45,"ask_n":6,"cool":60,"lo3":100,"lo4":1000,"lo7":100,"lo10":500,"ow_n":3,"ow_h":72,"fn_n":3,"fn_h":24,"hi_dia":20000}'::jsonb || v, updated_at = now()
where k = 'trade';
-- 手續費是定案規格（收款方 5%、無條件進位），不論這一列之前調成什麼都對齊
update public.game_config set v = v || '{"fee":5,"fee_by":"seller","fee_round":"ceil"}'::jsonb, updated_at = now()
where k = 'trade' and not v @> '{"fee":5,"fee_by":"seller","fee_round":"ceil"}'::jsonb;
commit;

-- 確認（唯讀）：應該看到 cur = dia、hours = 48、fee = 5、rent = 500；目前還開著的金幣攤位數（會照原本的金幣條件賣到收攤）
select g.k, g.v ->> 'cur' as cur, g.v ->> 'hours' as hours, g.v ->> 'fee' as fee, g.v ->> 'rent' as rent, g.v -> 'on' as on_, (select count(*) from public.stalls s where s.closed_at is null and s.cur = 'gold') as open_gold
from public.game_config g where g.k in ('stall', 'trade') order by g.k;
