// 存檔資產守恆測試（patch-keep）：在真的 PostgreSQL 上，每個請求是一個獨立的 psql 程序（獨立連線＋交易），可以真的並發。
//   node tools/test-asset-guard.mjs            ← 目前的 supabase/schema.sql（應該全部通過）
//   OLD=<git 版本> node tools/test-asset-guard.mjs   ← 用舊版 schema 跑同一組情境，列出舊版實際發生的問題（不算失敗，用來證明缺口）
//   PATCH=main node tools/test-asset-guard.mjs ← 正式服的 schema（git main）＋ patch-keep.sql 套兩次（演練），跑同一組斷言，最後套還原檔確認回到舊行為
//   會在系統暫存資料夾建拋棄式叢集，測完關閉。完全不連線正式服。PGBIN 預設 Reallusion 附的 PostgreSQL 10。
import { spawn, spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const PATCH = process.env.PATCH || ''
const OLD = PATCH ? '' : process.env.OLD || ''
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin'
const PSQL = BIN + '/psql', PORT = process.env.PGPORT || (OLD ? '54431' : '54430'), DATA = path.join(os.tmpdir(), OLD ? 'ol-keep-pg-old' : 'ol-keep-pg')
const PROD = 'prod.170.0', OLDCL = 'prod.144.0'
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' })
if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=80 -c allow_system_table_mods=on`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' })
if (r0.status !== 0) throw new Error('pg_ctl start 失敗（看 ' + path.join(DATA, 'log.txt') + '）')
const stop = () => spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' })
const run = (sql) => new Promise((res) => {
    const p = spawn(PSQL, ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    const ob = [], eb = []; p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)); p.stdin.on('error', () => {}) // 整段收完再解碼（分段解碼會切斷中文字）
    p.on('close', () => res({ out: Buffer.concat(ob).toString('utf8').split(String.fromCharCode(13)).join(''), err: Buffer.concat(eb).toString('utf8'), t: Date.now() })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
const qj = async (sql) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`)) || '[]')
const fix10 = (s) => s.replace(/execute function /g, 'execute procedure ').replace(/ as materialized \(/g, ' as (').replace(/language sql volatile set search_path = '' as \$\$ select set_config\((.*)\) \$\$;/g, (m, a) => `language plpgsql volatile set search_path = '' as $$ begin perform set_config(${a}); end $$;`) // PostgreSQL 10：觸發器要寫 execute procedure；回傳 void 的 SQL 函式不能以 select 結尾
const S = fix10((OLD || PATCH) ? execSync(`git show ${OLD || PATCH}:supabase/schema.sql`, { encoding: 'utf8', maxBuffer: 1 << 26 }) : fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const L = fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8')
// PostgreSQL 10 沒有內建 sha256()／gen_random_uuid()：pgcrypto 放在獨立 schema（放 public 會被 schema.sql 的「對 PUBLIC 開放的函式」檢查擋下），再補兩個 pg_catalog 包裝
await q(`create schema ext; create extension if not exists pgcrypto schema ext;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select ext.digest($1, 'sha256') $$;
create function pg_catalog.gen_random_uuid() returns uuid language sql volatile as $$ select ext.gen_random_uuid() $$;
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;`)
await q(S); await q(L)
let keepTester = ''
if (PATCH) {
    const P = fs.readFileSync(new URL('../supabase/patch-keep.sql', import.meta.url), 'utf8'); await q(P); await q(P); console.log('已套用 patch-keep.sql 兩次（基準 ' + PATCH + '）')
    keepTester = await q(`select v #>> '{}' from public.game_config where k = 'keep'`)
    const E = fs.readFileSync(new URL('../supabase/patch-enhbox.sql', import.meta.url), 'utf8'); await q(E); await q(E); console.log('已套用 patch-enhbox.sql 兩次')
}
await q(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`) // 正式服：所有玩家都是嚴格模式

let fails = 0, n = 0
const found = [] // 舊版實際發生的問題
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
// 舊版：記錄觀察到的行為；新版：斷言
const expect = (good, msg, extra) => { if (OLD) { if (!good) { found.push(msg); console.log('⚠ 舊版：' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)) } else console.log('· 舊版正常：' + msg) } else ok(good, msg, extra) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : Array.isArray(v) && typeof v[0] === 'number' ? `'{${v.join(',')}}'` : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const rpc = async (uid, fn, args = {}, o = {}) => {
    const call = `public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}${v !== null && typeof v === 'object' && !Array.isArray(v) ? '::jsonb' : ''}${Array.isArray(v) ? '::' + (typeof v[0] === 'number' ? 'integer[]' : 'jsonb') : ''}`).join(', ')})`
    const hdr = { 'x-ol-client': o.cl || PROD }; if (o.ctx) hdr['x-ol-ctx'] = o.ctx
    const r = await run(`begin;
select set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', ${lit(hdr)}, true);
set local role authenticated;
select 'R:' || to_jsonb(${call})::text;
${o.hold ? `select pg_sleep(${o.hold});` : ''}
commit;`)
    const line = r.out.split('\n').find((l) => l.startsWith('R:'))
    return line ? JSON.parse(line.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const BAG = C.bag, BOX = C.box
const gearK = (q, slot) => Object.keys(C.items).filter((k) => C.items[k].sell && C.items[k].q === q && !(C.stack || {})[k] && /^g_/.test(k) && (!slot || k.startsWith('g_' + slot)))
const [G2a, G2b, G2c] = gearK(2), [G3a, G3b] = gearK(3), [G4a] = gearK(4)
const mkSave = (o = {}) => ({ ep: 1, gold: 100000, dia: 100000, bag: Array(BAG).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items) => { const b = Array(BAG).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
let seq = 0
const user = async (data) => {
    const id = (await q(`insert into auth.users (email) values ('k${++seq}-${Date.now()}@x') returning id`)).split('\n')[0]
    await rpc(id, 'account_bootstrap', {}); const sp = await rpc(id, 'save_put', { p_data: mkSave(), p_rev: 0 }); if (sp._err) throw new Error(sp._err)
    await q(`update public.profiles set name = ${lit('勇者' + seq)} where id = ${lit(id)}; update public.saves set data = ${lit(mkSave(data))}::jsonb, rev = rev + 1 where user_id = ${lit(id)};`)
    return id
}
const get = async (u) => (await qj(`select data, rev from public.saves where user_id = ${lit(u)}`))[0]
const gear = (d) => { const a = []; (d.bag || []).forEach((o, i) => o && o.u != null && a.push(o.u + ':' + o.k + ':' + (o.e | 0))); Object.values(d.eq || {}).forEach((o) => o && o.u != null && a.push(o.u + ':' + o.k + ':' + (o.e | 0))); (d.box || []).forEach((o) => o && o.u != null && a.push(o.u + ':' + o.k + ':' + (o.e | 0))); return a.sort() }
const uids = (d) => gear(d).map((s) => +s.split(':')[0]).sort((a, b) => a - b)
const hasAnoms = async () => OLD ? false : +(await q(`select count(*) from public.save_anoms`)) >= 0
const anoms = async (u) => OLD ? [] : qj(`select res, miss, dup, fake, attr, ctx, rev, crev from public.save_anoms where user_id = ${lit(u)} order by id`)
const alogEv = async (u, ev) => +(await q(`select count(*) from public.asset_log where user_id = ${lit(u)} and ev = ${lit(ev)}`))
const it = (u, k, e = 0) => ({ u, k, n: 1, ...(e ? { e } : {}) })
await hasAnoms()
// ── 0. 開關（只有演練：正式服更新檔先只對測試玩家開啟）
if (PATCH && S.includes('function public._gear_keep(')) console.log('（基準 ' + PATCH + ' 已經內含 patch-keep、keep 由它設定，略過 tester 階段的檢查；正式服演練請用 PATCH=5a82771）')
else if (PATCH) {
    ok(keepTester === 'tester', '更新檔套用後 keep = tester（一般玩家維持原本的行為）', keepTester)
    const pl = await user({ bag: bagOf([it(1, G3a, 5), it(2, G2a)]), uid: 3 }), te = await user({ bag: bagOf([it(1, G3a, 5), it(2, G2a)]), uid: 3 })
    await q(`update public.profiles set role = 'tester' where id = ${lit(te)}`)
    for (const [u, want, label] of [[pl, '2', '一般玩家（tester 階段）：照舊'], [te, '1,2', '測試玩家（tester 階段）：受保護']]) {
        const s = await get(u); await rpc(u, 'save_put', { p_data: { ...s.data, bag: bagOf([null, it(2, G2a)]) }, p_rev: s.rev })
        ok(uids((await get(u)).data).join() === want, label, uids((await get(u)).data))
    }
    // tester 階段：一般玩家既有的數量檢查（_save_guard）照常——捏造的裝備與多出來的金幣仍會被拿掉
    {
        const s = await get(pl); const r = await rpc(pl, 'save_put', { p_data: { ...s.data, gold: s.data.gold + 999999, bag: bagOf([null, it(2, G2a), it(77, G4a)]) }, p_rev: s.rev })
        const a = (await get(pl)).data
        ok(r.fixed === true && a.gold === s.data.gold && uids(a).join() === '2', '一般玩家（tester 階段）：既有的存檔檢查照常（捏造裝備、金幣變多被修正）', { r: { ok: r.ok, fixed: r.fixed }, gold: a.gold, uids: uids(a) })
    }
    await q(`update public.game_config set v = '"all"'::jsonb where k = 'keep'`) // 以下＝使用者確認後全面開啟
}

// ── 1. 風險 12／根因：持有目前版本的存檔少了裝備（例：多分頁的過期快取配上最新版本號）
{
    console.log('\n[1] 目前版本號＋少了 3 件裝備的存檔（2026-12-11 事件的形態）')
    const u = await user({ bag: bagOf([it(1, G2a, 5), it(2, G3a, 7), it(3, G2b, 5), it(4, G2c)]), eq: { ring1: it(5, gearK(2, 'ring')[0]) }, uid: 6 })
    const s = await get(u)
    const sent = { ...s.data, bag: bagOf([null, null, null, it(4, G2c)]) }
    const r = await rpc(u, 'save_put', { p_data: sent, p_rev: s.rev }, { ctx: 'dev1.tab2.sid3.auto.7' })
    const after = await get(u)
    expect(uids(after.data).join() === '1,2,3,4,5', '少了的裝備不會被存檔帶走', { r: { ok: r.ok, fixed: r.fixed }, uids: uids(after.data) })
    if (!OLD) {
        ok(r.ok && r.fixed && r.rev === s.rev + 1, '存檔照收（其他進度不受影響）並回傳修正後的內容讓用戶端同步', r)
        ok(gear(after.data).join() === gear(s.data).join(), '強化等級與原本的格子都保留', gear(after.data))
        ok(after.data.bag[0]?.u === 1 && after.data.bag[1]?.u === 2 && after.data.bag[2]?.u === 3, '放回原本的格子')
        const a = await anoms(u)
        ok(a.length === 1 && a[0].res === 'fixed' && a[0].miss.length === 3 && a[0].ctx.dev === 'dev1' && a[0].ctx.tab === 'tab2' && a[0].ctx.src === 'auto' && a[0].ctx.seq === 7 && a[0].ctx.v === 170, 'save_anoms 記下修正、少了哪些、用戶端版本與裝置／分頁／時機', a)
        ok(await alogEv(u, 'keep') === 3 && await alogEv(u, 'gone') === 0, '資產履歷記 keep ×3，沒有 gone')
        ok(+(await q(`select count(*) from public.asset_flags where user_id = ${lit(u)} and kind = 'gear_keep' and sev = 2`)) === 1, '異常清單記一筆（中風險：藍裝以上被放回）')
    } else ok(true, '（舊版記錄）gone 筆數 = ' + await alogEv(u, 'gone'))
}

// ── 2. 風險 1／2／3／4：多分頁、多裝置、舊版用戶端、斷線後延遲送出的舊存檔（版本號已經過期）
{
    console.log('\n[2] 版本號過期的舊存檔')
    const u = await user({ bag: bagOf([it(1, G3a, 3), { k: 'stone', n: 50 }]), uid: 2 })
    const s = await get(u)
    const st = await rpc(u, 'enhance_item', { p_uid: 1, p_rev: s.rev }) // 另一個分頁先強化成功（+3 → +4，100%）
    const r = await rpc(u, 'save_put', { p_data: { ...s.data, gold: 999999 }, p_rev: s.rev }, { cl: OLDCL })
    const after = await get(u)
    ok(st.ok && r.conflict && !r.ok && after.rev === s.rev + 1 && after.data.bag[0].e === 4 && after.data.gold < 999999,'過期版本整份拒收、回傳雲端進度（舊版用戶端也一樣）', { st: st.ok, r })
}

// ── 3. 風險 7：賣掉之後用目前版本號送出還帶著那件的存檔（復活已賣出的裝備）
{
    console.log('\n[3] 賣出後的存檔仍帶著已賣出的裝備')
    const u = await user({ bag: bagOf([it(1, G3a, 2), it(2, G2a)]), uid: 3 })
    const s = await get(u)
    const sell = await rpc(u, 'shop_sell', { p_uids: [1], p_rev: s.rev })
    const s2 = await get(u)
    const r = await rpc(u, 'save_put', { p_data: { ...s.data, gold: s2.data.gold }, p_rev: s2.rev })
    const after = await get(u)
    expect(sell.ok && !uids(after.data).includes(1), '已賣出的裝備不會因為舊內容的存檔復活', { sell: sell.ok, r, uids: uids(after.data) })
    if (!OLD) ok((await anoms(u)).some((a) => a.fake.length === 1), '記成 fake（伺服器沒有的識別碼）')
}

// ── 4. 風險 6：在擺攤買到裝備後，用戶端送出還沒有那件的存檔
{
    console.log('\n[4] 擺攤購買後被舊背包覆蓋')
    const sel = await user({ bag: bagOf([it(1, G3b, 4)]), uid: 2 }), buyer = await user({ uid: 50 })
    const ss = await get(sel)
    const op = await rpc(sel, 'stall_open', { p_name: '測試小舖', p_x: 1104, p_y: 872, p_tint: 1, p_items: [{ u: 1, price: 1000 }], p_rev: ss.rev, p_cur: 'dia' })
    const itemId = +(await q(`select id from public.stall_items order by id desc limit 1`))
    const b0 = await get(buyer)
    const buy = await rpc(buyer, 'stall_buy', { p_item: itemId, p_price: 1000, p_rev: b0.rev, p_cur: 'dia' })
    const b1 = await get(buyer)
    const r = await rpc(buyer, 'save_put', { p_data: { ...b0.data, dia: b1.data.dia }, p_rev: b1.rev }) // 舊背包＋新版本號
    const after = await get(buyer)
    const bought = gear(b1.data)
    expect(op.ok && buy.ok && bought.length === 1 && gear(after.data).join() === bought.join(), '買到的裝備不會被舊背包覆蓋掉', { op: op.ok || op, buy: buy.ok || buy, bought, after: gear(after.data) })
    // 並發：購買交易持有鎖 1.5 秒，期間送出自動存檔（購買前的版本號）
    const sel2 = await user({ bag: bagOf([it(1, G3b, 6)]), uid: 2 }), buyer2 = await user({ uid: 60 })
    const t2 = await get(sel2)
    await rpc(sel2, 'stall_open', { p_name: '並發小舖', p_x: 1592, p_y: 1000, p_tint: 1, p_items: [{ u: 1, price: 500 }], p_rev: t2.rev, p_cur: 'dia' })
    const id2 = +(await q(`select id from public.stall_items order by id desc limit 1`))
    const c0 = await get(buyer2)
    const [rb, rs] = await Promise.all([rpc(buyer2, 'stall_buy', { p_item: id2, p_price: 500, p_rev: c0.rev, p_cur: 'dia' }, { hold: 1.5 }), wait(300).then(() => rpc(buyer2, 'save_put', { p_data: c0.data, p_rev: c0.rev }))])
    const c1 = await get(buyer2)
    ok(rb.ok && rs.conflict && gear(c1.data).length === 1 && c1.data.dia === c0.data.dia - 500, '購買與自動存檔同時：存檔排隊後因版本過期被拒，購買完整保留', { rb: rb.ok || rb, rs })
}

// ── 5. 風險 11：竄改用戶端——複製（同一識別碼兩件）、捏造識別碼、改強化等級、改道具種類
{
    console.log('\n[5] 竄改：重複／捏造／改屬性')
    const u = await user({ bag: bagOf([it(1, G3a, 5), it(2, G2a, 3)]), uid: 3 })
    const s = await get(u)
    const bad = { ...s.data, bag: bagOf([it(1, G3a, 5), it(2, G2a, 1), it(1, G3a, 5), it(77, G4a, 9), it(2, G4a)]), box: [it(1, G3a, 5)] }
    const r = await rpc(u, 'save_put', { p_data: bad, p_rev: s.rev })
    const after = await get(u)
    expect(gear(after.data).join() === gear(s.data).join(), '重複、捏造、降級、換種類都改回雲端的內容', { after: gear(after.data), before: gear(s.data) })
    if (!OLD) { const a = (await anoms(u))[0]; ok(a && a.dup.length >= 2 && a.fake.length >= 2 && a.attr.length === 1, '分別記成 dup／fake／attr', a) }
}

// ── 6. 風險 8：背包與暫存箱都滿，少了的裝備放不回去 → 整份拒收（不會默默消失）
{
    console.log('\n[6] 背包＋暫存箱都滿')
    const full = Array.from({ length: BAG }, (_, i) => it(i + 1, G2a))
    const boxFull = Array.from({ length: BOX }, (_, i) => it(BAG + i + 1, G2b))
    const u = await user({ bag: full, box: boxFull, uid: BAG + BOX + 1 })
    const s = await get(u)
    // 用戶端少了 1 件、同一格塞了一件伺服器沒有的（等於拿掉後放不回去）
    const sent = { ...s.data, bag: full.map((o, i) => i === 0 ? it(9999, G2a) : o) }
    const r = await rpc(u, 'save_put', { p_data: sent, p_rev: s.rev })
    const after = await get(u)
    expect(uids(after.data).includes(1) && uids(after.data).length === BAG + BOX, '放不下時不會讓裝備消失', { r: { ok: r.ok, conflict: r.conflict, keep: r.keep }, n: uids(after.data).length })
    if (!OLD) ok(r.ok || (r.conflict && r.keep && after.rev === s.rev), '結果：修正後照收或整份拒收（雲端不變）', r)
    // 背包滿、暫存箱有空：放進暫存箱
    const u2 = await user({ bag: full, box: [], uid: BAG + 1 })
    const s2 = await get(u2)
    const r2 = await rpc(u2, 'save_put', { p_data: { ...s2.data, bag: full.map((o, i) => i === 5 ? it(5000, G2c) : o) }, p_rev: s2.rev })
    const a2 = await get(u2)
    expect(uids(a2.data).includes(6), '背包滿時放回暫存箱', { r2: { ok: r2.ok, fixed: r2.fixed }, box: a2.data.box })
    if (!OLD) ok(a2.data.box.some((o) => o && o.u === 6) || a2.data.bag.some((o) => o && o.u === 6), '找得到被放回的那件')
}

// ── 7. 合法的移動：穿脫、換位置、搬到暫存箱、整理背包 → 沒有任何修正與異常
{
    console.log('\n[7] 合法的穿脫與搬動')
    const head = gearK(2, 'head')[0] || G2a
    const u = await user({ bag: bagOf([it(1, head, 2), it(2, G2b), it(3, G3a, 1)]), eq: {}, box: [it(4, G2c)], uid: 5 })
    const s = await get(u)
    const moved = { ...s.data, bag: bagOf([it(4, G2c), it(3, G3a, 1), null, it(2, G2b)]), eq: { ...(C.items[head].slot ? {} : {}), head: it(1, head, 2) }, box: [] }
    const r = await rpc(u, 'save_put', { p_data: moved, p_rev: s.rev })
    const after = await get(u)
    ok(r.ok && gear(after.data).join() === gear(s.data).join() && after.data.bag[0]?.u === 4, '照收，位置照用戶端的', { r })
    if (!OLD) ok((await anoms(u)).length === 0 && await alogEv(u, 'keep') === 0, '沒有任何異常紀錄（正常存檔不多寫）')
}

// ── 8. 強化失敗、賣出、倉庫、回收的裝備不會被放回
{
    console.log('\n[8] 伺服器移走的裝備不會被放回')
    const W = Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].w === 1 && C.items[k].q >= 2)
    const u = await user({ bag: bagOf([it(1, W, 14), { u: 4, k: 'stone', n: 200 }, it(2, G2a), it(3, G2b)]), gold: 1e7, uid: 4 })
    let s = await get(u)
    let e = await rpc(u, 'enhance_item', { p_uid: 1, p_rev: s.rev }) // +14 → 1%，幾乎一定失敗
    for (let i = 0; i < 5 && e.ok && e.success; i++) { s = await get(u); e = await rpc(u, 'enhance_item', { p_uid: 1, p_rev: s.rev }) }
    s = await get(u)
    const wh = await rpc(u, 'wh_move', { p_dir: 'in', p_uids: [2], p_rev: s.rev })
    s = await get(u)
    const sold = await rpc(u, 'shop_sell', { p_uids: [3], p_rev: s.rev })
    s = await get(u)
    const r = await rpc(u, 'save_put', { p_data: s.data, p_rev: s.rev })
    const after = await get(u)
    ok(e.ok && !e.success && wh.ok && sold.ok && r.ok && !r.fixed && !gear(after.data).some((x) => /^[123]:/.test(x)) && (after.data.wh || []).some((o) => o && o.u === 2), '強化失敗、存倉庫、賣出後正常存檔：不放回、不記異常', { e: e.ok && e.success, wh: wh.ok || wh, sold: sold.ok || sold, r, g: gear(after.data) })
}

// ── 9. 風險 10：結算獎勵與郵件領取後被舊背包覆蓋
{
    console.log('\n[9] 郵件／結算拿到的裝備被舊背包覆蓋')
    const u = await user({ uid: 10 })
    await q(`insert into public.mails (user_id, kind, sender, title, items) values (${lit(u)}, 'loot', '系統', '戰利品', '[{"k":"${G3a}","n":1,"u":7,"e":2}]'::jsonb)`)
    const s0 = await get(u)
    const mid = +(await q(`select id from public.mails where user_id = ${lit(u)} order by id desc limit 1`))
    const cl = await rpc(u, 'mail_claim', { p_ids: [mid], p_rev: s0.rev })
    const s1 = await get(u)
    const r = await rpc(u, 'save_put', { p_data: { ...s0.data, gold: s1.data.gold }, p_rev: s1.rev })
    const after = await get(u)
    expect(cl.ok && gear(s1.data).length === 1 && gear(after.data).join() === gear(s1.data).join(), '領到的裝備不會被舊背包覆蓋', { cl: cl.ok || cl, got: gear(s1.data), after: gear(after.data) })
    // 重複領取：同一封信領兩次（並發）
    await q(`insert into public.mails (user_id, kind, sender, title, items) values (${lit(u)}, 'loot', '系統', '戰利品', '[{"k":"${G3b}","n":1,"u":8}]'::jsonb)`)
    const m2 = +(await q(`select id from public.mails where user_id = ${lit(u)} order by id desc limit 1`))
    const s2 = await get(u)
    const both = await Promise.all([rpc(u, 'mail_claim', { p_ids: [m2], p_rev: s2.rev }), rpc(u, 'mail_claim', { p_ids: [m2], p_rev: s2.rev })])
    const a2 = await get(u)
    ok(gear(a2.data).filter((g) => g.includes(':' + G3b + ':')).length === 1, '同一封信同時領兩次只拿到一件', both.map((b) => b.ok || b.reason))
}

// ── 10. 風險 12：同一個版本號同時送出 10 份存檔（多分頁同時自動存檔）
{
    console.log('\n[10] 同一版本號 10 份並發存檔')
    const u = await user({ bag: bagOf([it(1, G3a), it(2, G2a)]), uid: 3 })
    const s = await get(u)
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => rpc(u, 'save_put', { p_data: { ...s.data, gold: 1000 + i, bag: i % 2 ? bagOf([it(1, G3a)]) : s.data.bag }, p_rev: s.rev })))
    const after = await get(u)
    ok(rs.filter((r) => r.ok).length === 1 && rs.filter((r) => r.conflict).length === 9 && after.rev === s.rev + 1, '只有一份被接受，其餘 9 份拿到雲端進度', rs.map((r) => r.ok ? 'ok' : r.conflict ? 'c' : r._err))
    expect(uids(after.data).join() === '1,2', '不論哪一份先到，裝備都在', uids(after.data))
}

// ── 11. 風險 9：轉職把穿不上的裝備搬下來（_eq_fix）＋少了一件 → 兩者一起處理，不重複、不遺失
{
    console.log('\n[11] 職業專用裝備＋少一件')
    const cw = Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].c === 'knight' && C.items[k].w === 1 && C.items[k].q === 3)
    const u = await user({ cls: 'knight', bag: bagOf([it(2, G2a)]), eq: { weapon: it(1, cw, 3) }, uid: 3 })
    const s = await get(u)
    const other = C.items[cw].c === 'mage' ? 'knight' : 'mage'
    const r = await rpc(u, 'save_put', { p_data: { ...s.data, cls: other, bag: bagOf([]) }, p_rev: s.rev })
    const after = await get(u)
    const all = uids(after.data)
    expect(all.join() === '1,2', '換職業後兩件都還在、沒有重複', { all, r: r.ok })
}

