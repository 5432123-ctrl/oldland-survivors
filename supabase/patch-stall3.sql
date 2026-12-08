-- OLDLAND Survivors 資料庫更新：擺攤合法範圍放寬（Beta）。由 tools/gen-patch-stall3.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-stall2.sql（擺攤第二版）已執行。
-- 1. _stall_spot：攤位改用「底部占地」fp 判斷能不能擺，布棚與樹冠之間的自然遮擋不再算違規（沒有 fp 的設定照舊用整個外觀 sv）。
-- 2. 位置規則第三版（game_config 'stall' 的 geo = 3）：固定設施只保護實際占地、出入口與互動空間（樹只算樹幹、路燈只算燈座、建築本體＋門口、
--    NPC 與勇者榜／千里魔鏡的正面）；道路格改成和遊戲畫面一致的世界座標；對應中央村新配置（拿掉三棟裝飾房屋、兩棵樹、一盞路燈，一棵橡樹移位）。
--    只更新幾何（geo、fp、box、ell、no、area、road、rg、road_pts）；間距 gx／gy、租金、手續費、時數、件數、開放對象等營運參數不動。
-- 不改任何資料表、存檔、信件、帳號；營業中的攤位照常營業（位置不受新規則影響，只有新開的攤位要符合）。
-- 回退：執行 supabase/patch-stall3-rollback.sql。
begin;
create or replace function public._stall_spot(p_x integer, p_y integer, p_s jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare
    a   jsonb := p_s -> 'area';
    sv  jsonb := coalesce(p_s -> 'fp', p_s -> 'sv', '[52, 114, 52, 14]'::jsonb);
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

update public.game_config set v = v || '{"geo":3,"fp":[48,16,48,14],"box":[[831,483,1063,655],[140,67,380,250],[222,180,302,266],[1606,104,1774,260],[1650,205,1730,291],[1006,353,1112,502],[870,353,930,498],[319,1181,367,1229],[483,1181,531,1229],[83,711,248,943],[130,890,210,976],[1461,339,1657,575],[1550,530,1630,616],[495,395,630,514],[1251,811,1342,924],[612,47,775,218],[660,165,740,251],[1174,61,1318,213],[1200,165,1280,251],[450,84,510,122],[882,94,978,132],[1412,104,1508,142],[22,394,118,432],[30,674,90,712],[32,1174,128,1212],[210,1284,270,1322],[572,1304,668,1342],[880,1274,940,1312],[1172,1304,1288,1342],[1530,1304,1590,1342],[1692,1224,1788,1262],[1718,1014,1782,1052],[1740,674,1800,712],[1740,394,1800,432],[1228,494,1292,532],[438,374,502,412],[1030,1214,1090,1252],[608,934,672,972],[818,506,846,532],[1054,506,1082,532],[534,284,562,310],[1436,264,1464,290],[236,644,264,670],[1426,804,1454,830],[316,1134,344,1160],[365,1018,485,1052],[922,690,978,856],[1044,662,1172,802],[1568,264,1696,404],[242,256,370,396],[568,472,696,612],[1172,274,1300,414],[728,662,856,802]],"ell":[],"no":[[950,750,110],[425,1232,140],[425,1150,100]],"area":[60,150,1750,1330],"road":[],"rg":{"c":24,"w":76,"h":57,"b":"0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000070000000000000000f0030000000000100000fe0700000000e0070080ff01000000803f000000ff00000000fe000000803f000000f003000000c00f0000000f00000000f0010000f000000000001e0000c00700000000e00100e03f00000000001e00c0ff0100000000e00380ff000000000000f8ffff01000000000000ffff07000000000000fc813f0000000f0000e003e0030000f00700001e007c000000fc0300f00180070000007e00001f0078000000800f00e003c007000000f80080ff007f00000000ffffffffff3f000000e0ffffe1fff71f000000f00100f803f00f0000000000c00700fc0300000000007e0000fe0100000000fc030080ff1f000000fe0f0000c0ff0f0000fc3f000000e0fc0000e00f00000000000e00001f0000000000000000fc0000000000000000e00700000000000000003f0000000000000000f00100000000000000800f0000000000000000fc0000000000000000c0070000000000000000fc0000000000000000c01f0000000000000000f80100000000000000801f0000000000000000f80100000000000000801f0000000000000000f80300000000000000803f0000000000000000f80300000000000000803f0000000000000000f80300000000000000803f00000000000000"},"road_pts":[[-44,12],[0,12],[44,12],[-44,-14],[0,-14],[44,-14]]}'::jsonb where k = 'stall' and coalesce((v ->> 'geo')::integer, 1) < 3;
commit;
