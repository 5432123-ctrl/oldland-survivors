// 資料庫更新檔：取消副本、團本、世界 BOSS 的隨機藥水產出（T-POTSRC，2026-12-25 創辦人）。
//   node tools/gen-patch-potsrc.mjs [線上目前的版本 commit=88ada67]
//   → supabase/patch-potsrc.sql（函式＋開關 potdrop：正式站 all 照舊、Beta off 停止產出）、supabase/patch-potsrc-rollback.sql（還原成線上版本）
// PGlite 演練：線上版本＋更新檔（兩次）＝新版；還原（兩次）＝線上版本；既有存檔不變。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '88ada67', lf = (s) => s.replace(/\r\n/g, '\n')
const S = lf(fs.readFileSync(new URL('supabase/schema.sql', root), 'utf8')), show = (f) => lf(execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 27 })), O = show('supabase/schema.sql'), L = show('supabase/loot.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x; while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) } return m }
const o = fns(O), n = fns(S), changed = [...n.keys()].filter((k) => o.has(k) && o.get(k) !== n.get(k)).sort(), added = [...n.keys()].filter((k) => !o.has(k))
if (changed.join() !== '_raid_bag,_run_drop' || added.join() !== '_pot_drop' || [...o.keys()].some((k) => !n.has(k))) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed}`)
const FN = [...changed, ...added].map((k) => `'${k}'`).join(', '), a = S.indexOf('-- @potdrop-begin'), b = S.indexOf('-- @potdrop-end')
const fpq = `select (select v from public.game_config where k = 'potdrop') as potdrop, (select string_agg(p.proname || '=' || left(md5(replace(p.prosrc, chr(13), '')), 8), ' ' order by p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in (${FN})) as fn;`
const patch = `-- OLDLAND Survivors 資料庫更新：取消隨機藥水產出（T-POTSRC）。由 tools/gen-patch-potsrc.mjs 產生，請勿手動修改。
-- 可重複執行。只在開關關閉的站停止精英、團本、世界 BOSS 給藥水；不改存檔、玩家持有的藥水、信件、售價、恢復量、其他掉落與機率。
-- 開關 game_config 'potdrop'.on：正式站 all（照舊）、Beta off（停止產出）。
-- 正式上線：update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = 'potdrop'。回退：patch-potsrc-rollback.sql。
begin;
${S.slice(a, b)}${changed.map((k) => n.get(k)).join('\n')}
commit;
${fpq}
`
const back = `-- 還原 patch-potsrc.sql（T-POTSRC）：函式回到 ${ref}、移除開關（精英與團本恢復給藥水）。可重複執行。
begin;
${changed.map((k) => o.get(k)).join('\n')}
drop function if exists public._pot_drop();
delete from public.game_config where k = 'potdrop';
commit;
`
fs.writeFileSync(new URL('supabase/patch-potsrc.sql', root), patch); fs.writeFileSync(new URL('supabase/patch-potsrc-rollback.sql', root), back)
const sig = async (db) => JSON.stringify((await db.query(`select p.proname, pg_get_function_identity_arguments(p.oid) i, replace(pg_get_functiondef(p.oid), chr(13), '') d, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' order by 1, 2`)).rows)
const cfg = async (db) => JSON.stringify((await db.query(`select k, v from public.game_config where k <> 'spec' order by k`)).rows) // spec：觀戰金鑰，每次建庫隨機產生
const [A, B] = await Promise.all([boot({ sql: [O, L] }), boot({ sql: [S, L] })])
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
await A.db.query(`update public.saves set data = data || '{"bag":[{"u":1,"k":"pot_r","n":321},{"u":2,"k":"pot_w","n":7}]}'::jsonb where user_id = $1`, [u])
const sv = async () => JSON.stringify((await A.db.query('select user_id, data, rev, updated_at from public.saves')).rows), s0 = await sig(A.db), c0 = await cfg(A.db), v0 = await sv()
await A.db.exec(patch); const fp = (await A.db.query(fpq)).rows[0]; await A.db.exec(patch)
const same = await sig(A.db) === await sig(B.db) && await cfg(A.db) === await cfg(B.db)
await A.db.exec(back); await A.db.exec(back); const undone = await sig(A.db) === s0 && await cfg(A.db) === c0, kept = await sv() === v0
const old = (await A.db.query(fpq)).rows[0]
console.log('線上應有的舊指紋：', old.fn); console.log('套用後應有的指紋：', JSON.stringify(fp))
console.log(same ? '✓ 線上＋更新檔（兩次）＝新版' : '✗ 更新後和新版不同'); console.log(undone ? '✓ 還原＝線上版本' : '✗ 還原後和線上不同'); console.log(kept ? '✓ 玩家存檔與持有的藥水不變' : '✗ 存檔被改動')
process.exit(same && undone && kept ? 0 : 1)
