// 產生 v1.0.3 的資料庫更新檔（只含 schema.sql 有變更的部分＋loot.sql＋loot-beta.sql），並在 PGlite 演練：
// 「正式站目前的版本（預設 main）＋更新檔」和「整份新版 schema.sql＋loot.sql＋loot-beta.sql」的函式、權限、設定必須完全相同；既有存檔一個位元組都不變。
//   node tools/gen-patch-103.mjs [舊版 commit=main]  →  supabase/patch-v1.0.3.sql
// 只用在測試期間（2026-12-06 已執行過）。v1.0.3 正式公開後沒有 loot-beta.sql，這支不再使用：公開只要執行 supabase/loot.sql。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'main'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql')
if (!/'loot_beta'/.test(LB) || /'loot_beta'/.test(L)) throw new Error('loot.sql 必須是正式設定、loot-beta.sql 必須是測試設定（node tools/gen-loot-sql.mjs --beta）；v1.0.3 已公開，不需要再產生這個更新檔')
const fn = (name) => { const a = S.indexOf(`create or replace function public.${name}(`); if (a < 0) throw new Error('找不到 ' + name); const b = S.indexOf('\nend $$;', a); const b2 = S.indexOf('$$;', a); const e = (b >= 0 && b <= S.indexOf('\ncreate or replace function', a + 10) || S.indexOf('\ncreate or replace function', a + 10) < 0 ? b + 8 : b2 + 3); return S.slice(a, e) + '\n' }
const town = S.slice(S.indexOf('-- ───────────────────────── 倉庫・裝備商店（v1.0.3）'))
const patch = `-- OLDLAND Survivors v1.0.3 資料庫更新（倉庫、裝備商店、新掉落池）。由 tools/gen-patch-103.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會動到任何存檔內容：
--   只新增／更新函式、game_config 'loot'（正式設定，掉落表不變）與 'loot_beta'（新掉落池，只有測試玩家／GM 使用），
--   並把存檔裡已有的通關紀錄補進 run_firsts（解鎖檢查用，不發獎勵）。新功能預設只對測試玩家／GM 開放。
begin;
${fn('save_put')}
${fn('_inv_all')}
${fn('_qlock')}
revoke execute on function public._inv_all(jsonb) from public, anon, authenticated;
${fn('account_bootstrap')}
${fn('_firsts_backfill')}
revoke execute on function public._firsts_backfill() from public, anon, authenticated;
${fn('_cfg')}
${fn('_gear_pick')}
${fn('_board_make')}
${fn('_elite_cap')}
${fn('_run_drop')}
${fn('run_start')}
${town}
${L}
${LB}
select public._firsts_backfill() as firsts_backfill;
commit;
`
fs.writeFileSync(new URL('supabase/patch-v1.0.3.sql', root), patch)
// 演練
const sig = async (db) => [...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, v::text v from public.game_config order by k`)).rows, { k: 'enh', v: JSON.stringify((await db.query(`select * from public.enh_items order by 1`)).rows) }]
const A = await boot({ sql: [show('supabase/schema.sql'), show('supabase/loot.sql')] })
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
await A.db.query(`update public.saves set data = data || '{"dg":{"goblin":{"clear":3},"goblin@1":{"clear":1},"goblin@2":{"clear":0},"crypt":{"clear":"x"}}}'::jsonb where user_id = $1`, [u]) // 既有角色的通關紀錄
const before = JSON.stringify((await A.db.query('select user_id, data, rev from public.saves')).rows)
await A.db.exec(patch); await A.db.exec(patch)
const B = await boot({ beta: true })
const fz = (await A.db.query(`select dungeon || '@' || diff k from public.run_firsts where user_id = $1 order by 1`, [u])).rows.map((x) => x.k).join()
if (fz !== 'goblin@0,goblin@1') { console.log('run_firsts 補登錯誤：', fz); process.exit(1) }
const a = await sig(A.db), b = await sig(B.db), CR = String.fromCharCode(13), ma = new Map(a.map((x) => [x.k, x.v.split(CR).join('')])), mb = new Map(b.map((x) => [x.k, x.v.split(CR).join('')]))
const diff = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k))
const same = !diff.length, kept = before === JSON.stringify((await A.db.query('select user_id, data, rev from public.saves')).rows)
console.log(`patch-v1.0.3.sql ${(patch.length / 1024).toFixed(0)} KB；${ref}＋更新檔（執行兩次） vs 整份新版：${same ? '完全相同 ✓' : '不同 ✗'}；既有存檔${kept ? '沒有變動 ✓' : '被改動 ✗'}`)
if (!same) { console.log('不同的項目：', diff.join('、')); const k = diff[0], x = ma.get(k) || '', y = mb.get(k) || ''; let i = 0; while (x[i] === y[i]) i++; console.log(k, JSON.stringify(x.slice(i - 60, i + 120)), JSON.stringify(y.slice(i - 60, i + 120))) }
process.exit(same && kept ? 0 : 1)
