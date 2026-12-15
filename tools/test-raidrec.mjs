// 團本招募訊息（團本 1.20）伺服器規則的自動測試（PGlite，schema.sql）
//   node tools/test-raidrec.mjs
// 驗證：最低用戶端版本（raid.cv，依站別）、發招募訊息的資格（隊長、公開、等待中、不是匹配、沒滿、沒被禁言、站別開關）、
//       防洗頻（同一房間間隔、同一人 10 分鐘上限）、廣播內容由伺服器決定且依站別隔離、狀態查詢（招募中／額滿／取消／已出發／解散）、
//       只查得到發過招募訊息的房間、權限、更新檔可重複執行與還原。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.227.0', OLDB = 'beta.226.0', PROD = 'prod.212.0' // v1.18.3：Beta 團本要求 227（封包簽章）
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const ep = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1
const mk = async (name, role, guest, cls = 'knight') => {
    const u = guest ? await anon() : await user(name + '@example.com')
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave({ ep: typeof ep === 'number' ? ep : 1 }), p_rev: 0 })
    await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(mkSave({ name, cls, ep: typeof ep === 'number' ? ep : 1 }))])
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role || 'tester'])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2) on conflict do nothing`, [u])
    return u
}
const A = await mk('甲隊長'), B = await mk('乙隊員', 'tester', true, 'mage'), C = await mk('丙'), D = await mk('丁'), E = await mk('戊'), P = await mk('一般玩家', 'player')
const posts = async () => (await db.query(`select * from public.world_bc where kind = 'raid' order by id`)).rows

// ── 1. 設定與最低版本 ──
let c0 = (await one(`select v from public.game_config where k = 'raid'`)).v
ok(c0.rec && c0.rec.on.prod === 'off' && c0.rec.on.beta === 'tester' && c0.rec.gap === 60 && c0.rec.max === 4 && c0.rec.win === 600, '預設：招募訊息正式站關閉、Beta 測試玩家；60 秒／10 分鐘 4 則', c0.rec)
ok(c0.cv && c0.cv.beta === 227 && c0.cv.prod === undefined, '最低用戶端版本只設定 Beta（227），正式站不限制', c0.cv)
let r = await call(A, 'raid_state', {}, OLDB)
ok(r.ok === false && r.reason === 'cv', 'Beta 舊版用戶端（212）：團本大廳回 cv', r)
r = await call(A, 'raid_state', {}, BETA); ok(r.ok && r.on, 'Beta 新版用戶端（227）：正常', r.reason)
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'raid'`) // 正式站團本已公開（v1.14.0）
r = await call(P, 'raid_state', {}, PROD); ok(r.ok && r.on, '正式站舊版用戶端（212）：不受影響', r.reason)
r = await call(P, 'raid_state', {}, 'garbage'); ok(r.ok && r.on, '沒有版本標頭（當成 prod.0）：正式站不受影響', r.reason)

// ── 2. 發招募訊息的資格 ──
r = await call(A, 'raid_rec_post'); ok(r.ok === false && r.reason === 'gone', '不在隊伍裡：gone', r)
r = await call(A, 'raid_create', { p_boss: 'gobking', p_pub: false }); const room = r.room
ok(room && room.lead, '甲建立隊伍（不公開）', r.reason)
r = await call(A, 'raid_rec_post'); ok(r.reason === 'priv', '不公開的隊伍：priv', r)
r = await call(B, 'raid_join', { p_room: null, p_code: room.code }); ok(r.ok, '乙用代碼加入')
await call(A, 'raid_set', { p_op: 'pub' })
r = await call(B, 'raid_rec_post'); ok(r.reason === 'lead', '隊員（不是隊長）：lead', r)
r = await call(A, 'raid_rec_post', {}, PROD); ok(r.ok === false, '正式站呼叫（找不到這一站的隊伍／招募關閉）不會發', r)
r = await call(A, 'raid_rec_post', {}, OLDB); ok(r.reason === 'cv', 'Beta 舊版用戶端不能發', r)
r = await call(A, 'raid_rec_post'); ok(r.ok && r.bc > 0 && r.gap === 60, '隊長、公開、等待中：發出招募訊息', r)
let ps = await posts(); const p0 = ps[0]
ok(ps.length === 1 && p0.env === 'beta' && p0.user_id === A && p0.data.room === room.id && p0.data.boss === 'gobking' && p0.data.cnt === 2 && p0.data.mx === 4 && p0.data.n === '甲隊長' && p0.data.c === 'knight' && 'v' in p0.data, '廣播內容由伺服器決定（房間、王、人數、名字、職業）、記在 Beta', p0)
r = await call(C, 'bc_list', { p_after: 0 }); ok(r.rows.some((x) => x.kind === 'raid' && x.d.room === room.id), 'Beta 的其他玩家讀得到招募訊息', r.rows)
r = await call(P, 'bc_list', { p_after: 0 }, PROD); ok(!r.rows.some((x) => x.kind === 'raid'), '正式站讀不到 Beta 的招募訊息', r.rows)

