// 典藏錄（T-CODEX）的真正並發測試：每個請求是一個獨立的 psql 程序（獨立連線＋交易），在真的 PostgreSQL 上同時執行。
//   node tools/test-codex-concurrency.mjs        ← 自建拋棄式叢集（埠 54447），測完關閉。ROUNDS=<輪數> 預設 6。完全不連任何線上服務。
// 驗證任意交錯下的不變量：同一格只登錄一次、一件裝備只消耗一次、階級獎勵信只寄一封、不遺失、不死鎖；和存檔、強化、出售同時送出時裝備守恆。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin'
const PSQL = BIN + '/psql', PORT = process.env.PGPORT || '54447', DATA = path.join(os.tmpdir(), 'ol-codex-pg-' + PORT), CL = 'prod.400.0', ROUNDS = +(process.env.ROUNDS || 6)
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
await q(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}'::jsonb) where k = 'codex'; update public.game_config set v = '"all"'::jsonb where k = 'loot_strict';`)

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

const slots = async (u) => qj(`select sid, i, k, u, e from public.codex_slots where user_id = ${lit(u.id)} order by sid, i`)
const mails = async (u) => qj(`select id, items from public.mails where user_id = ${lit(u.id)} and kind = 'codex'`)
const gearN = (d) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].filter((o) => o && C.items[o.k] && C.items[o.k].sell).length
const reg = (u, sid, i, uu, rev, hold = 0) => rpc(u.id, 'codex_reg', { p_sid: sid, p_i: i, p_u: uu, p_rev: rev }, hold)

