// 產生並驗證 supabase/launch/internal/5-fix1229.sql：node tools/gen-patch-fix1229.mjs [--check]（PGlite，只在記憶體）
//   內測服＋Beta 已經套過 52449da 的 schema.sql；這一份只補那之後有變動的函式與設定（P2-01A 競速可信下限、P2-03A 通報補強、P0-12H 強化材料綁定），不必停機、不必整份重套。
//   驗證：52449da ＋ 更新檔 ＝ 現在的 schema.sql（函式內容、執行權限、設定、資料表欄位都相同）；重複執行會停下來；公開測試服會停下來；玩家資產不變。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = '52449da', OUT = new URL('../supabase/launch/internal/5-fix1229.sql', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n')
const old = lf(execSync(`git show ${BASE}:supabase/schema.sql`, { encoding: 'utf8', maxBuffer: 64 << 20 })), cur = lf(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
// spec＝安裝時隨機產生的金鑰，兩邊本來就不同，不比較
let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 600))) }
const look = async (db) => {
    const q = async (s) => (await db.query(s)).rows
    return {
        fn: Object.fromEntries((await q(`select p.oid::regprocedure::text sig, pg_get_functiondef(p.oid) def, md5(p.prosrc) src, coalesce((select string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' order by 1) from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee <> 0), '') || '|' || exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0) acl from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`)).map((r) => [r.sig, r])),
        cfg: Object.fromEntries((await q("select k, v from public.game_config where k <> 'spec'")).map((r) => [r.k, JSON.stringify(r.v)])),
        rel: JSON.stringify(await q(`select c.relname, a.attname, format_type(a.atttypid, a.atttypmod) t from pg_class c join pg_attribute a on a.attrelid = c.oid where c.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped order by 1, a.attnum`)) + JSON.stringify(await q(`select tgrelid::regclass::text r, tgname, pg_get_triggerdef(oid) d from pg_trigger where not tgisinternal order by 1, 2`))
    }
}
const [A, B] = await Promise.all([boot({ sql: [old] }), boot({ sql: [cur] })]), a = await look(A.db), b = await look(B.db)
const gone = Object.keys(a.fn).filter((k) => !b.fn[k]), fresh = Object.keys(b.fn).filter((k) => !a.fn[k]).sort(), chg = Object.keys(b.fn).filter((k) => a.fn[k] && a.fn[k].def !== b.fn[k].def).sort()
const cfgNew = Object.keys(b.cfg).filter((k) => !(k in a.cfg)), cfgChg = Object.keys(b.cfg).filter((k) => k in a.cfg && a.cfg[k] !== b.cfg[k])
ok(!gone.length && !cfgChg.length && a.rel === b.rel && chg.every((k) => a.fn[k].acl === b.fn[k].acl), '只有函式內容與新設定不同（沒有刪函式、改資料表、改權限、改既有設定）', { gone, cfgChg })
ok(fresh.every((k) => !/anon|authenticated/.test(b.fn[k].acl) && b.fn[k].acl.endsWith('|false')), '新函式玩家都不能呼叫', fresh)
const sql = `-- 內測服＋Beta 共用資料庫：候選版 ?v=378 上線後的補強（P2-01A 競速紀錄可信下限、P2-03A 重大異常通報與營運快照、P0-12H 新手禮包強化材料綁定）。由 tools/gen-patch-fix1229.mjs 產生，不要手改。
-- 不動玩家存檔、不需要維護；綁定數量的畫面在 ?v=379（舊頁面照常能玩，只是不會顯示綁定）。只能在套過 ${BASE} 版 schema.sql 的內測服資料庫執行一次；公開測試服開服時用整份 schema.sql，不用這一份。
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    for r in select * from (values
${chg.map((k) => `        ('${k}', '${a.fn[k].src}')`).join(',\n')}) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（可能已經套過）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '候選版補強：競速可信下限、異常通報、強化材料綁定', true);
${cfgNew.map((k) => `insert into public.game_config (k, v) values ('${k}', '${b.cfg[k].replace(/'/g, "''")}'::jsonb) on conflict (k) do nothing;`).join('\n')}

${[...fresh, ...chg].map((k) => b.fn[k].def.trimEnd() + ';').join('\n\n')}

