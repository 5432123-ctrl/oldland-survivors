// 擺攤第二版（Beta）資料庫更新檔：間距與禁擺區、GM 供應攤（金幣全額回收）
//   node tools/gen-patch-stall2.mjs [線上目前的版本 commit=2442c01]  →  supabase/patch-stall2.sql、supabase/patch-stall2-rollback.sql
// 線上目前的版本 = 擺攤第一版（patch-stall.sql 之後的 schema.sql，commit 2442c01）。PGlite 演練：
//   1. 線上版本＋一個營業中的玩家攤位＋更新檔（執行兩次）＝ 整份新版 schema.sql；存檔、信件、帳號、營運參數（租金、手續費…）不變；原本的攤位照常營業、買得到
//   2. 開一個 GM 供應攤、成交一筆之後執行還原檔（兩次）：GM 供應攤收掉、庫存作廢（不給任何人）；函式回到第一版；第一版的開張與購買照常；資料表多的欄位與成交紀錄保留
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '2442c01'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
if (L !== OL) throw new Error('loot.sql 也變了，這個更新檔不處理')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
const expC = ['_stall_spot', '_stall_shut', 'stall_list', 'stall_open', 'stall_view', 'stall_buy', 'stall_close', 'gm_stalls', 'gm_assets', '_season_reset'].sort().join()
const expA = ['_stall_near', 'gm_stall_open'].sort().join()
if (changed.slice().sort().join() !== expC || added.slice().sort().join() !== expA || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const mark = '-- ───────────────────────── 玩家擺攤（Beta） ─────────────────────────', at = S.indexOf(mark)
if (at < 0 || S.indexOf(mark, at + 1) >= 0 || !O.includes(mark)) throw new Error('找不到擺攤段落')
const sect = S.slice(at).trim() // 擺攤段落整段可重複執行：資料表（新增的欄位用 add column if not exists）、位置規則（geo < 2 才更新）、所有 stall 函式與權限
for (const k of [...added, ...changed.filter((k) => k !== 'gm_assets' && k !== '_season_reset')]) if (!sect.includes(`function public.${k}(`)) throw new Error('擺攤段落少了 ' + k)
if (O.includes('stall_sales')) throw new Error(ref + ' 已經有第二版了')
const patch = `-- OLDLAND Survivors 資料庫更新：擺攤第二版（Beta）。由 tools/gen-patch-stall2.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-stall.sql（擺攤第一版）已執行。
-- 1. 位置規則（game_config 'stall' 的 geo = 2）：攤位之間左右 gx／上下 gy 的矩形間距；攤位外觀不能和建築、樹、NPC、路燈、噴水池等固定設施重疊；
--    村道改用從地面圖算出的道路格。只更新幾何設定，租金、手續費、時數、件數、開放對象等營運參數不動。
-- 2. GM 供應攤：stalls 加 kind（player／gm）與 map；stall_items 加 n、qty、sold_n（u 可以是 null）；新表 stall_sales（每一筆 GM 供應攤成交）。
--    gm_stall_open 只有 GM 能用；成交金幣 100% 由系統回收，不進任何人的資產、不寄所得信。
-- 變更 ${changed.length} 個既有函式（${changed.join('、')}），新增 ${added.length} 個（${added.join('、')}）。不改任何存檔、信件、帳號。
-- 營業中的玩家攤位照常營業（位置不受新規則影響，只有新開的攤位要符合）。正式站（x-ol-client = prod）一律拿到「沒開放」。
-- 回退：執行 supabase/patch-stall2-rollback.sql。
begin;
${sect}

${['gm_assets', '_season_reset'].map((k) => newF.get(k)).join('\n\n')}
commit;
`
// 還原：先收掉所有 GM 供應攤（庫存作廢），函式換回第一版、刪掉新增的函式、位置規則換回第一版；新增的欄位、stall_sales 與紀錄保留。
// _season_reset 保留新版（多清 stall_sales；stall_sales 有外鍵指向 stall_items，舊版的重置會被擋住）
const geoKeys = ['geo', 'gx', 'gy', 'sv', 'box', 'rg', 'road_pts', 'gm_max', 'gm_qty', 'gm_hours', 'no', 'road', 'road_w', 'gap', 'ell', 'area']
const v1cfg = JSON.parse(O.match(/insert into public\.game_config \(k, v\) values \('stall', '(\{.*?\})'::jsonb\)/)[1])
const v1geo = Object.fromEntries(['gap', 'area', 'no', 'ell', 'road_w', 'road'].map((k) => [k, v1cfg[k]]))
const back = changed.filter((k) => k !== '_season_reset')
const rollback = `-- OLDLAND Survivors：擺攤第二版退回第一版。由 tools/gen-patch-stall2.mjs 產生，請勿手動修改。可重複執行。
-- 先把營業中的 GM 供應攤收掉（剩下的庫存作廢、不給任何人），再把函式與位置規則換回第一版。玩家攤位繼續營業。
-- 保留：stalls.kind／map、stall_items.n／qty／sold_n、stall_sales 與所有紀錄（GM 追蹤與稽核用）；_season_reset 維持新版（會一併清掉 stall_sales）。
begin;
do $$
declare r record;
begin
    if to_regclass('public.stall_sales') is not null then
        for r in select t.id from public.stalls t where t.closed_at is null and t.kind = 'gm' order by t.id loop perform public._stall_shut(r.id, 'gm', null); end loop;
    end if;
end $$;
${back.map((k) => oldF.get(k)).join('\n\n')}

drop function if exists public.gm_stall_open(text, text, integer, integer, integer, numeric, jsonb);
drop function if exists public._stall_near(integer, integer, text, jsonb);
drop index if exists public.stalls_one_player;
create unique index if not exists stalls_one on public.stalls (user_id, env) where closed_at is null;
update public.game_config set v = (v ${geoKeys.map((k) => `- '${k}'`).join(' ')}) || '${JSON.stringify(v1geo)}'::jsonb where k = 'stall';
commit;
`
fs.writeFileSync(new URL('supabase/patch-stall2.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-stall2-rollback.sql', root), rollback)

const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') || is_nullable v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'con:' || conname k, pg_get_constraintdef(c.oid) v from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'rls:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const B1 = 'beta.107.2', B2 = 'beta.108.0'
const mk = async (A, email, name, gold, bag) => {
    const u = await A.user(email); await A.rpc(u, 'account_bootstrap', {})
    const b = Array(48).fill(null); bag.forEach((o, i) => { b[i] = o })
    await A.rpc(u, 'save_put', { p_data: { ep: 1, gold, bag: b, eq: {}, box: [], wh: [], uid: 50, gift: {}, meta: {}, name }, p_rev: 0 })
    await A.db.query(`update public.profiles set role = 'tester', name = $2 where id = $1`, [u, name]); return u
}
const rev = async (A, u) => (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0].rev
const snap = async (A) => JSON.stringify([(await A.db.query('select id, user_id, sender, title, body, items, kind, created_at, read_at, claimed_at, deleted_at, expires_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query(`select k, v from public.game_config where k <> 'stall' and k <> 'spec' order by k`)).rows,
    (await A.db.query(`select v - 'gap' - 'no' - 'road' - 'road_w' - 'geo' - 'gx' - 'gy' - 'sv' - 'box' - 'rg' - 'road_pts' - 'gm_max' - 'gm_qty' - 'gm_hours' v from public.game_config where k = 'stall'`)).rows,
    (await A.db.query('select id, user_id, name, x, y, tint, rent, left_n, expires_at, closed_at from public.stalls order by id')).rows])

// ── 1. 線上版本（第一版）＋一個營業中的玩家攤位 → 更新檔兩次
const A = await boot({ sql: [O, OL] })
const sel = await mk(A, 's@example.com', '演練賣家', 9000, [{ k: 'g_sword4', u: 5 }, { k: 'c_ring2', u: 6 }]), buy = await mk(A, 'b@example.com', '演練買家', 50000, [])
const gm = await A.user('gm@example.com'); await A.rpc(gm, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'gm', name = '演練GM' where id = $1`, [gm])
const op1 = (await A.rpc(sel, 'stall_open', { p_name: '第一版的攤位', p_x: 1000, p_y: 900, p_tint: 4, p_items: [{ u: 5, price: 3000 }, { u: 6, price: 800 }], p_rev: await rev(A, sel) }, B1)).body
const s0 = await snap(A)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] })
const d1 = diff(await sig(A.db), await sig(B.db)).filter((k) => !k.startsWith('cfg:stall')), k1 = (await snap(A)) === s0
const c2 = (await A.db.query(`select v from public.game_config where k = 'stall'`)).rows[0].v, cB = (await B.db.query(`select v from public.game_config where k = 'stall'`)).rows[0].v
const cfgOk = JSON.stringify(c2) === JSON.stringify(cB) // 第一版的設定＋更新 ＝ 新版的設定（營運參數相同）
const kept = (await A.db.query(`select kind, map from public.stalls where id = $1`, [op1.stall])).rows[0]
const v = (await A.rpc(buy, 'stall_view', { p_id: op1.stall }, B2)).body, it = v.items && v.items.find((x) => x.k === 'g_sword4')
const by1 = it ? (await A.rpc(buy, 'stall_buy', { p_item: it.id, p_price: 3000, p_rev: await rev(A, buy) }, B2)).body : {}
const ok1 = op1.ok && kept && kept.kind === 'player' && kept.map === 'central' && by1.ok && (await A.db.query(`select count(*)::int c from public.mails where kind = 'stall' and user_id = $1`, [sel])).rows[0].c === 1

// ── 2. GM 供應攤成交一筆 → 還原檔兩次
const gs = (await A.rpc(gm, 'gm_stall_open', { p_name: '演練供應', p_owner: '旅行商人', p_x: 232, p_y: 1072, p_tint: 0, p_hours: 1, p_items: [{ k: 'stone', n: 5, price: 100, qty: 3 }] }, B2)).body
const gv = gs.ok ? (await A.rpc(buy, 'stall_view', { p_id: gs.stall }, B2)).body : {}
const gb = gv.ok ? (await A.rpc(buy, 'stall_buy', { p_item: gv.items[0].id, p_price: 100, p_rev: await rev(A, buy) }, B2)).body : {}
const gold0 = (await A.db.query(`select sum((data ->> 'gold')::numeric) g from public.saves`)).rows[0].g
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const C = await boot({ sql: [O, OL] })
const extra = ['col:stalls.kind', 'col:stalls.map', 'col:stall_items.n', 'col:stall_items.qty', 'col:stall_items.sold_n', 'col:stall_items.u', 'col:stall_sales.', 'idx:stall_sales', 'con:stall_sales', 'con:stalls_kind_check', 'rls:stall_sales', '_season_reset(', 'cfg:stall', 'con:stall_items_n_not_null', 'con:stall_items_sold_n_not_null', 'con:stalls_kind_not_null', 'con:stalls_map_not_null', 'con:stall_items_u_not_null'] // 還原後保留的欄位、表與 _season_reset
const d2 = diff(await sig(A.db), await sig(C.db)).filter((k) => !extra.some((e) => k.startsWith(e)))
const gst = gs.stall == null ? {} : (await A.db.query(`select closed_at is not null c, close_why from public.stalls where id = $1`, [gs.stall])).rows[0]
const gi = gs.stall == null ? {} : (await A.db.query(`select state, qty from public.stall_items where stall_id = $1`, [gs.stall])).rows[0]
const gold1 = (await A.db.query(`select sum((data ->> 'gold')::numeric) g from public.saves`)).rows[0].g
const c3 = (await A.db.query(`select v from public.game_config where k = 'stall'`)).rows[0].v
const geoBack = c3.gap === 112 && !('box' in c3) && !('rg' in c3) && c3.rent === 500 && c3.fee === 5
const sales = (await A.db.query(`select count(*)::int c from public.stall_sales`)).rows[0].c
const v1buy = (await A.rpc(buy, 'stall_view', { p_id: op1.stall }, B1)).body, it2 = v1buy.items && v1buy.items.find((x) => x.k === 'c_ring2')
const by2 = it2 ? (await A.rpc(buy, 'stall_buy', { p_item: it2.id, p_price: 800, p_rev: await rev(A, buy) }, B1)).body : {}
const gone = (await A.rpc(gm, 'gm_stall_open', { p_name: 'x', p_owner: 'y', p_x: 1, p_y: 1, p_tint: 0, p_hours: 1, p_items: [] }, B1)).status === 404
console.log(`patch-stall2.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added.join('、')}；變更 ${changed.join('、')}`)
console.log(`1. ${ref}＋營業中的攤位＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；設定＝新版 ${cfgOk ? '✓' : '✗'}；存檔以外的既有資料與營運參數${k1 ? '沒變 ✓' : '被改動 ✗'}；舊攤位照常營業、成交、所得寄信 ${ok1 ? '✓' : '✗ ' + JSON.stringify([op1, kept, by1]).slice(0, 300)}`)
console.log(`2. GM 供應攤 ${gs.ok && gb.ok ? '✓' : '✗ ' + JSON.stringify([gs, gb]).slice(0, 300)} → 還原檔（兩次）：函式與權限＝第一版 ${d2.length ? '✗ ' + d2.join('、') : '✓'}；供應攤收掉、庫存作廢 ${gst.c && gst.close_why === 'gm' && gi.state === 'back' ? '✓' : '✗'}；全服金幣沒變 ${gold0 === gold1 ? '✓' : '✗'}；位置規則回到第一版、營運參數不變 ${geoBack ? '✓' : '✗ ' + JSON.stringify(c3).slice(0, 200)}；成交紀錄保留 ${sales === 1 ? '✓' : '✗'}；第一版的購買照常 ${by2.ok ? '✓' : '✗ ' + JSON.stringify(by2).slice(0, 200)}；gm_stall_open 已移除 ${gone ? '✓' : '✗'}`)
process.exit(!d1.length && cfgOk && k1 && ok1 && gs.ok && gb.ok && !d2.length && gst.c && gi.state === 'back' && gold0 === gold1 && geoBack && sales === 1 && by2.ok && gone ? 0 : 1)
