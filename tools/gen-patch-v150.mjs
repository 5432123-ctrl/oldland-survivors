// v1.5.0 玩家市集正式開放：資料庫更新檔
//   node tools/gen-patch-v150.mjs [線上目前的版本 commit=bb9463d]
//   → supabase/patch-v1.5.0.sql（重啟前套用）、supabase/patch-v1.5.0-open.sql（重啟執行後套用）、supabase/patch-v1.5.0-rollback.sql
// 線上目前的版本 = 擺攤第三版（patch-stall3.sql 之後的 schema.sql，commit bb9463d）。只動兩樣東西：
//   1. _stall_on：開放對象 on 可以依站別分開設定 {prod, beta}（舊的單一字串照舊）——套用後行為不變（設定還是 'tester'），舊版用戶端不受影響
//   2. game_config 'stall' 的 on／env：正式站所有玩家、Beta 站只有測試玩家（重啟要求新版本之後才套用，切換期間不會有舊版用戶端交易）
// PGlite 演練：
//   1. 線上版本＋Beta 營業中的測試攤位＋更新檔（兩次）：開放前行為不變（正式站一般玩家仍是 off、Beta 測試玩家照常）
//   2. ＋開放檔（兩次）＝ 整份新版 schema.sql；存檔、信件、帳號、攤位不變；正式站一般玩家與訪客能開攤、成交；Beta 一般玩家仍是 off；GM 供應攤在正式站可開
//   3. 還原檔（兩次）＝ 線上版本；攤位、存檔不變
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'bb9463d'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
if (L !== OL) throw new Error('loot.sql 也變了，這個更新檔不處理')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
if (changed.join() !== '_stall_on' || added.length || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const openLine = S.split('\n').filter((l) => l.startsWith('update public.game_config') && l.includes('"on":{"prod":"all"'))
if (openLine.length !== 1 || O.includes('"on":{"prod"')) throw new Error('找不到開放設定（或線上版本已經有了）')
for (const t of [S.split('\n').filter((l) => !O.includes(l))]) { const bad = t.filter((l) => /^\s*(delete|update)\b/i.test(l) && !/\bwhere\b/i.test(l)); if (bad.length) throw new Error('沒有 where 的 delete／update（正式服有 pg_safeupdate）：' + bad) }
const head = (t) => `-- OLDLAND Survivors 資料庫更新：v1.5.0 玩家市集正式開放（${t}）。由 tools/gen-patch-v150.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-stall3.sql 已執行。`
const patch = `${head('第一步：重啟前')}
-- _stall_on：開放對象 on 可以依站別分開設定 {"prod": "all", "beta": "tester"}（舊的單一字串照舊適用所有站）。
-- 套用後設定仍是 'tester'，行為不變；不改任何資料表、存檔、信件、帳號、攤位。舊版用戶端不受影響。
-- 回退：執行 supabase/patch-v1.5.0-rollback.sql。
begin;
${newF.get('_stall_on')}
commit;
`
const open = `${head('第二步：全服重啟執行後')}
-- 開放設定：正式站所有玩家（訪客與 Google 登入相同）都能擺攤與購買；Beta 站維持只有測試玩家（Beta 的攤位只在 Beta 看得到、買得到）。
-- 租金 500、手續費 5%、營業 24 小時、最多 8 件、每人一個攤位、位置規則都不動。不改任何資料表、存檔、信件、帳號、攤位。
-- 前提：patch-v1.5.0.sql 已執行（舊的 _stall_on 看不懂依站別的設定，會把擺攤整個關掉）。
begin;
${openLine[0]}
commit;
`
const rollback = `-- OLDLAND Survivors：v1.5.0 玩家市集退回 Beta 測試狀態。由 tools/gen-patch-v150.mjs 產生，請勿手動修改。可重複執行。
-- 正式站關閉擺攤（設定回到只有 Beta 測試玩家），_stall_on 換回第三版。不動存檔、信件、攤位：
-- 正式站已經營業的攤位不會自動收攤、但不能再成交；要返還商品請 GM 在資產監控的攤位頁收攤（商品隨信寄回）。
begin;
update public.game_config set v = v || '{"on":"tester","env":["beta"]}'::jsonb where k = 'stall';
${oldF.get('_stall_on')}
commit;
`
fs.writeFileSync(new URL('supabase/patch-v1.5.0.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-v1.5.0-open.sql', root), open)
fs.writeFileSync(new URL('supabase/patch-v1.5.0-rollback.sql', root), rollback)

const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') || is_nullable v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'con:' || conname k, pg_get_constraintdef(c.oid) v from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'rls:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const BO = 'beta.109.0', BN = 'beta.110.0', PO = 'prod.105.0', PN = 'prod.110.0'
const save = (name, gold, bag) => { const b = Array(48).fill(null); bag.forEach((o, i) => { b[i] = o }); return { ep: 1, gold, bag: b, eq: {}, box: [], wh: [], uid: 50, gift: {}, meta: {}, name } }
const mk = async (A, u, name, role, gold, bag) => {
    await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'save_put', { p_data: save(name, gold, bag), p_rev: 0 })
    await A.db.query(`update public.profiles set role = $3, name = $2 where id = $1`, [u, name, role]); return u
}
const rev = async (A, u) => (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0].rev
const snap = async (A) => JSON.stringify([(await A.db.query('select id, user_id, sender, title, body, items, kind, created_at, read_at, claimed_at, deleted_at, expires_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query(`select k, v from public.game_config where k <> 'stall' and k <> 'spec' order by k`)).rows,
    (await A.db.query(`select v - 'on' - 'env' v from public.game_config where k = 'stall'`)).rows,
    (await A.db.query('select id, env, user_id, name, x, y, tint, rent, left_n, expires_at, closed_at, kind from public.stalls order by id')).rows,
    (await A.db.query('select user_id, rev, data from public.saves order by user_id')).rows])
const openAt = async (A, u, x, y, ch, k = 'g_sword4', uu = 5) => (await A.rpc(u, 'stall_open', { p_name: '演練小舖', p_x: x, p_y: y, p_tint: 2, p_items: [{ u: uu, price: 3000 }], p_rev: await rev(A, u) }, ch)).body

// ── 1. 線上版本＋Beta 營業中的測試攤位 → 更新檔兩次（開放前）
const A = await boot({ sql: [O, OL] })
const tst = await mk(A, await A.user('t@example.com'), '演練測試員', 'tester', 9000, [{ k: 'g_sword4', u: 5 }])
const ply = await mk(A, await A.user('p@example.com'), '演練玩家', 'player', 9000, [{ k: 'g_sword4', u: 5 }])
const gst = await mk(A, await A.anon(), '演練訪客', 'player', 50000, [{ k: 'g_sword4', u: 5 }])
const gm = await mk(A, await A.user('gm@example.com'), '演練GM', 'gm', 0, [])
const bt = await openAt(A, tst, 1104, 872, BO)
const pre = await openAt(A, ply, 1592, 1000, PO)
const s0 = await snap(A)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const k0 = (await snap(A)) === s0
const mid1 = await openAt(A, ply, 1592, 1000, PN), mid2 = (await A.rpc(gst, 'stall_list', { p_cfg: false }, PN)).body
const midB = (await A.rpc(tst, 'stall_view', { p_id: bt.stall }, BN)).body
// ── 2. 開放檔兩次 → 新版
await A.db.exec(open); await A.db.exec(open); await A.refresh()
const B = await boot({ sql: [S, L] })
const d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const c2 = (await A.db.query(`select v from public.game_config where k = 'stall'`)).rows[0].v
const cfgOk = JSON.stringify(c2.on) === '{"beta":"tester","prod":"all"}' && JSON.stringify(c2.env) === '["prod","beta"]' && c2.rent === 500 && c2.fee === 5 && c2.hours === 24 && c2.max === 8 && c2.geo === 3 && c2.gx === 176 && c2.gy === 156
const po = await openAt(A, ply, 1592, 1000, PN)                                     // 正式站一般玩家開攤
const lsG = (await A.rpc(gst, 'stall_list', { p_cfg: false }, PN)).body               // 訪客看得到
const vw = (await A.rpc(gst, 'stall_view', { p_id: po.stall }, PN)).body
const gb = vw.ok ? (await A.rpc(gst, 'stall_buy', { p_item: vw.items[0].id, p_price: 3000, p_rev: await rev(A, gst) }, PN)).body : vw // 訪客購買
const go = await openAt(A, gst, 232, 1072, PN, 'g_sword4', 5)                              // 訪客自己開攤（剛買到的那件已經換了新編號，用原本背包裡的）
const lsBeta = (await A.rpc(ply, 'stall_list', { p_cfg: false }, BN)).body             // 一般玩家在 Beta：off
const btOn = (await A.rpc(tst, 'stall_view', { p_id: bt.stall }, BN)).body              // Beta 測試攤照常
const btProd = (await A.rpc(gst, 'stall_view', { p_id: bt.stall }, PN)).body            // Beta 攤位在正式站看不到
const gms = (await A.rpc(gm, 'gm_stall_open', { p_name: '演練供應', p_owner: '旅行商人', p_x: 1440, p_y: 1110, p_tint: 0, p_hours: 1, p_items: [{ k: 'stone', n: 5, price: 100, qty: 3 }] }, PN)).body
// ── 3. 還原檔兩次 → 線上版本
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const C = await boot({ sql: [O, OL] })
const d2 = diff(await sig(A.db), await sig(C.db))
const after = (await A.rpc(ply, 'stall_list', { p_cfg: false }, PN)).body
const R = (c, m, x) => { console.log((c ? '✓ ' : '✗ ') + m, c ? '' : JSON.stringify(x ?? '').slice(0, 400)); if (!c) process.exitCode = 1 }
R(bt.ok && pre.reason === 'off', '演練前：Beta 測試攤開張；正式站一般玩家 off', [bt, pre])
R(k0 && mid1.reason === 'off' && mid2.on === false && midB.ok, '第一步（重啟前）：行為不變——正式站仍是 off、Beta 測試攤照常；資料不變', [mid1, mid2, midB])
R(d1.length === 0, '線上版本＋更新檔＋開放檔（各兩次）＝ 新版 schema.sql（函式、設定、欄位、索引、權限）', d1)
R(k1, '存檔、信件、帳號、攤位、營運參數都沒變（開放前後只差 on／env）')
R(cfgOk, '開放設定：正式站 all、Beta tester；租金 500、手續費 5%、24 小時、8 件、位置規則第三版不變', c2)
R(po.ok, '正式站一般玩家可以開攤', po)
R(lsG.on && lsG.rows.length === 1 && gb.ok, '正式站訪客看得到攤位、可以購買', [lsG, gb])
R(go.ok, '正式站訪客可以開攤', go)
R(lsBeta.on === false, 'Beta 站的一般玩家仍是 off（Beta 市集只給測試玩家）', lsBeta)
R(btOn.ok && !btProd.ok, 'Beta 測試攤在 Beta 照常、在正式站看不到也買不到', [btOn, btProd])
R(gms.ok, 'GM 供應攤可以在正式站開張（依既有權限）', gms)
R(d2.length === 0 && after.on === false, '還原檔（兩次）＝ 線上版本；正式站關閉', [d2, after])
console.log('patch', Buffer.byteLength(patch), 'bytes；open', Buffer.byteLength(open), 'bytes；rollback', Buffer.byteLength(rollback), 'bytes')