// ── 11b. 雲端本來就有重複識別碼的舊資料：照原樣存檔不會被刪
{
    console.log('\n[11b] 雲端既有的重複識別碼')
    const u = await user({ bag: bagOf([it(1, G2a), it(1, G2a), it(2, G3a)]), uid: 3 })
    const s = await get(u)
    const r = await rpc(u, 'save_put', { p_data: { ...s.data, gold: 5 }, p_rev: s.rev })
    const after = await get(u)
    // P0-14：金幣變少也不接受（以雲端為準）；採用後照原樣再存一次就不再修正
    const r2 = await rpc(u, 'save_put', { p_data: after.data, p_rev: after.rev })
    expect(r.ok && after.data.gold === s.data.gold && r2.ok && !r2.fixed && uids(after.data).join() === '1,1,2' && !(await anoms(u)).length, '照原樣存檔：重複識別碼的裝備不刪、不記裝備異常；金幣以雲端為準', { r, r2, u: uids(after.data) })
}

// ── 11c. 2026-12-11 事件的形態：v1.13.0 以前的舊版用戶端（不認得 41 件新裝備，讀檔時丟掉）送出存檔
{
    console.log('\n[11c] 舊版用戶端丟掉不認得的 v1.13.0 新裝備')
    const [n1, n2, n3] = C.gn.k.filter((k) => ['g_neck3', 'g_foot4', 'g_belt2'].includes(k))
    const mk = (box) => ({ bag: bagOf([it(1, n1, 5), it(2, 'c_head3', 7), it(3, n2, 7), it(4, 'g_ring2'), it(5, n3, 5)]), box, uid: 200 })
    for (const [label, cl, box] of [['舊版 prod.145（暫存箱空）', 'prod.145.0', []], ['沒有版本標頭', '', []], ['舊版 prod.145（暫存箱滿）', 'prod.145.0', Array.from({ length: BOX }, (_, i) => it(100 + i, G2a))], ['prod.146 以上', 'prod.150.0', []]]) {
        const u = await user(mk(box))
        const s = await get(u)
        const sent = { ...s.data, bag: bagOf([null, it(2, 'c_head3', 7), null, it(4, 'g_ring2'), null]) } // 舊版讀檔時丟掉不認得的三件
        const r = await rpc(u, 'save_put', { p_data: sent, p_rev: s.rev }, { cl: cl || 'x' })
        const after = await get(u)
        const left = [1, 3, 5].filter((x) => uids(after.data).includes(x)).length
        expect(left === 3, `${label}：三件新裝備都還在（剩 ${left} 件）`, { r: { ok: r.ok, fixed: r.fixed, conflict: r.conflict }, gone: await alogEv(u, 'gone') })
    }
}

