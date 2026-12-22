// v1.21.0「凜冬熔爐・首領覺醒」正式發布：產生 supabase/release-forge.sql 與 release-forge-rollback.sql。
//   node tools/gen-release-forge.mjs [發布前的 commit（預設 9880c78：正式 loot.sql＝v1.20.3、loot-beta.sql＝Beta ?v=306）] [cv（預設 307）]
// 檔名不用 release-1210：內部開發版本 1.21.0（戰友，2026-12-14）已經用過。
// 發布檔是一個交易，依序：
//   ① 前提檢查：正式設定 loot 是發布前的 v1.20.3（已經是新版＝重複執行，跳過檢查）
//   ② 清除 Beta 測試期間的凜冬熔爐裝備實體（forge-beta-purge.sql；loot 已有 dg.forge 時自動跳過），備份到 bak_v1210_testgear
//   ③ loot 換成新版（loot.sql：凜冬熔爐、31 件裝備、7 種新魂魄、王城新金幣）、刪掉 loot_beta、enh_items、_qlock
//   ④ 死亡復活開放正式站（revive.on.prod = all；Beta 測試錢包規則不變）
//   ⑤ obs_rel 記錄 v1.21.0f
// 伺服器函式（patch-forge、patch-revive）要先套用（內測服＋Beta 的共用庫 Beta 時已套；公開測試服在這之前套）。可以重複執行。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const ref = process.argv[2] || '9880c78', CV = +(process.argv[3] || 307)
const rd = (p) => fs.readFileSync(new URL('../supabase/' + p, import.meta.url), 'utf8').replace(/\r/g, '')
const show = (p) => execSync(`git show ${ref}:supabase/${p}`, { encoding: 'utf8', maxBuffer: 1 << 26 }).replace(/\r/g, '')
const lit = (s) => s.match(/values \('loot(?:_beta)?', '([\s\S]*?)'::jsonb\)/)[1]
const body = (s) => s.split('\n').filter((l) => !/^--/.test(l) && !/^(begin|commit);$/.test(l)).join('\n').trim()
const newL = rd('loot.sql'), oldL = show('loot.sql'), oldB = show('loot-beta.sql')
const N = JSON.parse(lit(newL).replace(/''/g, "'")), O = JSON.parse(lit(oldL).replace(/''/g, "'"))
if (!N.dg.forge || O.dg.forge || N.dg.castle.coin[2] !== 54) throw new Error('loot.sql 不是 v1.21.0 公開版（先把 CFG.fn.test 改成 false、拿掉 castle 的 p0，並重跑 gen-loot-sql.mjs）')
const purge = rd('forge-beta-purge.sql'), pb = body(purge.slice(0, purge.indexOf('\nselect loc, count(*)')))
const KEY = '1.21.0f' // 1.21.0 已被內部開發版本（戰友）用過
const obs = JSON.stringify({ v: '1.21.0', cv: CV, loot: N.v, watch: ['凜冬熔爐各難度通關率、時間與藥水花費', '第三、四章首領戰時間與陣亡（真人）', '死亡復活的使用率與鑽石消耗', '王城與凜冬熔爐金幣產出', '第四章首殺紀錄與廣播', '自動狩獵在第三、四章的通關率'] })
const rel = `-- v1.21.0「凜冬熔爐・首領覺醒」正式發布（由 tools/gen-release-forge.mjs 產生，請勿手動修改）。先在 VPS 跑 oldland-backup.sh pre，並執行 backup-v1210f.sql。
-- 一個交易：① 前提檢查 ② 清除 Beta 測試期間的凜冬熔爐裝備 ③ 正式設定換成 v1.21.0、刪 loot_beta ④ 死亡復活開放正式站 ⑤ obs_rel。可以重複執行。
-- 公開測試服：先套 patch-forge.sql、patch-revive.sql。還原：release-forge-rollback.sql（先把用戶端退回 v1.20.3）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.21.0 凜冬熔爐・首領覺醒：正式開放', true);
do $$
declare cur jsonb := (select v from public.game_config where k = 'loot');
begin
    if cur = '${lit(newL)}'::jsonb then raise notice '正式設定已經是 v1.21.0（重複執行）'; return; end if;
    if cur is distinct from '${lit(oldL)}'::jsonb then raise exception '正式設定 loot 和發布前預期的 v1.20.3 不同，中止（請先比對）'; end if;
    if not exists (select 1 from public.game_config where k = 'revive') then raise exception '沒有 revive 設定：先套 patch-revive.sql'; end if;
    if to_regclass('public.dg_sfirst') is null then raise exception '沒有 dg_sfirst：先套 patch-forge.sql'; end if;
end $$;
-- ② 凜冬熔爐測試裝備清除（loot 已有 dg.forge 時跳過）
${pb}
-- ③ 正式設定（loot.sql）
${body(newL)}
delete from public.game_config where k = 'loot_beta'; -- 正式公開：測試設定併入正式設定
-- ④ 死亡復活：正式站開放（扣真的鑽石；Beta 站照舊只扣 Beta 測試錢包）
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now() where k = 'revive';
-- ⑤ 發布紀錄
insert into public.game_config (k, v) values ('obs_rel', jsonb_build_object('${KEY}', '${obs}'::jsonb || jsonb_build_object('sql_at', now())))
    on conflict (k) do update set v = public.game_config.v || case when public.game_config.v ? '${KEY}' then '{}'::jsonb else excluded.v end, updated_at = now();
select (select v -> 'dg' ? 'forge' from public.game_config where k = 'loot') as forge_open,
       (select v -> 'dg' -> 'castle' -> 'coin' from public.game_config where k = 'loot') as castle_coin,
       (select count(*) from public.game_config where k = 'loot_beta') as loot_beta_rows,
       (select coalesce(jsonb_object_agg(loc, n), '{}') from (select loc, count(*) n from public.bak_v1210_testgear group by loc) x) as purged,
       (select v from public.game_config where k = 'revive') as revive;
commit;
`
const rb = `-- v1.21.0 回復（由 tools/gen-release-forge.mjs 產生）。⚠ 先把用戶端退回 v1.20.3 並部署，再執行這個檔。
-- ① 死亡復活正式站關閉 ② loot 回到 v1.20.3、loot_beta 回到 Beta ?v=306 ③ obs_rel 拿掉 ${KEY}。
-- 玩家在 v1.21.0 期間取得的凜冬熔爐裝備留在存檔（伺服器設定不認得，不能穿、不能賣），重新開放後就回來；要完全還原資料改用 VPS 的 pre 備份或 bak_v1210f。
-- 被清除的測試裝備在 public.bak_v1210_testgear，需要時逐件還原。公開測試服（發布前沒有 loot_beta）：執行後再 delete from public.game_config where k = 'loot_beta'。已經花掉的復活鑽石不會自動退還（audit_log／econ 有每一筆）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.21.0 回復', true);
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'), updated_at = now() where k = 'revive';
update public.game_config set v = '${lit(oldL)}'::jsonb, updated_at = now() where k = 'loot';
insert into public.game_config (k, v) values ('loot_beta', '${lit(oldB)}'::jsonb) on conflict (k) do update set v = excluded.v, updated_at = now();
update public.game_config set v = v - '${KEY}', updated_at = now() where k = 'obs_rel';
commit;
`
fs.writeFileSync(new URL('../supabase/release-forge.sql', import.meta.url), rel); fs.writeFileSync(new URL('../supabase/release-forge-rollback.sql', import.meta.url), rb)
console.log('release-forge.sql', rel.length, 'bytes；rollback', rb.length, 'bytes')