// ── 3. 防洗頻 ──
r = await call(A, 'raid_rec_post'); ok(r.ok === false && r.reason === 'wait' && r.wait > 50 && r.wait <= 60, '同一個房間 60 秒內不能再發', r)
const ago = (s) => db.query(`update public.world_bc set at = at - make_interval(secs => $1) where kind = 'raid'`, [s])
await ago(61); r = await call(A, 'raid_rec_post'); ok(r.ok && r.bc, '隔 60 秒以上可以再發', r)
await ago(61); r = await call(A, 'raid_rec_post'); ok(r.ok, '第 3 則')
await ago(61); r = await call(A, 'raid_rec_post'); ok(r.ok, '第 4 則')
await ago(61); r = await call(A, 'raid_rec_post'); ok(r.ok === false && r.reason === 'wait' && r.wait > 300, '10 分鐘內第 5 則：等最早那一則滿 10 分鐘', r)
ok((await posts()).length === 4, '只寫進 4 則')
await db.query(`update public.world_bc set at = at - interval '10 minutes' where kind = 'raid'`)
r = await call(A, 'raid_rec_post'); ok(r.ok, '超過 10 分鐘：額度恢復', r)
await db.query(`update public.world_bc set at = at - interval '11 minutes' where kind = 'raid'`)
await db.query(`insert into public.chat_bans (user_id, until, reason) values ($1, now() + interval '1 hour', 'test')`, [A])
r = await call(A, 'raid_rec_post'); ok(r.reason === 'mute', '被禁言：不能發招募訊息', r)
await db.query(`delete from public.chat_bans where user_id = $1`, [A])
r = await call(A, 'raid_rec_post'); ok(r.ok, '解除禁言後可以發', r)

// ── 4. 狀態查詢 ──
const st = async (uid, ids, cl = BETA) => { const x = await call(uid, 'raid_rec', { p_ids: ids }, cl); return x.ok ? Object.fromEntries(x.rows.map((o) => [o.id, o])) : x }
let s = await st(C, [room.id]); ok(s[room.id] && s[room.id].st === 'open' && s[room.id].n === 2 && s[room.id].mx === 4 && s[room.id].mem.length === 2 && s[room.id].mem[0][0] === '甲隊長' && s[room.id].mem[0][2] === true && s[room.id].mem[1][1] === 'mage', '招募中：人數、隊員（名字、職業、隊長）', s)
await call(C, 'raid_join', { p_room: room.id, p_code: null }); await call(D, 'raid_join', { p_room: room.id, p_code: null })
s = await st(E, [room.id]); ok(s[room.id].st === 'full' && s[room.id].n === 4, '四人：額滿', s[room.id])
await ago(61); r = await call(A, 'raid_rec_post'); ok(r.reason === 'full', '額滿的隊伍不能再發', r)
r = await call(E, 'raid_join', { p_room: room.id, p_code: null }); ok(r.reason === 'full', '額滿時加入被擋（沿用 raid_join）', r)
await call(D, 'raid_set', { p_op: 'leave' })
s = await st(E, [room.id]); ok(s[room.id].st === 'open' && s[room.id].n === 3, '有人離開：回到招募中', s[room.id])
await call(A, 'raid_set', { p_op: 'priv' })
s = await st(E, [room.id]); ok(s[room.id].st === 'priv' && s[room.id].mem.length === 3, '改為不公開：取消招募', s[room.id])
r = await call(E, 'raid_join', { p_room: room.id, p_code: null }); ok(r.reason === 'gone', '取消招募後從招募訊息加入被擋', r)
await call(A, 'raid_set', { p_op: 'pub' })
for (const u of [B, C]) await call(u, 'raid_set', { p_op: 'ready' })
r = await call(A, 'raid_start'); ok(r.ok && r.room.state === 'run', '開戰')
s = await st(E, [room.id]); ok(s[room.id].st === 'run' && s[room.id].mem.length === 0, '已出發（不再列隊員）', s[room.id])
r = await call(E, 'raid_join', { p_room: room.id, p_code: null }); ok(r.reason === 'gone', '已出發的隊伍加入被擋', r)
// 解散：隊長建立後全部離開
r = await call(E, 'raid_create', { p_boss: 'gobking', p_pub: true }); const room2 = r.room
await call(E, 'raid_rec_post'); s = await st(C, [room2.id]); ok(s[room2.id] && s[room2.id].st === 'open', '第二支隊伍招募中')
await db.query(`update public.raid_members set seen_at = now() - interval '30 seconds' where room = $1`, [room2.id])
s = await st(C, [room2.id]); ok(s[room2.id].st === 'gone', '隊長斷線超過 25 秒（還沒被清掉）：顯示已解散', s[room2.id])
await call(E, 'raid_set', { p_op: 'leave' })
s = await st(C, [room2.id]); ok(s[room2.id].st === 'gone', '隊長離開、房間關閉：已解散', s[room2.id])
// 沒發過招募訊息的房間、別站
r = await call(D, 'raid_create', { p_boss: 'gobking', p_pub: true }); const room3 = r.room
s = await st(C, [room3.id, room.id]); ok(!s[room3.id] && s[room.id], '沒發過招募訊息的房間查不到（不能拿房間編號亂查）', Object.keys(s))
s = await st(P, [room.id], PROD); ok(s && !s[room.id], '正式站查不到 Beta 的房間', s)
s = await st(C, Array(20).fill(room.id)); ok(Object.keys(s).length === 1, '一次最多查 12 間（重複的只回一次）')
await db.query(`update public.game_config set v = jsonb_set(v, '{rec,on,prod}', '"all"') where k = 'raid'`)
r = await call(P, 'raid_create', { p_boss: 'gobking', p_pub: true }, PROD); const room4 = r.room
r = await call(P, 'raid_rec_post', {}, PROD); ok(r.ok && (await one(`select env from public.world_bc where id = $1`, [r.bc])).env === 'prod', '正式站開放後：一般玩家（含訪客同規則）可以發，記在正式站', r)
r = await call(C, 'raid_rec', { p_ids: [room4.id] }); ok(r.ok && !r.rows.length, 'Beta 查不到正式站的房間', r)
r = await call(P, 'raid_rec', { p_ids: [room4.id] }, PROD); ok(r.ok && r.rows[0].st === 'open', '正式站查得到正式站的房間', r)

