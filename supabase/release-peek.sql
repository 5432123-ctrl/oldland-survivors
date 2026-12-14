-- 查看角色（勇者資訊）正式公開：讓正式站所有玩家（含訪客）可以查看別的勇者。等經營者授權後才執行。
-- 只寫入 game_config 'peek'（開放範圍）；函式、資料表、存檔、數值都不動。可重複執行。
-- 前提：patch-peek.sql 已套用（2026-12-14 Beta 時已套用）。
-- 還原：release-peek-rollback.sql（正式站關回 off；Beta 測試員照常可用）。
begin;
insert into public.game_config (k, v, updated_at) values ('peek', '{"on": {"prod": "all", "beta": "tester"}}'::jsonb, now())
    on conflict (k) do update set v = excluded.v, updated_at = now();
commit;