for (let round = 1; round <= ROUNDS; round++) {
    // ── A. 同一格、同一件：同時送 8 次 → 只成功一次
    let U = await user({ uid: 500, bag: bagOf([{ u: 401, k: 'w_sword1' }, { u: 402, k: 'w_sword1' }, { u: 403, k: 'w_staff1' }, { u: 404, k: 'w_bow1' }, { u: 405, k: 'w_blade1' }]) })
    let s = await sv(U), g0 = gearN(s.data)
    let R = await Promise.all(Array.from({ length: 8 }, (_, j) => reg(U, 'b1', 0, 401, s.rev, j % 2 ? 0.05 : 0)))
    let S = await slots(U), s2 = await sv(U)
    ok(R.filter((x) => x.ok).length === 1 && S.length === 1 && gearN(s2.data) === g0 - 1 && s2.rev === s.rev + 1, `[${round}] 同一格同一件同時送 8 次：只登錄一次、只少一件`, R.map((x) => x.ok ? 'ok' : x.reason || x._err))
    ok(R.every((x) => x.ok || ['stale', 'have'].includes(x.reason)), `[${round}] 其餘的請求都是 stale／have（沒有例外、沒有死鎖）`, R.filter((x) => !x.ok).map((x) => x.reason || x._err))
    // ── B. 同一格、兩件不同的裝備同時送 → 只消耗其中一件
    U = await user({ uid: 500, bag: bagOf([{ u: 401, k: 'w_sword1' }, { u: 402, k: 'w_sword1' }]) }); s = await sv(U)
    R = await Promise.all([reg(U, 'b1', 0, 401, s.rev, 0.05), reg(U, 'b1', 0, 402, s.rev), reg(U, 'b1', 0, 401, s.rev), reg(U, 'b1', 0, 402, s.rev, 0.05)])
    S = await slots(U); s2 = await sv(U)
    ok(R.filter((x) => x.ok).length === 1 && S.length === 1 && gearN(s2.data) === 1 && s2.data.bag.filter(Boolean).every((o) => o.u !== S[0].u), `[${round}] 同一格送兩件不同的：只消耗登錄的那一件`, R.map((x) => x.ok ? 'ok' : x.reason || x._err))
    // ── C. 不同格同時送（同一個存檔版本）→ 一次只過一筆，其餘 stale，重送之後全部完成；沒有重複消耗
    U = await user({ uid: 500, bag: bagOf([{ u: 401, k: 'w_sword1' }, { u: 403, k: 'w_staff1' }, { u: 404, k: 'w_bow1' }, { u: 405, k: 'w_blade1' }]) })
    const plan = [[0, 401], [1, 403], [2, 404], [3, 405]]; let guard = 0
    for (;;) { s = await sv(U); const cur = await slots(U), left = plan.filter(([i]) => !S2has(cur, i)); if (!left.length || ++guard > 12) break
        R = await Promise.all(left.map(([i, u], j) => reg(U, 'b1', i, u, s.rev, j % 2 ? 0.03 : 0)))
        if (R.filter((x) => x.ok).length !== 1) { ok(false, `[${round}] 同一版本同時登錄不同格：一次應該只過一筆`, R.map((x) => x.ok ? 'ok' : x.reason || x._err)); break } }
    S = await slots(U); s2 = await sv(U)
    ok(S.length === 4 && gearN(s2.data) === 0 && new Set(S.map((x) => x.u)).size === 4, `[${round}] 不同格同時送：逐筆完成，四件各消耗一次`, S.length)
    // ── D. 跨過階級門檻的那一筆同時送多次 → 獎勵信只有一封
    const b2 = ['w_head1', 'w_body1', 'w_hand1', 'w_legs1', 'w_foot1', 'w_belt1']
    U = await user({ uid: 900, bag: bagOf([...['w_sword1', 'w_staff1', 'w_bow1', 'w_blade1'].map((k, i) => ({ u: 401 + i, k })), ...b2.map((k, i) => ({ u: 501 + i, k })), { u: 601, k: 'w_sword2' }, { u: 602, k: 'w_staff2' }]) })
    for (let i = 0; i < 4; i++) { s = await sv(U); const x = await reg(U, 'b1', i, 401 + i, s.rev); if (!x.ok) ok(false, 'D 準備 b1', x) }
    for (let i = 0; i < 5; i++) { s = await sv(U); const x = await reg(U, 'b2', i, 501 + i, s.rev); if (!x.ok) ok(false, 'D 準備 b2', x) }
    s = await sv(U) // 現在 9 點；下面三筆各 1 點，第 12 點那一筆才晉升
    R = await Promise.all([reg(U, 'b2', 5, 506, s.rev), reg(U, 'b3', 0, 601, s.rev, 0.04), reg(U, 'b3', 1, 602, s.rev), reg(U, 'b2', 5, 506, s.rev, 0.04)])
    for (const [sid, i, u] of [['b2', 5, 506], ['b3', 0, 601], ['b3', 1, 602]]) { s = await sv(U); await reg(U, sid, i, u, s.rev) }
    const M = await mails(U), mk = await qj(`select mk from public.codex_marks where user_id = ${lit(U.id)}`)
    ok(M.length === 1 && mk.length === 1 && (await slots(U)).length === 12, `[${round}] 跨過階級門檻時同時送：階級只記一次、獎勵信只有一封`, { mails: M.length, marks: mk.length })
    // ── E. 登錄和存檔（舊版本的整份存檔）、強化、出售同時送：那一件不會既被登錄又留在背包
    U = await user({ uid: 500, gold: 99999, bag: bagOf([{ u: 401, k: 'w_sword1' }, { u: 402, k: 'stone', n: 50 }]) }); s = await sv(U)
    R = await Promise.all([reg(U, 'b1', 0, 401, s.rev, 0.03), rpc(U.id, 'save_put', { p_data: s.data, p_rev: s.rev }), rpc(U.id, 'enhance_bless', { p_uid: 401, p_rev: s.rev, p_mode: 'n' }), rpc(U.id, 'save_put', { p_data: s.data, p_rev: s.rev }, 0.03)])
    S = await slots(U); s2 = await sv(U); const still = [...s2.data.bag, ...(s2.data.box || [])].some((o) => o && o.u === 401)
    ok((S.length === 1) !== still || (S.length === 0 && !still), `[${round}] 登錄＋存檔＋強化同時送：那一件不是登錄就是還在（或強化失敗破碎），不會兩邊都有`, { reg: S.length, still, r: R.map((x) => x.ok ? 'ok' : x.reason || x._err) })
    if (S.length === 1) { const x = await rpc(U.id, 'save_put', { p_data: s.data, p_rev: s.rev }); const s3 = await sv(U); ok(![...s3.data.bag, ...(s3.data.box || [])].some((o) => o && o.u === 401), `[${round}] 登錄後再送舊存檔：交出去的裝備不會被放回來`, x.reason || x._err || 'ok') }
}
function S2has(S, i) { return S.some((x) => x.sid === 'b1' && x.i === i) }
{ const dup = await qj(`select user_id, env, u, count(*) n from public.codex_slots where src = 'bag' group by 1, 2, 3 having count(*) > 1`); ok(dup.length === 0, '全部資料：沒有任何一件裝備被登錄到兩格', dup)
  const lg = await qj(`select (select count(*) from public.codex_slots where src = 'bag') a, (select count(*) from public.asset_log where ev = 'codex') b`); ok(+lg[0].a === +lg[0].b, '登錄筆數＝資產履歷的 codex 筆數', lg[0]) }

console.log(`\n${n - fails}/${n} 通過${fails ? `，${fails} 失敗` : ''}`)
stop(); process.exit(fails ? 1 : 0)
