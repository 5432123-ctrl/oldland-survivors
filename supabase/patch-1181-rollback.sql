-- 還原 patch-1181.sql：_save_guard、submit_clear 換回 v1.18.0（main）的版本，移除死騎降臨的函式與設定。runs.ng 欄位保留（沒有函式用到就不影響）。
-- 注意：還原前先把 loot 設定的 pot.gift 換回數字（例如 200），否則舊的 _save_guard 不認得物件格式，新帳號領禮包時藥水會被拿掉。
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

create or replace function public.submit_clear(p_dungeon text, p_diff integer, p_secs integer, p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if p.id is null or p.banned then raise exception 'not allowed' using errcode = '42501'; end if;
    if public._ops_gate(null, null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 or p_secs is null or p_secs not between 60 and 7200 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    -- v1.12.0：紀錄依場次規則分開（pv：0 舊制／2 新節奏，和 run_start 同一個判斷），新舊時間軸的秒數不互相覆蓋
    insert into public.clear_records as r (dungeon, diff, user_id, secs, cls, pv) values (p_dungeon, p_diff, uid, p_secs, left(coalesce(p_cls, ''), 12), public._pace_pv((select g.v from public.game_config g where g.k = 'loot') -> 'dg' -> p_dungeon))
        on conflict (dungeon, diff, user_id, pv) do update set secs = excluded.secs, cls = excluded.cls, at = now() where excluded.secs < r.secs;
    return jsonb_build_object('ok', true);
end $$;

drop function if exists public.ng_roll(uuid);
drop function if exists public.ng_fire(uuid, integer);
drop function if exists public._ng_cfg();
drop function if exists public._pot_nb(jsonb, jsonb);
delete from public.game_config where k = 'ng';
commit;
notify pgrst, 'reload schema';
