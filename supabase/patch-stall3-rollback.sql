-- OLDLAND Survivors：擺攤合法範圍放寬退回第二版。由 tools/gen-patch-stall3.mjs 產生，請勿手動修改。可重複執行。
-- _stall_spot 與位置規則換回第二版。營業中的攤位照常營業；之後新開的攤位要符合第二版的規則。
-- 注意：遊戲畫面的中央村配置在用戶端（src/game.js），只退資料庫的話，保護範圍會對應到舊配置的房屋與樹木。
begin;
create or replace function public._stall_spot(p_x integer, p_y integer, p_s jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare
    a   jsonb := p_s -> 'area';
    sv  jsonb := coalesce(p_s -> 'sv', '[52, 114, 52, 14]'::jsonb);
    w   numeric := coalesce((p_s ->> 'road_w')::numeric, 66);
    pts jsonb := coalesce(p_s -> 'road_pts', '[[0, 0]]'::jsonb);
    rg  jsonb := p_s -> 'rg';
    rb  bytea;
    rc  integer; rw integer; rh integer; cx integer; cy integer;
    ln  jsonb;
    pt  jsonb;
    i   integer;
    px  numeric; py numeric;
    x1  numeric; y1 numeric; x2 numeric; y2 numeric; t numeric; l2 numeric;
begin
    if p_x is null or p_y is null then return 'area'; end if;
    if jsonb_typeof(a) = 'array' and (p_x < (a ->> 0)::numeric or p_y < (a ->> 1)::numeric or p_x > (a ->> 2)::numeric or p_y > (a ->> 3)::numeric) then return 'area'; end if;
    if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_s -> 'no') = 'array' then p_s -> 'no' else '[]'::jsonb end) n(c)
               where sqrt(power(p_x - (n.c ->> 0)::numeric, 2) + power((p_y - (n.c ->> 1)::numeric) * 1.6, 2)) < (n.c ->> 2)::numeric) then return 'blocked'; end if;
    if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_s -> 'box') = 'array' then p_s -> 'box' else '[]'::jsonb end) n(c)
               where p_x - (sv ->> 0)::numeric < (n.c ->> 2)::numeric and p_x + (sv ->> 2)::numeric > (n.c ->> 0)::numeric
                 and p_y - (sv ->> 1)::numeric < (n.c ->> 3)::numeric and p_y + (sv ->> 3)::numeric > (n.c ->> 1)::numeric) then return 'view'; end if;
    if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_s -> 'ell') = 'array' then p_s -> 'ell' else '[]'::jsonb end) n(c)
               where power((p_x - (n.c ->> 0)::numeric) / (n.c ->> 2)::numeric, 2) + power((p_y - (n.c ->> 1)::numeric) / (n.c ->> 3)::numeric, 2) < 1) then return 'road'; end if;
    -- 第二版：道路格 rg = { c: 格子大小, w, h, b: 每格一個位元（16 進位；第 i 格 = 第 i/8 個位元組的第 i%8 位，和 get_bit 相同）}，
    --   由村莊地面圖的石板路算出；攤位腳底與布棚下緣的幾個點（road_pts）都不能落在道路格上
    if jsonb_typeof(rg) = 'object' then
        rb := decode(rg ->> 'b', 'hex'); rc := (rg ->> 'c')::integer; rw := (rg ->> 'w')::integer; rh := (rg ->> 'h')::integer;
        for pt in select n.c from jsonb_array_elements(pts) n(c) loop
            cx := floor((p_x + (pt ->> 0)::numeric) / rc)::integer; cy := floor((p_y + (pt ->> 1)::numeric) / rc)::integer;
            if cx >= 0 and cy >= 0 and cx < rw and cy < rh and get_bit(rb, cy * rw + cx) = 1 then return 'road'; end if;
        end loop;
    end if;
    for pt in select n.c from jsonb_array_elements(pts) n(c) loop
        px := p_x + (pt ->> 0)::numeric; py := p_y + (pt ->> 1)::numeric;
        for ln in select n.c from jsonb_array_elements(case when jsonb_typeof(p_s -> 'road') = 'array' then p_s -> 'road' else '[]'::jsonb end) n(c) loop
            for i in 0 .. jsonb_array_length(ln) - 2 loop
                x1 := (ln -> i ->> 0)::numeric; y1 := (ln -> i ->> 1)::numeric; x2 := (ln -> (i + 1) ->> 0)::numeric; y2 := (ln -> (i + 1) ->> 1)::numeric;
                l2 := power(x2 - x1, 2) + power(y2 - y1, 2);
                t := case when l2 = 0 then 0 else greatest(0, least(1, ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2)) end;
                if sqrt(power(px - (x1 + t * (x2 - x1)), 2) + power(py - (y1 + t * (y2 - y1)), 2)) < w then return 'road'; end if;
            end loop;
        end loop;
    end loop;
    return null;
