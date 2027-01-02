// 產生並驗證 supabase/patch-awq.sql（與 -rollback、release-awq）：node tools/gen-patch-awq.mjs [--check]（PGlite，只在記憶體）
//   白、綠、藍裝取消高階強化覺醒（T-AWQ）。資料庫目前是 795dd95（?v=413）的 schema.sql。套用後只有 Beta 生效（awk.minq.prod = 0）；不動任何存檔、裝備、強化等級與履歷。
//   驗證：795dd95 ＋ 更新檔 ＝ 現在的 schema.sql；重複執行會停下來；還原檔 ＝ 795dd95
import { boot } from './pg-mock.mjs'
import { split } from './split-sql.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = '795dd95', DIR = new URL('../supabase/', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n')
const was = (f) => lf(execSync(`git show ${BASE}:${f}`, { encoding: 'utf8', maxBuffer: 64 << 20 })), rd = (f) => lf(fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'))
const old = was('supabase/schema.sql'), cur = rd('supabase/schema.sql'), LO = was('supabase/loot.sql')
let bad = 0, n = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 900))) }
const SQL = {
    fn: `select p.oid::regprocedure::text n, md5(pg_get_functiondef(p.oid)) || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x), '') v from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`,
    col: `select table_name || '.' || column_name n, data_type || is_nullable || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public'`,
    idx: `select indexname n, indexdef v from pg_indexes where schemaname = 'public'`,
    con: `select conrelid::regclass || '.' || conname n, pg_get_constraintdef(oid) v from pg_constraint where connamespace = 'public'::regnamespace`,
    trg: `select tgrelid::regclass || '.' || tgname n, pg_get_triggerdef(oid) v from pg_trigger where not tgisinternal`,
    rel: `select relname n, relrowsecurity || coalesce(relacl::text, '') v from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`,
    pol: `select tablename || '.' || policyname n, coalesce(qual, '') || coalesce(with_check, '') || cmd || roles::text v from pg_policies where schemaname = 'public'`,
    cfg: `select k n, v::text v from public.game_config where k <> 'spec'` // spec＝安裝時隨機產生的金鑰
}
const look = async (db) => { const o = {}; for (const k in SQL) o[k] = Object.fromEntries((await db.query(SQL[k])).rows.map((r) => [r.n, r.v]))
    const st = JSON.parse(o.cfg.stall); st.box.sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1)); o.cfg.stall = JSON.stringify(st); return o } // 擺攤禁區是一組方塊，先後順序沒有意義
const dif = (a, b, ks = Object.keys(SQL)) => ks.flatMap((k) => [...new Set([...Object.keys(a[k]), ...Object.keys(b[k])])].filter((x) => a[k][x] !== b[k][x]).map((x) => k + ':' + x))
const src = async (db) => Object.fromEntries((await db.query(`select p.oid::regprocedure::text n, md5(p.prosrc) v from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`)).rows.map((r) => [r.n, r.v]))
const strip = (s) => { let t = s; for (;;) { const u = t.replace(/^\s+/, '').replace(/^--[^\n]*(\n|$)/, ''); if (u === t) return t.trimEnd(); t = u } }
const stm = (t) => split(t, 1).map(([a, b]) => t.slice(a, b)).filter((s) => strip(s))
const diffStm = (from, to) => { const have = new Map(); for (const s of stm(from)) { const k = strip(s); have.set(k, (have.get(k) || 0) + 1) }
    return stm(to).filter((s) => { const k = strip(s), c = have.get(k) || 0; if (c) { have.set(k, c - 1); return false } return true }).map((s) => s.trim()).filter((s) => !/insert into public\.game_config/.test(strip(s).slice(0, 60))) }
