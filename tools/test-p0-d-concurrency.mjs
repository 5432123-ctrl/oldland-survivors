// 交易與擺攤的真正並發測試：每個請求是一個獨立的 psql 程序（獨立連線＋交易），在真的 PostgreSQL 上同時執行。
//   node tools/test-p0-d-concurrency.mjs        ← 自建拋棄式叢集（埠 54436），測完關閉；最後在同一台資料庫上跑 test-stall-concurrency.mjs
//   ROUNDS=<亂序輪數> 預設 12。完全不連任何線上服務。PGBIN 預設 Reallusion 附的 PostgreSQL 10。
// 驗證任意交錯下的不變量：不重複成交、不複製、不遺失、不死鎖；全服道具數量不變、全服鑽石＋手續費不變。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin'
const PSQL = BIN + '/psql', PORT = process.env.PGPORT || '54436', DATA = path.join(os.tmpdir(), 'ol-p0d-pg-' + PORT), CL = 'prod.400.0', ROUNDS = +(process.env.ROUNDS || 12)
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
await q(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'; update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"ask_n":999,"cool":0}'::jsonb where k = 'trade'; update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"staff":true}'::jsonb where k = 'stall'; insert into public.game_config (k, v) values ('bless', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v;`) // 祝福強化也開放：整包道具（精華、祝福石）的並發才會跑到

let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const arg = (k, v) => k === 'p_items' && Array.isArray(v) && (!v.length || typeof v[0] === 'number') ? `'{${v.join(',')}}'::integer[]` : lit(v) + (v !== null && typeof v === 'object' ? '::jsonb' : '')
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
const all = (d) => [...(d.bag || []), ...(d.box || []), ...(d.wh || []), ...Object.values(d.eq || {})].filter(Boolean)
// 全服總量：存檔＋攤位保管中＋還沒領的信；鑽石加上收走的手續費；金幣加上租金
const total = async () => {
    const o = {}, add = (k, x) => { o[k] = (o[k] || 0) + x }
    const [saves, mails, held, fee] = await Promise.all([qj(`select data from public.saves`), qj(`select items from public.mails where claimed_at is null`), qj(`select k, e, n, u from public.stall_items where state = 'on' and qty is null`),
        q(`select coalesce((select sum((res -> 'a' ->> 'fee')::numeric + (res -> 'b' ->> 'fee')::numeric) from public.trades where st = 'done'), 0) + coalesce((select sum(fee) from public.stall_items where state = 'sold' and cur = 'dia'), 0)`)])
    let dup = 0
    for (const { data: d } of saves) { add('dia', d.dia || 0); const us = all(d).map((x) => x.u); if (new Set(us).size !== us.length) dup++; for (const x of all(d)) add(x.k + '+' + (x.e | 0), x.n || 1) }
    for (const { items } of mails) for (const x of items) add(x.k === 'dia' || x.k === 'gold' ? x.k : x.k + '+' + (x.e | 0), x.n || 1)
    for (const x of held) add(x.k + '+' + (x.e | 0), x.u == null ? x.n : 1)
    add('dia', +fee); delete o.gold
    return { s: JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]])), dup }
}
const dead = (rs) => rs.some((r) => r && r._err && /deadlock/i.test(r._err))
const errs = (rs) => rs.filter((r) => r && r._err)
const ask = (a, b, hold) => rpc(a.id, 'trade_ask', { p_name: b.name }, hold)
const okk = (u, t, step, rev, hold) => rpc(u.id, 'trade_ok', { p_id: t.id, p_ver: t.ver, p_step: step, p_rev: rev }, hold)
const set = (u, t, o) => rpc(u.id, 'trade_set', { p_id: t.id, p_ver: t.ver, p_dia: o.dia || 0, p_items: o.items || [], p_stk: o.stk || {} })
// 開一筆交易、放好內容、雙方鎖定，停在最終確認之前
const ready = async (a, oa, b, ob) => {
    await q(`update public.trades set st = 'cancel' where st in ('ask', 'open') and (a in (${lit(a.id)}, ${lit(b.id)}) or b in (${lit(a.id)}, ${lit(b.id)}))`)
    let r = await ask(a, b); if (!r.ok) throw new Error('ask ' + JSON.stringify(r)); r = await rpc(b.id, 'trade_answer', { p_id: r.t.id, p_yes: true })
    for (const [u, o] of [[a, oa], [b, ob]]) if (o) { r = await set(u, r.t, o); if (!r.ok) throw new Error('set ' + JSON.stringify(r)) }
    const t = r.t; for (const u of [a, b]) { r = await okk(u, t, 1, 0); if (!r.ok) throw new Error('lock ' + JSON.stringify(r)) }
    return t
}
const done = async (t) => (await qj(`select st, ak, bk, why from public.trades where id = ${t.id}`))[0]
const fresh = () => Promise.all([user({ bag: bagOf([{ u: 1, k: G3, e: 7 }, { u: 2, k: 'stone', n: 50 }]) }), user({ bag: bagOf([{ u: 1, k: G2 }, { u: 2, k: 'stone', n: 20 }]) })])
const OA = { items: [1], dia: 100 }, OB = { items: [1], stk: { stone: 5 } }