// ── 5. 權限 ──
r = await rpc(null, 'raid_rec_post', {}); ok(r.status !== 200, '未登入不能發')
r = await rpc(null, 'raid_rec', { p_ids: [room.id] }); ok(r.status !== 200, '未登入不能查')
r = await db.query(`select has_function_privilege('anon', 'public.raid_rec_post()', 'execute') a, has_function_privilege('authenticated', 'public.raid_rec(uuid[])', 'execute') b`)
ok(!r.rows[0].a && r.rows[0].b, '權限：只有登入的帳號', r.rows[0])

// ── 6. 更新檔與還原 ──
{
    const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n'), patch = fs.readFileSync(new URL('../supabase/patch-raidrec.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const a = schema.indexOf('-- @raidrec-begin'), z = schema.indexOf('-- @raidrec-end')
    ok(a > 0 && patch.includes(schema.slice(a, z + 15)), 'patch-raidrec.sql 含 schema.sql 的招募段落（gen-patch-raidrec.mjs）')
    const fdef = `select md5(string_agg(replace(pg_get_functiondef(p.oid), chr(13), ''), '' order by p.oid::regprocedure::text)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`
    const before = (await one(fdef)).h, cfg0 = (await one(`select v from public.game_config where k = 'raid'`)).v, bc0 = (await posts()).length
    const maint = fs.readFileSync(new URL('../supabase/patch-maint.sql', import.meta.url), 'utf8') // v1.18.2 停機維護改了團本段落的函式：正式資料庫依序執行
    const sec = fs.readFileSync(new URL('../supabase/patch-1183.sql', import.meta.url), 'utf8') // v1.18.3 安全稽核也改了團本段落的函式（_raid_view、raid_start、raid_end）
    const ops = fs.readFileSync(new URL('../supabase/patch-opsdata.sql', import.meta.url), 'utf8') // 營運數據接口 v1 改了 account_bootstrap、_asset_prune（patch-1183 會把它們寫回舊版）：接在最後
    const norw = fs.readFileSync(new URL('../supabase/patch-raidnorw.sql', import.meta.url), 'utf8') // 團本無獎勵參與（v3）又改了團本段落的函式：接在最後
    await db.exec(patch); await db.exec(maint); await db.exec(sec); await db.exec(ops); await db.exec(norw); await db.exec(patch); await db.exec(maint); await db.exec(sec); await db.exec(ops); await db.exec(norw)
    const cfg1 = (await one(`select v from public.game_config where k = 'raid'`)).v
    ok((await one(fdef)).h === before && JSON.stringify(cfg1) === JSON.stringify(cfg0) && (await posts()).length === bc0, '更新檔重複執行兩次：函式、設定（不覆蓋已調整的值）、資料都不變')
    const rb = fs.readFileSync(new URL('../supabase/patch-raidrec-rollback.sql', import.meta.url), 'utf8')
    await db.exec(rb); await db.exec(rb)
    const cfg2 = (await one(`select v from public.game_config where k = 'raid'`)).v
    ok(!(await one(`select to_regprocedure('public.raid_rec_post()') x`)).x && !(await one(`select to_regprocedure('public.raid_rec(uuid[])') x`)).x && !cfg2.rec && !cfg2.cv && cfg2.on && cfg2.boss && (await posts()).length === 0, '還原：移除兩個函式、設定的 rec／cv、招募訊息；團本設定其他部分不變', cfg2)
    r = await call(A, 'raid_state', {}, OLDB); ok(r.ok && r.on, '還原後舊版用戶端（212）照常使用團本大廳', r.reason)
    await db.exec(patch)
    ok((await one(`select to_regprocedure('public.raid_rec_post()') x`)).x && (await one(`select v -> 'rec' ->> 'gap' g from public.game_config where k = 'raid'`)).g === '60', '還原後可以再套用')
}
console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
