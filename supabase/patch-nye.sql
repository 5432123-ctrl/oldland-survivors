-- 跨年活動「奧蘭德・新年的第一道光」（T-NYE）：伺服器端的取消開關與 GM 預演。由 tools/gen-patch-nye.mjs 產生，不要手改。
-- 只新增兩個函式；不改既有函式、資料表、玩家資料。可以重複執行。復原：patch-nye-rollback.sql
begin;
-- @nye-begin ───────────────────────── 跨年活動「奧蘭德・新年的第一道光」（T-NYE，2026-12-31；一次性活動） ─────────────────────────
-- 正式的時程寫死在頁面裡（src/nye.js：2027-01-01 00:00 台灣時間，用 restart_state 的伺服器時間校正）。伺服器不參與演出、不發任何東西、不寫任何玩家資料。這裡只有兩件事：
--   一、取消開關：'nye'.off = true → 還沒開始的頁面不演出（頁面在活動開始前 20 分鐘內問一次；問不到、沒有這個函式＝照常演出）。只在 SQL Editor 改：
--         insert into public.game_config (k, v) values ('nye', '{"off": true}'::jsonb) on conflict (k) do update set v = public.game_config.v || '{"off": true}'::jsonb;
--   二、GM 預演：'nye'.test.beta＝預演的「午夜」（毫秒）。只有 beta 頻道讀得到、設得了；公開測試服（site = single）沒有 beta 頻道，所以那裡永遠沒有預演。
create or replace function public.nye_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c  jsonb := (select g.v from public.game_config g where g.k = 'nye');
    ms bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
    t  bigint;
begin
    if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if public._client() ->> 'ch' = 'beta' and jsonb_typeof(c -> 'test' -> 'beta') = 'number' then t := (c -> 'test' ->> 'beta')::bigint; end if;
    return jsonb_build_object('ok', true, 'now', ms, 'off', coalesce(c -> 'off' = 'true'::jsonb, false),
        'test', case when t > ms - 330000 then t end); -- 預演的午夜過了 5 分 30 秒（整段演出結束）就不再帶出
end $$;
-- GM：在 Beta 開發服開始一次預演。p_sec＝幾秒後是預演的「午夜」（10～900）；0 或 null＝取消。只是畫面演出的時間，不動任何玩家資料
--   { ok, test, now } 或 { ok:false, reason: beta_only }
create or replace function public.gm_nye_test(p_sec integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    ms bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
    t  bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if public._client() ->> 'ch' <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'beta_only'); end if;
    insert into public.game_config (k, v) values ('nye', '{}'::jsonb) on conflict (k) do nothing;
    if coalesce(p_sec, 0) <= 0 then
        update public.game_config g set v = g.v #- '{test,beta}', updated_at = now() where g.k = 'nye';
    else
        t := ms + least(greatest(p_sec, 10), 900) * 1000;
        update public.game_config g set v = jsonb_set(g.v, '{test}', coalesce(g.v -> 'test', '{}'::jsonb) || jsonb_build_object('beta', t)), updated_at = now() where g.k = 'nye';
    end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_nye_test', null, jsonb_build_object('sec', p_sec, 'test', t));
    return jsonb_build_object('ok', true, 'test', t, 'now', ms);
end $$;
revoke execute on function public.nye_info(), public.gm_nye_test(integer) from public, anon, authenticated;
grant execute on function public.nye_info(), public.gm_nye_test(integer) to authenticated;
-- @nye-end
commit;
