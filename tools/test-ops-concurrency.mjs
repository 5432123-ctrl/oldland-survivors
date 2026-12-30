// 營運狀態切換的真正並發測試：每個請求是一個獨立的 psql 程序（獨立的連線與交易），在真的 PostgreSQL 上同時執行。
//   PGBIN=<psql 所在資料夾> PGPORT=54420 node tools/test-ops-concurrency.mjs
//   會在 PGDATA（預設：系統暫存資料夾/ol-ops-pg）建一個拋棄式的資料庫叢集、載入 schema.sql＋loot.sql，測完關閉。完全不連線正式服。
// 驗證：
//   1. 交易進行中切換全服緊急維護：切換等交易完成；交易完整成交（不會一半）；之後的請求一律被擋
//   2. 切換進行中送來的購買：等切換完成，用新的狀態判斷（被擋、金幣與背包不變）
//   3. 局部暫停市場與購買亂序並發：不變量（不重複扣款、不複製、不遺失；成交 ⇔ 扣款 ⇔ 拿到商品）
//   4. 結算進行中切換緊急維護：進行中的結算照常完成；緊急維護開始前開始、恢復後才結算的場次只承認伺服器紀錄
//   5. GM 攤位轉成供應攤與購買並發：每件只成交一次；轉換後 GM 沒有未領的所得信；回收金額＝成交金額
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin'
const PSQL = BIN + '/psql', PORT = process.env.PGPORT || '54420', DATA = process.env.PGDATA_DIR || path.join(os.tmpdir(), 'ol-ops-pg')
const PROD = 'prod.111.0'
// ── 拋棄式叢集
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' })
if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=60`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' })
if (r0.status !== 0) throw new Error('pg_ctl start 失敗（看 ' + path.join(DATA, 'log.txt') + '）')
const stop = () => spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' })
process.on('exit', () => stop()) // 中途出錯也關掉拋棄式叢集
const run = (sql) => new Promise((res) => {
    const p = spawn(PSQL, ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    let out = '', err = ''; p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { err += d })
    p.on('close', () => res({ out: out.split(String.fromCharCode(13)).join(''), err, t: Date.now() })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
const qj = async (sql) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`)) || '[]')
// PostgreSQL 10 的觸發器語法是 execute procedure（Supabase 的 15+ 兩種都接受）
const S = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/execute function public\.(\w+)\(\)/g, 'execute procedure public.$1()').replace(/ as materialized \(/g, ' as (')
    .replace(/language sql volatile set search_path = '' as \$\$ select set_config\((.*)\) \$\$;/g, (m, a) => `language plpgsql volatile set search_path = '' as $$ begin perform set_config(${a}); end $$;`) // PostgreSQL 10：回傳 void 的 SQL 函式不能以 select 結尾
const L = fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8')
await q(`create extension if not exists pgcrypto;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select public.digest($1, 'sha256') $$; -- PostgreSQL 10 沒有 sha256()（11 起內建）
create function pg_catalog.hashtextextended(text, bigint) returns bigint language sql immutable as $$ select ('x' || substr(md5($1 || $2), 1, 16))::bit(64)::bigint $$; -- PostgreSQL 10 沒有這個（11 起內建），只用來當鎖的編號
create role anon nologin; create role authenticated nologin; create role service_role nologin;
revoke create on schema public from public; -- 跟 PostgreSQL 15 以後與 Supabase 一樣：PUBLIC 不能在 public 建立物件
revoke execute on all functions in schema public from public; grant execute on all functions in schema public to anon, authenticated, service_role; -- 本機的 pgcrypto 裝在 public：比照 Supabase 不開放給 PUBLIC（營運數據接口的權限檢查要求 public 裡沒有對 PUBLIC 開放、能直接呼叫的函式）
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;`)
await q(S); await q(L)

let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const rpc = async (uid, fn, args = {}, hold = 0, cl = PROD) => {
    const call = `public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}${v !== null && typeof v === 'object' ? '::jsonb' : ''}`).join(', ')})`
    const r = await run(`begin;
