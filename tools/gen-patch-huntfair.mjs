// 資料庫更新檔：自動狩獵沒有回報的場次改用實際戰鬥時間扣除（T-K04，2026-12-25）
//   node tools/gen-patch-huntfair.mjs [線上目前的版本 commit=20b7918]
//   → supabase/patch-huntfair.sql（函式＋開關 hunt.fair：正式站 off、Beta all）、supabase/patch-huntfair-rollback.sql（還原成線上版本）
// PGlite 演練：線上版本＋更新檔（兩次）＝新版；還原＝線上版本。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '20b7918', lf = (s) => s.replace(/\r\n/g, '\n')
const S = lf(fs.readFileSync(new URL('supabase/schema.sql', root), 'utf8')), show = (f) => lf(execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 27 })), O = show('supabase/schema.sql'), L = show('supabase/loot.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x; while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) } return m }
const o = fns(O), n = fns(S), changed = [...n.keys()].filter((k) => o.has(k) && o.get(k) !== n.get(k)).sort(), added = [...n.keys()].filter((k) => !o.has(k))
if (changed.join() !== '_hunt_close,_hunt_view' || added.join() !== '_hunt_due' || [...o.keys()].some((k) => !n.has(k))) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed}`)
const patch = `-- OLDLAND Survivors 資料庫更新：自動狩獵沒有回報的場次改用實際戰鬥時間扣除（T-K04）。由 tools/gen-patch-huntfair.mjs 產生，請勿手動修改。
-- 可重複執行。不改任何存檔、信件、已扣的時間。開關 game_config 'hunt'.fair：正式站 off（照舊）、Beta all。回退：patch-huntfair-rollback.sql。
begin;
${n.get('_hunt_due')}
revoke all on function public._hunt_due(uuid, text, timestamptz, uuid) from public, anon, authenticated;
${changed.map((k) => n.get(k)).join('\n')}
update public.game_config set v = jsonb_set(v, '{fair}', '{"prod":"off","beta":"all"}'::jsonb) where k = 'hunt' and not v ? 'fair';
select v as hunt, (select string_agg(p.proname || '=' || left(md5(replace(p.prosrc, chr(13), '')), 8), ' ' order by p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('_hunt_close', '_hunt_due', '_hunt_view')) as fn from public.game_config where k = 'hunt';
commit;
`
const back = `-- 還原 patch-huntfair.sql（T-K04）：函式回到 ${ref}、移除開關。可重複執行。
begin;
${changed.map((k) => o.get(k)).join('\n')}
drop function if exists public._hunt_due(uuid, text, timestamptz, uuid);
update public.game_config set v = v - 'fair' where k = 'hunt';
commit;
`
fs.writeFileSync(new URL('supabase/patch-huntfair.sql', root), patch); fs.writeFileSync(new URL('supabase/patch-huntfair-rollback.sql', root), back)
const sig = async (db) => JSON.stringify((await db.query(`select p.proname, replace(pg_get_functiondef(p.oid), chr(13), '') d, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' order by 1, 2`)).rows), cfg = async (db) => JSON.stringify((await db.query(`select v from public.game_config where k = 'hunt'`)).rows[0].v)
const [A, B] = await Promise.all([boot({ sql: [O, L] }), boot({ sql: [S, L] })]), s0 = await sig(A.db), c0 = await cfg(A.db)
await A.db.exec(patch); await A.db.exec(patch); const same = await sig(A.db) === await sig(B.db) && JSON.stringify(Object.entries(JSON.parse(await cfg(A.db))).sort()) === JSON.stringify(Object.entries(JSON.parse(await cfg(B.db))).sort())
await A.db.exec(back); await A.db.exec(back); const undone = await sig(A.db) === s0 && await cfg(A.db) === c0
console.log(same ? '✓ 線上＋更新檔（兩次）＝新版' : '✗ 更新後和新版不同'); console.log(undone ? '✓ 還原＝線上版本' : '✗ 還原後和線上不同'); process.exit(same && undone ? 0 : 1)
