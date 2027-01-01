// 產生並驗證 supabase/patch-codex.sql（與停用檔 patch-codex-off.sql）：node tools/gen-patch-codex.mjs [--check]（PGlite，只在記憶體）
//   典藏錄：統一收藏圖鑑（T-CODEX）。資料庫目前是 960d174（?v=398）的 schema.sql；這一份只補典藏錄。套用後正式站是關的（codex.on.prod = off），Beta 只有測試玩家看得到。
//   驗證：960d174 ＋ 更新檔 ＝ 現在的 schema.sql（函式、權限、欄位、索引、限制、觸發器、RLS、設定全部相同）；重複執行會停下來；玩家資料不變；舊頁面照常運作。
//   停用檔：所有站都關掉（資料表與登錄紀錄留著；已經登錄的裝備不會回來——那是玩家自己確認過的永久消耗，重新開放時進度原封不動）
import { boot } from './pg-mock.mjs'
import { split } from './split-sql.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = '960d174', DIR = new URL('../supabase/', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n')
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
// 敘述：去掉前面的註解與空白再比對
const strip = (s) => { let t = s; for (;;) { const u = t.replace(/^\s+/, '').replace(/^--[^\n]*(\n|$)/, ''); if (u === t) return t.trimEnd(); t = u } }
const stm = (t) => split(t, 1).map(([a, b]) => t.slice(a, b)).filter((s) => strip(s))
const have = new Map(); for (const s of stm(old)) { const k = strip(s); have.set(k, (have.get(k) || 0) + 1) }
const add = stm(cur).filter((s) => { const k = strip(s), c = have.get(k) || 0; if (c) { have.set(k, c - 1); return false } return true }).map((s) => s.trim())
const [A, B] = await Promise.all([boot({ sql: [old, LO] }), boot({ sql: [cur, LN] })]), a = await look(A.db), b = await look(B.db), sa = await src(A.db)
const gone = Object.keys(a.fn).filter((k) => !b.fn[k]), chg = Object.keys(b.fn).filter((k) => a.fn[k] && a.fn[k] !== b.fn[k]).sort(), fresh = Object.keys(b.fn).filter((k) => !a.fn[k]).sort()
ok(!gone.length, '沒有刪掉任何函式（舊頁面會呼叫的都還在）', gone)
ok(chg.join() === '_ops_feats(),_season_scope()', '既有函式只改了兩個：營運功能清單、重置範圍（各加一項）', chg)
ok(fresh.every((k) => /^(_cx_|codex_|gm_codex_)/.test(k)) && fresh.length === 11, '新函式 11 個，全部是典藏錄的', fresh)
ok(LO === LN, 'loot.sql 沒有變（掉寶率、強化機率與成本都沒動）')
const guard = (list, why) => `do $guard$ declare r record; begin
    for r in select * from (values
${list.map(([k, h]) => `        ('${k}', '${h}')`).join(',\n')}) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（${why}）：停止，什麼都沒有改', r.sig; end if;
    end loop;
    if to_regclass('public.codex_slots') is not null then raise exception '典藏錄的資料表已經存在（已經套過）：停止，什麼都沒有改'; end if;
end $guard$;`
const srcChg = []; { const sb = await src(B.db); for (const k of chg) if (sa[k] !== sb[k]) srcChg.push([k, sa[k], sb[k]]) }
const HEAD = `begin;\nset local lock_timeout = '5s';\nset local check_function_bodies = off;\n`
const sql = `-- 典藏錄：統一收藏圖鑑（T-CODEX，搭配 ?v=399 之後的頁面）。由 tools/gen-patch-codex.mjs 產生，不要手改。
-- 只能在 ${BASE}（?v=398）版的資料庫執行一次。套用後正式站是關的（codex.on.prod = off），Beta 只有測試玩家；不動存檔、不需要維護、舊頁面照常運作。
-- 新增：資料表 codex_slots／codex_marks、設定 game_config 'codex'、函式 codex_state／codex_reg／codex_kit／gm_codex_user／gm_codex_stats；
--       營運功能清單多一項「收藏圖鑑」（可以單獨暫停）、重置範圍多兩張表。掉寶、強化、商店的設定與函式完全沒有動。
-- 打開正式站（由創辦人決定）：update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'codex';
${HEAD}${guard(srcChg.map((x) => [x[0], x[1]]), '可能已經套過，或資料庫不是 ?v=398 的版本')}
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '典藏錄（T-CODEX）', true);

${add.join('\n\n')}
commit;
select 'ok' as patch, (select v -> 'on' from public.game_config where k = 'codex') as codex_on, (select count(*) from jsonb_object_keys((select v -> 'sets' from public.game_config where k = 'codex'))) as sets, (select count(*) from public.codex_slots) as slots;
`
const off = `-- 停用典藏錄（T-CODEX）：所有站都關掉。由 tools/gen-patch-codex.mjs 產生，不要手改。可以重複執行。
-- 資料表、登錄紀錄與函式都留著：關閉後入口不出現、不能登錄、裝備收藏的能力不計；已經登錄的裝備不會回來（玩家確認過的永久消耗），重新開放時進度原封不動。
-- 重新開放：update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"tester"}') where k = 'codex';
begin;
set local lock_timeout = '5s';
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '停用典藏錄（T-CODEX）', true);
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'), updated_at = now() where k = 'codex';
commit;
select 'ok' as codex_off, (select v -> 'on' from public.game_config where k = 'codex') as codex_on, (select count(*) from public.codex_slots) as slots_kept;
`
const out = (f, t) => { if (process.argv.includes('--check')) ok(lf(fs.readFileSync(new URL(f, DIR), 'utf8')) === t, f + ' 和產生的內容相同'); else fs.writeFileSync(new URL(f, DIR), t) }
out('patch-codex.sql', sql); out('patch-codex-off.sql', off)
const run = async (s) => { try { await A.db.exec(s); return '' } catch (e) { try { await A.db.exec('rollback') } catch { } return String(e.message) } }
// 套用前的玩家資料：兩個帳號（一個測試玩家、一個一般玩家），背包有裝備、已經收服魂魄
const mk = async (mail, name, role, data) => { const u = await A.user(mail); await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'claim_name', { p_name: name }); await A.db.query(`update public.profiles set role = $2 where id = $1`, [u, role])
    await A.rpc(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: [], eq: {}, box: [], wh: [], uid: 0, gift: {}, meta: {}, job: {} }, p_rev: 0 })
    await A.db.query(`update public.saves set data = data || $2::jsonb, rev = rev + 1 where user_id = $1`, [u, JSON.stringify({ ...data, bag: [...data.bag, ...Array(48 - data.bag.length).fill(null)] })]); return u }
