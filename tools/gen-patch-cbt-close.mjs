// 產生 supabase/patch-cbt-close.sql（封測自動關服，T-CLOSE，2026-12-27）。內容取自 supabase/schema.sql，不手打。
//   node tools/gen-patch-cbt-close.mjs [--check]　（--check：舊版 schema（origin/main）＋更新檔 和 新版 schema 的函式完全相同）
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const cut = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < i) throw new Error('找不到區段 ' + a); return s.slice(i, j + b.length) }
const S = rd('supabase/schema.sql')
const fn = (h, e) => cut(S, 'create or replace function public.' + h, e)
const sec = cut(S, '-- @cbtclose-begin', '-- @cbtclose-end')
const sql = `-- 封測自動關服（T-CLOSE）：伺服器時間到就進入維護，之後自動保存紀錄與資格名單。不刪檔。
-- 由 tools/gen-patch-cbt-close.mjs 產生，請勿手動修改。可以重複執行。先套 patch-fin.sql、patch-cbt-end.sql。
-- 套用後什麼都不會發生：要另外執行 _cbt_close_set 才會排定。
begin;
alter table public.restarts add column if not exists kind text;
alter table public.restarts add column if not exists show_s integer;
${fn('restart_state(p_ch text)', 'end $$;')}
${fn('_maint_now(p_ch text)', '\n$$;')}
${sec}
commit;
select proname, md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace and (proname like '\\_cbt\\_%' or proname in ('restart_state', '_maint_now')) order by 1;
`
fs.writeFileSync(new URL('supabase/patch-cbt-close.sql', root), sql); console.log(`supabase/patch-cbt-close.sql：${Buffer.byteLength(sql)} bytes`)
if (process.argv.includes('--check')) {
    const { boot } = await import('./pg-mock.mjs')
    const old = execFileSync('git', ['show', 'origin/main:supabase/schema.sql'], { cwd: new URL('.', root), maxBuffer: 1 << 26 }).toString('utf8').replace(/\r\n/g, '\n')
    const snap = async (db) => JSON.stringify([(await db.query(`select p.oid::regprocedure::text f, md5(replace(prosrc, chr(13), '')) h, proacl::text a, prosecdef d, provolatile v from pg_proc p where pronamespace = 'public'::regnamespace order by 1`)).rows,
        (await db.query(`select table_name t, column_name c, data_type d from information_schema.columns where table_schema = 'public' order by 1, 2`)).rows])
    const a = await boot({ sql: [old, rd('supabase/loot.sql')] }), before = await a.db.query(`select proname, md5(replace(prosrc, chr(13), '')) h from pg_proc where pronamespace = 'public'::regnamespace and proname in ('restart_state', '_maint_now', 'gm_restart_set', '_ops_now', '_ops_gate', '_rs_now', '_rs_stale') order by 1`)
    await a.db.exec(sql.replace(/^select proname[\s\S]*$/m, '')); await a.db.exec(sql)
    const b = await boot({ sql: [S, rd('supabase/loot.sql')] })
    const same = await snap(a.db) === await snap(b.db); console.log(same ? '✓ 舊版＋更新檔（套兩次）＝新版 schema' : '✗ 不一致'); console.log('舊版函式：', before.rows.map((r) => r.proname + ' ' + r.h).join('\n  ')); process.exit(same ? 0 : 1)
}
