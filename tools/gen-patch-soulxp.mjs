// 魂魄的 JOB 經驗加成（2026-12-13，Beta）資料庫更新檔
//   node tools/gen-patch-soulxp.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-soulxp.sql、supabase/patch-soulxp-rollback.sql
// 只變更 public._job_run：這一場入體的魂魄（runs.tf）依品質乘上設定裡的 tf.jx[品質] %。設定沒有 tf.jx = 不加成，
//   所以只執行這份更新檔、不執行 loot-beta.sql 時，任何人的 JOB 經驗都和現在一樣；loot-beta.sql（測試設定）有 jx，只影響測試玩家與 GM。
// PGlite 演練：
//   1. 線上版本＋更新檔（兩次）＝ 新版 schema.sql；資料不變
//   2. 線上版本＋更新檔＋還原檔（兩次）＝ 線上版本
//   3. 結算數值：沒有魂魄／正式設定／不認得的魂魄 = 原本的經驗；測試設定 × (1 + jx[品質] / 100)
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'HEAD'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql'), O = show('supabase/schema.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
if (changed.join() !== '_job_run' || added.length || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const patch = `-- OLDLAND Survivors 資料庫更新：魂魄的 JOB 經驗加成（2026-12-13，Beta）。由 tools/gen-patch-soulxp.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 變更 public._job_run：入體的魂魄（runs.tf）依品質乘上設定的 tf.jx[品質] %。設定沒有 tf.jx（正式設定 loot 在公開前沒有）= 不加成。
-- 不改任何存檔、帳號、設定或權限。回退：執行 supabase/patch-soulxp-rollback.sql。
begin;
${newF.get('_job_run')}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：取消魂魄的 JOB 經驗加成。由 tools/gen-patch-soulxp.mjs 產生，請勿手動修改。可重複執行。
begin;
${oldF.get('_job_run')}
commit;
`
fs.writeFileSync(new URL('supabase/patch-soulxp.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-soulxp-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const snap = async (A) => JSON.stringify([(await A.db.query('select user_id, data, rev from public.saves order by user_id')).rows,
    (await A.db.query('select id, user_id, tf, settled_at from public.runs order by id')).rows])
// 1、2：線上版本（正式設定＋測試設定）
const A = await boot({ sql: [O, L, LB] })
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
const rs = (await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).body, run = rs && rs.run
if (!run) throw new Error('run_start 失敗：' + JSON.stringify(rs))
const s0 = await snap(A), sigOld = await sig(A.db)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
// 3：直接用這一場的紀錄算 JOB 經驗（擊殺 500 隻一般怪、2 精英、1 王、通關、10 分鐘）
await A.db.query(`update public.runs set elites = 2, kings = 1, lords = 1 where id = $1`, [run])
const jx = async (tf, key) => { await A.db.query(`update public.runs set tf = $2 where id = $1`, [run, tf])
    return (await A.db.query(`select public._job_run(r, 500, 600, true, (select v from public.game_config where k = $2)) x from public.runs r where r.id = $1`, [run, key])).rows[0].x }
const base = await jx(null, 'loot'), cfgB = JSON.parse((await A.db.query(`select v::text v from public.game_config where k = 'loot_beta'`)).rows[0].v)
const cases = [['沒有魂魄（正式設定）', null, 'loot', base], ['紅色魂魄（正式設定，沒有 jx）', 'glord', 'loot', base], ['沒有魂魄（測試設定）', null, 'loot_beta', base], ['不認得的魂魄（測試設定）', 'nope', 'loot_beta', base]]
for (const f of ['slime', 'goblin', 'warrior', 'gking', 'glord']) cases.push([`${f}（品質 ${cfgB.tf.forms[f].q}，測試設定）`, f, 'loot_beta', null])
let ok3 = true
const rows = []
for (const [name, tf, key, exp] of cases) {
    const v = await jx(tf, key)
    // 期望值：原本的經驗 × 倍率（原本的經驗已經取整，允許 ±1 的取整差）
    const e = exp ?? Math.floor(base * (1 + cfgB.tf.jx[cfgB.tf.forms[tf].q] / 100))
    const good = Math.abs(v - e) <= 1; ok3 = ok3 && good; rows.push(`   ${good ? '✓' : '✗'} ${name}：${v}（期望約 ${e}）`)
}
await A.db.query(`update public.runs set tf = null, elites = 0, kings = 0, lords = 0 where id = $1`, [run])
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const d2 = diff(await sig(A.db), sigOld), k2 = (await snap(A)) === s0
console.log(`patch-soulxp.sql ${(patch.length / 1024).toFixed(1)} KB；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}`)
console.log(`2. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓'}；資料${k2 ? '沒變 ✓' : '被改動 ✗'}`)
console.log(`3. 結算數值（基準 ${base}）：\n${rows.join('\n')}`)
process.exit(!d1.length && !d2.length && k1 && k2 && ok3 ? 0 : 1)
