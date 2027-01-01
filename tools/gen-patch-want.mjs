// 產生並驗證 supabase/patch-want.sql（與停用檔 patch-want-off.sql）：node tools/gen-patch-want.mjs [--check]（PGlite，只在記憶體）
//   攤位收購（T-WANT）。資料庫目前是 7dad354（?v=396）的 schema.sql；這一份只補收購。套用後正式站是關的（want.prod = off），Beta 只有測試玩家看得到。
//   驗證：7dad354 ＋ 更新檔 ＝ 現在的 schema.sql（函式、權限、欄位、索引、限制、觸發器、RLS、設定全部相同）；重複執行會停下來；玩家資料不變；
//   停用檔：關掉收購、把所有還在收購的預存款用信件退還（函式留著——它們是舊版的超集合，收購關閉後行為和舊版相同）
import { boot } from './pg-mock.mjs'
import { split } from './split-sql.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = '7dad354', DIR = new URL('../supabase/', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n')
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
// stall_open 多了一個有預設值的參數（p_wants）：舊的 7 個參數版本換成 8 個參數的；舊頁面不帶 p_wants 照樣呼叫得到
ok(gone.length === 1 && /^stall_open\(/.test(gone[0]) && fresh.some((k) => /^stall_open\(/.test(k)), '沒有刪掉舊頁面會呼叫的函式（只有 stall_open 換成多一個選填參數的版本）', gone)
ok(LO === LN, 'loot.sql 沒有變')
const guard = (list, why) => `do $guard$ declare r record; begin
    for r in select * from (values
${list.map(([k, h]) => `        ('${k}', '${h}')`).join(',\n')}) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（${why}）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;`
const srcChg = []; { const sb = await src(B.db); for (const k of chg) if (sa[k] !== sb[k]) srcChg.push([k, sa[k], sb[k]]); for (const k of gone) srcChg.push([k, sa[k], null]) }
const HEAD = `begin;\nset local lock_timeout = '5s';\nset local check_function_bodies = off;\n`
const sql = `-- 攤位收購（T-WANT，搭配 ?v=397 之後的頁面）。由 tools/gen-patch-want.mjs 產生，不要手改。
-- 只能在 ${BASE}（?v=396）版的資料庫執行一次。套用後正式站的收購是關的（stall.want.prod = off），Beta 只有測試玩家；不動存檔、不需要維護、舊頁面照常運作。
-- 打開正式站：update public.game_config set v = jsonb_set(v, '{want,prod}', '"all"') where k = 'stall';（由創辦人決定）
${HEAD}${guard(srcChg.map((x) => [x[0], x[1]]), '可能已經套過，或資料庫不是 ?v=396 的版本')}
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '攤位收購（T-WANT）', true);

${add.join('\n\n')}
commit;
select 'ok' as patch, (select v -> 'want' from public.game_config where k = 'stall') as want, (select count(*) from public.stall_wants) as wants;
`
const off = `-- 停用攤位收購（T-WANT）：所有站都關掉，並把還在收購的預存款用信件退還給攤主（沒有領取期限）。由 tools/gen-patch-want.mjs 產生，不要手改。
-- 函式與資料表都留著（收購關閉後它們的行為和舊版相同；已經成交的紀錄、到貨信與退款信不受影響）。可以重複執行。
-- 重新開放：update public.game_config set v = jsonb_set(v, '{want}', '{"prod":"off","beta":"tester"}') where k = 'stall';
begin;
set local lock_timeout = '5s';
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '停用攤位收購（T-WANT）', true);
update public.game_config set v = jsonb_set(v, '{want}', '{"prod":"off","beta":"off"}'), updated_at = now() where k = 'stall';
do $off$ declare r record; begin
    for r in select t.id, t.left_n from public.stalls t where t.closed_at is null and t.want_n > 0 order by t.id for update loop
        if r.left_n = 0 then perform public._stall_shut(r.id, 'gm', null); -- 只有收購單的攤位：直接收攤（退款信由收攤流程寄出）
        else perform public._stall_want_back(r.id, null, 'back', 'gm'); update public.stalls set want_n = 0 where id = r.id; end if;
    end loop;
end $off$;
commit;
select 'ok' as want_off, (select count(*) from public.stall_wants where state = 'on') as still_on, (select coalesce(sum(held), 0) from public.stall_wants) as held;
`
const out = (f, t) => { if (process.argv.includes('--check')) ok(lf(fs.readFileSync(new URL(f, DIR), 'utf8')) === t, f + ' 和產生的內容相同'); else fs.writeFileSync(new URL(f, DIR), t) }
out('patch-want.sql', sql); out('patch-want-off.sql', off)
const run = async (s) => { try { await A.db.exec(s); return '' } catch (e) { try { await A.db.exec('rollback') } catch { } return String(e.message) } }
// 套用前的玩家資料：兩個帳號、一個營業中的舊攤位（有商品）
const mk = async (mail, name, data) => { const u = await A.user(mail); await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'claim_name', { p_name: name }); await A.db.query(`update public.profiles set role = 'tester' where id = $1`, [u])
    await A.rpc(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: [], eq: {}, box: [], wh: [], uid: 0, gift: {}, meta: {}, job: {} }, p_rev: 0 })
    await A.db.query(`update public.saves set data = data || $2::jsonb, rev = rev + 1 where user_id = $1`, [u, JSON.stringify({ ...data, bag: [...data.bag, ...Array(48 - data.bag.length).fill(null)] })]); return u }
