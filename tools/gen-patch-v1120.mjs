// 產生 v1.12.0 的正式服 SQL：supabase/release-1120.sql 與 release-1120-rollback.sql。
//   函式內容直接從 supabase/schema.sql 逐字取出（回復檔取自發布前的版本 git 9686d0e），tools/test-release-1120.mjs 會驗證套用後和完整的 schema.sql 相同。
//   node tools/gen-patch-v1120.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import '../src/loot.js'
const DG = globalThis.OL_LOOT.CFG.dg, P2 = DG.goblin.p2, P2C = DG.crypt.p2, LV = globalThis.OL_LOOT.CFG.v
const NEW = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r/g, '')
const OLD = execSync('git show 9686d0e:supabase/schema.sql', { maxBuffer: 1 << 26 }).toString().replace(/\r/g, '')
const fn = (src, name) => { const a = src.indexOf(`create or replace function public.${name}(`); if (a < 0) throw new Error('找不到 ' + name); const b = src.indexOf('\nend $$;\n', a); return src.slice(a, b + 9) }
const FNS = ['submit_clear', 'run_start', '_run_drop', '_asset_check', 'dg_fast_get', '_run_obs']
const sec = (() => { const a = NEW.indexOf('-- ───────────────────────── v1.12.0 BOSS 自主戰鬥'); if (a < 0) throw new Error('找不到 v1.12.0 段落'); return NEW.slice(a).trimEnd() + '\n' })()
const q = (o) => "'" + JSON.stringify(o).replace(/'/g, "''") + "'"
const REL = { v: '1.12.0', cv: P2.cv, loot: LV, rules: { goblin: { pv: 2, kt: P2.kt, lt: P2.lt, xp: 1.2, elite: 1.2, boss: 'gk2', hp: [1.25, 1.5, 1.7] }, crypt: { pv: 2, kt: P2C.kt, lt: P2C.lt, xp: 1.2, elite: 1.2, boss: 'lk2', hp: [1, 1.15, 1.3] } },
    prev: { '1.11.0': { cv: 136, at: '2026-12-09T14:21:31Z' }, '1.11.1': { cv: 137, at: '2026-12-09T15:33:41Z' } } }
const up = `-- v1.12.0 BOSS 自主戰鬥與副本節奏革新・正式發布（由 tools/gen-patch-v1120.mjs 產生，請勿手動修改）
-- 必須在 v1.12.0 用戶端（v=${P2.cv}）部署「之前」套用：新版用戶端的哥布林之夜與亡骨墓穴 5:00 就出終局王，伺服器要先認得新節奏的場次。
-- 套用後、用戶端部署前：所有場次（正式服 v=138、Beta v=143）的快取版本都小於 ${P2.cv} → pv 0，驗證規則和套用前完全相同。
-- 不重啟、不停止進場、不改 min_v。可以重複執行。回復：release-1120-rollback.sql（要先把用戶端退回舊節奏，見該檔說明）。
-- 內容和 schema.sql 的同名函式／段落逐字相同。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.12.0 正式發布：哥布林之夜與亡骨墓穴新節奏（2:30 小王、5:00 終局王）與新版 BOSS', true);

alter table public.runs add column if not exists pv smallint not null default 0; -- v1.12.0：這一場的時間軸規則（0 舊制／2 新節奏；run_start 寫入，見 _pace_pv）
alter table public.run_obs add column if not exists pv smallint; -- v1.12.0：這一場的時間軸規則（0 舊制 6:00／2 新節奏 5:00；發布前的場次是 null）

${sec}
${FNS.map((n) => fn(NEW, n)).join('\n')}
-- 掉落設定：只加上哥布林之夜與亡骨墓穴的新節奏規則 p2 與版本號（其餘內容一個字都不動；測試玩家的 loot_beta 如果存在也一起加）
update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(v, '{dg,goblin,p2}', ${q(P2)}::jsonb), '{dg,crypt,p2}', ${q(P2C)}::jsonb), '{v}', '${LV}'::jsonb), updated_at = now()
    where k in ('loot', 'loot_beta') and v -> 'dg' ? 'goblin' and v -> 'dg' ? 'crypt' and ((v -> 'dg' -> 'goblin' -> 'p2') is distinct from ${q(P2)}::jsonb or (v -> 'dg' -> 'crypt' -> 'p2') is distinct from ${q(P2C)}::jsonb);
-- 營運觀察：記下這次發布的時間、版本與副本規則（之後的分析用它切分 v1.11.0／v1.11.1／v1.12.0；at 只在第一次套用時寫入）
insert into public.game_config (k, v) values ('obs_rel', jsonb_build_object('1.12.0', ${q(REL)}::jsonb || jsonb_build_object('sql_at', now())))
    on conflict (k) do update set v = public.game_config.v || case when public.game_config.v ? '1.12.0' then '{}'::jsonb else excluded.v end, updated_at = now();
commit;
`
const down = `-- v1.12.0 回復（由 tools/gen-patch-v1120.mjs 產生）：伺服器回到 v1.11.1 的規則（所有場次都是 6:00 的時間軸）。
-- ⚠ 順序：先把用戶端退回舊節奏並部署（P2_PUBLIC 改回 false，或 src/loot.js 拿掉兩個副本的 p2 → pace2() 為 false），等還開著 v=${P2.cv} 以上頁面的玩家重新整理後再執行這個檔。
--   先執行這個檔的話，還在用新版用戶端的玩家 5:00 打倒終局王會被伺服器當成「太早」，那一場拿不到終局王掉落與討伐寶箱。
-- 新節奏期間的最快通關紀錄（pv 2）搬到 bak_v1120_clear 保存，舊制紀錄原封不動；runs.pv、run_obs.pv 欄位保留（不影響舊函式）。可以重複執行。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.12.0 回復', true);
create table if not exists public.bak_v1120_clear (like public.clear_records);
alter table public.bak_v1120_clear enable row level security;
revoke all on public.bak_v1120_clear from anon, authenticated;
do $$ begin
    if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'clear_records' and column_name = 'pv') then
        insert into public.bak_v1120_clear select * from public.clear_records where pv <> 0;
        delete from public.clear_records where pv <> 0;
        if (select count(*) from pg_index i cross join lateral unnest(i.indkey) k where i.indrelid = 'public.clear_records'::regclass and i.indisprimary) > 3 then
            alter table public.clear_records drop constraint clear_records_pkey;
            alter table public.clear_records add primary key (dungeon, diff, user_id);
        end if;
    end if;
end $$;
${FNS.map((n) => fn(OLD, n)).join('\n')}
drop function if exists public._pace_pv(jsonb);
update public.game_config set v = jsonb_set(v #- '{dg,goblin,p2}' #- '{dg,crypt,p2}', '{v}', '18'::jsonb), updated_at = now() where k in ('loot', 'loot_beta') and (v -> 'dg' -> 'goblin' ? 'p2' or v -> 'dg' -> 'crypt' ? 'p2');
commit;
`
fs.writeFileSync(new URL('../supabase/release-1120.sql', import.meta.url), up)
fs.writeFileSync(new URL('../supabase/release-1120-rollback.sql', import.meta.url), down)
console.log('release-1120.sql', up.length, 'bytes；rollback', down.length, 'bytes')
