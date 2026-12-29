// 角色染色（schema.sql 的 @dye）的伺服器測試：PGlite＋schema.sql＋loot.sql＋loot-beta.sql，只在記憶體，不連任何線上服務。
//   node tools/test-dye.mjs
// 驗證：Beta 只動測試錢包（測試鑽石 → 測試染色劑），正式站只動背包道具；確認套用才消耗 1 瓶；沒有染色劑、色票超出範圍、不是目前的職業一律拒絕且沒有副作用；
//       同一個配色重送（含同時送到）不重複消耗；恢復預設免費；每個職業各記一組、Beta 與正式站各記各的；展示憑證只認本人、這個職業、這個代碼；
//       查看角色帶出配色；開關 off／非測試帳號不能用；權限（未登入、內部函式）；舊版資料庫＋patch-dye.sql 套兩次＝新版 schema.sql；還原檔回到舊版。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'

const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.317.1', PROD = 'prod.317.1'
const call = async (uid, fn, args, cl) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const mkSave = () => ({ ep: 1, gold: 0, bag: Array(40).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} })
let nU = 0
const mk = async (role, { dia = 0, tdia = null, cls = 'knight', bagDye = 0 } = {}) => {
    const u = await user(`dy${++nU}@example.test`); await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, '染色' + nU])
    await db.query(`update public.saves set data = data || jsonb_build_object('dia', $2::numeric, 'cls', $3::text) where user_id = $1`, [u, dia, cls])
    if (bagDye) await db.query(`update public.saves set data = jsonb_set(data, '{bag,3}', jsonb_build_object('k', 'dye', 'n', $2::int)) where user_id = $1`, [u, bagDye])
    if (tdia !== null) await db.query(`insert into public.soul_tdia (user_id, n) values ($1, $2)`, [u, tdia])
    return u
}
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])
const tw = async (u) => (await q1(`select n::int n, dy from public.soul_tdia where user_id = $1`, [u])) || { n: 0, dy: 0 }
const rows = async (u) => (await db.query(`select env, cls, h, o from public.dyes where user_id = $1 order by env, cls`, [u])).rows
const setCls = (u, c) => db.query(`update public.saves set data = data || jsonb_build_object('cls', $2::text) where user_id = $1`, [u, c])
const cfg = (v) => db.query(`update public.game_config set v = $1::jsonb where k = 'dye'`, [JSON.stringify(v)])
await db.query(`insert into public.game_config (k, v) values ('spec', '{"key": "test-key"}'::jsonb) on conflict (k) do update set v = excluded.v`)
await db.query(`insert into public.game_config (k, v) values ('peek', '{"on": {"prod": "all", "beta": "all"}, "rl": 1000}'::jsonb) on conflict (k) do update set v = excluded.v`)
const C0 = (await q1(`select v from public.game_config where k = 'dye'`)).v
ok(C0.on.prod === 'off' && C0.on.beta === 'tester' && C0.price === 500 && C0.nh === 8 && C0.no === 12, '預設設定：正式站 off、Beta 測試帳號、500 鑽石、頭髮 8 色、服裝 12 色', C0)

