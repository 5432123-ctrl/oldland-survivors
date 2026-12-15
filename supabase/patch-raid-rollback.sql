-- 多人團本（patch-raid.sql）的還原檔：移除團本的函式、資料表與設定。可重複執行。
-- 注意：會刪掉每週次數、隊伍與結算紀錄（raid_week／raid_rooms／raid_members／raid_invites）；audit_log、asset_log、econ_daily 的紀錄保留。
--       已經發進玩家背包的裝備與已扣的鑽石不受影響。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '多人團本還原', true);
drop function if exists public.raid_rec_post();
drop function if exists public.raid_rec(uuid[]);
drop index if exists public.world_bc_raid;
delete from public.world_bc where kind = 'raid';
drop function if exists public.gm_raid_log(text, integer, integer, boolean);
drop function if exists public._raid_flags(uuid);
drop function if exists public._raid_st(jsonb, integer);
drop function if exists public._raid_need(uuid, text);
drop function if exists public._raid_bag(jsonb);
drop function if exists public.raid_state(boolean);
drop function if exists public.raid_create(text, boolean);
drop function if exists public.raid_join(uuid, text);
drop function if exists public.raid_match(text);
drop function if exists public.raid_match(text, boolean);
drop function if exists public._raid_rw(uuid, boolean);
drop function if exists public._raid_norw(uuid);
drop function if exists public.raid_set(text, integer);
drop function if exists public.raid_invite(text);
drop function if exists public.raid_inv(bigint, boolean);
drop function if exists public.raid_start();
drop function if exists public.raid_end(uuid, text, integer, jsonb, integer);
drop function if exists public._raid_out(uuid, boolean);
drop function if exists public._raid_gate(uuid);
drop function if exists public._raid_enter(uuid, uuid, boolean);
drop function if exists public._raid_my(uuid);
drop function if exists public._raid_view(uuid, uuid);
drop function if exists public._raid_sweep(uuid);
drop function if exists public._raid_can(uuid);
drop function if exists public._raid_week(uuid);
drop function if exists public._raid_dia(uuid);
drop function if exists public._raid_wk();
drop function if exists public._raid_env();
drop function if exists public._raid_cfg();
drop table if exists public.raid_invites;
drop table if exists public.raid_members;
drop table if exists public.raid_week;
drop table if exists public.raid_rooms;
delete from public.game_config where k = 'raid';
-- 擺攤位置規則：拿掉葛蕾塔的保護框
update public.game_config set v = jsonb_set(v, '{box}', (select coalesce(jsonb_agg(e.x order by e.i), '[]'::jsonb) from jsonb_array_elements(v -> 'box') with ordinality e(x, i) where e.x <> '[1436,624,1564,764]'::jsonb))
 where k = 'stall' and jsonb_typeof(v -> 'box') = 'array' and (v -> 'box') @> '[[1436,624,1564,764]]'::jsonb;
commit;
