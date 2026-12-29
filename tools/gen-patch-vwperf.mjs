// 產生並驗證 supabase/launch/internal/9-vwperf.sql（與復原檔）：node tools/gen-patch-vwperf.mjs [--check]（PGlite，只在記憶體）
//   內測服＋Beta 已套過 7-vwpool（基準 88a551d 的 schema.sql）；這一份只換 _vw_gear（裝備獎項名單）的寫法：掉落設定只拆一次，結果完全相同。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const lf = (s) => s.replace(/\r\n/g, '\n'), P = (f) => new URL('../supabase/' + f, import.meta.url), rd = (f) => lf(fs.readFileSync(P(f), 'utf8')), F = 'launch/internal/9-vwperf.sql', R = 'launch/internal/9-vwperf-rollback.sql', SIG = '_vw_gear(jsonb,integer,jsonb)'
let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 600))) }
const old = lf(execSync('git show 88a551d:supabase/schema.sql', { encoding: 'utf8', maxBuffer: 64 << 20 }))
const [A, B] = await Promise.all([boot({ sql: [old, rd('loot.sql')] }), boot({ sql: [rd('schema.sql'), rd('loot.sql')] })])
const look = async (db) => { const q = async (s) => (await db.query(s)).rows; return { fn: Object.fromEntries((await q(`select p.oid::regprocedure::text s, pg_get_functiondef(p.oid) d, md5(p.prosrc) m, p.proacl::text a from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`)).map((r) => [r.s, r])), cfg: JSON.stringify(await q(`select k, v from public.game_config where k <> 'spec' order by k`)) } }
const a = await look(A.db), b = await look(B.db), chg = Object.keys(b.fn).filter((k) => !a.fn[k] || a.fn[k].d !== b.fn[k].d || a.fn[k].a !== b.fn[k].a)
ok(chg.join() === SIG && Object.keys(a.fn).length === Object.keys(b.fn).length && a.cfg === b.cfg, '和線上版只差 _vw_gear 這一個函式，設定完全相同', chg)
// 結果逐項相同：品質 0～6 × 副本組合 × 排除清單 × 殘缺設定
const cases = async (db) => { const v = (await db.query(`select v from public.game_config where k = 'vwheel'`)).rows[0].v, g3 = (await db.query(`select public._vw_gear($1, 3, (select v from public.game_config where k = 'loot')) g`, [v])).rows[0].g, out = []
    for (const c of [v, { ...v, x: g3.slice(0, 7) }, { ...v, dg: ['goblin'] }, { ...v, dg: ['forge', 'crypt', 'none'] }, { ...v, dg: [] }, { ...v, dg: 'x' }, {}]) for (let q = 0; q <= 6; q++) out.push((await db.query(`select public._vw_gear($1, $2, (select v from public.game_config where k = 'loot')) g`, [c, q])).rows[0].g)
    for (const l of [null, {}, { items: {}, dg: { goblin: { king: [['g_a', 1]] } } }]) out.push((await db.query(`select public._vw_gear($1, 3, $2) g`, [v, l])).rows[0].g); return out }
const ca = await cases(A.db), cb = await cases(B.db); ok(JSON.stringify(ca) === JSON.stringify(cb) && ca.filter(Boolean).length > 15, `裝備名單逐項相同（${ca.length} 種組合，${ca.slice(0, 7).map((x) => x ? x.length : 0).join('／')} 件）`, ca.map((x, i) => JSON.stringify(x) === JSON.stringify(cb[i]) ? 0 : [i, x, cb[i]]).filter(Boolean).slice(0, 2))
const ms = async (db) => { const t = performance.now(); for (let i = 0; i < 5; i++) await db.query(`select public._vw_bad(v) from public.game_config where k = 'vwheel'`); return (performance.now() - t) / 5 }
const ta = await ms(A.db), tb = await ms(B.db); console.log(`  設定檢查一次（本機，只供參考）：${ta.toFixed(0)} → ${tb.toFixed(1)} 毫秒；線上掉落設定是壓縮存放，舊寫法每件裝備解壓縮一次，2026-12-30 內測服實測 560 → 10.5 毫秒`)
const make = (x, y, why) => `-- 內測服＋Beta 共用資料庫：${why}。由 tools/gen-patch-vwperf.mjs 產生，不要手改。
-- 不停機、不動玩家存檔、不改獎池、機率與開放對象。公開測試服開服時用整份 schema.sql，不用這一份。
begin;
set local lock_timeout = '5s';
do $guard$ begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.${SIG}')) is distinct from '${x.fn[SIG].m}' then raise exception '函式和預期的版本不同（可能已經套過）：停止，什麼都沒有改'; end if;
end $guard$;
create temp table _vwp on commit drop as select q, public._vw_gear(w.v, q, l.v) g from public.game_config w, public.game_config l, generate_series(1, 5) q where w.k = 'vwheel' and l.k = 'loot';
${y.fn[SIG].d.trimEnd()};
do $same$ begin
    if exists (select 1 from _vwp t, public.game_config w, public.game_config l where w.k = 'vwheel' and l.k = 'loot' and public._vw_gear(w.v, t.q, l.v) is distinct from t.g) then raise exception '裝備名單和原本不同：停止，什麼都沒有改'; end if;
end $same$;
commit;
select v -> 'on' as on_, jsonb_array_length(v -> 'pool') as n, public._vw_bad(v) as bad from public.game_config where k = 'vwheel';
`
const fwd = make(a, b, '村莊小瑪莉的設定檢查加速（結果相同）'), rev = make(b, a, '村莊小瑪莉的設定檢查改回原本的寫法')
if (process.argv.includes('--check')) ok(rd(F) === fwd && rd(R) === rev, '檔案和產生結果相同'); else { fs.writeFileSync(P(F), fwd); fs.writeFileSync(P(R), rev) }
const run = async (s) => { try { await A.db.exec(s); return '' } catch (e) { try { await A.db.exec('rollback') } catch { } return e.message } }
let e = await run(fwd); ok(e === '', '更新檔套用成功', e); let c = await look(A.db); ok(c.fn[SIG].d === b.fn[SIG].d && c.fn[SIG].a === b.fn[SIG].a && c.cfg === a.cfg, '基準＋更新檔＝現在的 schema（含權限）')
ok(/已經套過/.test(await run(fwd)), '重複執行會停下來'); e = await run(rev); ok(e === '', '復原檔套用成功', e); c = await look(A.db); ok(c.fn[SIG].d === a.fn[SIG].d && c.fn[SIG].a === a.fn[SIG].a, '復原後和原本相同')
await A.db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`); ok(/公開測試服/.test(await run(fwd)), '公開測試服的資料庫會停下來')
console.log(bad ? `失敗 ${bad}` : '全部通過'); process.exit(bad ? 1 : 0)