// ── 1. Beta 站：只動測試錢包
const T = await mk('tester', { dia: 9000, tdia: 1200 })
{
    let r = await call(T, 'dye_state', {}, BETA)
    ok(r.ok && r.on && r.env === 'beta' && r.cur === 'tdia' && r.have === 0 && r.bal === 1200 && r.code === 0 && r.tok === '' && r.cls === 'knight' && r.price === 500, '狀態：開放、測試錢包、還沒有染色劑與配色', r)
    r = await call(T, 'dye_apply', { p_cls: 'knight', p_h: 3, p_o: 5 }, BETA)
    ok(!r.ok && r.reason === 'noitem' && !(await rows(T)).length, '沒有染色劑：拒絕（noitem），沒有寫入配色', r)
    r = await call(T, 'dye_buy', { p_n: 3 }, BETA)
    ok(!r.ok && r.reason === 'dia' && (await tw(T)).n === 1200 && (await tw(T)).dy === 0, '測試鑽石不夠買 3 瓶：拒絕（dia），什麼都不扣', r)
    for (const bad of [0, -1, 100, null]) { r = await call(T, 'dye_buy', { p_n: bad }, BETA); ok(!r.ok && r.reason === 'bad', `購買數量 ${bad}：拒絕（bad）`, r) }
    const s0 = await sv(T)
    r = await call(T, 'dye_buy', { p_n: 2 }, BETA)
    const s1 = await sv(T), w = await tw(T)
    ok(r.ok && r.have === 2 && r.bal === 200 && w.n === 200 && w.dy === 2, '買 2 瓶：測試鑽石 −1000、測試染色劑 2', r)
    ok(+s1.data.dia === 9000 && s1.rev === s0.rev && JSON.stringify(s1.data.bag) === JSON.stringify(s0.data.bag), 'Beta：存檔的鑽石、背包、版本都沒有動')
    for (const [h, o] of [[9, 1], [1, 13], [0, 0], [-1, 2], [null, 1], [16, 16]]) {
        r = await call(T, 'dye_apply', { p_cls: 'knight', p_h: h, p_o: o }, BETA)
        ok(!r.ok && r.reason === 'bad', `色票 ${h}／${o}：拒絕（bad）`, r)
    }
    r = await call(T, 'dye_apply', { p_cls: 'mage', p_h: 1, p_o: 1 }, BETA)
    ok(!r.ok && r.reason === 'cls' && (await tw(T)).dy === 2 && !(await rows(T)).length, '不是目前的職業：拒絕（cls），不消耗', r)
    r = await call(T, 'dye_apply', { p_cls: 'knight', p_h: 3, p_o: 5 }, BETA)
    ok(r.ok && r.have === 1 && r.code === 3 * 16 + 5 && r.tok.length === 16 && r.dyes.knight[0] === 3 && r.dyes.knight[1] === 5 && !('data' in r), '確認套用：消耗 1 瓶，配色寫入，拿到展示憑證', r)
    const tok = r.tok
    r = await call(T, 'dye_apply', { p_cls: 'knight', p_h: 3, p_o: 5 }, BETA)
    ok(!r.ok && r.reason === 'same' && (await tw(T)).dy === 1, '同一個配色重送：拒絕（same），不再消耗', r)
    // 同時送到兩個一樣的請求：只消耗一瓶
    const [a, b] = await Promise.all([call(T, 'dye_apply', { p_cls: 'knight', p_h: 0, p_o: 7 }, BETA), call(T, 'dye_apply', { p_cls: 'knight', p_h: 0, p_o: 7 }, BETA)])
    ok([a, b].filter((x) => x.ok).length === 1 && [a, b].filter((x) => x.reason === 'same').length === 1 && (await tw(T)).dy === 0, '同一個配色同時送兩次：只成功一次、只消耗一瓶', { a, b })
    r = await call(T, 'dye_apply', { p_cls: 'knight', p_h: 2, p_o: 2 }, BETA)
    ok(!r.ok && r.reason === 'noitem' && (await rows(T))[0].o === 7 && (await rows(T))[0].h === 0, '染色劑用完：拒絕（noitem），配色維持上一次的', r)
    ok((await q1(`select count(*)::int c from public.audit_log where actor = $1 and action = 'dye_apply'`, [T])).c === 2, '紀錄：兩次套用各一筆')
    const e = await q1(`select coalesce(sum(v) filter (where m = 'tdia_out:dye'), 0)::int a, coalesce(sum(v) filter (where m = 'dye_use'), 0)::int b from public.econ_daily where env = 'beta'`)
    ok(e.a === 1000 && e.b === 2, '經濟統計：tdia_out:dye 1000、dye_use 2', e)
    // 展示憑證
    const st = await call(T, 'dye_state', {}, BETA)
    const O = await mk('player'), nm = (await q1(`select name from public.profiles where id = $1`, [T])).name
    r = await call(O, 'dye_show_ok', { p_q: [[nm, 'knight', st.code, st.tok], [nm, 'knight', st.code + 1, st.tok], [nm, 'mage', st.code, st.tok], ['別人', 'knight', st.code, st.tok], [nm, 'knight', 53, tok], [nm, 'knight', st.code, 'x'.repeat(16)], 'x'] }, BETA)
    ok(JSON.stringify(r) === '[true,false,false,false,true,false,false]', '展示憑證：只認本人、這個職業、伺服器發過的代碼（自己當天染過的舊配色憑證到隔天為止仍有效；別的代碼、別的職業、別人的名字都不行）', r)
    r = await call(O, 'dye_show_ok', { p_q: [[nm, 'knight', st.code, st.tok]] }, PROD)
    ok(JSON.stringify(r) === '[false]', '另一站（正式站 off）：一律 false', r)
    r = await call(O, 'dye_show_ok', { p_q: Array(41).fill([nm, 'knight', st.code, st.tok]) }, BETA)
    ok(JSON.stringify(r) === '[]', '一次超過 40 筆：不核對', r)
    // 查看角色
    r = await call(O, 'char_view', { p_name: nm }, BETA)
    ok(r.ok && r.dy === 7, '查看角色：帶出配色代碼', r)
    r = await call(O, 'char_view', { p_name: nm }, PROD)
    ok(r.ok && r.dy === 0, '查看角色（正式站 off）：代碼 0', { dy: r.dy })
    // 每個職業各記一組
    await db.query(`update public.soul_tdia set dy = 2 where user_id = $1`, [T])
    await setCls(T, 'mage')
    r = await call(T, 'dye_state', {}, BETA)
    ok(r.cls === 'mage' && r.code === 0 && r.dyes.knight[1] === 7, '換成法師：法師還沒染（代碼 0），騎士的配色還在', r)
    r = await call(T, 'dye_apply', { p_cls: 'mage', p_h: 8, p_o: 12 }, BETA)
    ok(r.ok && r.code === 8 * 16 + 12, '法師染最後一色（8／12）', r)
    await setCls(T, 'knight')
    r = await call(T, 'dye_state', {}, BETA)
    ok(r.code === 7 && r.dyes.mage[0] === 8 && (await rows(T)).length === 2, '換回騎士：騎士的配色自動回來，法師的也留著', r)
    // 恢復預設：免費
    const w0 = await tw(T)
    r = await call(T, 'dye_reset', { p_cls: 'knight' }, BETA)
    const w1 = await tw(T)
    ok(r.ok && r.code === 0 && r.tok === '' && !r.dyes.knight && r.dyes.mage && w1.dy === w0.dy && w1.n === w0.n, '恢復預設：騎士回到原色，不消耗也不退還，法師不受影響', r)
    r = await call(T, 'dye_reset', { p_cls: 'knight' }, BETA)
    ok(r.ok && r.code === 0, '再按一次恢復預設：沒有東西可清，照樣成功', r)
}

