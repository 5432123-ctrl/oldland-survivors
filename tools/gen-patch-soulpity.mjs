// 產生並驗證 supabase/patch-soulpity.sql／patch-soulpity-rollback.sql（招魂保底・融合保底・招魂卷軸，PLAN-010）：node tools/gen-patch-soulpity.mjs [--base <git 參照，預設 ed5469b＝保底之前>]
//   patch＝schema.sql 的 @soulpity 區塊＋這次改到的既有函式（從 schema.sql 原樣取出）；rollback＝同一批函式在 base 版本的內容＋把開關關掉（進度表與欄位保留）。
//   驗證（PGlite）：舊 schema 套 patch 後，每個函式的內容和新 schema 建出來的一樣；可以重複套；rollback 後回到舊內容；再套一次仍然一樣。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const lf = (s) => s.replace(/\r\n/g, '\n'), R = (f) => lf(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8'))
const bi = process.argv.indexOf('--base'), BASE = bi >= 0 ? process.argv[bi + 1] : 'ed5469b' // 套用保底之前的版本（soul-combat：世界 BOSS 與競技場魂魄，?v=341）
const NEW = R('schema.sql'), OLD = lf(execSync(`git show ${BASE}:supabase/schema.sql`, { maxBuffer: 1 << 28 }).toString('utf8'))
const FNS = ['_soul_tw', 'tf_state', 'soul_summon', 'soul_fuse', 'soul_op', 'tf_kit', '_bl_keep', '_bl_owe', 'gm_mail_send']
const fn = (src, name) => { const i = src.indexOf(`create or replace function public.${name}(`); if (i < 0) throw new Error('找不到 ' + name); const m = /\n(end )?\$\$;\n/.exec(src.slice(i)); return src.slice(i, i + m.index + m[0].length) }
const blk = NEW.slice(NEW.indexOf('-- @soulpity-begin'), NEW.indexOf('-- @soulpity-end') + '-- @soulpity-end\n'.length)
const head = (t) => `-- ${t}\n-- 由 tools/gen-patch-soulpity.mjs 從 supabase/schema.sql 產生，不要手改。可以重複執行。\n`
const patch = head('招魂保底・融合保底・招魂卷軸（PLAN-010，2026-12-24）：正式站預設關閉（tf.pity.prod = off），Beta 開放。') + 'begin;\n' + blk + '\n' + FNS.map((n) => fn(NEW, n)).join('\n')
    + `\n-- 既有玩家的保底進度補算（只補 Beta 這一站；只補進度、不補發魂魄；正式站在開放時另外執行）\nselect public._soul_pity_backfill('beta', false) as backfill;\ncommit;\n`
    + `select (select v -> 'pity' from public.game_config where k = 'tf') as pity, (select v -> 'pityc' from public.game_config where k = 'tf') as pityc, (select count(*) from public.soul_pity) as pity_rows,\n    (select v -> 'items' ? 'sscn' from public.game_config where k = 'loot') as loot_items, has_function_privilege('authenticated', 'public._soul_pity_backfill(text, boolean)', 'execute') as leak;\n`
const rollback = head('patch-soulpity.sql 的復原：關閉保底與招魂卷軸、函式回到套用前的內容。保底進度表（soul_pity）與測試錢包的卷軸欄位保留（再開放時進度還在）。') + 'begin;\n'
    + `update public.game_config set v = jsonb_set(v, '{pity}', '{"prod":"off","beta":"off"}'::jsonb) where k = 'tf';\n` + FNS.map((n) => fn(OLD, n)).join('\n') + 'commit;\n'
fs.writeFileSync(new URL('../supabase/patch-soulpity.sql', import.meta.url), patch); fs.writeFileSync(new URL('../supabase/patch-soulpity-rollback.sql', import.meta.url), rollback)
// ── 驗證
let bad = 0; const ok = (c, m, x) => { console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 300))); if (!c) bad++ }
const defs = async (db) => Object.fromEntries((await db.query(`select p.proname n, pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = any($1)`, [FNS.concat(['_soul_ssc_bag', '_soul_pity_c', '_soul_pity_n', '_soul_pity_put', '_soul_pity_v', '_soul_pick', '_soul_pity_backfill'])])).rows.map((r) => [r.n, lf(r.d)])) // 工作目錄裡的 schema.sql 可能是 CRLF：比對前統一換行
const A = await boot({ beta: true }), want = await defs(A.db)
const B = await boot({ sql: [OLD, R('loot.sql'), R('loot-beta.sql')] }), old = await defs(B.db)
await B.db.exec(patch); let got = await defs(B.db)
ok(Object.keys(want).every((k) => want[k] === got[k]), '舊 schema 套 patch 後：每個函式和新 schema 一樣', Object.keys(want).filter((k) => want[k] !== got[k]))
await B.db.exec(patch); got = await defs(B.db); ok(Object.keys(want).every((k) => want[k] === got[k]), '重複套用：結果相同')
let c = (await B.db.query(`select v from public.game_config where k = 'tf'`)).rows[0].v; ok(c.pity.prod === 'off' && c.pity.beta === 'all' && c.pityc.h[1][1] === 400, '設定：正式站 off、Beta all、次數正確', c.pity)
ok((await B.db.query(`select v -> 'items' ? 'ssch' as a, (v -> 'items') ? 'sscn' as b from public.game_config where k = 'loot_beta'`)).rows.every((r) => r.a && r.b), '測試設定認得兩種卷軸')
{ const r = (await B.db.query(`select v -> 'items' -> 'sscn' as a, v -> 'stack' ->> 'ssch' as b, (v -> 'items' -> 'sscn') ? 'sell' as sell, (v -> 'val') ? 'sscn' as val from public.game_config where k = 'loot'`)).rows[0]; ok(r.a && r.b === '999' && !r.sell && !r.val, '正式設定（loot）認得兩種卷軸：可堆疊、沒有賣價、不在有價道具裡', r) }
await B.db.exec(rollback); got = await defs(B.db); ok(FNS.every((k) => old[k] === got[k]), 'rollback：既有函式回到套用前的內容', FNS.filter((k) => old[k] !== got[k]))
c = (await B.db.query(`select v from public.game_config where k = 'tf'`)).rows[0].v; ok(c.pity.prod === 'off' && c.pity.beta === 'off', 'rollback：開關關閉', c.pity)
await B.db.exec(patch); got = await defs(B.db); c = (await B.db.query(`select v from public.game_config where k = 'tf'`)).rows[0].v
ok(Object.keys(want).every((k) => want[k] === got[k]) && c.pity.beta === 'off', 'rollback 後再套 patch：函式恢復；開關維持關閉（要手動打開，不會自己打開）', c.pity)
console.log(bad ? `✗ ${bad} 項失敗` : `patch-soulpity.sql ${patch.length} bytes、rollback ${rollback.length} bytes：驗證通過`); process.exit(bad ? 1 : 0)