revoke execute on function ${fresh.map((k) => 'public.' + k).join(', ')} from public, anon, authenticated;
commit;
select count(*) as changed_functions from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (${[...fresh, ...chg].map((k) => `'${k.split('(')[0]}'`).join(', ')});
`
if (process.argv.includes('--check')) ok(lf(fs.readFileSync(OUT, 'utf8')) === sql, '檔案和產生的內容相同'); else fs.writeFileSync(OUT, sql)
const run = async (s) => { try { await A.db.exec(s); return '' } catch (e) { try { await A.db.exec('rollback') } catch { } return String(e.message) } }
await A.db.exec(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`); let e = await run(sql); ok(/公開測試服/.test(e) && JSON.stringify((await look(A.db)).fn) === JSON.stringify(a.fn), '公開測試服：停下來，沒有改', e)
await A.db.exec(`delete from public.game_config where k = 'env_name'`)
const u = await A.user('x@example.test'); await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: [], eq: {}, box: [], uid: 0, gift: {}, meta: {}, job: {} }, p_rev: 0 })
const sv = async () => JSON.stringify((await A.db.query('select * from public.saves order by user_id')).rows), s0 = await sv(); ok(s0.length > 50, '有存檔可以比對')
e = await run(sql); ok(!e, '套用更新檔', e); ok(await sv() === s0, '玩家存檔沒有變')
const n = await look(A.db), dif = Object.keys(b.fn).filter((k) => !n.fn[k] || n.fn[k].def !== b.fn[k].def || n.fn[k].acl !== b.fn[k].acl); ok(!dif.length && Object.keys(n.fn).length === Object.keys(b.fn).length && n.rel === b.rel && Object.keys(b.cfg).every((k) => n.cfg[k] === b.cfg[k]), `舊版＋更新檔＝新版（${Object.keys(b.fn).length} 個函式）`, dif)
e = await run(sql); ok(/已經套過/.test(e), '重複執行：停下來', e)
// 6-fix1229-check：套用後的核對，以及「更新檔＋核對、同一個交易、全部回復」的試跑
for (const SEAT of [true, false]) {
    const CHK = lf(fs.readFileSync(new URL('../supabase/launch/internal/6-fix1229-check.sql', import.meta.url), 'utf8')), good = (m) => { const c = m.match(/CHECK (\{.*\})/s), o = c && JSON.parse(c[1]); return !!o && o.fast_secs === 300 && !o.fast_saved && o.fast_first === null && o.fast_flag >= 1 && o.ok_secs === 400 && o.ok_saved && o.void === '1' && o.fast_get && o.snap && ['norun', 'ok'].includes(o.submit) && o.min['castle@0'] === 320 && o.min['goblin@2'] === 300 && o.mat.free && o.mat.use === '6' && !o.mat.gone && o.mat.keep === '10' && o.mat.trade[0] === null && o.mat.trade[1] === 'mbound' && !o.mat.pub }
    const D = await boot({ sql: [old, lf(fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8'))] }), v = await D.user('v@example.test')
    await D.rpc(v, 'account_bootstrap', {}); await D.rpc(v, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: [], eq: {}, box: [], uid: 0, gift: {}, meta: {}, job: {} }, p_rev: 0 }); await D.db.query(`update public.profiles set name = '測試員' where id = $1`, [v])
    const st = await D.rpc(v, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'prod.378.0'); ok(st.body?.ok, '有一場可以拿來核對', st.body)
    // 和線上一樣開著單一操作權，而且這位玩家的操作權在別的裝置上（第一次在真實備份上跑時，核對檔沒帶登入工作階段就停在這裡）
    await D.db.query(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"all","beta":"all"}}') on conflict (k) do update set v = excluded.v`); if (SEAT) await D.db.query(`insert into public.play_seats (user_id, sess, tab, dev, ch) values ($1, md5('other')::uuid, 'tabx1', 'devx1', 'prod') on conflict (user_id) do update set sess = excluded.sess, tab = excluded.tab`, [v])
    const go = async (q) => { try { await D.db.exec(q); return '' } catch (e) { try { await D.db.exec('rollback') } catch { } return String(e.message) } }, f0 = JSON.stringify((await look(D.db)).fn), dry = sql.slice(0, sql.indexOf('\ncommit;\n')) + '\n' + CHK
    let m = await go(dry); ok(good(m), '試跑：更新檔＋核對在同一個交易', m); ok(JSON.stringify((await look(D.db)).fn) === f0, '試跑之後完全回復')
    m = await go(sql); ok(!m, '正式套用', m); m = await go(CHK); ok(good(m), '套用後核對', m); console.log(m.slice(0, 700)); ok(!(await D.db.query('select 1 from public.clear_records')).rows.length, '核對不留資料')
}
console.log('新函式', fresh.join('、'), '\n改動', chg.join('、'), '\n新設定', cfgNew.join('、'), '\n大小', sql.length); console.log(bad ? `✗ ${bad} 項失敗` : '✓ 全部通過'); process.exit(bad ? 1 : 0)
