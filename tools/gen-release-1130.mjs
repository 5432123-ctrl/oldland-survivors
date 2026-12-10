// 產生 v1.13.0 正式發布 SQL：supabase/release-1130.sql 與 release-1130-rollback.sql。
//   一個交易依序：① Beta 測試裝備清除（gear-beta-purge.sql 的內容）② 正式設定 loot 與測試設定 loot_beta 換成 v20（loot.sql／loot-beta.sql 的內容）③ obs_rel 記錄發布。
//   清除和開放在同一個交易裡：中間沒有空窗，測試期間的新裝備不會在清除後、開放前又掉出來。伺服器函式（patch-1130.sql）Beta 時已套用，這裡不重複。
//   node tools/gen-release-1130.mjs   （先跑 gen-loot-sql.mjs、gen-loot-sql.mjs --beta、gen-gear-purge.mjs）
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import '../src/loot.js'
const L = globalThis.OL_LOOT, rd = (p) => fs.readFileSync(new URL('../supabase/' + p, import.meta.url), 'utf8').replace(/\r/g, '')
const body = (s) => s.split('\n').filter((l) => !/^--/.test(l) && !/^(begin|commit);$/.test(l)).join('\n').trim()
const purge = rd('gear-beta-purge.sql'), pb = purge.slice(purge.indexOf('create table if not exists public.bak_v1130_testgear'), purge.indexOf('\ncommit;'))
const q = (o) => "'" + JSON.stringify(o).replace(/'/g, "''") + "'"
const CV = +(process.argv[2] || 148)
const REL = { v: '1.13.0', cv: CV, loot: L.CFG.v, gn: { cv: L.CFG.gn.cv, n: L.CFG.gn.k.length }, rules: { pools: 'dg.g2（品質機率 pe／pk／pl 與判定次數不變）', qmax: L.CFG.qmax },
    watch: ['品質產出', '武器／防具／飾品比例', '可穿比例', '職業配裝', 'BOSS 專屬裝備與副本選擇', '擺攤成交與價格', '紅裝產出', '戰鬥平衡', '掉落光束效能'],
    prev: { '1.12.0': { cv: 144, at: '2026-12-10T10:04:19Z' } } }
const up = `-- v1.13.0 裝備池擴充・正式發布（由 tools/gen-release-1130.mjs 產生，請勿手動修改）
-- 先執行 supabase/gear-beta-audit-readonly.sql 確認沒有非預期的污染，再執行這個檔；之後才部署 v=${CV} 用戶端。不重啟、不停止進場、不改 min_v。
-- 一個交易：① 清除 Beta 測試期間的 41 種新裝備（備份到 bak_v1130_testgear、asset_log 記 gone；擺攤中或回收案件裡有就整筆中止）
--           ② loot／loot_beta 換成 v20（新裝備、g2 掉落池、gn.cv ${L.CFG.gn.cv}；賣價照常）③ obs_rel 記錄 v1.13.0。可以重複執行（清除只會找到 0 件）。
-- 舊版用戶端（快取版本 < ${L.CFG.gn.cv}）繼續用舊掉落池，讀檔丟掉的新裝備由 _keep_new 放回暫存箱。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.0 正式發布：清除 Beta 測試裝備、開放新裝備與新掉落池', true);
${pb.trim()}
${body(rd('loot.sql'))}
${body(rd('loot-beta.sql'))}
insert into public.game_config (k, v) values ('obs_rel', jsonb_build_object('1.13.0', ${q(REL)}::jsonb || jsonb_build_object('sql_at', now())))
    on conflict (k) do update set v = public.game_config.v || case when public.game_config.v ? '1.13.0' then '{}'::jsonb else excluded.v end, updated_at = now();
commit;
`
const old = (p) => body(execSync('git show 7b1e227:supabase/' + p, { maxBuffer: 1 << 26 }).toString().replace(/\r/g, ''))
const down = `-- v1.13.0 回復（由 tools/gen-release-1130.mjs 產生）：掉落設定回到發布前（loot v19、loot_beta 為 Beta 測試版 v20）。
-- ⚠ 先把用戶端退回 v1.12.0 並部署，再執行這個檔。發布後玩家已經拿到的新裝備：設定不認得 → 存檔檢查會把它們丟掉，執行前請先決定如何處理（不要直接執行）。
-- 清除的測試裝備不會還原（備份在 bak_v1130_testgear）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.0 回復', true);
${body(execSync('git show main:supabase/loot.sql', { maxBuffer: 1 << 26 }).toString().replace(/\r/g, '')).replace(/select public\._qlock\(\) as qlock_saves;/, '')}
${old('loot-beta.sql').replace(/select public\._qlock\(\) as qlock_saves;/, '')}
commit;
`
fs.writeFileSync(new URL('../supabase/release-1130.sql', import.meta.url), up)
fs.writeFileSync(new URL('../supabase/release-1130-rollback.sql', import.meta.url), down)
console.log('release-1130.sql', up.length, 'rollback', down.length)