// ── 2. 開關與身分
{
    const P = await mk('player', { tdia: 5000 })
    let r = await call(P, 'dye_state', {}, BETA)
    ok(r.ok && r.on === false, 'Beta 站的一般帳號（開關 tester）：沒開放', r)
    for (const [f, a] of [['dye_buy', { p_n: 1 }], ['dye_apply', { p_cls: 'knight', p_h: 1, p_o: 1 }], ['dye_reset', { p_cls: 'knight' }]]) { r = await call(P, f, a, BETA); ok(!r.ok && r.reason === 'off', `一般帳號 ${f}：拒絕（off）`, r) }
    r = await call(T, 'dye_state', {}, PROD)
    ok(r.ok && r.on === false, '正式站（off）：測試帳號也沒開放', r)
    r = await call(T, 'dye_apply', { p_cls: 'knight', p_h: 1, p_o: 1, p_rev: (await sv(T)).rev }, PROD)
    ok(!r.ok && r.reason === 'off', '正式站（off）套用：拒絕', r)
    await db.query(`update public.profiles set banned = true where id = $1`, [P])
    r = await call(P, 'dye_apply', { p_cls: 'knight', p_h: 1, p_o: 1 }, BETA)
    ok(!r.ok && r.reason === 'banned', '停權帳號：拒絕', r)
    const anon = await rpc(null, 'dye_state', {}, BETA)
    ok(anon.status !== 200, '未登入：不能呼叫', anon.status)
    for (const [f, a] of [['_dye_code', { p_uid: T, p_env: 'beta', p_cls: 'knight' }], ['_dye_tok', { p_env: 'beta', p_name: 'x', p_cls: 'knight', p_code: 5, p_day: '2026-12-23' }], ['_dye_state', { p_uid: T }], ['_dye_on', { p_role: 'gm' }], ['_dye_mode', { p_env: 'beta' }]]) {
        const x = await rpc(T, f, a, BETA); ok(x.status !== 200, `內部函式 ${f}：用戶端不能呼叫`, x.status)
    }
    const tb = await db.query(`select has_table_privilege('authenticated', 'public.dyes', 'select') a, has_table_privilege('anon', 'public.dyes', 'select') b`)
    ok(!tb.rows[0].a && !tb.rows[0].b, 'dyes 表：用戶端不能直接讀寫')
}