ok(LO === rd('supabase/loot.sql'), 'loot.sql 沒有變')
const [A, B] = await Promise.all([boot({ sql: [old, LO] }), boot({ sql: [cur, LO] })]), a = await look(A.db), b = await look(B.db), sa = await src(A.db), sb = await src(B.db)
const gone = Object.keys(a.fn).filter((k) => !b.fn[k]), chg = Object.keys(b.fn).filter((k) => a.fn[k] && a.fn[k] !== b.fn[k]).sort(), fresh = Object.keys(b.fn).filter((k) => !a.fn[k]).sort()
ok(!gone.length && chg.length === 3 && fresh.join() === '_awk_minq()', '只改三個函式、多一個函式', { gone, chg, fresh })
const guard = (list, why) => `do $guard$ declare r record; begin
    for r in select * from (values
${list.map(([k, h]) => `        ('${k}', '${h}')`).join(',\n')}) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（${why}）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;`
const HEAD = `begin;\nset local lock_timeout = '5s';\nset local check_function_bodies = off;\n`
const show = `select 'ok' as patch, v as awk, md5((select string_agg(p.prosrc, '' order by p.proname) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_awk_minq', '_awk_code', 'awk_show_ok', 'pvp_start'))) as src from public.game_config where k = 'awk';\n`
const sql = `-- 白、綠、藍裝取消高階強化覺醒（T-AWQ，搭配 ?v=416 之後的頁面）。由 tools/gen-patch-awq.mjs 產生，不要手改。
-- 套用前：Beta 的競技場驗證服務（oldland-pvp@beta）要先換成認得 init.aq 的 pvpcore.js。
-- 只改判定，不動任何存檔、裝備、強化等級與履歷。正式站 minq.prod = 0（維持現況），Beta = 3（只有紫裝以上有覺醒）。
${HEAD}${guard(chg.map((k) => [k, sa[k]]), '可能已經套過，或資料庫不是 ?v=413 的版本')}
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '白綠藍裝取消覺醒（T-AWQ，只有 Beta）', true);

${diffStm(old, cur).join('\n\n')}

update public.game_config set v = jsonb_set(v, '{minq}', '{"prod": 0, "beta": 3}'), updated_at = now() where k = 'awk';
commit;
${show}`
const rb = `-- 還原 patch-awq.sql（T-AWQ）：三個函式回到 ?v=413 的版本，全部品質都有覺醒。由 tools/gen-patch-awq.mjs 產生，不要手改。
${HEAD}${guard(chg.map((k) => [k, sb[k]]), '沒有套過 patch-awq，或之後又改過')}
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '還原白綠藍裝取消覺醒（T-AWQ）', true);

${diffStm(cur, old).join('\n\n')}

drop function public._awk_minq();
update public.game_config set v = v - 'minq', updated_at = now() where k = 'awk';
commit;
${show}`
const rel = `-- 正式站啟用「只有紫裝以上有覺醒」（T-AWQ）。要創辦人決定之後才執行；搭配 AWQ_PUBLIC = true 的頁面，並先更新該站的競技場驗證服務。
-- 不動任何存檔與裝備。退回：把 3 改成 0 再執行一次（頁面也要退回 AWQ_PUBLIC = false）。
begin;
do $g$ begin if to_regprocedure('public._awk_minq()') is null then raise exception '還沒套 patch-awq.sql：停止'; end if; end $g$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '白綠藍裝取消覺醒正式生效（T-AWQ）', true);
update public.game_config set v = jsonb_set(v, '{minq,prod}', '3'), updated_at = now() where k = 'awk';
commit;
${show}`
const out = (f, t) => { if (process.argv.includes('--check')) ok(lf(fs.readFileSync(new URL(f, DIR), 'utf8')) === t, f + ' 和產生的內容相同'); else fs.writeFileSync(new URL(f, DIR), t) }
out('patch-awq.sql', sql); out('patch-awq-rollback.sql', rb); out('release-awq.sql', rel)
const run = async (s) => { try { await A.db.exec(s); return '' } catch (e) { try { await A.db.exec('rollback') } catch { } return String(e.message) } }
let e = await run(rel); ok(/還沒套/.test(e), '沒套更新檔就先執行正式啟用：停下來', e)
e = await run(sql); ok(!e, '套用更新檔', e)
const same = (x, y) => dif(x, y).filter((k) => k !== 'cfg:awk')
{ const c = await look(A.db); ok(!same(c, b).length && JSON.stringify(JSON.parse(c.cfg.awk).minq) === JSON.stringify(JSON.parse(b.cfg.awk).minq), '更新後和整份新版安裝完全相同（函式、權限、設定…）', dif(c, b)) }
e = await run(sql); ok(/已經套過/.test(e), '重複執行：停下來', e)
e = await run(rel); ok(!e && JSON.parse((await look(A.db)).cfg.awk).minq.prod === 3, '正式啟用檔：只改 minq.prod', e)
e = await run(rb); ok(!e && !dif(await look(A.db), a).length, '還原檔：回到套用前', e || dif(await look(A.db), a))
e = await run(sql); ok(!e, '還原後可以再套一次', e)
console.log('改動', chg.join('、'), '　大小', Buffer.byteLength(sql)); console.log(bad ? `✗ ${bad}／${n} 項失敗` : `✓ ${n} 項全部通過`); process.exit(bad ? 1 : 0)