end $$;

update public.game_config set v = (v - 'fp') || '{"area":[70,120,1740,1320],"ell":[[950,588,300,150]],"geo":2,"gx":176,"gy":156,"sv":[52,112,52,14],"box":[[823,475,1071,663],[122,55,398,262],[1588,92,1792,272],[986,325,1132,466],[850,325,950,466],[312,1095,542,1281],[65,699,266,955],[1443,327,1675,587],[479,379,646,530],[1241,801,1352,934],[594,35,793,230],[1156,49,1336,225],[957,940,1156,1135],[1356,984,1536,1160],[704,1065,903,1260],[411,-95,554,115],[822,-74,1030,126],[1347,-57,1575,136],[-43,233,185,426],[-8,578,126,706],[-28,1006,180,1206],[171,1105,314,1315],[507,1143,735,1336],[835,1165,983,1306],[1096,1088,1354,1335],[1491,1125,1634,1335],[1632,1056,1840,1256],[1657,844,1866,1046],[1701,495,1844,705],[1702,298,1836,426],[1167,324,1376,526],[1305,425,1453,566],[377,204,586,406],[832,858,966,986],[305,485,453,626],[547,764,756,966],[809,418,857,543],[1045,418,1093,543],[526,199,574,324],[1428,179,1476,304],[228,559,276,684],[1418,719,1466,844],[308,1049,356,1174],[938,1011,986,1136],[1034,558,1182,756],[1558,160,1706,358],[232,152,380,350],[558,368,706,566],[1162,170,1310,368],[718,558,866,756],[365,1018,485,1052]],"no":[[950,750,110],[425,1232,170],[425,1160,120]],"road":[],"rg":{"c":24,"w":80,"h":60,"b":"000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000060000000000000000000f0030000000000000000e03f0000000000c00f00c0ff0100000000f0070000fe0f00000000fc030000c03f00000000ff00000000fe010000001f00000000f0030000800f00000000c0070000800f0000000080070000e00700000000c0070080ff0300000000c00700e0ff0100000000800f00fc0f000000000000ffffff01000000000000feff3f00000000000000feff1f0000000f0000801f801f0000003f0000c00f003e000000ff0100c007003e000000f80700c007003e000000c00f00c007003e000000000f00c01f003f000000003ff8f1fff07f00000000ffffffffffff03000000fcff7ff8fff31f000000f00300e00f80ff000000000000f00300fe070000000000f80100f01f0000000000ff000080ff1f000000fc7f000000feff000000ff0f000000f0ff0000c0ff0000000000e00000e0070000000000800000f0030000000000000000f8010000000000000000fc0000000000000000007e0000000000000000003f0000000000000000801f0000000000000000801f0000000000000000c01f0000000000000000801f0000000000000000803f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f0000000000000000007f00000000000000"},"road_pts":[[-44,10],[0,10],[44,10],[-44,-30],[0,-30],[44,-30],[-44,-70],[0,-70],[44,-70],[-44,-84],[0,-84],[44,-84]],"gm_max":16,"gm_qty":9999,"gm_hours":720}'::jsonb where k = 'stall';
commit;