// ── 13. 暫存箱與強化等級（_enh_clamp，patch-enhbox）：從暫存箱搬回背包不能歸零；暫存箱裡也不能自己提高
{
    console.log('\n[13] 暫存箱 ↔ 背包的強化等級')
    const BX = (items) => items.concat(Array(Math.max(0, 1 - items.length)).fill(null))
    for (const keep of ['off', 'all']) {
        await q(`update public.game_config set v = ${lit(JSON.stringify(keep))}::jsonb where k = 'keep'`)
        {
            const u = await user({ bag: bagOf([it(2, G2a)]), box: BX([it(1, G3a, 5)]), uid: 3 })
            const s = await get(u)
            const r = await rpc(u, 'save_put', { p_data: { ...s.data, bag: bagOf([it(2, G2a), it(1, G3a, 5)]), box: [] }, p_rev: s.rev })
            const a = await get(u)
            expect(a.data.bag[1]?.u === 1 && (a.data.bag[1]?.e | 0) === 5, `keep=${keep}：暫存箱 +5 搬回背包仍是 +5`, { r: { ok: r.ok, fixed: r.fixed }, bag1: a.data.bag[1] })
            if (!OLD && keep === 'all') ok((await anoms(u)).length === 0, 'keep=all：正常的暫存箱 → 背包不會留下誤報的異常紀錄', await anoms(u))
        }
        {
            const u = await user({ box: BX([it(1, G3a, 5)]), uid: 2 })
            const s = await get(u)
            await rpc(u, 'save_put', { p_data: { ...s.data, box: [it(1, G3a, 9)] }, p_rev: s.rev })
            const a = await get(u)
            expect((a.data.box[0]?.e | 0) === 5, `keep=${keep}：暫存箱裡自己改成 +9 → 還是 +5`, a.data.box)
        }
        {
            const u = await user({ bag: bagOf([it(1, G3a, 3)]), uid: 2 })
            const s = await get(u)
            await rpc(u, 'save_put', { p_data: { ...s.data, bag: bagOf([]), box: [it(1, G3a, 3)] }, p_rev: s.rev })
            const a = await get(u)
            expect(a.data.box[0]?.u === 1 && (a.data.box[0]?.e | 0) === 3, `keep=${keep}：背包 +3 搬進暫存箱仍是 +3`, a.data.box)
        }
        if (keep === 'off') { // 同一件同時出現在背包與暫存箱：只有第一件保留等級（重複的由裝備守恆處理）
            const u = await user({ box: BX([it(1, G3a, 5)]), uid: 2 })
            const s = await get(u)
            await rpc(u, 'save_put', { p_data: { ...s.data, bag: bagOf([it(1, G3a, 5)]), box: [it(1, G3a, 5)] }, p_rev: s.rev })
            const a = await get(u)
            expect((a.data.bag[0]?.e | 0) === 5 && !(a.data.box[0]?.e), 'keep=off：同一件複製到背包與暫存箱，只有一件保留 +5', { bag0: a.data.bag[0], box0: a.data.box[0] })
        }
    }
    await q(`update public.game_config set v = '"all"'::jsonb where k = 'keep'`)
}

