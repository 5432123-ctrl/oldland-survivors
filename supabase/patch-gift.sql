-- OLDLAND Survivors 資料庫更新：初心者補給箱附紅色治癒藥水。由 tools/gen-patch-gift.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或既有設定：
--   _save_guard：第一次領初心者補給箱的那次存檔，另外允許背包多出設定 pot.gift 瓶紅色治癒藥水（最多 999）；
--   已經領過的帳號，存檔把領取紀錄清掉時恢復紀錄（不能重領）。沒有 pot.gift 設定（正式的 loot）時和更新前完全相同。
--   變更／新增的函式：_save_guard
begin;


create or replace function public._save_guard(p_new jsonb, p_old jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c      jsonb := public._cfg();
    its    jsonb;
    val    jsonb;
    d      jsonb := p_new;
    rem    jsonb := '{}'::jsonb;   -- 受管制道具還能放幾個（= 雲端的數量）
    fixed  boolean := false;
    v      jsonb;
    k      text;
    key    text;
    i      integer;
    n      integer;
    have   integer;
    box    jsonb := '[]'::jsonb;
    v_old  numeric;
    v_new  numeric;
    allow  numeric := 0;
    gold   numeric;
    ex     numeric;
    nov0   boolean := coalesce(p_old -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null'); -- 雲端：已經領過初心者禮包
    nov1   boolean;
begin
    if c is null or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    its := c -> 'items'; val := c -> 'val';
    if nov0 and coalesce(d -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null') then -- 領過的標記不能清掉
        d := d || jsonb_build_object('gift', case when jsonb_typeof(d -> 'gift') = 'object' then d -> 'gift' else '{}'::jsonb end || jsonb_build_object('novice', p_old -> 'gift' -> 'novice'));
        fixed := true;
    end if;
    nov1 := not nov0 and coalesce(d -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null'); -- 這次存檔才領
    for v in select t.x from public._inv(p_old) t(x) loop
        k := v ->> 'k';
        rem := rem || jsonb_build_object(k, coalesce((rem ->> k)::integer, 0) + greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1));
    end loop;
    if nov1 and jsonb_typeof(c -> 'pot' -> 'gift') = 'number' then -- 初心者禮包的紅水
        rem := rem || jsonb_build_object('pot_r', coalesce((rem ->> 'pot_r')::integer, 0) + least(greatest((c -> 'pot' ->> 'gift')::integer, 0), 999));
    end if;
    if jsonb_typeof(d -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
            v := d -> 'bag' -> i;
            continue when jsonb_typeof(v) <> 'object';
            k := coalesce(v ->> 'k', '');
            continue when val ? k;
            n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            have := coalesce((rem ->> k)::integer, 0);
            if have >= n then rem := rem || jsonb_build_object(k, have - n);
            elsif have > 0 then rem := rem || jsonb_build_object(k, 0); d := jsonb_set(d, array['bag', i::text, 'n'], to_jsonb(have)); fixed := true;
            else d := jsonb_set(d, array['bag', i::text], 'null'::jsonb); fixed := true; end if;
        end loop;
    end if;
    if jsonb_typeof(d -> 'eq') = 'object' then
        for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) loop
            continue when jsonb_typeof(v) <> 'object';
            k := coalesce(v ->> 'k', '');
            continue when val ? k;
            have := coalesce((rem ->> k)::integer, 0);
            if have >= 1 then rem := rem || jsonb_build_object(k, have - 1);
            else d := jsonb_set(d, array['eq', key], 'null'::jsonb); fixed := true; end if;
        end loop;
    end if;
    if jsonb_typeof(d -> 'box') = 'array' then
        for v in select t.x from jsonb_array_elements(d -> 'box') with ordinality t(x, i) order by t.i loop
            if jsonb_typeof(v) <> 'object' then fixed := true; continue; end if;
            k := coalesce(v ->> 'k', '');
            if val ? k then box := box || jsonb_build_array(v); continue; end if;
            n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            have := coalesce((rem ->> k)::integer, 0);
            if have >= n then rem := rem || jsonb_build_object(k, have - n); box := box || jsonb_build_array(v);
            elsif have > 0 then rem := rem || jsonb_build_object(k, 0); box := box || jsonb_build_array(v || jsonb_build_object('n', have)); fixed := true;
            else fixed := true; end if;
        end loop;
        d := jsonb_set(d, '{box}', box);
    end if;
    -- 總值
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_old from public._inv(p_old) t(x);
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_new from public._inv(d) t(x);
    v_old := v_old + case when jsonb_typeof(p_old -> 'gold') = 'number' then (p_old ->> 'gold')::numeric else 0 end;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    v_new := v_new + gold;
    if nov1 then
        allow := allow + coalesce((val ->> 'nb_box')::numeric, 0);
    end if;
    allow := allow + greatest(0, public._meta_refund(p_old -> 'meta') - public._meta_refund(d -> 'meta'));
    ex := v_new - v_old - allow;
    if ex > 0 then
        fixed := true;
        if gold >= ex then d := jsonb_set(d, '{gold}', to_jsonb(gold - ex));
        else return jsonb_build_object('d', p_old, 'fixed', true, 'reset', true); end if;
    end if;
    return jsonb_build_object('d', d, 'fixed', fixed);
end $$;


commit;