select set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', ${lit({ 'x-ol-client': cl })}, true);
set local role authenticated;
select 'R:' || to_jsonb(${call})::text;
${hold ? `select pg_sleep(${hold});` : ''}
commit;`)
    const line = r.out.split('\n').find((l) => l.startsWith('R:'))
    const body = line ? JSON.parse(line.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
    return Object.assign(body, { _t: r.t })
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const G3 = Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === 3 && !C.items[k].c)
let seq = 0; const RUN = Date.now().toString(36).slice(-4)
const user = async (role, name, save) => {
    const id = (await q(`insert into auth.users (email) values ('c${++seq}-${Date.now()}@x') returning id`)).split('\n')[0]
    await rpc(id, 'account_bootstrap', {}); const sp = await rpc(id, 'save_put', { p_data: mkSave(), p_rev: 0 }); if (sp._err) throw new Error(sp._err)
    await q(`update public.profiles set role = ${lit(role)}, name = ${lit(name + RUN + seq)} where id = ${lit(id)}; update public.saves set data = ${lit(save)}::jsonb, rev = rev + 1 where user_id = ${lit(id)};`)
    return id
}
const save = async (u) => (await qj(`select data, rev from public.saves where user_id = ${lit(u)}`))[0]
const rev = async (u) => (await save(u)).rev
const bagHas = (d, k) => (d.bag || []).filter((o) => o && o.k === k).length
const diaSum = async () => +(await q(`select coalesce(sum((data ->> 'dia')::numeric), 0) from public.saves`))
const mailDia = async (u) => +(await q(`select coalesce(sum((x ->> 'n')::numeric), 0) from public.mails m, jsonb_array_elements(m.items) x where m.user_id = ${lit(u)} and m.deleted_at is null and m.claimed_at is null and x ->> 'k' = 'dia'`))
const clean = () => q(`delete from public.stall_sales where true; delete from public.stall_items where true; delete from public.stalls where true; delete from public.mails where true;`)
const CHK = { cause: true, consistency: true, versions: true, settle: true }
const opsSet = (gm, mode, pause = [], hold = 0) => rpc(gm, 'gm_ops_set', { p_site: 'prod', p_mode: mode, p_pause: pause, p_msg: '並發測試', p_reason: '隔離環境並發測試', p_check: mode === 'normal' ? CHK : null }, hold)
const normal = (gm) => opsSet(gm, 'normal', [])
const X = 1104, Y = 872
const GM = await user('gm', '管理員', mkSave({ gold: 0 }))
const stallOf = async (seller, items) => { // 玩家（一般）攤位：開張並回傳商品編號
    const r = await rpc(seller, 'stall_open', { p_name: '並發小舖', p_x: X, p_y: Y, p_tint: 1, p_items: items, p_rev: await rev(seller), p_cur: 'dia' })
    if (!r.ok) throw new Error('stall_open ' + JSON.stringify(r))
    return (await qj(`select id from public.stall_items where stall_id = ${r.stall} order by id`)).map((x) => x.id)
}

// ── 1. 購買進行中（拿到鎖後停 2 秒才提交）→ 0.4 秒後切換緊急維護
for (let round = 0; round < 3; round++) {
    await clean(); await normal(GM)
    const sel = await user('player', '賣家', mkSave({ gold: 2000, uid: 300, bag: bagOf([{ u: 201, k: G3 }, { u: 202, k: G3 }]) }))
    const b = await user('player', '買家', mkSave({ dia: 5000, uid: 400 }))
    const [i1, i2] = await stallOf(sel, [{ u: 201, price: 1000 }, { u: 202, price: 1000 }])
    const g0 = await diaSum(), rb = await rev(b)
    const [rbuy, rset] = await Promise.all([rpc(b, 'stall_buy', { p_item: i1, p_price: 1000, p_rev: rb, p_cur: 'dia' }, 2), wait(400).then(() => opsSet(GM, 'emergency'))])
    const after = await rpc(b, 'stall_buy', { p_item: i2, p_price: 1000, p_rev: await rev(b), p_cur: 'dia' })
    const sb = await save(b)
    ok(rbuy.ok && rset.ok && rset._t >= rbuy._t, `[${round + 1}] 進行中的購買先完成，緊急維護切換等它提交後才生效`, [rbuy, rset])
    ok(sb.data.dia === 4000 && bagHas(sb.data, G3) === 1 && g0 - (await diaSum()) === 1000 && (await mailDia(sel)) === 950, `[${round + 1}] 這筆交易完整成交：扣款、商品、所得信都在（不會只做一半）`, sb.data.dia)
    ok(after.reason === 'ops', `[${round + 1}] 切換之後的購買一律被擋（ops）`, after)
}

// ── 2. 切換進行中（GM 的交易拿到獨占鎖後停 2 秒）→ 0.4 秒後送來的購買
for (let round = 0; round < 3; round++) {
    await clean(); await normal(GM)
    const sel = await user('player', '賣家', mkSave({ gold: 2000, uid: 300, bag: bagOf([{ u: 201, k: G3 }]) }))
    const b = await user('player', '買家', mkSave({ dia: 5000, uid: 400 }))
    const [i1] = await stallOf(sel, [{ u: 201, price: 1000 }])
    const rb = await rev(b), g0 = await diaSum()
    const [rset, rbuy] = await Promise.all([opsSet(GM, 'emergency', [], 2), wait(400).then(() => rpc(b, 'stall_buy', { p_item: i1, p_price: 1000, p_rev: rb, p_cur: 'dia' }))])
    const sb = await save(b)
    ok(rset.ok && rbuy.reason === 'ops' && rbuy._t >= rset._t, `[${round + 1}] 切換進行中送來的購買：等切換完成，用新的狀態判斷 → 被擋`, [rset, rbuy])
    ok(sb.data.dia === 5000 && bagHas(sb.data, G3) === 0 && (await diaSum()) === g0 && (await mailDia(sel)) === 0, `[${round + 1}] 被擋的購買：鑽石、背包、所得信都沒動`)
}

// ── 3. 局部暫停市場 × 多人同時購買（亂序）
for (let round = 0; round < 4; round++) {
    await clean(); await normal(GM)
    const sel = await user('player', '賣家', mkSave({ gold: 2000, uid: 300, bag: bagOf([201, 202, 203, 204].map((u) => ({ u, k: G3 }))) }))
    const ids = await stallOf(sel, [201, 202, 203, 204].map((u) => ({ u, price: 500 })))
    const buyers = []; for (let i = 0; i < 4; i++) buyers.push(await user('player', '買家' + i, mkSave({ dia: 3000, uid: 400 })))
    const revs = await Promise.all(buyers.map(rev)), g0 = await diaSum()
    const rs = await Promise.all([...buyers.map((b, i) => wait(i * 60).then(() => rpc(b, 'stall_buy', { p_item: ids[i], p_price: 500, p_rev: revs[i], p_cur: 'dia' }))), wait(90).then(() => opsSet(GM, 'normal', ['market']))])
    const okN = rs.slice(0, 4).filter((r) => r.ok).length, blocked = rs.slice(0, 4).filter((r) => r.reason === 'ops').length
    const sv = await Promise.all(buyers.map(save))
    const sold = +(await q(`select count(*) from public.stall_items where state = 'sold'`))
    const consistent = rs.slice(0, 4).every((r, i) => r.ok ? sv[i].data.dia === 2500 && bagHas(sv[i].data, G3) === 1 : sv[i].data.dia === 3000 && bagHas(sv[i].data, G3) === 0)
    ok(okN + blocked === 4 && sold === okN && consistent && g0 - (await diaSum()) === okN * 500 && (await mailDia(sel)) === okN * 475,
        `[${round + 1}] 暫停與購買亂序：成交 ${okN}、被擋 ${blocked}；成交 ⇔ 扣款 ⇔ 拿到商品，所得信金額一致`, rs.map((r) => r.ok || r.reason))
    const late = await rpc(buyers[0], 'stall_buy', { p_item: ids[3], p_price: 500, p_rev: await rev(buyers[0]), p_cur: 'dia' })
    ok(late.reason === 'ops' || late.reason === 'gone', `[${round + 1}] 暫停之後的購買被擋`, late)
}

// ── 4. 結算進行中切換緊急維護；緊急維護前開始、恢復後才結算
await clean(); await normal(GM)
const lootDg = (await qj(`select v from public.game_config where k = 'loot'`))[0].v.dg
const DG = Object.keys(lootDg)[0]
{
    const p = await user('player', '冒險者', mkSave({ gold: 100, uid: 500 }))
    await q(`insert into public.run_firsts (user_id, dungeon, diff) select ${lit(p)}, k, 0 from jsonb_object_keys(${lit(lootDg)}::jsonb) k on conflict do nothing`).catch(() => {})
    const r1 = await rpc(p, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'mage' })
    const r2 = await rpc(p, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'mage' })
    // 前面幾段切過緊急維護：把那次的時間移到更早，再讓這兩場看起來已打了 5 分鐘（測的是這一段的緊急維護）
    await q(`update public.game_config set v = jsonb_set(v, '{prod,emg_at}', to_jsonb((now() - interval '1 hour')::text)) where k = 'ops'`)
    await q(`update public.runs set started_at = now() - interval '5 minutes' where id in (${lit(r1.run)}, ${lit(r2.run)})`)
    const args = (run, rv) => ({ p_run: run, p_rev: rv, p_t: 250, p_gold: 40, p_kills: 60, p_won: false, p_hp50: false, p_king: false, p_first: false, p_pots: null, p_pgot: null, p_end: 'retreat' })
    const g0 = (await save(p)).data.gold
    const [st, rset] = await Promise.all([rpc(p, 'run_settle', args(r1.run, await rev(p)), 2), wait(400).then(() => opsSet(GM, 'emergency'))])
    const g1 = (await save(p)).data.gold
    ok(st.ok && rset._t >= st._t && g1 > g0, '進行中的結算照常完成（金幣入帳），緊急維護等它提交後才生效', [st.ok, g1 - g0])
    const blocked = await rpc(p, 'run_settle', args(r2.run, await rev(p)))
    ok(blocked.reason === 'ops' || /ops emergency/.test(blocked._err || ''), '緊急維護中結算被擋', blocked)
    await normal(GM)
    const st2 = await rpc(p, 'run_settle', args(r2.run, await rev(p)))
    const oc = (await qj(`select outcome from public.runs where id = ${lit(r2.run)}`))[0]
    ok(st2.ok && st2.sum.gold === 0 && oc.outcome === 'emg' && (await save(p)).data.gold === g1, '緊急維護前開始、恢復後才結算：只承認伺服器紀錄（回報的金幣不入帳，記為 emg）', [st2.sum, oc])
}

// ── 5. GM 一般攤位轉成供應攤 × 同時購買
for (let round = 0; round < 4; round++) {
    await clean(); await normal(GM)
    await q(`update public.saves set data = ${lit(mkSave({ gold: 2000, uid: 300, bag: bagOf([201, 202, 203].map((u) => ({ u, k: G3 }))) }))}::jsonb, rev = rev + 1 where user_id = ${lit(GM)}`)
    // 模擬既有狀態：GM 在正式站的一般攤位（新規則之前開的 #9）。新規則下 GM 不能在正式站開一般攤位，所以從 Beta 開張再把站別改成正式站
    const op = await rpc(GM, 'stall_open', { p_name: '紫武並發', p_x: X, p_y: Y, p_tint: 4, p_items: [201, 202, 203].map((u) => ({ u, price: 800 })), p_rev: await rev(GM), p_cur: 'dia' }, 0, 'beta.111.0')
    if (!op.ok) throw new Error('GM stall ' + JSON.stringify(op))
    await q(`update public.stalls set env = 'prod' where id = ${op.stall}; update public.stall_items set env = 'prod' where stall_id = ${op.stall};`)
    const ids = (await qj(`select id from public.stall_items where stall_id = ${op.stall} order by id`)).map((x) => x.id)
    const buyers = []; for (let i = 0; i < 3; i++) buyers.push(await user('player', '買家' + i, mkSave({ dia: 3000, uid: 400 })))
    const revs = await Promise.all(buyers.map(rev)), g0 = await diaSum()
    const rs = await Promise.all([...buyers.map((b, i) => wait(i * 50).then(() => rpc(b, 'stall_buy', { p_item: ids[i], p_price: 800, p_rev: revs[i], p_cur: 'dia' }))),
        wait(70).then(() => rpc(GM, 'gm_stall_sink', { p_id: op.stall, p_reason: '經營者授權：並發測試的紀錄' }))])
    const okN = rs.slice(0, 3).filter((r) => r.ok).length, sv = await Promise.all(buyers.map(save))
    const consistent = rs.slice(0, 3).every((r, i) => r.ok ? sv[i].data.dia === 2200 && bagHas(sv[i].data, G3) === 1 : sv[i].data.dia === 3000 && bagHas(sv[i].data, G3) === 0)
    const sunk = +(await q(`select coalesce(sum(n), 0) from public.econ_daily where metric = 'gold_out:gm_stall'`).catch(() => '0'))
    ok(rs[3].ok && okN === 3 && consistent, `[${round + 1}] 轉換與購買並發：3 件各成交一次，買家扣款與商品一致`, rs.map((r) => r.ok || r.reason || r._err))
    ok((await mailDia(GM)) === 0 && g0 - (await diaSum()) === 2400, `[${round + 1}] 轉換後 GM 沒有未領的所得信，玩家金幣總共少 2400（全額回收）`, [await mailDia(GM)])
    ok(+(await q(`select count(*) from public.ops_events where dkey = 'stall_sink:${op.stall}'`)) === 1, `[${round + 1}] 經濟調控事件只記一筆`)
    void sunk
}

// ── 6. v1.18.2 停機維護：購買進行中立即停機；結束維護（獨占鎖）進行中送來的購買
for (let round = 0; round < 2; round++) {
    await clean(); await normal(GM)
    const gen0 = (await qj(`select public.restart_state('prod') r`))[0].r.gen
    const CL0 = `prod.225.${gen0}`
    const sel = await user('player', '賣家', mkSave({ gold: 2000, uid: 300, bag: bagOf([{ u: 201, k: G3 }, { u: 202, k: G3 }]) }))
    const b = await user('player', '買家', mkSave({ dia: 5000, uid: 400 }))
    const r1 = await rpc(sel, 'stall_open', { p_name: '維護小舖', p_x: X, p_y: Y, p_tint: 1, p_items: [{ u: 201, price: 1000 }, { u: 202, price: 1000 }], p_rev: await rev(sel), p_cur: 'dia' }, 0, CL0)
    const [i1, i2] = (await qj(`select id from public.stall_items where stall_id = ${r1.stall} order by id`)).map((x) => x.id)
    const g0 = await diaSum()
    const [rbuy, rset] = await Promise.all([rpc(b, 'stall_buy', { p_item: i1, p_price: 1000, p_rev: await rev(b), p_cur: 'dia' }, 2, CL0),
        wait(400).then(() => rpc(GM, 'gm_restart_set', { p_ch: 'prod', p_minutes: 0, p_reason: '並發測試：立即停機', p_msg: '', p_min_v: 0, p_lock: 0, p_maint: 30 }, 0, CL0))])
    const sb = await save(b)
    ok(rbuy.ok && rset.ok && sb.data.dia === 4000 && bagHas(sb.data, G3) === 1 && g0 - (await diaSum()) === 1000 && (await mailDia(sel)) === 950,
        `[${round + 1}] 購買進行中立即停機：這筆交易完整成交（扣款、商品、所得信都在）`, [rbuy, rset])
    const CL1 = `prod.225.${rset.id}`
    const blocked = await rpc(b, 'stall_buy', { p_item: i2, p_price: 1000, p_rev: await rev(b), p_cur: 'dia' }, 0, CL1)
    ok(blocked.reason === 'ops', `[${round + 1}] 維護開始後（重新載入的新用戶端）購買被擋`, blocked)
    const rb2 = await rev(b)
    const [rend, rbuy2] = await Promise.all([rpc(GM, 'gm_maint_end', { p_id: rset.id, p_reason: '並發測試結束' }, 2, CL1), wait(400).then(() => rpc(b, 'stall_buy', { p_item: i2, p_price: 1000, p_rev: rb2, p_cur: 'dia' }, 0, CL1))])
    const sb2 = await save(b)
    ok(rend.ok && rbuy2.ok && rbuy2._t >= rend._t && sb2.data.dia === 3000 && bagHas(sb2.data, G3) === 2,
        `[${round + 1}] 結束維護進行中送來的購買：等結束完成，用新的狀態判斷 → 成交一次`, [rend, rbuy2])
}

await normal(GM)
console.log(`\n${n - fails}/${n} 通過`)
stop()
process.exit(fails ? 1 : 0)
