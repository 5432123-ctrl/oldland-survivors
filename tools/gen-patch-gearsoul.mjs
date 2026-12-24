// 產生並驗證 supabase/patch-gearsoul.sql／patch-gearsoul-rollback.sql（v1.24.1：裝備鎖＋魂魄批量合成與新機率、保底）：node tools/gen-patch-gearsoul.mjs [--base <git 參照，預設 8111b8c＝v1.24.0>]
//   patch＝新增的函式與設定（_soul_fz、gear_lock）＋這次改到的既有函式（從 schema.sql 原樣取出）；rollback＝同一批函式在 base 版本的內容＋把開關關掉。
//   正式站預設不開（gearlock.on.prod = off、tf.fz 沒有 prod）：套用後 v1.24.0 的用戶端行為不變。
//   驗證（PGlite）：舊 schema 套 patch 後，每個函式和新 schema 建出來的一樣；可以重複套；rollback 後回到舊內容。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const lf = (s) => s.replace(/\r\n/g, '\n'), R = (f) => lf(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8'))
const bi = process.argv.indexOf('--base'), BASE = bi >= 0 ? process.argv[bi + 1] : '8111b8c'
const NEW = R('schema.sql'), OLD = lf(execSync(`git show ${BASE}:supabase/schema.sql`, { maxBuffer: 1 << 28 }).toString('utf8'))
const FNS = ['_gear_sig', '_gear_keep', 'enhance_item', 'enhance_bless', 'shop_sell', 'stall_open', '_soul_pity_v', '_soul_pity_backfill', 'soul_fuse', 'gm_tf_stats']
const fn = (src, name) => { const i = src.indexOf(`create or replace function public.${name}(`); if (i < 0) throw new Error('找不到 ' + name); const m = /\n(end )?\$\$;\n/.exec(src.slice(i)); return src.slice(i, i + m.index + m[0].length) }
const cut = (a, b) => { const i = NEW.indexOf(a), j = NEW.indexOf(b, i); if (i < 0 || j < 0) throw new Error('找不到區塊 ' + a); return NEW.slice(i, j) }
const lockBlk = cut('-- @lock-begin', '-- @lock-end'), fzBlk = cut("-- 融合的新規則（v1.24.1）", '-- 給用戶端看的（回應裡的 pv；')
const head = (t) => `-- ${t}\n-- 由 tools/gen-patch-gearsoul.mjs 從 supabase/schema.sql 產生，不要手改。可以重複執行。\n`
const patch = head('v1.24.1：裝備鎖、魂魄批量合成、融合晉升率與保底（2026-12-24）。只開 Beta；正式站不開（gearlock.on.prod = off、tf.fz 沒有 prod）。') + 'begin;\n' + fzBlk
    + 'revoke all on function public._soul_fz() from public, anon, authenticated;\n' + lockBlk + '\n' + FNS.map((n) => fn(NEW, n)).join('\n') + 'commit;\n'
    + `select (select v -> 'on' from public.game_config where k = 'gearlock') as gearlock, (select v -> 'fz' from public.game_config where k = 'tf') as fz, has_function_privilege('authenticated', 'public.gear_lock(integer, boolean, integer)', 'execute') as can_lock,\n    has_function_privilege('anon', 'public.gear_lock(integer, boolean, integer)', 'execute') or has_function_privilege('authenticated', 'public._soul_fz()', 'execute') as leak;\n`
const rollback = head('patch-gearsoul.sql 的復原：關閉上鎖與融合新規則、函式回到套用前的內容。道具上的 lk 與保底進度保留（不影響舊函式）；gear_lock 留著（解鎖仍然可以）。') + 'begin;\n'
    + `update public.game_config set v = '{"on":{"prod":"off","beta":"off"}}'::jsonb where k = 'gearlock';\nupdate public.game_config set v = v - 'fz' where k = 'tf';\n` + FNS.map((n) => fn(OLD, n)).join('\n') + 'commit;\n'
fs.writeFileSync(new URL('../supabase/patch-gearsoul.sql', import.meta.url), patch); fs.writeFileSync(new URL('../supabase/patch-gearsoul-rollback.sql', import.meta.url), rollback)
let bad = 0; const ok = (c, m, x) => { console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 300))); if (!c) bad++ }
const all = async (db) => Object.fromEntries((await db.query(`select p.oid::regprocedure::text n, pg_get_functiondef(p.oid) d, coalesce((select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a), '') acl from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.prokind = 'f'`)).rows.map((r) => [r.n, lf(r.d) + r.acl]))
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
const A = await boot({ sql: [NEW, R('loot.sql'), R('loot-beta.sql')] }), want = await all(A.db)
const B = await boot({ sql: [OLD, R('loot.sql'), R('loot-beta.sql')] }), old = await all(B.db)
await B.db.exec(patch); let got = await all(B.db); ok(!diff(want, got).length, '舊 schema 套 patch 後：全部函式的內容與權限和新 schema 一樣（沒有漏掉）', diff(want, got))
await B.db.exec(patch); got = await all(B.db); ok(!diff(want, got).length, '重複套用：結果相同')
const cf = async () => Object.fromEntries((await B.db.query(`select k, v from public.game_config where k in ('tf', 'gearlock')`)).rows.map((r) => [r.k, r.v]))
let c = await cf(); ok(c.gearlock.on.prod === 'off' && c.gearlock.on.beta === 'all' && !c.tf.fz.prod && JSON.stringify(c.tf.fz.beta.pity) === '[0,20,20,20]', '設定：只有 Beta 開放', c)
await B.db.exec(rollback); got = await all(B.db); const d = diff(old, got); ok(d.length === 2 && d.every((k) => /gear_lock|_soul_fz/.test(k)), 'rollback：既有函式回到套用前的內容（只多出兩個新函式）', d)
c = await cf(); ok(c.gearlock.on.beta === 'off' && !c.tf.fz, 'rollback：開關關閉', c)
console.log(bad ? `✗ ${bad} 項失敗` : `patch-gearsoul.sql ${patch.length} 字、rollback ${rollback.length} 字：驗證通過`); process.exit(bad ? 1 : 0)