// ── 1. 兩個人同時按下最終確認（含強制重疊、誰先誰後都測）
for (let i = 0; i < ROUNDS; i++) {
    const [a, b] = await fresh(), t = await ready(a, OA, b, OB), g0 = await total(), [ra, rb] = [(await sv(a)).rev, (await sv(b)).rev], hold = i < 2 ? 1.2 : 0
    const rs = i % 2 ? await Promise.all([okk(a, t, 2, ra, hold), wait(hold ? 300 : 0).then(() => okk(b, t, 2, rb))]) : await Promise.all([okk(b, t, 2, rb, hold), wait(hold ? 300 : 0).then(() => okk(a, t, 2, ra))])
    const g1 = await total(), st = await done(t), [sa, sb] = [await sv(a), await sv(b)]
    ok(rs.every((r) => r.ok) && st.st === 'done' && !dead(rs) && g0.s === g1.s && !g1.dup && sa.rev === ra + 1 && sb.rev === rb + 1 && all(sb.data).some((x) => x.k === G3 && x.e === 7) && all(sa.data).some((x) => x.k === G2), `[${hold ? '重疊' : '亂序'} ${i + 1}] 雙方同時最終確認：剛好成交一次，總量不變`, { rs: rs.map((r) => r._err || r.reason || r.t.st), st, same: g0.s === g1.s })
}
// ── 2. 同一個最終確認重送 4 次
for (let i = 0; i < 4; i++) {
    const [a, b] = await fresh(), t = await ready(a, OA, b, OB), [ra, rb] = [(await sv(a)).rev, (await sv(b)).rev]; await okk(a, t, 2, ra); const g0 = await total()
    const rs = await Promise.all([0, 1, 2, 3].map(() => okk(b, t, 2, rb))), sb = await sv(b), g1 = await total()
    ok(rs.every((r) => r.ok && r.t.st === 'done' && r.rev === rb + 1) && sb.rev === rb + 1 && g0.s === g1.s && +(await q(`select count(*) from public.asset_log where ev = 'trade_in' and user_id = ${lit(b.id)}`)) === 1, `[${i + 1}] 同一個確認同時送 4 次：只成交一次，4 次都拿到同一份結果`, rs.map((r) => r._err || r.reason || r.rev))
}
// ── 3. 最終確認和「存檔」「擺攤購買」「上架」同時
for (let i = 0; i < ROUNDS; i++) {
    const [a, b] = await fresh(), sel = await user({ bag: bagOf([{ u: 1, k: G4 }]) })
    const op = await rpc(sel.id, 'stall_open', { p_name: '並發小舖', p_x: 1104, p_y: 872, p_tint: 1, p_items: [{ u: 1, price: 950 }], p_rev: (await sv(sel)).rev, p_cur: 'dia' }); if (!op.ok) throw new Error('stall ' + JSON.stringify(op))
    const item = +(await q(`select id from public.stall_items where stall_id = ${op.stall}`))
    const t = await ready(a, OA, b, OB), [sa, sb] = [await sv(a), await sv(b)]; await okk(a, t, 2, sa.rev); const g0 = await total(), h = i < 3 ? 1 : 0
    // 甲已經最終確認；乙確認的同時，甲：存檔／買走攤位商品（鑽石會不夠交易）／把要交易的裝備拿去上架
    const kind = i % 3, other = kind === 0 ? () => rpc(a.id, 'save_put', { p_data: { ...sa.data, gold: sa.data.gold - 10 }, p_rev: sa.rev }, h)
        : kind === 1 ? () => rpc(a.id, 'stall_buy', { p_item: item, p_price: 950, p_rev: sa.rev, p_cur: 'dia' }, h) : () => rpc(a.id, 'stall_open', { p_name: '甲的小舖', p_x: 1592, p_y: 1000, p_tint: 1, p_items: [{ u: 1, price: 500 }], p_rev: sa.rev, p_cur: 'dia' }, h)
    const rs = await Promise.all([other(), wait(h ? 300 : i % 2 ? 40 : 0).then(() => okk(b, t, 2, sb.rev))]), g1 = await total(), st = await done(t), x = await sv(a)
    const lose = [rs[0], rs[1]].map((r) => r._err || r.reason || (r.ok ? 'ok' : '?'))
    ok(!dead(rs) && !errs(rs).length && g0.s === g1.s && !g1.dup && x.data.dia >= 0 && (kind === 0 || !(rs[0].ok && st.st === 'done')), `[${h ? '重疊' : '亂序'} ${i + 1}] 最終確認同時${['存檔', '擺攤購買', '把同一件上架'][kind]}（${lose.join('／')}，交易 ${st.st}）：沒有複製、遺失或透支`, { rs: lose, st, same: g0.s === g1.s })
    await q(`update public.stalls set expires_at = now() - interval '1 minute' where closed_at is null`)
    // ── 到期攤位：三個人同時觸發收攤（進城、GM 掃描、排程同一支函式），只寄回一次
    const sw = await Promise.all([rpc(a.id, 'stall_list'), rpc(b.id, 'stall_list'), run('select public._stall_tick();')])
    const g2 = await total(), open = +(await q(`select count(*) from public.stalls where closed_at is null`))
    if (i < 6) ok(!dead(sw) && !/ERROR/.test(sw[2].err) && open === 0 && g1.s === g2.s, `[${i + 1}] 到期攤位同時被三個連線收攤：只寄回一次、沒有遺失`, { open, e: sw[2].err })
}
// ── 4. 最終確認和取消、改內容、出征同時
for (let i = 0; i < ROUNDS; i++) {
    const [a, b] = await fresh(), t = await ready(a, OA, b, OB), [ra, rb] = [(await sv(a)).rev, (await sv(b)).rev]; await okk(a, t, 2, ra); const g0 = await total(), kind = i % 3
    if (kind === 2) await q(`insert into public.run_firsts (user_id, dungeon, diff) values (${lit(a.id)}, 'goblin', 0) on conflict do nothing`)
    const rs = await Promise.all([kind === 0 ? rpc(a.id, 'trade_cancel', { p_id: t.id }) : kind === 1 ? set(a, t, { dia: 1 + 1 }) : rpc(a.id, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }), okk(b, t, 2, rb)])
    const st = await done(t), g1 = await total(), sb = await sv(b), moved = all(sb.data).some((x) => x.k === G3)
    ok(!dead(rs) && g0.s === g1.s && !g1.dup && moved === (st.st === 'done') && (kind !== 0 || !!rs[0].ok !== (st.st === 'done')), `[亂序 ${i + 1}] 最終確認同時${['取消', '改內容', '出征'][kind]}：不是成交就是完全沒動（${st.st}）`, { rs: rs.map((r) => r._err || r.reason || 'ok'), st })
}
// ── 5. 邀請：互相邀請、多人同時邀請同一人 → 每人最多一筆進行中
for (let i = 0; i < 6; i++) {
    const [a, b] = await fresh(), [c, d] = await fresh()
    const rs = await Promise.all(i % 2 ? [ask(a, b), ask(b, a), ask(a, b)] : [ask(a, d), ask(b, d), ask(c, d), ask(d, a), ask(a, b)])
    const live = await qj(`select u, count(*)::int c from (select a u from public.trades where st in ('ask', 'open') union all select b from public.trades where st in ('ask', 'open')) z where u in (${[a, b, c, d].map((x) => lit(x.id)).join()}) group by 1`)
    ok(!dead(rs) && !errs(rs).length && live.length && live.every((x) => x.c === 1), `[${i + 1}] ${i % 2 ? '兩人同時互相邀請' : '多人同時邀請'}：每人最多一筆進行中`, { rs: rs.map((r) => r._err || r.reason || r.t.st), live })
}
// ── 6. 混戰：4 個人同時各自和不同的人交易、買攤位、存檔，跑多輪後核對總量
{
    const P = await Promise.all([0, 1, 2, 3].map((i) => user({ dia: 5000, uid: 400, bag: bagOf([{ u: 1, k: G3, e: i }, { u: 2, k: G2 }, { u: 3, k: 'stone', n: 80 }, { u: 4, k: G4 }]) })))
    const g0 = await total(); let deals = 0, bad = 0, dl = 0
    for (let i = 0; i < ROUNDS; i++) {
        const [a, b, c, d] = [0, 1, 2, 3].map((k) => P[(k * (i % 2 ? 1 : 3) + i) % 4])
        const it = async (u) => { const x = all((await sv(u)).data).filter((o) => o.u != null && o.k !== 'stone'); return x.length ? [x[i % x.length].u] : [] }
        const [t1, t2] = await Promise.all([ready(a, { items: await it(a), dia: 40 + i }, b, { stk: { stone: 1 } }), ready(c, { dia: 33 }, d, { items: await it(d) })])
        const v = await Promise.all([a, b, c, d].map(sv))
        const rs = await Promise.all([okk(a, t1, 2, v[0].rev), okk(b, t1, 2, v[1].rev), okk(c, t2, 2, v[2].rev), okk(d, t2, 2, v[3].rev), rpc(a.id, 'save_put', { p_data: v[0].data, p_rev: v[0].rev })])
        dl += dead(rs) ? 1 : 0; bad += errs(rs).length; for (const t of [t1, t2]) if ((await done(t)).st === 'done') deals++
    }
    const g1 = await total(); ok(g0.s === g1.s && !g1.dup && !dl && !bad && deals > ROUNDS, `混戰 ${ROUNDS} 輪（成交 ${deals} 筆）：全服道具與鑽石＋手續費總和不變、沒有死鎖`, { dl, bad, deals, a: g0.s, b: g1.s })
    const ck = await qj(`select kind, detail from public._asset_check() where kind in ('moved_dup', 'stall_dup')`); ok(!ck.length, '資產檢查：沒有同一件存在兩處', ck)
    const pr = +(await q(`select count(*) from public.trades t where t.st = 'done' and (select sum(d) from public.dia_log g where g.ref ->> 'trade' = t.id::text) is distinct from nullif(-((t.res -> 'a' ->> 'fee')::numeric + (t.res -> 'b' ->> 'fee')::numeric), 0) and (t.res -> 'a' ->> 'pay')::numeric + (t.res -> 'b' ->> 'pay')::numeric > 0`)); ok(pr === 0, '每一筆交易的鑽石逐筆紀錄加總＝−手續費', pr)
}
console.log(`\n${n - fails}/${n} 通過${fails ? `，${fails} 失敗` : ''}`)
let code = fails ? 1 : 0
if (!process.env.NOSTALL) {
    console.log('\n── 同一台資料庫上的 test-stall-concurrency.mjs ──')
    await q(`delete from public.trades where true; update public.stalls set closed_at = now() where closed_at is null; update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"}}'::jsonb where k = 'stall'; insert into public.game_config (k, v) values ('bless', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v;`) // 祝福強化也開放：整包道具（精華、祝福石）的並發才會跑到
    const r = spawnSync(process.execPath, [new URL('./test-stall-concurrency.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')], { env: { ...process.env, PGBIN: BIN, PGPORT: PORT }, stdio: 'inherit' }); if (r.status) code = 1
}
stop(); process.exit(code)