const rev = async (u) => (await A.db.query(`select rev from public.saves where user_id = $1`, [u])).rows[0].rev
const u1 = await mk('a@example.test', '更新甲', 'tester', { cls: 'knight', gold: 9000, uid: 50, bag: [{ u: 11, k: 'w_sword1' }, { u: 12, k: 'g_sword3', e: 3 }] })
const u2 = await mk('b@example.test', '更新乙', 'player', { cls: 'knight', gold: 9000, uid: 50, bag: [{ u: 21, k: 'w_sword1' }] })
await A.db.query(`insert into public.tf_unlocks (user_id, form, env) select $1, t.key, 'prod' from jsonb_each((select v -> 'tf' -> 'forms' from public.game_config where k = 'loot')) t limit 5`, [u2])
const sv = async () => JSON.stringify([(await A.db.query('select user_id, data, rev from public.saves order by user_id')).rows, (await A.db.query('select user_id, form, env from public.tf_unlocks order by user_id, form, env')).rows, (await A.db.query('select id, role, name from public.profiles order by id')).rows, (await A.db.query('select count(*) n from public.mails')).rows, (await A.db.query('select user_id, tg, tu from public.soul_tdia order by user_id')).rows])
let r = (await A.rpc(u1, 'codex_state', {}, 'beta.398.0')); ok(r.status === 404, '更新前：資料庫沒有典藏錄的函式（舊資料庫配新頁面＝入口不出現）', r.status)
const s0 = await sv()
let e = await run(sql); ok(!e, '套用更新檔', e); await A.refresh(); ok(await sv() === s0, '玩家存檔、魂魄收服紀錄、帳號、信件、測試錢包都沒有變')
{ const d = dif(await look(A.db), b); ok(!d.length, '更新後和整份新版安裝完全相同（函式、權限、欄位、索引、限制、觸發器、RLS、設定）', d) }
e = await run(sql); ok(/已經套過/.test(e), '重複執行：停下來', e); ok(await sv() === s0, '停下來之後什麼都沒變')
// 更新後：正式站關閉；Beta 只有測試玩家；舊頁面的既有功能照常
r = (await A.rpc(u2, 'codex_state', {}, 'prod.399.0')).body; ok(r && r.ok && r.on === false, '正式站（內測服）：關閉', r)
r = (await A.rpc(u2, 'codex_reg', { p_sid: 'b1', p_i: 0, p_u: 21, p_rev: await rev(u2) }, 'prod.399.0')).body; ok(r && !r.ok && r.reason === 'off', '正式站：不能登錄，裝備不動', r)
r = (await A.rpc(u2, 'codex_state', {}, 'beta.399.0')).body; ok(r && r.ok && r.on === false, 'Beta 一般玩家：關閉', r)
r = (await A.rpc(u1, 'codex_state', {}, 'beta.399.0')).body; ok(r && r.ok && r.on && r.test && r.n === 53, 'Beta 測試玩家：開放，53 組藏品', r && { on: r.on, n: r.n })
r = (await A.rpc(u1, 'codex_kit', { p_vol: 'base' }, 'beta.399.0')).body; ok(r && r.ok && r.add > 30, 'Beta 測試玩家：領測試裝備', r && { ok: r.ok, add: r.add })
{ const it = r.tg.find((o) => o.k === 'w_sword1' && o.e === 0); r = (await A.rpc(u1, 'codex_reg', { p_sid: 'b1', p_i: 0, p_u: it.u, p_rev: 0 }, 'beta.399.0')).body; ok(r && r.ok && r.pts === 1, 'Beta 測試玩家：用測試裝備登錄', r && { ok: r.ok, pts: r.pts, reason: r.reason }) }
ok(JSON.stringify((await A.db.query('select user_id, data, rev from public.saves order by user_id')).rows) === JSON.stringify(JSON.parse(s0)[0]), 'Beta 登錄之後存檔仍然完全沒有變')
r = (await A.rpc(u2, 'save_put', { p_data: (await A.db.query(`select data from public.saves where user_id = $1`, [u2])).rows[0].data, p_rev: await rev(u2) }, 'prod.398.0')).body; ok(r && r.ok, '舊頁面（?v=398）照常存檔', r && { ok: r.ok, reason: r.reason })
r = (await A.rpc(u2, 'tf_state', {}, 'prod.398.0')).body; ok(r && r.ok, '舊頁面照常讀招魂狀態（魂魄收藏不受影響）', r && { ok: r.ok })
// 停用檔
e = await run(off); ok(!e, '執行停用檔', e)
r = (await A.rpc(u1, 'codex_state', {}, 'beta.399.0')).body; ok(r && r.ok && r.on === false, '停用後 Beta 也關閉', r)
ok((await A.db.query(`select count(*)::int n from public.codex_slots`)).rows[0].n === 1, '登錄紀錄留著')
e = await run(off); ok(!e, '停用檔可以重複執行', e)
await A.db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"tester"}') where k = 'codex'`)
r = (await A.rpc(u1, 'codex_state', {}, 'beta.399.0')).body; ok(r && r.on && r.pts === 1, '重新開放：進度原封不動', r && { on: r.on, pts: r.pts })
console.log('新函式', fresh.join('、'), '\n改動', chg.join('、'), '\n敘述', add.length, '\n大小', Buffer.byteLength(sql), '／', Buffer.byteLength(off)); console.log(bad ? `✗ ${bad}／${n} 項失敗` : `✓ ${n} 項全部通過`); process.exit(bad ? 1 : 0)