const rev = async (u) => (await A.db.query(`select rev from public.saves where user_id = $1`, [u])).rows[0].rev
const u1 = await mk('a@example.test', '更新甲', { cls: 'knight', gold: 9000, dia: 9000, uid: 50, bag: [{ u: 11, k: 'g_sword2' }, { u: 12, k: 'g_sword3', e: 3 }] })
const u2 = await mk('b@example.test', '更新乙', { cls: 'knight', gold: 9000, dia: 500, uid: 50, bag: [{ u: 21, k: 'g_sword3', e: 3 }, { u: 22, k: 'stone', n: 40 }] })
const spot = async () => (await A.db.query(`select gx, gy from generate_series(100, 1700, 200) gx, generate_series(200, 1300, 180) gy where public._stall_spot(gx, gy, public._stall_cfg()) is null and not exists (select 1 from public.stalls t where t.closed_at is null and abs(t.x - gx) < 200 and abs(t.y - gy) < 200) limit 1`)).rows[0]
const open = async (u, args, client) => { const p = await spot(); return (await A.rpc(u, 'stall_open', { p_name: '更新測試攤', p_x: p.gx, p_y: p.gy, p_tint: 0, p_cur: 'dia', p_rev: await rev(u), ...args }, client)).body }
let r = await open(u1, { p_items: [{ u: 11, price: 100 }] }, 'beta.397.0'); ok(r && r.ok, '更新前：舊版開攤（7 個參數）', r)
const sv = async () => JSON.stringify([(await A.db.query('select user_id, data from public.saves order by user_id')).rows, (await A.db.query('select id, user_id, name, left_n, closed_at from public.stalls order by id')).rows, (await A.db.query('select id, k, e, price, state from public.stall_items order by id')).rows, (await A.db.query('select id, role, name from public.profiles order by id')).rows]), s0 = await sv(); ok(s0.length > 300, '有玩家資料可以比對')
let e = await run(sql); ok(!e, '套用更新檔', e); await A.refresh(); ok(await sv() === s0, '玩家存檔、營業中的攤位與商品、帳號沒有變')
{ const d = dif(await look(A.db), b); ok(!d.length, '更新後和整份新版安裝完全相同（函式、權限、欄位、索引、限制、觸發器、RLS、設定）', d) }
e = await run(sql); ok(/已經套過/.test(e), '重複執行：停下來', e); ok(await sv() === s0, '停下來之後什麼都沒變')
// 更新後：舊頁面的呼叫方式照常；正式站關閉；Beta 測試玩家可以收購
r = (await A.rpc(u1, 'stall_view', { p_id: 1 }, 'beta.397.0')).body; ok(r && r.ok && r.items.length === 1 && Array.isArray(r.wants) && !r.wants.length, '更新前開的攤位照常顯示（沒有收購單）', r)
r = await open(u2, { p_items: [], p_wants: [{ k: 'g_sword3', e: 3, qty: 2, price: 200 }] }, 'prod.396.0'); ok(r && !r.ok, '正式站：不能建立收購單', r)
r = await open(u2, { p_items: [], p_wants: [{ k: 'g_sword3', e: 3, qty: 2, price: 200 }] }, 'beta.397.0'); ok(r && r.ok && +r.hold === 400, 'Beta 測試玩家：建立收購單，預存 400', r)
const dia = async (u) => +(await A.db.query(`select data ->> 'dia' d from public.saves where user_id = $1`, [u])).rows[0].d
ok(await dia(u2) === 100, '預存款已經從存檔扣除')
const wid = (await A.db.query(`select id from public.stall_wants where state = 'on'`)).rows[0].id
r = (await A.rpc(u1, 'stall_want_sell', { p_want: wid, p_us: [12], p_n: 1, p_price: 200, p_cur: 'dia', p_rev: await rev(u1) }, 'beta.397.0')).body; ok(r && r.ok && +r.net === 190, '賣給收購單：賣家實得 190', r)
// 停用檔：關閉並退還
e = await run(off); ok(!e, '執行停用檔', e)
{ const w = (await A.db.query(`select state, got, held, refund from public.stall_wants where id = $1`, [wid])).rows[0]; ok(w.state === 'back' && +w.held === 0 && +w.refund === 200 && w.got === 1, '收購單結束，沒成交的 200 列為退還', w)
  const m = (await A.db.query(`select items from public.mails where user_id = $1 and kind = 'stall' and claimed_at is null order by id`, [u2])).rows.map((x) => x.items); ok(JSON.stringify(m).includes('"dia"') && JSON.stringify(m).includes('g_sword3'), '收購者的信箱有到貨信與退款信', m)
  const c = (await A.db.query(`select v -> 'want' w from public.game_config where k = 'stall'`)).rows[0].w; ok(c.prod === 'off' && c.beta === 'off', '所有站都關閉', c)
  ok((await A.db.query(`select count(*)::int n from public.stalls where closed_at is null and want_n > 0`)).rows[0].n === 0, '沒有攤位還掛著收購單')
  ok((await A.db.query(`select count(*)::int n from public.stalls where closed_at is null`)).rows[0].n === 1, '有商品的攤位繼續營業') }
r = await open(u2, { p_items: [], p_wants: [{ k: 'g_sword3', e: 3, qty: 1, price: 50 }] }, 'beta.397.0'); ok(r && !r.ok && r.reason === 'want_off', '停用後不能再建立收購單', r)
e = await run(off); ok(!e, '停用檔可以重複執行', e)
{ const tot = (await dia(u1)) + (await dia(u2)) + (await A.db.query(`select coalesce(sum((x ->> 'n')::numeric), 0) s from public.mails m, jsonb_array_elements(m.items) x where m.claimed_at is null and x ->> 'k' = 'dia'`)).rows[0].s * 1
  ok(tot === 9000 + 500 - 10, '鑽石守恆：只少了 10 顆手續費', tot) }
console.log('新函式', fresh.join('、'), '\n改動', chg.join('、'), '\n敘述', add.length, '\n大小', Buffer.byteLength(sql), '／', Buffer.byteLength(off)); console.log(bad ? `✗ ${bad}／${n} 項失敗` : `✓ ${n} 項全部通過`); process.exit(bad ? 1 : 0)
