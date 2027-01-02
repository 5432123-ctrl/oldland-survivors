// 產生並驗證 supabase/rebuild/patch-rebuild.sql（與停用檔 patch-rebuild-off.sql）：node tools/gen-patch-rebuild.mjs [--check]（PGlite，只在記憶體）
//   晨曦城全民重建（T-REBUILD）。資料庫目前是 3e9735b（?v=420）的 schema.sql；這一份只補重建。套用後正式站是關的（rebuild.on.prod = off），Beta 只有測試玩家看得到。
//   驗證：3e9735b ＋ 更新檔 ＝ 現在的 schema.sql（函式、權限、欄位、索引、限制、觸發器、RLS、設定全部相同）；重複執行會停下來；玩家資料不變；舊頁面照常運作。
import { boot } from './pg-mock.mjs'
import { split } from './split-sql.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = '3e9735b', DIR = new URL('../supabase/', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n')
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
ok(chg.length === 4 && ['_ops_feats()', '_season_scope()', '_src_names()'].every((k) => chg.includes(k)) && chg.some((k) => k.startsWith('_run_finish(')), '既有函式只改了四個：結算（多算建材）、營運功能清單、資產來源名稱、重置範圍', chg)
ok(fresh.every((k) => /^(_rb_|rb_|gm_rb_|tester_rb_)/.test(k)) && fresh.length === 21, '新函式 21 個，全部是重建的', fresh)
ok(LO === LN, 'loot.sql 沒有變（掉寶率、強化機率與成本都沒動）')
const guard = (list, why) => `do $guard$ declare r record; begin
    for r in select * from (values
${list.map(([k, h]) => `        ('${k}', '${h}')`).join(',\n')}) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（${why}）：停止，什麼都沒有改', r.sig; end if;
    end loop;
    if to_regclass('public.rb_proj') is not null then raise exception '重建的資料表已經存在（已經套過）：停止，什麼都沒有改'; end if;
end $guard$;`
const srcChg = []; { const sb = await src(B.db); for (const k of chg) if (sa[k] !== sb[k]) srcChg.push([k, sa[k], sb[k]]) }
const HEAD = `begin;\nset local lock_timeout = '5s';\nset local check_function_bodies = off;\n`
const sql = `-- 晨曦城全民重建（T-REBUILD，搭配 ?v=421 之後的頁面）。由 tools/gen-patch-rebuild.mjs 產生，不要手改。
-- 只能在 ${BASE}（?v=420）版的資料庫執行一次。套用後正式站是關的（rebuild.on.prod = off：不掉建材、不能捐獻、入口不出現），Beta 只有測試玩家；不動存檔、不需要維護、舊頁面照常運作。
-- 新增：資料表 rb_proj／rb_acct／rb_log／rb_state／rb_rank／rb_rank_hist／rb_final、設定 game_config 'rebuild'（數字是草案，待創辦人裁定）、六個限定稱號的定義、
--       函式 rb_state／rb_donate／rb_rank／tester_rb_kit／gm_rb_*；結算多算一項建材（關閉時不算）；營運功能清單多一項「晨曦城重建」、資產來源名稱多一項、重置範圍多七張表。
-- 掉寶、強化、商店的設定與函式完全沒有動。打開正式站由創辦人決定（GM 分頁「晨曦城重建」→ 設定）。
${HEAD}${guard(srcChg.map((x) => [x[0], x[1]]), '可能已經套過，或資料庫不是 ?v=420 的版本')}
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '晨曦城全民重建（T-REBUILD）', true);

${add.join('\n\n')}
commit;
select 'ok' as patch, (select v -> 'on' from public.game_config where k = 'rebuild') as rebuild_on, (select count(*) from public.rb_proj) as proj, (select count(*) from jsonb_object_keys((select v -> 'defs' from public.game_config where k = 'titles')) k where k like 'rb%') as titles
`
const off = `-- 停用晨曦城重建（T-REBUILD）：所有站都關掉。由 tools/gen-patch-rebuild.mjs 產生，不要手改。可以重複執行。
-- 資料表、工程進度、個人貢獻、捐獻紀錄與函式都留著：關閉後入口不出現、不掉建材、不能捐獻（不扣任何資源）；已經捐出去的不會回來，重新開放時進度原封不動。
-- 重新開放：update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"tester"}') where k = 'rebuild';
begin;
set local lock_timeout = '5s';
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '停用晨曦城重建（T-REBUILD）', true);
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'), updated_at = now() where k = 'rebuild';
commit;
select 'ok' as rebuild_off, (select v -> 'on' from public.game_config where k = 'rebuild') as rebuild_on, (select count(*) from public.rb_log) as log_kept;
`
const out = (f, t) => { if (process.argv.includes('--check')) ok(lf(fs.readFileSync(new URL(f, DIR), 'utf8')) === t, f + ' 和產生的內容相同'); else fs.writeFileSync(new URL(f, DIR), t) }
out('rebuild/patch-rebuild.sql', sql); out('rebuild/patch-rebuild-off.sql', off)
const run = async (s) => { try { await A.db.exec(s); return '' } catch (e) { try { await A.db.exec('rollback') } catch { } return String(e.message) } }
// 套用前的玩家資料：兩個帳號（一個測試玩家、一個一般玩家）
const mk = async (mail, name, role, data) => { const u = await A.user(mail); await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'claim_name', { p_name: name }); await A.db.query(`update public.profiles set role = $2 where id = $1`, [u, role])
    await A.rpc(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: [], eq: {}, box: [], wh: [], uid: 0, gift: {}, meta: {}, job: {} }, p_rev: 0 })
    await A.db.query(`update public.saves set data = data || $2::jsonb, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(data)]); return u }
const rev = async (u) => (await A.db.query(`select rev from public.saves where user_id = $1`, [u])).rows[0].rev
const u1 = await mk('a@example.test', '更新甲', 'tester', { gold: 900000, dia: 500 })
const u2 = await mk('b@example.test', '更新乙', 'player', { gold: 900000, dia: 500 })
const sv = async () => JSON.stringify([(await A.db.query('select user_id, data, rev from public.saves order by user_id')).rows, (await A.db.query('select id, role, name from public.profiles order by id')).rows, (await A.db.query('select count(*) n from public.mails')).rows, (await A.db.query('select count(*) n from public.title_owned')).rows])
const D = (k, o) => ({ p_proj: 'bridge', p_wood: 0, p_stone: 0, p_iron: 0, p_gold: 0, p_dia: 0, p_key: k, ...o })
let r = (await A.rpc(u1, 'rb_state', {}, 'beta.420.0')); ok(r.status === 404, '更新前：資料庫沒有重建的函式（舊資料庫配新頁面＝入口不出現）', r.status)
const s0 = await sv()
let e = await run(sql); ok(!e, '套用更新檔', e); await A.refresh(); ok(await sv() === s0, '玩家存檔、帳號、信件、稱號都沒有變')
{ const d = dif(await look(A.db), b); ok(!d.length, '更新後和整份新版安裝完全相同（函式、權限、欄位、索引、限制、觸發器、RLS、設定）', d) }
e = await run(sql); ok(/已經套過|和預期的版本不同/.test(e), '重複執行：停下來', e); ok(await sv() === s0, '停下來之後什麼都沒變')
r = (await A.rpc(u2, 'rb_state', {}, 'prod.421.0')).body; ok(r && r.ok && r.on === false, '正式站（內測服）：關閉', r)
r = (await A.rpc(u2, 'rb_donate', D('k-prod-000001', { p_gold: 1000, p_rev: await rev(u2) }), 'prod.421.0')).body; ok(r && !r.ok && r.reason === 'off', '正式站：不能捐獻，金幣不動', r)
r = (await A.rpc(u2, 'rb_state', {}, 'beta.421.0')).body; ok(r && r.ok && r.on === false, 'Beta 一般玩家：關閉', r)
r = (await A.rpc(u1, 'rb_state', {}, 'beta.421.0')).body; ok(r && r.ok && r.on && r.proj.length === 6 && r.proj.every((p) => p.st === 'locked'), 'Beta 測試玩家：開放，六項工程都還沒開放捐獻', r && { on: r.on, n: r.proj && r.proj.length })
r = (await A.rpc(u1, 'tester_rb_kit', {}, 'beta.421.0')).body; ok(r && r.ok && r.me.wood === 500, 'Beta 測試玩家：領測試建材', r && { ok: r.ok })
r = (await A.rpc(u1, 'rb_donate', D('k-beta-000001', { p_wood: 10, p_rev: await rev(u1) }), 'beta.421.0')).body; ok(r && !r.ok && r.reason === 'locked', '工程還沒開放：不收、不扣', r && { ok: r.ok, reason: r.reason })
await A.db.query(`update public.rb_proj set st = 'open' where env = 'beta' and id = 'bridge'`)
r = (await A.rpc(u1, 'rb_donate', D('k-beta-000002', { p_wood: 10, p_gold: 1000, p_rev: await rev(u1) }), 'beta.421.0')).body; ok(r && r.ok && r.pts === 20, 'Beta 測試玩家：開放後捐獻（建材＋測試金幣）', r && { ok: r.ok, pts: r.pts, reason: r.reason })
ok(JSON.stringify((await A.db.query('select data from public.saves order by user_id')).rows.map((x) => [x.data.gold, x.data.dia])) === '[[900000,500],[900000,500]]', 'Beta 捐獻之後存檔裡的真實金幣、鑽石完全沒有變')
r = (await A.rpc(u2, 'save_put', { p_data: (await A.db.query(`select data from public.saves where user_id = $1`, [u2])).rows[0].data, p_rev: await rev(u2) }, 'prod.420.0')).body; ok(r && r.ok, '舊頁面（?v=420）照常存檔', r && { ok: r.ok, reason: r.reason })
// 停用檔
e = await run(off); ok(!e, '執行停用檔', e)
r = (await A.rpc(u1, 'rb_state', {}, 'beta.421.0')).body; ok(r && r.ok && r.on === false, '停用後 Beta 也關閉', r)
ok((await A.db.query(`select count(*)::int n from public.rb_log`)).rows[0].n === 1, '捐獻紀錄留著')
e = await run(off); ok(!e, '停用檔可以重複執行', e)
await A.db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"tester"}') where k = 'rebuild'`)
r = (await A.rpc(u1, 'rb_state', {}, 'beta.421.0')).body; ok(r && r.on && r.me.pts === 20, '重新開放：進度原封不動', r && { on: r.on, pts: r.me && r.me.pts })
console.log('新函式', fresh.join('、'), '\n改動', chg.join('、'), '\n敘述', add.length, '\n大小', Buffer.byteLength(sql), '／', Buffer.byteLength(off)); console.log(bad ? `✗ ${bad}／${n} 項失敗` : `✓ ${n} 項全部通過`); process.exit(bad ? 1 : 0)
