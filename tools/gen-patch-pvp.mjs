// 資料庫更新檔：非同步 PVP 競技場＋通用稱號收藏
//   node tools/gen-patch-pvp.mjs [線上目前的版本 commit=5442e2b]
//   → supabase/patch-pvp.sql            schema.sql 的 @title-begin～@title-end、@pvp-begin～@pvp-end 兩段（game_config 'titles'／'pvp'：正式站 off、Beta tester；12 張資料表；函式），
//                                       加上既有函式 gm_ops_set 的新版（可個別暫停的功能多一個 pvp）
//     supabase/patch-pvp-rollback.sql   還原：兩站都關閉、移除排程與新函式、gm_ops_set 回到線上版本；資料表與設定保留（排行榜、戰績、稱號收藏不刪，之後重新套用會接續）
// 既有函式只改 gm_ops_set 一個；內測服與 Beta 共用同一個資料庫，套用後內測服（on.prod = off）完全照舊。
// PGlite 演練：線上版本＋更新檔（兩次）＝新版 schema 的函式與權限；還原（兩次）＝線上版本的函式；還原後再套用 → 回到新版。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '5442e2b'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql')
const cut = (src, name) => { const a = src.indexOf(`-- @${name}-begin`), b = src.indexOf(`-- @${name}-end`); if (a < 0 || b < a) throw new Error('找不到段落 @' + name); return [a, src.slice(a, b + `-- @${name}-end`.length)] }
const [ta, title] = cut(S, 'title'), [, pvp] = cut(S, 'pvp')
const fnOf = (src) => { const m = /^create or replace function public\.gm_ops_set\([\s\S]*?^end \$\$;$/m.exec(src); if (!m) throw new Error('找不到 gm_ops_set'); return m[0] }
const SIG = 'public.gm_ops_set(text, text, jsonb, text, text, jsonb)'
const opsNew = fnOf(S), opsOld = fnOf(O)
if (opsNew === opsOld || opsNew.replace(`, 'pvp')`, ')') !== opsOld) throw new Error('gm_ops_set 的差異不是只有多一個 pvp')
if (S.slice(0, ta).replace(opsNew, () => opsOld).trimEnd() !== O.trimEnd()) throw new Error('schema.sql 在 @title／@pvp 段落與 gm_ops_set 以外和線上版本不同：這個更新檔只處理這三處')
const priv = `revoke execute on function ${SIG} from public, anon, authenticated;\ngrant execute on function ${SIG} to authenticated;\n`
const fnList = async (B) => (await B.db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig, md5(pg_get_functiondef(p.oid)) h,
    has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('public', p.oid, 'execute') pb
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows.map((r) => `${r.sig} ${r.h} ${r.a}${r.u}${r.pb}`)
const N = await boot({ sql: [S, L] }), want = await fnList(N), T = await boot({ sql: [O, L] }), base = await fnList(T)
const sigs = (l) => new Set(l.map((x) => x.split(' ').slice(0, -2).join(' ')))
const added = [...sigs(want)].filter((s) => !sigs(base).has(s))
if (added.some((s) => !/^(_?pvp_|_?title_|gm_pvp_|gm_title_)/.test(s))) throw new Error('新增的函式有不是競技場／稱號的：' + added.join('、'))
if (added.length !== 49) throw new Error('新增的函式數量不是 49：' + added.length)
const head = (t) => `-- OLDLAND Survivors 資料庫更新：非同步 PVP 競技場＋通用稱號收藏${t}。由 tools/gen-patch-pvp.mjs 產生，請勿手動修改。\n-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。\n`
const patch = head('') + `-- 套用後：正式站（內測服）關閉、Beta 站只開放測試玩家／GM。驗證服務的金鑰另外用 node tools/pvp/pvp-key.mjs 產生（資料庫只存雜湊）。\n-- 既有函式只換 gm_ops_set（營運管理中心可以個別暫停「pvp」）。\nbegin;\n\n`
    + title + '\n\n' + pvp + '\n\n-- 營運管理中心：可個別暫停的功能多一個 pvp\n' + opsNew + '\n' + priv + '\ncommit;\n'
const rollback = head('的還原') + `-- 兩站都關閉、移除排程與函式、gm_ops_set 回到套用前；pvp_*／title_* 資料表與 game_config 'pvp'／'titles' 保留（排行榜、戰績、領獎紀錄、稱號收藏都不刪）。\n-- 之後重新套用 patch-pvp.sql 會接續原本的資料；開關維持關閉，要再開由人決定。\nbegin;\n`
    + `update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'::jsonb), updated_at = now() where k in ('pvp', 'titles');\n`
    + `do $$\nbegin\n    if to_regnamespace('cron') is not null then perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'pvp-tick'; end if;\nend $$;\n`
    + added.map((s) => `drop function if exists public.${s};`).join('\n') + '\n\n' + opsOld + '\n' + priv + 'commit;\n'
const same = (a, b) => a.join('\n') === b.join('\n')
const step = async (q, exp, m) => { await T.db.exec(q); if (!same(await fnList(T), exp)) throw new Error('演練失敗：' + m); console.log('✓ ' + m) }
await step(patch, want, '線上版本＋更新檔＝新版'); await step(patch, want, '重複套用結果相同')
const cfg = (await T.db.query(`select k, v -> 'on' o from public.game_config where k in ('pvp', 'titles')`)).rows
if (cfg.length !== 2 || cfg.some((c) => c.o.prod !== 'off' || c.o.beta !== 'tester')) throw new Error('開關預設值不對')
await step(rollback, base, '還原＝線上版本'); await step(rollback, base, '重複還原結果相同'); await step(patch, want, '還原後再套用＝新版')
fs.writeFileSync(new URL('supabase/patch-pvp.sql', root), patch); fs.writeFileSync(new URL('supabase/patch-pvp-rollback.sql', root), rollback)
console.log(`已產生 supabase/patch-pvp.sql（${patch.length} 字）與 patch-pvp-rollback.sql；新增函式 ${added.length} 個`)
process.exit(0)
