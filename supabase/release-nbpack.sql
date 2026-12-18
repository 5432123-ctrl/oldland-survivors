-- OLDLAND Survivors 資料庫更新：新手階段禮包（T-I09）第二步（上線切換）。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。可重複執行。
-- 先套用第一步 patch-nbpack.sql。創辦人授權上線時執行，和用戶端（內測服）部署同一個時段。
-- 1. 停發舊「初心者補給」：loot.pot.gift 移除（_save_guard 不再放行補給箱與附送藥水；舊版用戶端發的會在下一次存檔被拿掉，不會整份拒收）
-- 2. 新手任務獎勵：nb1 ◉200（不發武器；領過舊補給箱的帳號不發）、nb3 ◉300、nb4 勇者手記、nb5 ◉500（強化石移除）；qbeta 併入 q
-- 3. 新手階段禮包正式站開放（nbpack.on.prod = all；Beta 維持只開放測試帳號）
-- 回退：supabase/release-nbpack-rollback.sql。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：第二步（上線）', true);
do $$ begin
    if not exists (select 1 from public.game_config where k = 'nbpack' and v ? 'credit_at') then raise exception 'T-I09：先套用第一步 patch-nbpack.sql（舊補給額度快照還沒做）'; end if;
end $$;
update public.game_config set v = v #- '{pot,gift}' where k in ('loot', 'loot_beta') and v -> 'pot' ? 'gift';
update public.game_config set v = jsonb_set(v - 'qbeta', '{q}', '{"nb1":{"gold":200,"nov0":true},"nb3":{"pre":"nb1","need":"run","secs":20,"gold":300},"nb4":{"pre":"nb3","give":[["jobbook",1]]},"nb5":{"pre":"nb4","need":"enh","gold":500}}'::jsonb) where k = 'quest';
-- Beta 驗收用的 only／fresh 一起拿掉：留著的話正式站只有清單裡的帳號看得到禮包
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'::jsonb) - 'only' - 'fresh' where k = 'nbpack';
commit;