// ── 3. 正式站開放之後：背包道具
{
    await cfg({ ...C0, on: { prod: 'all', beta: 'tester' } })
    const U = await mk('player', { dia: 800, bagDye: 2 })
    let r = await call(U, 'dye_state', {}, PROD)
    ok(r.ok && r.on && r.env === 'prod' && r.cur === 'dia' && r.have === null && r.bal === null, '正式站狀態：一般玩家開放、染色劑數背包', r)
    r = await call(U, 'dye_buy', { p_n: 1 }, PROD)
    ok(!r.ok && r.reason === 'shop' && +(await sv(U)).data.dia === 800, '正式站 dye_buy：拒絕（shop＝走道具商店），鑽石不動', r)
    const s0 = await sv(U)
    r = await call(U, 'dye_apply', { p_cls: 'knight', p_h: 4, p_o: 0, p_rev: s0.rev - 1 }, PROD)
    ok(!r.ok && r.reason === 'stale' && (await sv(U)).data.bag[3].n === 2 && !(await rows(U)).length, '存檔版本不對：拒絕（stale），不消耗', r)
    r = await call(U, 'dye_apply', { p_cls: 'knight', p_h: 4, p_o: 0 }, PROD)
    ok(!r.ok && r.reason === 'stale', '沒帶存檔版本：拒絕', r)
    r = await call(U, 'dye_apply', { p_cls: 'knight', p_h: 4, p_o: 0, p_rev: s0.rev }, PROD)
    let s1 = await sv(U)
    ok(r.ok && r.rev === s0.rev + 1 && s1.rev === s0.rev + 1 && s1.data.bag[3].n === 1 && r.data.bag[3].n === 1 && r.code === 64 && +s1.data.dia === 800, '正式站套用：背包的染色劑 2 → 1、存檔版本 +1、鑽石不動', { rev: r.rev, bag: s1.data.bag[3] })
    r = await call(U, 'dye_apply', { p_cls: 'knight', p_h: 4, p_o: 0, p_rev: s0.rev }, PROD)
    ok(!r.ok && r.reason === 'same' && (await sv(U)).data.bag[3].n === 1, '同一個請求重送：拒絕（same），不再消耗', r)
    r = await call(U, 'dye_apply', { p_cls: 'knight', p_h: 4, p_o: 9, p_rev: s1.rev }, PROD)
    s1 = await sv(U)
    ok(r.ok && s1.data.bag[3] === null && r.code === 73, '用掉最後一瓶：背包那一格清空', s1.data.bag[3])
    r = await call(U, 'dye_apply', { p_cls: 'knight', p_h: 1, p_o: 1, p_rev: s1.rev }, PROD)
    ok(!r.ok && r.reason === 'noitem' && (await rows(U))[0].o === 9, '沒有染色劑：拒絕（noitem）', r)
    // 用戶端自己把染色劑塞進存檔：save_put 不收（線上的嚴格模式 loot_strict = all）
    await db.query(`insert into public.game_config (k, v) values ('loot_strict', '"all"'::jsonb) on conflict (k) do update set v = excluded.v`)
    const fake = JSON.parse(JSON.stringify(s1.data)); fake.bag[5] = { k: 'dye', n: 50 }
    r = await call(U, 'save_put', { p_data: fake, p_rev: s1.rev }, PROD)
    const s2 = await sv(U)
    ok(!(s2.data.bag[5] && s2.data.bag[5].k === 'dye'), '用戶端上傳的存檔憑空多出染色劑：伺服器不收', { r: r && r.reason, slot: s2.data.bag[5] })
    // Beta 與正式站各記各的
    await db.query(`update public.profiles set role = 'tester' where id = $1`, [U])
    r = await call(U, 'dye_state', {}, BETA)
    ok(r.on && r.code === 0 && !r.dyes.knight, 'Beta 站看不到正式站的配色（各記各的）', r)
    ok((await rows(U)).length === 1 && (await rows(U))[0].env === 'prod', '正式站的配色記在 prod')
    await cfg(C0)
    r = await call(U, 'char_view', { p_name: (await q1(`select name from public.profiles where id = $1`, [U])).name }, PROD)
    ok(r.ok && r.dy === 0, '正式站關回 off：別人看到的代碼回到 0（資料保留）', { dy: r.dy })
}

