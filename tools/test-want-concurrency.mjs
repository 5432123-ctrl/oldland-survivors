// 攤位收購（T-WANT）的真正並發測試：每個請求是一個獨立的 psql 程序（獨立連線＋交易），在真的 PostgreSQL 上同時執行。
//   node tools/test-want-concurrency.mjs        ← 自建拋棄式叢集（埠 54441），測完關閉。ROUNDS=<亂序輪數> 預設 10。完全不連任何線上服務。
// 驗證任意交錯下的不變量：不超收、不重複付款、不複製物品、不遺失、不死鎖；全服鑽石（存檔＋保管＋信件＋手續費）與全服物品數量不變。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin'
const PSQL = BIN + '/psql', PORT = process.env.PGPORT || '54441', DATA = path.join(os.tmpdir(), 'ol-want-pg-' + PORT), CL = 'prod.400.0', ROUNDS = +(process.env.ROUNDS || 10)
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' })
if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=80 -c allow_system_table_mods=on -c deadlock_timeout=300ms`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' })
if (r0.status !== 0) throw new Error('pg_ctl start 失敗（看 ' + path.join(DATA, 'log.txt') + '）')
const stop = () => { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' }); try { fs.rmSync(DATA, { recursive: true, force: true }) } catch {} }
process.on('uncaughtException', (e) => { console.error(e); stop(); process.exit(1) })
const run = (sql) => new Promise((res) => {
    const p = spawn(PSQL, ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    const ob = [], eb = []; p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)); p.stdin.on('error', () => {})
    p.on('close', () => res({ out: Buffer.concat(ob).toString('utf8').replace(/\r/g, ''), err: Buffer.concat(eb).toString('utf8') })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
const qj = async (sql) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`)) || '[]')
// PostgreSQL 10：觸發器要寫 execute procedure；回傳 void 的 sql 函式不能以 select 結尾（_dia_ref）
const fix10 = (s) => s.replace(/execute function /g, 'execute procedure ').replace(/ as materialized \(/g, ' as (').replace(/language sql volatile set search_path = '' as \$\$ select set_config\((.*)\) \$\$;/g, (m, a) => `language plpgsql volatile set search_path = '' as $$ begin perform set_config(${a}); end $$;`)
await q(`create schema ext; create extension if not exists pgcrypto schema ext;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select ext.digest($1, 'sha256') $$;
create function pg_catalog.hashtextextended(text, bigint) returns bigint language sql immutable as $$ select ('x' || substr(md5($1 || $2), 1, 16))::bit(64)::bigint $$; -- PostgreSQL 10 沒有這個（11 起內建），只用來當鎖的編號
create function pg_catalog.gen_random_uuid() returns uuid language sql volatile as $$ select ext.gen_random_uuid() $$;
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;`)
const S = fix10(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
await q(S); await q(S); console.log('✓ schema.sql 在 PostgreSQL 10 上重複執行兩次')
await q(fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8'))
await q(`update public.game_config set v = jsonb_set(v, '{want}', '{"prod":"all","beta":"tester"}'::jsonb) where k = 'stall'`)
await q(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'; update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"ask_n":999,"cool":0}'::jsonb where k = 'trade'; update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"staff":true}'::jsonb where k = 'stall'; insert into public.game_config (k, v) values ('bless', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v;`) // 祝福強化也開放：整包道具（精華、祝福石）的並發才會跑到

let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const arg = (k, v) => (k === 'p_us' || k === 'p_ids') && Array.isArray(v) && (!v.length || typeof v[0] === 'number') ? `'{${v.join(',')}}'::integer[]` : lit(v) + (v !== null && typeof v === 'object' ? '::jsonb' : '')
const rpc = async (uid, fn, args = {}, hold = 0) => {
    const r = await run(`begin;
select set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', ${lit({ 'x-ol-client': CL })}, true);
set local role authenticated;
select 'R:' || to_jsonb(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${arg(k, v)}`).join(', ')}))::text;
${hold ? `select pg_sleep(${hold});` : ''}
commit;`)
    const l = r.out.split('\n').find((x) => x.startsWith('R:'))
    return l && !r.err.includes('ERROR') ? JSON.parse(l.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const gears = (q0) => Object.keys(C.items).filter((k) => C.items[k].sell && C.items[k].q === q0 && !C.items[k].c && !(C.stack || {})[k])
const [G2, G3, G4] = [2, 3, 4].map((x) => gears(x)[0])
const mkSave = (o = {}) => ({ ep: 1, gold: 5000, dia: 1000, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (a) => { const b = Array(C.bag).fill(null); a.forEach((o, i) => { b[i] = o }); return b }
let seq = 0
const user = async (o) => {
    const no = ++seq, id = (await q(`insert into auth.users (email, is_anonymous) values ('p${no}@x', ${no % 2 === 0}) returning id`)).split('\n')[0] // 一半是訪客帳號
    await rpc(id, 'account_bootstrap'); const sp = await rpc(id, 'save_put', { p_data: mkSave(), p_rev: 0 }); if (sp._err) throw new Error(sp._err)
    await q(`update public.profiles set name = ${lit('勇者' + no)} where id = ${lit(id)}; update public.saves set data = ${lit(mkSave(o))}::jsonb, rev = rev + 1 where user_id = ${lit(id)};`)
    return { id, name: '勇者' + no }
}
const sv = async (u) => (await qj(`select data, rev from public.saves where user_id = ${lit(u.id)}`))[0]
const setSave = (u, d) => q(`update public.saves set data = ${lit(d)}::jsonb, rev = rev + 1 where user_id = ${lit(u.id)}`)
// 可以擺攤的空地：在地圖上每 200×180 取一格，挑伺服器認可的位置（彼此一定超過攤位間距）
const SPOTS = (await qj(`select x, y from generate_series(100, 1700, 200) x, generate_series(200, 1300, 180) y where public._stall_spot(x, y, public._stall_cfg()) is null`)).map((o) => [o.x, o.y])
if (SPOTS.length < 4) throw new Error('找不到足夠的擺攤空地')
let spot = 0
const open = async (u, wants, items = []) => { const s = await sv(u); const [x, y] = SPOTS[spot++ % SPOTS.length]; const r = await rpc(u.id, 'stall_open', { p_name: '收購攤', p_x: x, p_y: y, p_tint: 0, p_items: items.length ? items : [], p_rev: s.rev, p_cur: 'dia', p_wants: wants }); if (!r.ok) throw new Error('open ' + JSON.stringify(r)); return r }
const sellG = async (u, want, us, price, hold = 0, rev) => rpc(u.id, 'stall_want_sell', { p_want: want, p_us: us, p_n: us.length, p_price: price, p_rev: rev ?? (await sv(u)).rev, p_cur: 'dia' }, hold)
const wantsOf = (sid) => qj(`select * from public.stall_wants where stall_id = ${sid} order by id`)
const closeAll = () => q(`select public._stall_shut(t.id, 'gm', null) from public.stalls t where t.closed_at is null`)
// 全服的鑽石：存檔＋收購保管中＋還沒領的信＋已回收的手續費；全服的 G3：存檔裡的＋還沒領的信裡的
const diaAll = async () => +(await q(`select coalesce((select sum((data ->> 'dia')::numeric) from public.saves), 0) + coalesce((select sum(held) from public.stall_wants), 0)
    + coalesce((select sum((x ->> 'n')::numeric) from public.mails m, jsonb_array_elements(m.items) x where m.claimed_at is null and x ->> 'k' = 'dia'), 0) + coalesce((select sum(fee) from public.stall_want_fills), 0)`))
const g3All = async () => +(await q(`select coalesce((select count(*) from public.saves s, jsonb_array_elements(s.data -> 'bag') x where x ->> 'k' = ${lit(G3)}), 0)
    + coalesce((select count(*) from public.mails m, jsonb_array_elements(m.items) x where m.claimed_at is null and x ->> 'k' = ${lit(G3)}), 0)
    + coalesce((select count(*) from public.stall_items i where i.state = 'on' and i.k = ${lit(G3)}), 0)`))
const errs = (rs) => rs.filter((x) => x._err)
const seller = (nG = 3, e = 5) => user({ dia: 0, bag: bagOf(Array.from({ length: nG }, (_, i) => ({ u: 201 + i, k: G3, e }))) })
if (!(await q(`select to_regclass('public.stall_wants') is not null`)).includes('t')) throw new Error('schema 沒有收購資料表')

// ── 1. 重疊：只收 1 件，兩個賣家同時賣 → 只有一個成交
{
    const A = await user({ dia: 5000 }), S1 = await seller(), S2 = await seller()
    const D0 = await diaAll(), G0 = await g3All()
    const o = await open(A, [{ k: G3, e: 5, qty: 1, price: 1000 }]); const [w] = await wantsOf(o.stall)
    const [r1, r2] = await Promise.all([sellG(S1, w.id, [201], 1000, 2), wait(400).then(() => sellG(S2, w.id, [201], 1000))])
    const [w2] = await wantsOf(o.stall)
    ok(r1.ok && !r2.ok && r2.reason === 'full' && w2.got === 1 && +w2.held === 0 && w2.state === 'done', '只收 1 件、兩人同時賣：先到的成交，後到的排隊之後看到「已收滿」', [r1.ok, r2])
    ok((await sv(S1)).data.dia === 950 && (await sv(S2)).data.dia === 0 && (await sv(S2)).data.bag.filter((x) => x).length === 3, '沒成交的賣家：物品還在、沒有拿到鑽石', null)
    ok(await diaAll() === D0 && await g3All() === G0, '守恆：鑽石與物品總量不變', [await diaAll(), D0, await g3All(), G0])
    await closeAll()
}
// ── 2. 亂序：收 5 件，12 個賣家同時各賣 1 件（重複多輪）→ 剛好 5 個成交，不超收、不多付
for (let round = 0; round < ROUNDS; round++) {
    const A = await user({ dia: 20000 }); const ss = []; for (let i = 0; i < 12; i++) ss.push(await seller(2))
    const D0 = await diaAll(), G0 = await g3All()
    const o = await open(A, [{ k: G3, e: 5, qty: 5, price: 1000 }]); const [w] = await wantsOf(o.stall)
    const revs = await Promise.all(ss.map((s) => sv(s).then((x) => x.rev)))
    const rs = await Promise.all(ss.map((s, i) => wait(Math.random() * 30).then(() => sellG(s, w.id, [201], 1000, 0, revs[i]))))
    const [w2] = await wantsOf(o.stall), okN = rs.filter((x) => x.ok).length
    const paid = (await Promise.all(ss.map((s) => sv(s)))).reduce((a, x) => a + x.data.dia, 0)
    const mail = await qj(`select items from public.mails where user_id = ${lit(A.id)} and title = '收購到貨通知'`)
    const fills = +(await q(`select count(*) from public.stall_want_fills where want_id = ${w.id}`))
    ok(okN === 5 && errs(rs).length === 0 && rs.filter((x) => !x.ok).every((x) => x.reason === 'full') && w2.got === 5 && +w2.held === 0 && paid === 5 * 950 && fills === 5 && mail.reduce((a, m) => a + m.items.length, 0) === 5
        && await diaAll() === D0 && await g3All() === G0, `亂序第 ${round + 1} 輪：12 人搶 5 個名額 → 剛好 5 筆成交、賣家合計拿到 4750、到貨 5 件、總量守恆、沒有死鎖`, { okN, errs: errs(rs), got: w2.got, held: w2.held, paid, fills })
    await closeAll()
}
// ── 3. 一次賣多件：收 5 件，4 個賣家同時各賣 2 件 → 最多成交 2 筆（4 件），第三筆會超過剩餘數量
for (let round = 0; round < Math.ceil(ROUNDS / 2); round++) {
    const A = await user({ dia: 20000 }); const ss = []; for (let i = 0; i < 4; i++) ss.push(await seller(2))
    const D0 = await diaAll(), G0 = await g3All()
    const o = await open(A, [{ k: G3, e: 5, qty: 5, price: 1000 }]); const [w] = await wantsOf(o.stall)
    const rs = await Promise.all(ss.map((s) => sellG(s, w.id, [201, 202], 1000)))
    const [w2] = await wantsOf(o.stall)
    ok(rs.filter((x) => x.ok).length === 2 && errs(rs).length === 0 && rs.filter((x) => !x.ok).every((x) => x.reason === 'over' && x.left === 1) && w2.got === 4 && +w2.held === 1000 && await diaAll() === D0 && await g3All() === G0,
        `多件第 ${round + 1} 輪：4 人各賣 2 件搶 5 個名額 → 成交 2 筆共 4 件，其餘因為超過剩餘數量整筆不成立`, { rs: rs.map((x) => x.ok || x.reason || x._err), got: w2.got, held: w2.held })
    await closeAll()
}
// ── 4. 成交 vs 取消
{
    const A = await user({ dia: 5000 }), S1 = await seller()
    const D0 = await diaAll(), G0 = await g3All()
    let o = await open(A, [{ k: G3, e: 5, qty: 2, price: 1000 }, { k: G2, e: 0, qty: 1, price: 100 }]); let [w] = await wantsOf(o.stall)
    let [rc, rs] = await Promise.all([rpc(A.id, 'stall_want_cancel', { p_want: w.id }, 2), wait(400).then(() => sellG(S1, w.id, [201], 1000))])
    ok(rc.ok && rc.amt === 2000 && !rs.ok && rs.reason === 'closed' && (await sv(S1)).data.dia === 0, '取消先到、成交後到：成交排隊之後看到已取消 → 不成交，預存款全額退還', [rc, rs])
    await closeAll()
    o = await open(A, [{ k: G3, e: 5, qty: 2, price: 1000 }, { k: G2, e: 0, qty: 1, price: 100 }]); [w] = await wantsOf(o.stall)
    ;[rs, rc] = await Promise.all([sellG(S1, w.id, [201], 1000, 2), wait(400).then(() => rpc(A.id, 'stall_want_cancel', { p_want: w.id }))])
    const [w2] = await wantsOf(o.stall)
    ok(rs.ok && rc.ok && rc.amt === 1000 && w2.got === 1 && +w2.refund === 1000 && +w2.held === 0, '成交先到、取消後到：已成交的 1 件算數，只退還沒成交的 1000', [rs.ok, rc])
    ok(await diaAll() === D0 && await g3All() === G0, '守恆：成交與取消交錯後總量不變', [await diaAll(), D0])
    await closeAll()
}
// ── 5. 成交 vs 收攤
{
    const A = await user({ dia: 5000 }), S1 = await seller()
    const D0 = await diaAll(), G0 = await g3All()
    let o = await open(A, [{ k: G3, e: 5, qty: 2, price: 1000 }]); let [w] = await wantsOf(o.stall)
    let [rc, rs] = await Promise.all([rpc(A.id, 'stall_close', {}, 2), wait(400).then(() => sellG(S1, w.id, [201], 1000))])
    ok(rc.ok && rc.wamt === 2000 && !rs.ok && rs.reason === 'closed', '收攤先到、成交後到：不成交，全額退還', [rc, rs])
    o = await open(A, [{ k: G3, e: 5, qty: 2, price: 1000 }]); [w] = await wantsOf(o.stall)
    ;[rs, rc] = await Promise.all([sellG(S1, w.id, [201], 1000, 2), wait(400).then(() => rpc(A.id, 'stall_close', {}))])
    ok(rs.ok && rc.ok && rc.wamt === 1000, '成交先到、收攤後到：成交算數，收攤只退剩下的 1000', [rs.ok, rc])
    ok(await diaAll() === D0 && await g3All() === G0, '守恆：成交與收攤交錯後總量不變', [await diaAll(), D0])
}
// ── 6. 成交 vs 收購者領到貨信：不會有物品掉在兩封信中間
{
    const A = await user({ dia: 9000 }), S1 = await seller(4)
    const G0 = await g3All()
    const o = await open(A, [{ k: G3, e: 5, qty: 4, price: 1000 }]); const [w] = await wantsOf(o.stall)
    await sellG(S1, w.id, [201], 1000)
    let mid = +(await q(`select mail_id from public.stall_wants where id = ${w.id}`))
    let [rc, rs] = await Promise.all([rpc(A.id, 'mail_claim', { p_ids: [mid], p_rev: (await sv(A)).rev }, 2), wait(400).then(() => sellG(S1, w.id, [202], 1000))])
    const m2 = await qj(`select id, items, claimed_at from public.mails where user_id = ${lit(A.id)} and title = '收購到貨通知' order by id`)
    ok(rc.ok && rs.ok && m2.length === 2 && m2[0].claimed_at && m2[1].items.length === 1 && (await sv(A)).data.bag.filter((x) => x && x.k === G3).length === 1, '領信先到、成交後到：已領的那封不再累加，新到貨開新的一封', [rc.ok, rs.ok, m2.length])
    mid = m2[1].id
    ;[rs, rc] = await Promise.all([sellG(S1, w.id, [203], 1000, 2), wait(400).then(async () => rpc(A.id, 'mail_claim', { p_ids: [mid], p_rev: (await sv(A)).rev }))])
    const bagN = (await sv(A)).data.bag.filter((x) => x && x.k === G3).length
    ok(rs.ok && rc.ok && bagN === 3 && await g3All() === G0, '成交先到、領信後到：領信排隊之後連同剛到的一起領走（共 3 件），沒有物品遺失或重複', [rs.ok, rc.ok, bagN, await g3All(), G0])
    const us = (await sv(A)).data.bag.filter((x) => x && x.k === G3).map((x) => x.u)
    ok(new Set(us).size === us.length && us.every((u) => u > 100), '收購者背包裡的每一件都有自己不重複的實體編號', us)
    await closeAll()
}
// ── 7. 同一個賣家同一件物品連點兩次（同一個存檔版本）→ 只成交一次
{
    const A = await user({ dia: 5000 }), S1 = await seller()
    const D0 = await diaAll(), G0 = await g3All()
    const o = await open(A, [{ k: G3, e: 5, qty: 3, price: 1000 }]); const [w] = await wantsOf(o.stall)
    const rev = (await sv(S1)).rev
    const rs = await Promise.all([sellG(S1, w.id, [201], 1000, 1, rev), sellG(S1, w.id, [201], 1000, 1, rev), sellG(S1, w.id, [201], 1000, 0, rev)])
    const [w2] = await wantsOf(o.stall)
    ok(rs.filter((x) => x.ok).length === 1 && errs(rs).length === 0 && rs.filter((x) => !x.ok).every((x) => x.reason === 'stale') && w2.got === 1 && (await sv(S1)).data.dia === 950 && await diaAll() === D0 && await g3All() === G0, '同一件連送三次：只成交一次、只拿到一次鑽石', rs.map((x) => x.ok || x.reason || x._err))
    await closeAll()
}
// ── 8. 同一個收購者連點兩次開張（同一個存檔版本）→ 只預存一次
{
    const A = await user({ dia: 5000 })
    const D0 = await diaAll()
    const s = await sv(A)
    const args = (x, y) => ({ p_name: '收購攤', p_x: x, p_y: y, p_tint: 0, p_items: [], p_rev: s.rev, p_cur: 'dia', p_wants: [{ k: G3, e: 5, qty: 2, price: 1000 }] })
    const rs = await Promise.all([rpc(A.id, 'stall_open', args(1104, 872), 1), rpc(A.id, 'stall_open', args(1592, 1000), 0)])
    ok(rs.filter((x) => x.ok).length === 1 && errs(rs).length === 0 && (await sv(A)).data.dia === 3000 && +(await q(`select coalesce(sum(held), 0) from public.stall_wants where buyer = ${lit(A.id)} and state = 'on'`)) === 2000 && await diaAll() === D0, '開張連送兩次：只開一個攤位、只預存一次', rs.map((x) => x.ok || x.reason || x._err))
    await closeAll()
}
// ── 9. 大亂鬥：多個收購攤、多個賣家、同時夾雜取消、收攤、領信 → 不變量全部成立
for (let round = 0; round < ROUNDS; round++) {
    const As = [], Ss = []
    for (let i = 0; i < 3; i++) As.push(await user({ dia: 20000 }))
    for (let i = 0; i < 8; i++) Ss.push(await seller(3))
    const D0 = await diaAll(), G0 = await g3All()
    const ws = []
    for (const a of As) { const o = await open(a, [{ k: G3, e: 5, qty: 2 + Math.floor(Math.random() * 4), price: 500 + 100 * Math.floor(Math.random() * 5) }, { k: G2, e: 0, qty: 1, price: 100 }]); if (!o.ok) throw new Error('open ' + JSON.stringify(o)); ws.push((await wantsOf(o.stall))[0]) }
    const revs = new Map(await Promise.all(Ss.map((s) => sv(s).then((x) => [s.id, x.rev]))))
    const jobs = []
    Ss.forEach((s, i) => { const w = ws[i % ws.length]; jobs.push(wait(Math.random() * 60).then(() => sellG(s, w.id, Math.random() < 0.5 ? [201] : [201, 202], +w.price, 0, revs.get(s.id)))) })
    jobs.push(wait(20 + Math.random() * 40).then(() => rpc(As[0].id, 'stall_want_cancel', { p_want: ws[0].id })))
    jobs.push(wait(20 + Math.random() * 40).then(() => rpc(As[1].id, 'stall_close', {})))
    jobs.push(wait(40 + Math.random() * 40).then(async () => rpc(As[2].id, 'mail_claim', { p_ids: (await qj(`select id from public.mails where user_id = ${lit(As[2].id)} and claimed_at is null`)).map((m) => m.id), p_rev: (await sv(As[2])).rev })))
    const rs = await Promise.all(jobs)
    const chk = await qj(`select count(*) filter (where got > qty or held < 0 or got * pay + held + refund <> qty * pay) as bad, coalesce(sum(got), 0) as got from public.stall_wants where id in (${ws.map((w) => w.id).join(',')})`)
    const fl = await qj(`select coalesce(sum(m), 0) as m, coalesce(sum(net), 0) as net from public.stall_want_fills where want_id in (${ws.map((w) => w.id).join(',')})`)
    const paid = (await Promise.all(Ss.map((s) => sv(s)))).reduce((a, x) => a + x.data.dia, 0)
    ok(errs(rs).length === 0 && +chk[0].bad === 0 && +chk[0].got === +fl[0].m && paid === +fl[0].net && await diaAll() === D0 && await g3All() === G0,
        `大亂鬥第 ${round + 1} 輪：沒有錯誤或死鎖、沒有超收、成交件數＝紀錄、賣家實得＝紀錄、鑽石與物品總量守恆`, { errs: errs(rs), chk, fl, paid, dia: [await diaAll(), D0], g3: [await g3All(), G0] })
    await closeAll()
}
const stuck = +(await q(`select count(*) from public.stall_wants w join public.stalls t on t.id = w.stall_id where w.state = 'on' and t.closed_at is not null`))
ok(stuck === 0, '收攤之後沒有任何收購單還卡在「收購中」（保管金額都退了）', stuck)
ok(+(await q(`select coalesce(sum(held), 0) from public.stall_wants`)) === 0, '全部攤位收掉之後，系統保管的預存款歸零', null)

console.log(`\n${n - fails}/${n} 通過${fails ? `，${fails} 失敗` : ''}`)
stop(); process.exit(fails ? 1 : 0)
