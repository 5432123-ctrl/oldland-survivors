// 擺攤合法範圍放寬（Beta）資料庫更新檔：位置規則第三版（geo 3）＋中央村新配置的保護範圍
//   node tools/gen-patch-stall3.mjs [線上目前的版本 commit=8433bce]  →  supabase/patch-stall3.sql、supabase/patch-stall3-rollback.sql
// 線上目前的版本 = 擺攤第二版（patch-stall2.sql 之後的 schema.sql，commit 8433bce）。只動兩樣東西：
//   1. _stall_spot：攤位改用底部占地 fp 判斷（沒有 fp 時照舊用外觀 sv）
//   2. game_config 'stall' 的幾何設定（geo 3）：fp、box、ell、no、area、road、rg、road_pts；間距 gx／gy 與租金、手續費等營運參數不動
// PGlite 演練：
//   1. 線上版本＋營業中的玩家攤位與 GM 供應攤＋更新檔（兩次）＝ 整份新版 schema.sql；存檔、信件、帳號、攤位不變；原本的攤位照常買得到
//   2. 還原檔（兩次）＝ 線上版本（函式與位置規則回到第二版）；攤位、存檔不變
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import { stallSpot } from './stall-spot.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '8433bce'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
if (L !== OL) throw new Error('loot.sql 也變了，這個更新檔不處理')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
if (changed.join() !== '_stall_spot' || added.length || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const geo3 = S.split('\n').filter((l) => l.startsWith('update public.game_config') && l.includes('"geo":3'))
if (geo3.length !== 1 || O.includes('"geo":3')) throw new Error('找不到第三版的位置規則（或線上版本已經有了）')
const cfg3 = JSON.parse(geo3[0].match(/\|\| '(\{.*\})'::jsonb/)[1])
const geoKeys = Object.keys(cfg3)
const patch = `-- OLDLAND Survivors 資料庫更新：擺攤合法範圍放寬（Beta）。由 tools/gen-patch-stall3.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-stall2.sql（擺攤第二版）已執行。
-- 1. _stall_spot：攤位改用「底部占地」fp 判斷能不能擺，布棚與樹冠之間的自然遮擋不再算違規（沒有 fp 的設定照舊用整個外觀 sv）。
-- 2. 位置規則第三版（game_config 'stall' 的 geo = 3）：固定設施只保護實際占地、出入口與互動空間（樹只算樹幹、路燈只算燈座、建築本體＋門口、
--    NPC 與勇者榜／千里魔鏡的正面）；道路格改成和遊戲畫面一致的世界座標；對應中央村新配置（拿掉三棟裝飾房屋、兩棵樹、一盞路燈，一棵橡樹移位）。
--    只更新幾何（${geoKeys.join('、')}）；間距 gx／gy、租金、手續費、時數、件數、開放對象等營運參數不動。
-- 不改任何資料表、存檔、信件、帳號；營業中的攤位照常營業（位置不受新規則影響，只有新開的攤位要符合）。
-- 回退：執行 supabase/patch-stall3-rollback.sql。
begin;
${newF.get('_stall_spot')}

${geo3[0]}
commit;
`
// 還原：_stall_spot 換回第二版；位置規則換回第二版（第二版的幾何設定＝第一版的 area、ell＋第二版更新的那些鍵）
const v1cfg = JSON.parse(O.match(/insert into public\.game_config \(k, v\) values \('stall', '(\{.*?\})'::jsonb\)/)[1])
const v2line = O.split('\n').find((l) => l.startsWith('update public.game_config') && l.includes('"geo":2'))
const v2geo = JSON.parse(v2line.match(/\|\| '(\{.*\})'::jsonb/)[1])
const back = Object.assign({ area: v1cfg.area, ell: v1cfg.ell }, v2geo)
const rollback = `-- OLDLAND Survivors：擺攤合法範圍放寬退回第二版。由 tools/gen-patch-stall3.mjs 產生，請勿手動修改。可重複執行。
-- _stall_spot 與位置規則換回第二版。營業中的攤位照常營業；之後新開的攤位要符合第二版的規則。
-- 注意：遊戲畫面的中央村配置在用戶端（src/game.js），只退資料庫的話，保護範圍會對應到舊配置的房屋與樹木。
begin;
${oldF.get('_stall_spot')}

update public.game_config set v = (v - 'fp') || '${JSON.stringify(back)}'::jsonb where k = 'stall';
commit;
`
fs.writeFileSync(new URL('supabase/patch-stall3.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-stall3-rollback.sql', root), rollback)

const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') || is_nullable v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'con:' || conname k, pg_get_constraintdef(c.oid) v from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'rls:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const B2 = 'beta.108.0', B3 = 'beta.109.0'
const mk = async (A, email, name, gold, bag) => {
    const u = await A.user(email); await A.rpc(u, 'account_bootstrap', {})
    const b = Array(48).fill(null); bag.forEach((o, i) => { b[i] = o })
    await A.rpc(u, 'save_put', { p_data: { ep: 1, gold, bag: b, eq: {}, box: [], wh: [], uid: 50, gift: {}, meta: {}, name }, p_rev: 0 })
    await A.db.query(`update public.profiles set role = 'tester', name = $2 where id = $1`, [u, name]); return u
}
const rev = async (A, u) => (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0].rev
const snap = async (A) => JSON.stringify([(await A.db.query('select id, user_id, sender, title, body, items, kind, created_at, read_at, claimed_at, deleted_at, expires_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query(`select k, v from public.game_config where k <> 'stall' and k <> 'spec' order by k`)).rows,
    (await A.db.query(`select v ${geoKeys.map((k) => `- '${k}'`).join(' ')} v from public.game_config where k = 'stall'`)).rows,
    (await A.db.query('select id, user_id, name, x, y, tint, rent, left_n, expires_at, closed_at, kind from public.stalls order by id')).rows,
    (await A.db.query('select user_id, rev, data from public.saves order by user_id')).rows])

// ── 1. 線上版本（第二版）＋營業中的玩家攤位與 GM 供應攤 → 更新檔兩次
const A = await boot({ sql: [O, OL] })
const sel = await mk(A, 's@example.com', '演練賣家', 9000, [{ k: 'g_sword4', u: 5 }]), buy = await mk(A, 'b@example.com', '演練買家', 50000, [])
const gm = await A.user('gm@example.com'); await A.rpc(gm, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'gm', name = '演練GM' where id = $1`, [gm])
const op = (await A.rpc(sel, 'stall_open', { p_name: '第二版的攤位', p_x: 1104, p_y: 872, p_tint: 4, p_items: [{ u: 5, price: 3000 }], p_rev: await rev(A, sel) }, B2)).body
const gs = (await A.rpc(gm, 'gm_stall_open', { p_name: '演練供應', p_owner: '旅行商人', p_x: 232, p_y: 1072, p_tint: 0, p_hours: 1, p_items: [{ k: 'stone', n: 5, price: 100, qty: 3 }] }, B2)).body
const s0 = await snap(A)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] })
const d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const c2 = (await A.db.query(`select v from public.game_config where k = 'stall'`)).rows[0].v
const cfgOk = c2.geo === 3 && c2.gx === 176 && c2.gy === 156 && c2.rent === 500 && c2.fee === 5 && JSON.stringify(c2.fp) === '[48,16,48,14]'
// 套用後的伺服器規則和用戶端規則一致（抽樣每 24 px）
const pts = []; for (let y = 0; y <= 1357; y += 24) for (let x = 0; x <= 1810; x += 24) pts.push({ x, y })
const srv = (await A.db.query(`select t.x, t.y, public._stall_spot(t.x, t.y, $1::jsonb) r from jsonb_to_recordset($2::jsonb) t(x int, y int)`, [JSON.stringify(c2), JSON.stringify(pts)])).rows
const par = srv.filter((o) => (o.r ?? null) !== (stallSpot(o.x, o.y, c2) ?? null)).length
const v = (await A.rpc(buy, 'stall_view', { p_id: op.stall }, B3)).body
const by = v.ok ? (await A.rpc(buy, 'stall_buy', { p_item: v.items[0].id, p_price: 3000, p_rev: await rev(A, buy) }, B3)).body : {}
const gv = (await A.rpc(buy, 'stall_view', { p_id: gs.stall }, B3)).body
const gb = gv.ok ? (await A.rpc(buy, 'stall_buy', { p_item: gv.items[0].id, p_price: 100, p_rev: await rev(A, buy) }, B3)).body : {}
const nw = (await A.rpc(sel, 'stall_open', { p_name: '房屋原址', p_x: 1050, p_y: 1080, p_tint: 1, p_items: [], p_rev: await rev(A, sel) }, B3)).body // 拿掉的房屋原址：位置規則通過（沒有商品 → 其他原因）
// ── 2. 還原檔兩次 → 線上版本
const s1 = await snap(A)
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const C = await boot({ sql: [O, OL] })
const d2 = diff(await sig(A.db), await sig(C.db)), k2 = (await snap(A)) === s1
const R = (c, m, x) => console.log((c ? '✓ ' : '✗ ') + m, c ? '' : JSON.stringify(x ?? '').slice(0, 400))
R(op.ok && gs.ok, '演練前：第二版的玩家攤位與 GM 供應攤開張', [op, gs])
R(d1.length === 0, '線上版本＋更新檔（兩次）＝ 新版 schema.sql（函式、設定、欄位、索引、權限）', d1)
R(k1, '存檔、信件、帳號、攤位、營運參數都沒變')
R(cfgOk, '位置規則第三版：geo 3、fp；間距 176×156、租金 500、手續費 5% 不變', c2)
R(par === 0, `套用後伺服器與用戶端的判斷逐點一致（${srv.length} 點）`, par)
R(by.ok && gb.ok, '更新後：原本營業中的玩家攤位與 GM 供應攤照常成交', [by, gb])
R(nw.reason && !['area', 'blocked', 'view', 'road', 'near'].includes(nw.reason), '拿掉的裝飾房屋原址：位置規則通過', nw)
R(d2.length === 0, '還原檔（兩次）＝ 線上版本（函式與位置規則回到第二版）', d2)
R(k2, '還原不動存檔、信件、帳號、攤位')
console.log('patch', Buffer.byteLength(patch), 'bytes；rollback', Buffer.byteLength(rollback), 'bytes')
process.exit(0)
