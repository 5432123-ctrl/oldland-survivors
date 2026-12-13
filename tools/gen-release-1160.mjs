// v1.16.0「失落的王城」正式發布：產生 supabase/release-1160.sql 與 release-1160-rollback.sql。
//   node tools/gen-release-1160.mjs [發布前的 commit（預設 fb817a9：正式 loot.sql＝v1.15.2、loot-beta.sql＝Beta v=194）]
// 先跑：supabase/backup-v1160.sql（備份）。發布檔是一個交易，依序：
//   ① 前提檢查：正式設定 loot 是發布前的 v1.15.2（已經是新版＝重複執行，跳過檢查）
//   ② 清除 Beta 測試期間的王城裝備實體（castle-beta-purge.sql 的內容；loot 已有 dg.castle 時自動跳過），備份到 bak_v1160_testgear
//   ③ loot 換成新版（loot.sql：王城、31 件裝備、9 種新魂魄、舊紫魂退役對照）、刪掉 loot_beta、enh_items、_qlock
//   ④ 正式站魂魄轉換 _soul_retire('prod')（哥布林王 → 哥布林法師、墓穴守衛長 → 喪鐘守墓人）
//   ⑤ obs_rel 記錄 v1.16.0
// 伺服器函式（patch-castle、patch-soul-retire）Beta 時已套用，這裡不重複。可以重複執行。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const ref = process.argv[2] || 'fb817a9', CV = +(process.argv[3] || 195)
const rd = (p) => fs.readFileSync(new URL('../supabase/' + p, import.meta.url), 'utf8').replace(/\r/g, '')
const show = (p) => execSync(`git show ${ref}:supabase/${p}`, { encoding: 'utf8', maxBuffer: 1 << 26 }).replace(/\r/g, '')
const lit = (s) => s.match(/values \('loot(?:_beta)?', '([\s\S]*?)'::jsonb\)/)[1]
const body = (s) => s.split('\n').filter((l) => !/^--/.test(l) && !/^(begin|commit);$/.test(l)).join('\n').trim()
const newL = rd('loot.sql'), oldL = show('loot.sql'), oldB = show('loot-beta.sql')
const N = JSON.parse(lit(newL).replace(/''/g, "'")), O = JSON.parse(lit(oldL).replace(/''/g, "'"))
if (!N.dg.castle || O.dg.castle || !N.tf.old) throw new Error('loot.sql 不是 v1.16.0 公開版（先把 CFG.kn.test 改成 false 並重跑 gen-loot-sql.mjs）')
const purge = rd('castle-beta-purge.sql'), pb = body(purge.slice(0, purge.indexOf('\nselect loc, count(*)')))
const obs = JSON.stringify({ v: '1.16.0', cv: CV, loot: N.v, watch: ['王城各難度通關率與時間', '王城掉落（紫紅裝、紅色專武）與金幣產出', '新魂魄招魂與融合', '舊紫魂轉換後的持有', '血弓使王戰生存', '王者稱號顯示（最低版本更新後）'] })
const rel = `-- v1.16.0「失落的王城」正式發布（由 tools/gen-release-1160.mjs 產生，請勿手動修改）。先執行 backup-v1160.sql。
-- 一個交易：① 前提檢查 ② 清除 Beta 測試期間的王城裝備 ③ 正式設定換成 v1.16.0、刪 loot_beta ④ 正式站舊紫魂轉換 ⑤ obs_rel。可以重複執行。
-- 還原：release-1160-rollback.sql（先把用戶端退回 v1.15.2）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.16.0 失落的王城：正式開放', true);
do $$
declare cur jsonb := (select v from public.game_config where k = 'loot');
begin
    if cur = '${lit(newL)}'::jsonb then raise notice '正式設定已經是 v1.16.0（重複執行）'; return; end if;
    if cur is distinct from '${lit(oldL)}'::jsonb then raise exception '正式設定 loot 和發布前預期的 v1.15.2 不同，中止（請先比對）'; end if;
end $$;
-- ② 王城測試裝備清除（loot 已有 dg.castle 時跳過）
${pb}
-- ③ 正式設定（loot.sql）
${body(newL)}
-- ④ 正式站舊紫魂轉換（已轉過的不會重複）
select public._soul_retire('prod') as soul_retire;
-- ⑤ 發布紀錄
insert into public.game_config (k, v) values ('obs_rel', jsonb_build_object('1.16.0', '${obs}'::jsonb || jsonb_build_object('sql_at', now())))
    on conflict (k) do update set v = public.game_config.v || case when public.game_config.v ? '1.16.0' then '{}'::jsonb else excluded.v end, updated_at = now();
select (select v -> 'dg' ? 'castle' from public.game_config where k = 'loot') as castle_open,
       (select count(*) from public.game_config where k = 'loot_beta') as loot_beta_rows,
       (select coalesce(jsonb_object_agg(loc, n), '{}') from (select loc, count(*) n from public.bak_v1160_testgear group by loc) x) as purged,
       (select count(*) from public.tf_unlocks where form in ('gking', 'warden')) + (select coalesce(sum(n), 0) from public.soul_bank where form in ('gking', 'warden')) as old_souls_left;
commit;
`
const rb = `-- v1.16.0 回復（由 tools/gen-release-1160.mjs 產生）。⚠ 先把用戶端退回 v1.15.2 並部署，再執行這個檔。
-- ① 正式站魂魄轉換退回（short＝轉換後已經融合掉的數量，請 GM 另外處理）② loot 回到 v1.15.2、loot_beta 回到 Beta v=194 ③ obs_rel 拿掉 1.16.0。
-- 玩家在 v1.16.0 期間取得的王城裝備留在存檔（伺服器設定不認得，不能穿、不能賣），重新開放後就回來；要完全還原資料改用 bak_v1160。
-- 被清除的測試裝備在 public.bak_v1160_testgear，需要時逐件還原。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.16.0 回復', true);
select public._soul_retire_undo('prod') as soul_undo;
update public.game_config set v = '${lit(oldL)}'::jsonb, updated_at = now() where k = 'loot';
insert into public.game_config (k, v) values ('loot_beta', '${lit(oldB)}'::jsonb) on conflict (k) do update set v = excluded.v, updated_at = now();
update public.game_config set v = v - '1.16.0', updated_at = now() where k = 'obs_rel';
commit;
`
fs.writeFileSync(new URL('../supabase/release-1160.sql', import.meta.url), rel); fs.writeFileSync(new URL('../supabase/release-1160-rollback.sql', import.meta.url), rb)
console.log('release-1160.sql', rel.length, 'bytes；rollback', rb.length, 'bytes')
