// 資料庫更新檔：世界公告新規則（T-BCRULE，2026-12-25）：紫色以上裝備、強化成功 +10 以上、來源齊全。
//   node tools/gen-patch-bcrule.mjs [線上目前的版本 commit=c96c5b3]
//   → supabase/patch-bcrule.sql（函式＋開關 bc.new：正式站 off、Beta all）、supabase/patch-bcrule-rollback.sql（還原成線上版本）
// PGlite 演練：線上版本＋更新檔（兩次）＝新版；還原（兩次）＝線上版本。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'c96c5b3', lf = (s) => s.replace(/\r\n/g, '\n')
const S = lf(fs.readFileSync(new URL('supabase/schema.sql', root), 'utf8')), show = (f) => lf(execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 27 })), O = show('supabase/schema.sql'), L = show('supabase/loot.sql')
// 每個 public 函式的最後一次定義（同名重複定義時，後面的才是線上的版本）
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x; while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) } return m }
const o = fns(O), n = fns(S), changed = [...n.keys()].filter((k) => o.has(k) && o.get(k) !== n.get(k)).sort(), added = [...n.keys()].filter((k) => !o.has(k))
const EXP = '_bc_add,_run_drop,_run_finish,enhance_bless,enhance_item,raid_end,wb_chest_open,wb_claim,xmas_buy'
if (changed.join() !== EXP || added.join() !== '_bc_new,_bc_q,_bc_enh' || [...o.keys()].some((k) => !n.has(k))) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed}`)
const FN = [...changed, ...added].map((k) => `'${k}'`).join(', ')
const patch = `-- OLDLAND Survivors 資料庫更新：世界公告新規則（T-BCRULE）。由 tools/gen-patch-bcrule.mjs 產生，請勿手動修改。
-- 可重複執行。只動公告的觸發條件與來源，不改掉落、機率、存檔、信件。開關 game_config 'bc'.new：正式站 off（照舊規則）、Beta all。
-- 正式上線：update public.game_config set v = jsonb_set(v, '{new,prod}', '"all"') where k = 'bc'。回退：patch-bcrule-rollback.sql。
begin;
insert into public.game_config (k, v) values ('bc', '{"new":{"prod":"off","beta":"all"}}'::jsonb) on conflict (k) do nothing;
${added.map((k) => n.get(k)).join('\n')}
revoke all on function public._bc_new(), public._bc_q(integer), public._bc_enh(integer, boolean) from public, anon, authenticated;
${changed.map((k) => n.get(k)).join('\n')}
commit;
select (select v from public.game_config where k = 'bc') as bc, (select string_agg(p.proname || '=' || left(md5(replace(p.prosrc, chr(13), '')), 8), ' ' order by p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in (${FN})) as fn;
`
const back = `-- 還原 patch-bcrule.sql（T-BCRULE）：函式回到 ${ref}、移除開關。可重複執行。
begin;
${changed.map((k) => o.get(k)).join('\n')}
drop function if exists public._bc_enh(integer, boolean), public._bc_q(integer), public._bc_new();
delete from public.game_config where k = 'bc';
commit;
`
fs.writeFileSync(new URL('supabase/patch-bcrule.sql', root), patch); fs.writeFileSync(new URL('supabase/patch-bcrule-rollback.sql', root), back)
const sig = async (db) => JSON.stringify((await db.query(`select p.proname, pg_get_function_identity_arguments(p.oid) i, replace(pg_get_functiondef(p.oid), chr(13), '') d, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' order by 1, 2`)).rows)
const cfg = async (db) => JSON.stringify((await db.query(`select k, v from public.game_config where k <> 'spec' order by k`)).rows) // spec：觀戰金鑰，每次建庫隨機產生
const [A, B] = await Promise.all([boot({ sql: [O, L] }), boot({ sql: [S, L] })]), s0 = await sig(A.db), c0 = await cfg(A.db)
await A.db.exec(patch); const fp = (await A.db.query(patch.slice(patch.lastIndexOf('\nselect (select v') + 1))).rows[0]; await A.db.exec(patch)
const same = await sig(A.db) === await sig(B.db) && await cfg(A.db) === await cfg(B.db)
await A.db.exec(back); await A.db.exec(back); const undone = await sig(A.db) === s0 && await cfg(A.db) === c0
const old = (await A.db.query(`select string_agg(p.proname || '=' || left(md5(replace(p.prosrc, chr(13), '')), 8), ' ' order by p.proname) fn from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in (${FN})`)).rows[0]
console.log('線上應有的舊指紋：', old.fn); console.log('套用後應有的指紋：', JSON.stringify(fp))
console.log(same ? '✓ 線上＋更新檔（兩次）＝新版' : '✗ 更新後和新版不同'); console.log(undone ? '✓ 還原＝線上版本' : '✗ 還原後和線上不同'); process.exit(same && undone ? 0 : 1)
