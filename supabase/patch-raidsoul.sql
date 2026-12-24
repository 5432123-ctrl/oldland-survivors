-- 團本帶魂魄（PLAN-011，2026-12-24 Beta）的資料庫更新檔：內容＝supabase/schema.sql 的 @raidsoul 段落，不要手改。
-- 新增：raid_members.soul／soul_at 兩欄、raid_soul 函式、game_config 'tf' 的 raid 開關（正式站 off、Beta all；已有設定不覆蓋）。
-- 不修改既有函式、玩家存檔、資產與帳號。正式站（內測服、公開測試服）開關為 off：團本規則與修改前相同。可重複執行。還原：patch-raidsoul-rollback.sql
begin;
-- @raidsoul-begin
-- ── 團本帶魂魄（PLAN-011，2026-12-24 Beta）：魂魄入體的能力與附體在多人團本也生效。
--   * 進場時由每位隊員自己的用戶端呼叫 raid_soul 一次：伺服器確認他是這一場（已開戰）的隊員、魂魄已收服，扣 1 張招魂幡，把魂魄記在隊員紀錄（raid_members.soul）。
--   * 同一場只扣一次：已經記過魂魄的隊員再呼叫（斷線重送、重返戰場、重新整理）只會拿回同一隻魂魄，不再扣。記錄與扣除在同一個交易、先鎖隊員紀錄。
--   * Beta 站照招魂系統的規則只扣 Beta 測試錢包的招魂幡；其他站扣背包裡的招魂幡（存檔版本 +1）。
--   * 開關：game_config 'tf' 的 raid（各站 off｜tester｜all；沒有設定＝off），而且招魂系統本身（_tf_on）要對這位玩家開放。正式站預設 off：規則與修改前相同。
--   * 被拒絕（關閉、沒有招魂幡、還沒收服…）不影響團本：用戶端照常進場，只是不帶魂魄。
alter table public.raid_members add column if not exists soul text;
alter table public.raid_members add column if not exists soul_at timestamptz;
update public.game_config set v = v || '{"raid":{"prod":"off","beta":"all"}}'::jsonb where k = 'tf' and not (v ? 'raid');

create or replace function public.raid_soul(p_room uuid, p_form text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    k   text;
    m   public.raid_members;
    r   public.raid_rooms;
    d   jsonb;
    rv  integer;
    res jsonb;
begin
    perform public._seat_chk(null);
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._tf_on(p.role)
       or not coalesce(public._aw_on(p.role, jsonb_build_object('on', (select gc.v -> 'raid' from public.game_config gc where gc.k = 'tf'))), false) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    select * into m from public.raid_members x where x.room = p_room and x.user_id = uid for update;
    if not found or m.left_at is not null or m.env <> public._raid_env() then return jsonb_build_object('ok', false, 'reason', 'room'); end if;
    select * into r from public.raid_rooms x where x.id = p_room;
    if not found or r.state <> 'run' then return jsonb_build_object('ok', false, 'reason', 'room'); end if;
    if m.soul is not null then return jsonb_build_object('ok', true, 'tf', m.soul, 'dup', true); end if; -- 這一場已經入體過：不再扣
    if p_form is null then return jsonb_build_object('ok', true, 'tf', null); end if;
    k := c -> 'tf' ->> 'scroll';
    if k is null or not (c -> 'tf' -> 'forms') ? p_form then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if not exists (select 1 from public.tf_unlocks u where u.user_id = uid and u.form = p_form and u.env = public._soul_env()) then return jsonb_build_object('ok', false, 'reason', 'tflock'); end if;
    if public._soul_env() = 'beta' then -- Beta 站：只扣測試招魂幡（Beta 測試錢包），背包裡的招魂幡不動
        update public.soul_tdia t set sc = t.sc - 1 where t.user_id = uid and t.sc >= 1;
        if not found then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
    else
        res := public._bag_take(d, k, 1);
        if (res ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
        d := res -> 'd'; rv := rv + 1;
        update public.saves set data = d, rev = rv, updated_at = now() where user_id = uid;
    end if;
    update public.raid_members x set soul = p_form, soul_at = now() where x.room = p_room and x.user_id = uid;
    perform public._tf_log(uid, 'raid', p_form, (c -> 'tf' -> 'forms' -> p_form ->> 'q')::integer, 1, null, null, 0, jsonb_build_object('room', p_room, 'boss', r.boss));
    perform public._econ(uid, jsonb_build_object('tf_scroll_use', 1, 'tf_raid|' || p_form, 1));
    if res is null then return jsonb_build_object('ok', true, 'tf', p_form, 'tw', public._soul_tw(uid)); end if;
    return jsonb_build_object('ok', true, 'tf', p_form, 'rev', rv, 'data', d, 'tw', public._soul_tw(uid));
end $$;
revoke execute on function public.raid_soul(uuid, text, integer) from public, anon;
grant execute on function public.raid_soul(uuid, text, integer) to authenticated;
-- @raidsoul-end
commit;
notify pgrst, 'reload schema';
