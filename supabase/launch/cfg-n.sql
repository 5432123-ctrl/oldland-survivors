-- 開發線 N（新手體驗，P1-07B，2026-12-29 裁定）：五階新手禮包的紅色治癒藥水合計 3,000 → 500 瓶（150／120／100／80／50），其他獎勵不變。
-- 全新的資料庫由 schema.sql 直接建立新數字；既有的資料庫（schema.sql 不覆蓋已存在的設定）要執行這份。可以重複執行。
-- 已經領過的階段不受影響（領過就不能重領，也不收回）。改之前的值留在 config_log。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '開服設定：新手禮包紅色藥水 500 瓶（cfg-n）', true);
do $$
declare
    want jsonb := '{"1":150,"5":120,"10":100,"15":80,"20":50}'::jsonb;
    c jsonb; s text; g jsonb;
begin
    select v into c from public.game_config where k = 'nbpack' for update;
    if c is null or jsonb_typeof(c -> 'st') is distinct from 'object' then raise exception '沒有新手禮包的設定：停止，什麼都沒有改'; end if;
    for s in select jsonb_object_keys(want) loop
        if (select count(*) from jsonb_array_elements(c -> 'st' -> s -> 'give') x where x ->> 0 = 'pot_r') is distinct from 1 then raise exception '第 % 階沒有剛好一筆紅色藥水：停止，什麼都沒有改', s; end if;
        select jsonb_agg(case when x ->> 0 = 'pot_r' then jsonb_build_array('pot_r', want -> s) else x end order by i) into g from jsonb_array_elements(c -> 'st' -> s -> 'give') with ordinality t(x, i);
        c := jsonb_set(c, array['st', s, 'give'], g);
    end loop;
    update public.game_config set v = c, updated_at = now() where k = 'nbpack' and v is distinct from c;
end $$;
commit;