// ── 4. 團本名單帶出配色（_raid_view 的 dy）
{
    const rv = await q1(`select pg_get_functiondef('public._raid_view(uuid, uuid)'::regprocedure) d`)
    ok(rv.d.includes(`'dy', public._dye_code(m.user_id, m.env, m.cls)`), '_raid_view：名單帶出 dy')
    const wj = await q1(`select pg_get_functiondef('public.wb_join()'::regprocedure) d`)
    ok(wj.d.includes(`'#' || dc`), 'wb_join：skin 後面接 #代碼')
}

// ── 5. 歷史演練（v1.22.3，2026-12-23）：舊版＋patch-dye.sql（套兩次）＝當時的新版；還原檔回到舊版。現在的升級路徑由 test-p0-upgrade.mjs 驗證
{
    const BASE = process.env.DYE_BASE || '1c9bd7c', REL = 'c3020ea'
    const root = new URL('../', import.meta.url), rd = (f) => fs.readFileSync(new URL(f, root), 'utf8')
    const old = execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
    const now = await boot({ sql: [execSync(`git show ${REL}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }), rd('supabase/loot.sql')] })
    const beta = fs.existsSync(new URL('supabase/loot-beta.sql', root)) ? [rd('supabase/loot-beta.sql')] : []
    const A = await boot({ sql: [old, rd('supabase/loot.sql'), ...beta] }), patch = rd('supabase/patch-dye.sql')
    const fnSig = async (d) => new Map((await d.query(`select p.oid::regprocedure::text s, md5(replace(p.prosrc, chr(13), '')) h, p.prosecdef, p.provolatile, coalesce(p.proconfig::text, '') c, coalesce(p.proacl::text, '') a
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows.map((r) => [r.s, JSON.stringify(r)]))
    const cols = async (d) => (await d.query(`select table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') x from information_schema.columns
        where table_schema = 'public' and table_name in ('dyes', 'soul_tdia') order by 1`)).rows.map((r) => r.x).join('\n')
    const O0 = await fnSig(A.db)
    await A.db.exec(patch); await A.db.exec(patch)
    const N = await fnSig(now.db), Pt = await fnSig(A.db)
    // 染色之後才加入的功能（競技場、稱號收藏，以及它改到的 gm_ops_set）不在這個更新檔的範圍內，由 test-pvp.mjs 檢查
    const later = /^(_?pvp_|_?title_|gm_pvp_|gm_title_|gm_ops_set\()/
    const diff = [...new Set([...N.keys(), ...Pt.keys()])].filter((k) => N.get(k) !== Pt.get(k) && !later.test(k))
    ok(diff.length === 0, `舊版＋patch-dye.sql 兩次＝當時的新版 schema.sql（${N.size} 個函式：內容、權限、security definer、search_path 都相同）`, diff)
    ok(await cols(A.db) === await cols(now.db), '欄位相同（dyes、soul_tdia）')
    const cv = await A.db.query(`select v from public.game_config where k = 'dye'`)
    ok(cv.rows.length === 1 && cv.rows[0].v.on.prod === 'off', '套用後的設定：正式站 off')
    await A.db.exec(rd('supabase/patch-dye-rollback.sql'))
    const R = await fnSig(A.db), back = [...new Set([...O0.keys(), ...R.keys()])].filter((k) => O0.get(k) !== R.get(k))
    ok(back.length === 0 && !(await A.db.query(`select 1 from public.game_config where k = 'dye'`)).rows.length, '還原檔：函式回到套用前（染色函式移除），設定移除', back)
}

// 正式開放／還原（release-dye.sql、release-dye-rollback.sql）：只動開關，可重複執行；還原後買不到、配色資料與染色劑都留著，重新開放原樣回來
{
    const rd = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'), on = async () => (await q1(`select v -> 'on' as o from public.game_config where k = 'dye'`)).o
    await cfg({ on: { prod: 'off', beta: 'tester' }, price: 500, nh: 8, no: 12 })
    const u = await mk('player', { dia: 2000 })
    const n0 = (await q1(`select count(*)::int n from public.dyes`)).n
    ok((await call(u, 'shop_buy', { p_k: 'dye', p_rev: (await sv(u)).rev, p_n: 1 }, PROD)).reason === 'off', '開放前：正式站買不到染色劑')
    await db.query(`update public.game_config set v = (v #- '{stack,dye}') #- '{shop,dia,dye}' where k = 'loot'`) // 線上目前的樣子：loot 設定還沒有染色劑
    const lootBefore = (await q1(`select md5(v::text) m from public.game_config where k = 'loot'`)).m
    await db.exec(rd('supabase/release-dye.sql')); await db.exec(rd('supabase/release-dye.sql'))
    const lk = await q1(`select v -> 'stack' ->> 'dye' s, v -> 'shop' -> 'dia' ->> 'dye' p, md5(((v #- '{stack,dye}') #- '{shop,dia,dye}')::text) m from public.game_config where k = 'loot'`)
    ok(lk.s === '99' && lk.p === '500' && lk.m === lootBefore, 'release-dye.sql：loot 設定只多了染色劑的兩個值，其他完全不變', lk)
    const o1 = await on(); ok(o1.prod === 'all' && o1.beta === 'tester', 'release-dye.sql 套兩次：正式站 all、Beta 維持 tester', o1)
    const b = await call(u, 'shop_buy', { p_k: 'dye', p_rev: (await sv(u)).rev, p_n: 1 }, PROD); ok(b.ok === true, '開放後：一般玩家買得到染色劑', b)
    const ap = await call(u, 'dye_apply', { p_cls: 'knight', p_h: 2, p_o: 3, p_rev: (await sv(u)).rev }, PROD); ok(ap.ok === true, '開放後：一般玩家可以染色', ap)
    await db.exec(rd('supabase/release-dye-rollback.sql')); await db.exec(rd('supabase/release-dye-rollback.sql'))
    const o2 = await on(); ok(o2.prod === 'off' && o2.beta === 'tester', '還原檔套兩次：正式站 off、Beta 不變', o2)
    ok((await call(u, 'shop_buy', { p_k: 'dye', p_rev: (await sv(u)).rev, p_n: 1 }, PROD)).reason === 'off', '還原後：買不到')
    ok((await q1(`select count(*)::int n from public.dyes`)).n === n0 + 1, '還原後：保存的配色還在')
    await db.exec(rd('supabase/release-dye.sql'))
    const st = await call(u, 'dye_state', {}, PROD); ok(st.on === true && st.dyes && st.dyes.knight && st.dyes.knight[0] === 2 && st.dyes.knight[1] === 3, '重新開放：配色原樣回來', st)
    await cfg({ on: { prod: 'off', beta: 'tester' }, price: 500, nh: 8, no: 12 })
}

// 用戶端橋接：raid.js／wb.js 透過 E.xxx 呼叫 game.js 提供的函式；少給一個，多人戰場一畫到隊友就出錯（318 的團本就是少了 dyeSet）
{
    const rd = (f) => fs.readFileSync(f, 'utf8'), G = rd('src/game.js')
    for (const [f, st] of [['src/raid.js', 'RAID = window.OLRaid({'], ['src/wb.js', 'WBOSS = window.OLWBoss({']]) {
        const i = G.indexOf(st), b = G.slice(i, G.indexOf('\n})', i))
        const used = [...new Set([...rd(f).matchAll(/\bE\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))]
        const miss = used.filter((u) => !new RegExp('(?<![\\w$.])' + u.replace(/\$/g, '\\$') + '(?![\\w$])').test(b))
        ok(i > 0 && miss.length === 0, `${f} 用到的 ${used.length} 個橋接函式 game.js 都有提供（含 dyeSet）`, miss)
    }
}

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
