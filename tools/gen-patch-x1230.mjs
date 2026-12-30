// 產生並驗證 supabase/launch/internal/10-x1230.sql（與復原檔）：node tools/gen-patch-x1230.mjs [--check]（PGlite，只在記憶體）
//   內測服＋Beta 的資料庫已經是 33f4ff0 的 schema.sql；這一份只補 12/30 追加的介面優化、背包擴充、GM 隱身與封測限定寵物禮包。不必停機、不必整份重套。
//   做法：新版 schema.sql 裡「舊版沒有的敘述」照原本的順序收進來（函式、新表、設定、權限），再加上 loot 設定的新欄位。
//   驗證：33f4ff0 ＋ 更新檔 ＝ 現在的 schema.sql＋loot.sql（函式、權限、欄位、索引、限制、觸發器、RLS、設定全部相同）；重複執行與公開測試服都會停下來；玩家資料不變；復原檔把函式換回舊的，不動新表與玩家資料。
import { boot } from './pg-mock.mjs'
import { split } from './split-sql.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = '33f4ff0', DIR = new URL('../supabase/launch/internal/', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n')
const was = (f) => lf(execSync(`git show ${BASE}:${f}`, { encoding: 'utf8', maxBuffer: 64 << 20 })), rd = (f) => lf(fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'))
const old = was('supabase/schema.sql'), cur = rd('supabase/schema.sql'), LO = was('supabase/loot.sql'), LN = rd('supabase/loot.sql')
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
const def = async (db, sig) => (await db.query(`select pg_get_functiondef($1::regprocedure) d`, ['public.' + sig])).rows[0].d.trimEnd() + ';'
// 敘述：去掉前面的註解與空白再比對
const strip = (s) => { let t = s; for (;;) { const u = t.replace(/^\s+/, '').replace(/^--[^\n]*(\n|$)/, ''); if (u === t) return t.trimEnd(); t = u } }
const stm = (t) => split(t, 1).map(([a, b]) => t.slice(a, b)).filter((s) => strip(s))
const have = new Map(); for (const s of stm(old)) { const k = strip(s); have.set(k, (have.get(k) || 0) + 1) }
const add = stm(cur).filter((s) => { const k = strip(s), c = have.get(k) || 0; if (c) { have.set(k, c - 1); return false } return true }).map((s) => s.trim())
const [A, B] = await Promise.all([boot({ sql: [old, LO] }), boot({ sql: [cur, LN] })]), a = await look(A.db), b = await look(B.db), sa = await src(A.db)
const gone = Object.keys(a.fn).filter((k) => !b.fn[k]), chg = Object.keys(b.fn).filter((k) => a.fn[k] && a.fn[k] !== b.fn[k]).sort(), fresh = Object.keys(b.fn).filter((k) => !a.fn[k]).sort()
ok(!gone.length, '沒有刪掉任何函式（舊頁面還會呼叫）', gone)
const lootOf = async (db) => (await db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v, la = await lootOf(A.db), lb = await lootOf(B.db)
const lk = [...new Set([...Object.keys(la), ...Object.keys(lb)])].filter((k) => JSON.stringify(la[k]) !== JSON.stringify(lb[k])); ok(lk.length === 1 && lk[0] === 'bagx', 'loot 設定只多了背包擴充', lk)
const q = (x) => JSON.stringify(x).replace(/'/g, "''"), NOPUB = `if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;`
const guard = (list, why) => `do $guard$ declare r record; begin
    ${NOPUB}
    for r in select * from (values
${list.map(([k, h]) => `        ('${k}', '${h}')`).join(',\n')}) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（${why}）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;`
const srcChg = []; { const sb = await src(B.db); for (const k of chg) if (sa[k] !== sb[k]) srcChg.push([k, sa[k], sb[k]]) }
const HEAD = `begin;\nset local lock_timeout = '5s';\nset local check_function_bodies = off;\n`
const sql = `-- 內測服＋Beta 共用資料庫：12/30 追加的介面優化、背包擴充、GM 隱身、封測限定寵物禮包（搭配 ?v=383）。由 tools/gen-patch-x1230.mjs 產生，不要手改。
-- 不動玩家存檔、不需要維護；舊頁面照常能玩。只能在 ${BASE} 版的內測服資料庫執行一次；公開測試服開服時用整份 schema.sql，不用這一份。
${HEAD}${guard(srcChg.map((x) => [x[0], x[1]]), '可能已經套過')}
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '12/30 介面優化、背包擴充、GM 隱身、限定寵物禮包', true);

${add.join('\n\n')}

update public.game_config set v = v || '{"bagx":${q(lb.bagx)}}'::jsonb, updated_at = now() where k = 'loot';
commit;
select 'ok' as patch, (select v -> 'bagx' from public.game_config where k = 'loot') as bagx;
`
const back = `-- 復原 10-x1230.sql：把改過的函式換回 ${BASE} 版。新表、新欄位、新函式與玩家資料都留著（不刪資料）。由 tools/gen-patch-x1230.mjs 產生，不要手改。
-- 注意：已經擴充背包的角色，第 49 格以後的道具會留在存檔裡（_asset_keep 以雲端背包長度為準），但舊頁面看不到，退回之後要儘快再更新回來。
${HEAD}${guard(srcChg.map((x) => [x[0], x[2]]), '還沒套用更新檔，或之後又改過')}
${(await Promise.all(srcChg.map((x) => def(A.db, x[0])))).join('\n\n')}
update public.game_config set v = v - 'bagx', updated_at = now() where k = 'loot';
commit;
select 'ok' as rollback;
`
const out = (f, t) => { if (process.argv.includes('--check')) ok(lf(fs.readFileSync(new URL(f, DIR), 'utf8')) === t, f + ' 和產生的內容相同'); else fs.writeFileSync(new URL(f, DIR), t) }
out('10-x1230.sql', sql); out('10-x1230-rollback.sql', back)
const run = async (s) => { try { await A.db.exec(s); return '' } catch (e) { try { await A.db.exec('rollback') } catch { } return String(e.message) } }
await A.db.exec(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"')`); let e = await run(sql); ok(/公開測試服/.test(e), '公開測試服：停下來', e)
await A.db.exec(`delete from public.game_config where k = 'env_name'`); ok(!dif(await look(A.db), a).length, '停下來之後什麼都沒變')
const u = await A.user('x@example.test'); await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'claim_name', { p_name: '更新測試' }); await A.rpc(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: [], eq: {}, box: [], uid: 0, gift: {}, meta: {}, job: {} }, p_rev: 0 })
await A.db.query(`insert into public.pets (user_id, env, k, src) values ($1, 'prod', 'xp_snow', 'box')`, [u])
const sv = async () => JSON.stringify([(await A.db.query('select * from public.saves order by user_id')).rows, (await A.db.query('select * from public.pets')).rows, (await A.db.query('select * from public.profiles')).rows]), s0 = await sv(); ok(s0.length > 200, '有玩家資料可以比對')
e = await run(sql); ok(!e, '套用更新檔', e); ok(await sv() === s0, '玩家存檔、寵物、帳號沒有變')
{ const d = dif(await look(A.db), b); ok(!d.length, '更新後和整份新版安裝完全相同（函式、權限、欄位、索引、限制、觸發器、RLS、設定）', d) }
e = await run(sql); ok(/已經套過/.test(e), '重複執行：停下來', e)
e = await run(back); ok(!e, '復原', e); ok(await sv() === s0, '復原後玩家資料沒有變')
{ const l = await look(A.db), d = chg.filter((k) => l.fn[k] !== a.fn[k]); ok(!d.length, '復原後改過的函式和舊版相同', d) }
e = await run(back); ok(/還沒套用更新檔/.test(e), '重複復原：停下來', e); e = await run(sql); ok(!e, '復原後可以再套一次', e)
{ const d = dif(await look(A.db), b); ok(!d.length, '再套一次之後仍和新版相同', d) }
console.log('新函式', fresh.join('、'), '\n改動', chg.join('、'), '\n敘述', add.length, '\n大小', Buffer.byteLength(sql), '／', Buffer.byteLength(back)); console.log(bad ? `✗ ${bad}／${n} 項失敗` : `✓ ${n} 項全部通過`); process.exit(bad ? 1 : 0)