// ── 12. 效能：滿背包＋滿暫存箱的存檔
{
    console.log('\n[12] 效能')
    const full = Array.from({ length: BAG }, (_, i) => it(i + 1, i % 2 ? G2a : G3a, i % 10))
    const box = Array.from({ length: BOX }, (_, i) => it(BAG + i + 1, G2b))
    const u = await user({ bag: full, box, uid: BAG + BOX + 1 })
    const t = []
    for (let i = 0; i < 8; i++) {
        const s = await get(u)
        const r = await run(`begin; select set_config('request.jwt.sub', ${lit(u)}, true), set_config('request.headers', ${lit({ 'x-ol-client': PROD })}, true); set local role authenticated;
explain (analyze, format json) select public.save_put(${lit({ ...s.data, gold: 1000 + i })}::jsonb, ${s.rev}); commit;`)
        const m = r.out.match(/"Execution Time":\s*([\d.]+)/); if (m) t.push(+m[1])
    }
    t.sort((a, b) => a - b)
    console.log(`   save_put（${BAG + BOX} 件裝備）執行時間中位數 ${t[t.length >> 1]?.toFixed(1)} ms（${t.map((x) => x.toFixed(1)).join(' / ')}）`)
    ok(t.length > 0, '量到執行時間')
}

if (PATCH) { // patch-enhbox 的還原檔：keep=off 時暫存箱搬回背包又會歸零（證明真的回到舊版），而且不會出錯
    await q(fs.readFileSync(new URL('../supabase/patch-enhbox-rollback.sql', import.meta.url), 'utf8'))
    await q(`update public.game_config set v = '"off"'::jsonb where k = 'keep'`)
    const u = await user({ box: [it(1, G3a, 5)], uid: 2 })
    const s = await get(u)
    const r = await rpc(u, 'save_put', { p_data: { ...s.data, bag: bagOf([it(1, G3a, 5)]), box: [] }, p_rev: s.rev })
    ok(r.ok && !((await get(u)).data.bag[0]?.e), 'patch-enhbox 還原檔：回到舊的 _enh_clamp（暫存箱不在比對範圍）', (await get(u)).data.bag[0])
    await q(`update public.game_config set v = '"all"'::jsonb where k = 'keep'`)
}
if (PATCH) { // 還原：回到舊的 save_put，存檔照常、少了的裝備又會被帶走（證明還原檔真的回到舊行為），不會出錯
    await q(fs.readFileSync(new URL('../supabase/patch-keep-rollback.sql', import.meta.url), 'utf8'))
    const u = await user({ bag: bagOf([it(1, G2a), it(2, G3a)]), uid: 3 })
    const s = await get(u)
    const r = await rpc(u, 'save_put', { p_data: { ...s.data, bag: bagOf([it(2, G3a)]) }, p_rev: s.rev })
    ok(r.ok && uids((await get(u)).data).join() === '2' && +(await q(`select count(*) from public.save_anoms`)) > 0, '還原檔：回到舊的存檔行為、沒有錯誤、save_anoms 紀錄保留', r)
    ok(+(await q(`select count(*) from pg_proc where proname in ('_gear_keep', '_gear_anom', '_cctx', '_gear_sig', '_gear_keys', '_gear_list', '_ge')`)) === 0, '還原檔：新增的函式都移除了')
}
stop()
if (OLD) { console.log(`\n舊版（${OLD}）實際發生的問題 ${found.length} 項：\n- ` + found.join('\n- ')); process.exit(0) }
console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
