-- OLDLAND Survivors：村莊小瑪莉獎池改版（T-VWPOOL2，創辦人 2027-01-01）：「強化石 ×1」（15%）→「祝福強化石 ×1」（3%）、「強化石 ×3」（6%）→ 綠色裝備（18%）。其他 14 格不變。只改 game_config 'vwheel' 的 pool；開關、價格、其他設定都不動。可以重複執行。
-- 注意：獎池是整個資料庫共用一份（不分正式站與 Beta）。存檔時觸發器會檢查：機率合計 100%、單次鑽石期望值 4、道具存在。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '村莊小瑪莉獎池改版：祝福強化石與綠色裝備', true);
update public.game_config set v = jsonb_set(v, '{pool}', '[
    { "k": "dia",  "n": 1000, "p": 0.0005 }, { "k": "dia", "n": 200, "p": 0.004 }, { "k": "dia", "n": 50, "p": 0.02 }, { "k": "dia", "n": 20, "p": 0.05 }, { "k": "dia", "n": 10, "p": 0.07 },
    { "k": "gear", "q": 4, "n": 1, "p": 0.0001 }, { "k": "gear", "q": 3, "n": 1, "p": 0.001 }, { "k": "gear", "q": 2, "n": 1, "p": 0.005 },
    { "k": "stone", "n": 10, "p": 0.01 }, { "k": "gear", "q": 1, "n": 1, "p": 0.18 }, { "k": "bstone", "n": 1, "p": 0.03 },
    { "k": "gold", "n": 100000, "p": 0.001 }, { "k": "gold", "n": 20000, "p": 0.009 }, { "k": "gold", "n": 10000, "p": 0.02 }, { "k": "gold", "n": 2000, "p": 0.22 }, { "k": "gold", "n": 1000, "p": 0.3794 }
  ]'::jsonb), updated_at = now() where k = 'vwheel' and jsonb_typeof(v -> 'pool') = 'array';
commit;
select v -> 'on' as "on", v -> 'cost' as cost, public._vw_theory(v -> 'pool') as theory, public._vw_bad(v) as bad, v -> 'pool' as pool from public.game_config where k = 'vwheel';
