-- OLDLAND Survivors：_enh_clamp 比對／限制暫存箱（從暫存箱搬回背包的強化裝備不再歸零）
-- 只替換 public._enh_clamp 一個函式（create or replace 保留既有權限）；不動任何資料。可重複執行。

create or replace function public._enh_clamp(p_new jsonb, p_old jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    prev jsonb := '{}'::jsonb; -- u → { k, e }
    seen jsonb := '{}'::jsonb;
    v    jsonb;
    o    jsonb;
    i    integer;
    key  text;
    e    integer;
    ok   integer;
begin
    if jsonb_typeof(p_new) <> 'object' then return p_new; end if;
    for v in
        select a.x from jsonb_array_elements(case when jsonb_typeof(p_old -> 'bag') = 'array' then p_old -> 'bag' else '[]'::jsonb end) a(x)
        union all
        select b.x from jsonb_each(case when jsonb_typeof(p_old -> 'eq') = 'object' then p_old -> 'eq' else '{}'::jsonb end) b(kk, x)
        union all
        select c.x from jsonb_array_elements(case when jsonb_typeof(p_old -> 'box') = 'array' then p_old -> 'box' else '[]'::jsonb end) c(x)
    loop
        if jsonb_typeof(v) = 'object' and jsonb_typeof(v -> 'e') = 'number' and v ? 'u' then
            prev := prev || jsonb_build_object(v ->> 'u', jsonb_build_object('k', v -> 'k', 'e', v -> 'e'));
        end if;
    end loop;
    if jsonb_typeof(p_new -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(p_new -> 'bag') - 1 loop
            v := p_new -> 'bag' -> i;
            continue when jsonb_typeof(v) <> 'object' or not v ? 'e';
            e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end;
            o := prev -> (v ->> 'u');
            ok := case when o is not null and o -> 'k' = v -> 'k' and not seen ? (v ->> 'u') then least(e, (o ->> 'e')::integer) else 0 end;
            if v ? 'u' then seen := seen || jsonb_build_object(v ->> 'u', true); end if;
            p_new := jsonb_set(p_new, array['bag', i::text], case when ok > 0 then jsonb_set(v, '{e}', to_jsonb(ok)) else v - 'e' end);
        end loop;
    end if;
    if jsonb_typeof(p_new -> 'eq') = 'object' then
        for key, v in select t.slot, t.x from jsonb_each(p_new -> 'eq') t(slot, x) loop
            continue when jsonb_typeof(v) <> 'object' or not v ? 'e';
            e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end;
            o := prev -> (v ->> 'u');
            ok := case when o is not null and o -> 'k' = v -> 'k' and not seen ? (v ->> 'u') then least(e, (o ->> 'e')::integer) else 0 end;
            if v ? 'u' then seen := seen || jsonb_build_object(v ->> 'u', true); end if;
            p_new := jsonb_set(p_new, array['eq', key], case when ok > 0 then jsonb_set(v, '{e}', to_jsonb(ok)) else v - 'e' end);
        end loop;
    end if;
    if jsonb_typeof(p_new -> 'box') = 'array' then
        for i in 0 .. jsonb_array_length(p_new -> 'box') - 1 loop
            v := p_new -> 'box' -> i;
            continue when jsonb_typeof(v) <> 'object' or not v ? 'e';
            e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end;
            o := prev -> (v ->> 'u');
            ok := case when o is not null and o -> 'k' = v -> 'k' and not seen ? (v ->> 'u') then least(e, (o ->> 'e')::integer) else 0 end;
            if v ? 'u' then seen := seen || jsonb_build_object(v ->> 'u', true); end if;
            p_new := jsonb_set(p_new, array['box', i::text], case when ok > 0 then jsonb_set(v, '{e}', to_jsonb(ok)) else v - 'e' end);
        end loop;
    end if;
    return p_new;
end $$;

revoke execute on function public._enh_clamp(jsonb, jsonb) from public, anon;
