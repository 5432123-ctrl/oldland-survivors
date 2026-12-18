// 新手階段禮包第一步更新檔在「真的 PostgreSQL」上的演練（T-I09）：權限、可重複執行、回滾、再套用、舊版用戶端相容。
//   需要兩個資料庫：PGDB_OLD（已載入線上版本 d7944ff 的 schema.sql＋loot.sql，沒有套任何 nbpack 檔）與 PGDB_NEW（已載入目前的 schema.sql＋loot.sql，用來比對函式定義）。
//   PGBIN=<psql 資料夾> PGPORT=54420 PGDB_OLD=nb2 PGDB_NEW=nb node tools/test-nbpack-patch-pg.mjs
// 只用拋棄式資料庫；不連任何線上專案。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const PSQL = (process.env.PGBIN ? process.env.PGBIN + '/' : '') + 'psql', PORT = process.env.PGPORT || '54420'
const DB = process.env.PGDB_OLD || 'nb2', DBN = process.env.PGDB_NEW || 'nb'
const root = new URL('..', import.meta.url)
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const run = (sql, db = DB) => new Promise((res) => {
    const p = spawn(PSQL, ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-d', db, '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    const ob = [], eb = []; p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)) // 整段收完再解碼：分段解碼會切斷中文字
    p.on('close', (code) => { const out = Buffer.concat(ob).toString('utf8'), err = Buffer.concat(eb).toString('utf8'); res({ out: out.split(String.fromCharCode(13)).join(''), err, code }) }); p.stdin.end(sql)
})
const q = async (sql, db) => { const r = await run(sql, db); if (r.err.includes('ERROR')) throw new Error(r.err + '\n' + sql.slice(0, 300)); return r.out.trim() }
const qj = async (sql, db) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`, db)) || '[]')
const rpc = async (uid, fn, args = {}, cl = 'prod.260.0') => {
    const call = `public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')})`
    const r = await run(`begin;
select set_config('request.jwt.sub', ${lit(uid || '')}, true), set_config('request.headers', ${lit({ 'x-ol-client': cl })}, true);
set local role ${uid ? 'authenticated' : 'anon'};
select 'R:' || to_jsonb(${call})::text;
commit;`)
    const line = r.out.split('\n').find((l) => l.startsWith('R:'))
    return line ? JSON.parse(line.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
}
const apply = async (file) => { const r = await run(fs.readFileSync(new URL('supabase/' + file, root), 'utf8')); return r.err.includes('ERROR') ? r.err : '' }
const CR = String.fromCharCode(13)
const norm = (s) => String(s).split(CR).join('')
const fdefs = async (db) => new Map((await qj(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) v, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`, db)).map((x) => [x.k, norm(x.v) + '|' + x.a]))
const diff = (a, b) => { const d = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)); for (const k of d.slice(0, 3)) { const A = a.get(k) || '', B = b.get(k) || ''; let i = 0; while (i < A.length && A[i] === B[i]) i++; console.log('   差異', k, JSON.stringify(A.slice(Math.max(0, i - 60), i + 60)), '<>', JSON.stringify(B.slice(Math.max(0, i - 60), i + 60))) } return d }
const mkSave = (o = {}) => ({ ep: 1, gold: 50, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 10, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const cnt = (d, k) => (d.bag || []).concat(d.box || []).reduce((s, o) => s + (o && o.k === k ? o.n || 1 : 0), 0)
let seq = 0
const user = async (save, created) => {
    const id = (await q(`insert into auth.users (email) values ('p${++seq}-${Date.now()}@x') returning id`)).split('\n')[0]
    await rpc(id, 'account_bootstrap'); await rpc(id, 'save_put', { p_data: mkSave(), p_rev: 0 })
    if (save) await q(`update public.saves set data = ${lit(save)}::jsonb, rev = rev + 1, updated_at = ${lit(created)} where user_id = ${lit(id)}; update public.profiles set created_at = ${lit(created)} where id = ${lit(id)};`)
    return id
}
const sv = async (u) => (await qj(`select data, rev from public.saves where user_id = ${lit(u)}`))[0]
const snap = async () => JSON.stringify([await qj(`select user_id, data, rev, updated_at from public.saves order by user_id`), await qj(`select id, user_id, title, items, claimed_at from public.mails order by id`), await qj(`select id, role, banned, name, created_at from public.profiles order by id`)])
const gearBag = (pots) => bagOf([{ u: 1, k: 'nb_box' }, ...pots])

// ── 線上狀態：三個既有帳號（舊 200 份、3,000 份、沒領過）＋一封信
const A = await user(mkSave({ gift: { novice: 1 }, bag: bagOf([{ u: 2, k: 'pot_r', n: 150 }]) }), '2026-12-10T00:00:00Z')
const B = await user(mkSave({ gift: { novice: 1 }, bag: bagOf([{ u: 2, k: 'pot_r', n: 999 }, { u: 3, k: 'pot_o', n: 480 }, { u: 4, k: 'pot_w', n: 190 }]) }), '2026-12-16T00:00:00Z')
const Cn = await user(mkSave({ gold: 999 }), '2026-12-17T00:00:00Z')
await q(`insert into public.mails (user_id, sender, title, body, items) values (${lit(A)}, 'GM', '補償', '', '[{"k":"gold","n":5}]')`)
const old0 = await fdefs(DB), s0 = await snap()
const cfgQ0 = await q(`select v::text from public.game_config where k = 'quest'`), loot0 = await q(`select (v -> 'pot' -> 'gift')::text from public.game_config where k = 'loot'`)

// ── 1. 套用兩次
let e1 = await apply('patch-nbpack.sql'), e2 = await apply('patch-nbpack.sql')
ok(!e1 && !e2, '第一步更新檔在 PostgreSQL 上連續套用兩次都沒有錯誤', [e1, e2].map((e) => e.slice(0, 300)))
const new1 = await fdefs(DB), newRef = await fdefs(DBN)
const dN = diff(new1, newRef)
ok(!dN.length, '套用後所有 public 函式的定義與權限，和整份新版 schema 完全相同', dN)
ok((await snap()) === s0, '既有的存檔、信件、帳號都沒有被更動')
ok((await q(`select v::text from public.game_config where k = 'loot'`)).includes('"gift"') && (await q(`select (v -> 'pot' -> 'gift')::text from public.game_config where k = 'loot'`)) === loot0, '舊補給設定 loot.pot.gift 沒動（內測服照常發）')
const qv = JSON.parse(await q(`select v::text from public.game_config where k = 'quest'`)), q0 = JSON.parse(cfgQ0)
ok(JSON.stringify(qv.q) === JSON.stringify(q0.q) && qv.qbeta && JSON.stringify(qv.on) === JSON.stringify(q0.on), '任務：正式站 q 不變、只加上 Beta 用的 qbeta、開關不變')
const nb = JSON.parse(await q(`select v::text from public.game_config where k = 'nbpack'`))
ok(nb.on.prod === 'off' && nb.on.beta === 'tester' && nb.credit_at, '禮包設定：正式站 off、Beta 只開放測試帳號、舊補給額度已判定', nb.on)
const cr = await qj(`select user_id::text u, pot, src from public.nbpack_credit order by src`)
ok(cr.length === 2 && cr.find((x) => x.u === A).pot.pot_r === 200 && cr.find((x) => x.u === B).pot.pot_r === 3000 && !cr.find((x) => x.u === Cn), '既有帳號舊補給額度：舊版 200、新版 3,000、沒領過的不記', cr)
// 權限
const pr = await qj(`select p.proname f, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, p.prosecdef d, coalesce(array_to_string(p.proconfig, ','), '') c
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like '%nbpack%'`)
const pub = pr.filter((x) => x.f === 'nbpack_claim' || x.f === 'nbpack_state'), intern = pr.filter((x) => x.f[0] === '_')
ok(pr.length === 8 && pub.every((x) => !x.a && x.u) && intern.every((x) => !x.a && !x.u) && pr.filter((x) => x.d).every((x) => x.c.includes('search_path=')),
    '函式權限：nbpack_claim／nbpack_state 只給登入玩家，6 個內部函式沒人能呼叫，security definer 都固定 search_path', pr)
const tp = await qj(`select c.relname tb, c.relrowsecurity r, has_table_privilege('anon', c.oid, 'select') a, has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') u from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'nbpack%'`)
ok(tp.length === 2 && tp.every((x) => x.r && !x.a && !x.u), '資料表 nbpack_log／nbpack_credit：開 RLS、anon／authenticated 都沒有任何權限', tp)
ok(!(await qj(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and has_function_privilege('public', p.oid, 'execute') and p.prorettype <> 'trigger'::regtype and p.proname like '%nbpack%'`)).length, '沒有對 PUBLIC 開放的 nbpack 函式')

// ── 2. 舊版用戶端（?v=260，正式站 prod.260.0 與 Beta beta.260.0）在第一步之後照舊運作
{
    const b = await rpc(Cn, 'account_bootstrap'); ok(b.ok !== false && b.nbpack && b.nbpack.on === false, '舊版用戶端登入：回應多一個 nbpack 欄位（舊版不讀），正式站顯示未開放', b.nbpack)
    let s = await sv(Cn); let r = await rpc(Cn, 'save_put', { p_data: { ...s.data, set: { snd: 0 } }, p_rev: s.rev })
    ok(r.ok, '舊版用戶端一般存檔照常', r.reason)
    // 第一步之後才領舊補給的新帳號：補給箱＋3,000 照常放行，並即時記下額度
    const N = await user(null, '2026-12-18T00:00:00Z'); s = await sv(N)
    const pots = [[2, 'pot_r', 999], [3, 'pot_r', 999], [4, 'pot_r', 999], [5, 'pot_r', 3], [6, 'pot_o', 500], [7, 'pot_w', 200]].map(([u, k, n]) => ({ u, k, n }))
    r = await rpc(N, 'save_put', { p_data: { ...s.data, uid: 7, gift: { novice: 1 }, bag: gearBag(pots) }, p_rev: s.rev }); s = await sv(N)
    const lv = (await qj(`select pot, src from public.nbpack_credit where user_id = ${lit(N)}`))[0]
    ok(r.ok && cnt(s.data, 'nb_box') === 1 && cnt(s.data, 'pot_r') === 3000 && lv && lv.src === 'live' && lv.pot.pot_r === 3000, '舊版用戶端發舊補給：照常拿到補給箱＋紅 3,000，伺服器即時記下額度（live）', { r: r.reason, lv })
    // 正式站新手任務仍是舊獎勵（nb1 木製武器）
    await q(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{since,prod}', '"2020-01-01T00:00:00Z"') where k = 'quest'`)
    const N2 = await user(null, '2026-12-18T00:00:00Z'); r = await rpc(N2, 'quest_claim', { p_q: 'nb1', p_rev: (await sv(N2)).rev })
    ok(r.ok && (r.got || []).some((x) => /^w_/.test(x[0])), '正式站新手任務 nb1：仍發舊的木製武器（q 不變）', r.got || r.reason)
    await q(`update public.game_config set v = ${lit(cfgQ0)}::jsonb where k = 'quest'`)
    // 一般玩家在正式站與 Beta 都領不到禮包（Beta 只開放測試帳號）
    r = await rpc(Cn, 'nbpack_claim', { p_stage: 1, p_pick: 'w_sword2', p_rev: (await sv(Cn)).rev }); ok(!r.ok && r.reason === 'off', '一般玩家（正式站）呼叫領取：off，什麼都不發', r)
    r = await rpc(Cn, 'nbpack_claim', { p_stage: 1, p_pick: 'w_sword2', p_rev: (await sv(Cn)).rev }, 'beta.261.0'); ok(!r.ok && r.reason === 'off', '一般玩家（Beta）呼叫領取：off', r)
    await q(`update public.profiles set role = 'tester' where id = ${lit(Cn)}`)
    r = await rpc(Cn, 'nbpack_claim', { p_stage: 1, p_pick: 'w_sword2', p_rev: (await sv(Cn)).rev }); ok(!r.ok && r.reason === 'off', '測試帳號在正式站（內測服）呼叫：off（正式站還沒開放）', r)
    r = await rpc(Cn, 'nbpack_claim', { p_stage: 1, p_pick: 'w_sword2', p_rev: (await sv(Cn)).rev }, 'beta.261.0'); s = await sv(Cn)
    ok(r.ok && cnt(s.data, 'w_sword2') === 1 && (await q(`select env from public.nbpack_log where user_id = ${lit(Cn)}`)) === 'beta', '測試帳號在 Beta 領到 Lv.1，紀錄環境是 beta', r.reason)
}
// ── 3. 還原兩次：除了保留的資料表、設定、綁定檢查，函式回到線上版本；已領紀錄與額度保留
const KEEP = ['_gear_sig', '_gear_keep', 'shop_sell', 'stall_open', 'enhance_bless']
e1 = await apply('patch-nbpack-rollback.sql'); e2 = await apply('patch-nbpack-rollback.sql')
ok(!e1 && !e2, '第一步還原連續執行兩次都沒有錯誤', [e1, e2].map((e) => e.slice(0, 300)))
const rb = await fdefs(DB), dR = diff(rb, old0).filter((k) => !KEEP.some((f) => k.startsWith(f + '(')))
ok(!dR.length, '還原後函式與權限回到線上版本（保留綁定檢查 ' + KEEP.join('／') + '）', dR)
const qr = JSON.parse(await q(`select v::text from public.game_config where k = 'quest'`))
ok(!qr.qbeta && JSON.stringify(qr.q) === JSON.stringify(q0.q), '還原後任務設定回到原樣（拿掉 qbeta）')
ok(+(await q(`select count(*) from public.nbpack_log`)) === 1 && +(await q(`select count(*) from public.nbpack_credit`)) >= 3, '還原後已領紀錄與舊補給額度保留')
{ const s = await sv(Cn); const r = await rpc(Cn, 'save_put', { p_data: { ...s.data, bag: s.data.bag.map((o) => (o && o.nb ? { u: o.u, k: o.k } : o)) }, p_rev: s.rev }); const s2 = await sv(Cn)
    ok(r.ok && s2.data.bag.some((o) => o && o.k === 'w_sword2' && o.nb === 1), '還原後：存檔仍然拿不掉已發出裝備的綁定') }
// ── 4. 還原後再套用：正常，舊補給額度不重算（只做一次）
e1 = await apply('patch-nbpack.sql')
ok(!e1 && !diff(await fdefs(DB), newRef).length, '還原後再套用第一步：沒有錯誤，函式與新版完全相同', e1.slice(0, 300))
ok(+(await q(`select count(*) from public.nbpack_log`)) === 1, '再套用後已領紀錄仍是 1 筆（不會重發）')
const r5 = await rpc(Cn, 'nbpack_claim', { p_stage: 1, p_pick: 'w_staff2', p_rev: (await sv(Cn)).rev }, 'beta.261.0')
ok(!r5.ok && r5.reason === 'done', '再套用後同一個測試帳號再領 Lv.1：done', r5)

console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
