// 非同步 PVP 競技場＋通用稱號收藏（schema.sql 的 @title、@pvp）的伺服器測試：PGlite＋schema.sql＋loot.sql＋loot-beta.sql，只在記憶體，不連任何線上服務。
//   node tools/test-pvp.mjs
// 涵蓋：開關與站別（Beta／正式站各自一份排行榜）、角色（一般玩家／訪客／測試帳號／GM）、稱號（發放只發一次、限時與永久、佩戴、到期、展示憑證）、
//       戰鬥配置只讀伺服器資料、對手清單、次數（放棄不會還、台灣時間換日）、重送、不是自己的戰鬥、同時只有一場、驗證服務金鑰、結算只做一次、
//       名次在結算當下重新判斷、逾時、操作不合法、不同步與互刷的標記、回放（共用一份、頻率、到期、封存、總量上限）、
//       每週結算（只做一次、資格、Beta 不寄真的鑽石、正式站寄信、漏掉的週不補發、結算失敗不影響玩家）、單一操作權、權限、
//       舊版資料庫＋patch-pvp.sql 套兩次＝新版 schema.sql、還原檔、正式開放與還原。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { execSync } from 'node:child_process'

const { db, rpc, user, anon } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.330.1', PROD = 'prod.330.1'
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const qa = async (s, a = []) => (await db.query(s, a)).rows
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (U, fn, a = {}, ch = BETA, d) => { const r = await rpc(U.u, fn, a, ch, (d || U.d).sid, (d || U.d).ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, ...o })
await db.query(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"off","beta":"off"}}'::jsonb) on conflict (k) do update set v = excluded.v`)
await db.query(`insert into public.game_config (k, v) values ('spec', '{"key":"test-spec-key-0123456789"}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v`)
let nU = 0
const mk = async (role = 'tester', { guest = false, save = true, patch = null } = {}) => {
    const u = guest ? await anon() : await user(`pv${++nU}@example.test`), d = dev(), name = (guest ? 'Guest' : 'Pv') + (guest ? ++nU : nU)
    await rpc(u, 'account_bootstrap', {}, BETA, d.sid, d.ctx)
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, name])
    if (save) await rpc(u, 'save_put', { p_data: mkSave(), p_rev: 0 }, BETA, d.sid, d.ctx)
    if (patch) await db.query(`update public.saves set data = data || $2::jsonb where user_id = $1`, [u, JSON.stringify(patch)])
    return { u, d, name }
}
const pvpCfg = async (o) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'pvp'`, [JSON.stringify(o)])
const titleCfg = async (o) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'titles'`, [JSON.stringify(o)])
const mkKey = async (env, label) => { const k = 'olp_' + crypto.randomBytes(32).toString('base64url'); await db.query(`insert into public.pvp_keys (label, hash, env) values ($1, sha256(convert_to($2, 'UTF8')), $3)`, [label, k, env]); return k }
const svc = async (key, what, arg = {}) => { const r = await rpc(null, 'pvp_svc', { p_what: what, p_arg: arg }, null, null, null, key === null ? undefined : { 'x-ol-pvp-key': key }); return { st: r.status, ...r.body } }
const lad = (U, env = 'beta') => q1(`select * from public.pvp_ladder where env = $2 and user_id = $1`, [U.u, env])
const rk = async (U, env = 'beta') => ((await lad(U, env)) || {}).rk
const age = (U) => db.query(`update public.pvp_battles set t0 = t0 - interval '1 hour' where atk = $1 and st <> 'open'`, [U.u]) // 10 分鐘 12 場的上限：把這個帳號已經打完的場次往前挪
const newDay = (U) => db.query(`delete from public.pvp_day where user_id = $1`, [U.u])
const RES = (w, o = {}) => ({ w, t: 600, s: 30.5, ha: w ? 40 : 0, hd: w ? 0 : 55, why: 'ko', h: 'abc123', ...o })
let KB, KP
// 打完一場：開始 → 交操作紀錄 → 驗證服務結算
const fight = async (A, defName, { w = 1, bad = null, rep = 'REP:' + crypto.randomBytes(8).toString('hex'), claim, ch = BETA, settle = true, res } = {}) => {
    const key = 'k' + crypto.randomBytes(8).toString('hex')
    const s = await call(A, 'pvp_start', { p_name: defName, p_key: key }, ch); if (!s.ok) return { s, key }
    const sub = await call(A, 'pvp_submit', { p_id: s.id, p_inp: 'm1.2,3:d-4_5', p_claim: claim === undefined ? { w } : claim }, ch)
    const d = settle ? await svc(ch === BETA ? KB : KP, 'done', { id: s.id, res: res || RES(w), rep, bad }) : null
    return { s, sub, d, key, id: s.id }
}
const weekOf = async (off = 0) => (await q1(`select (public._raid_wk() + $1::int)::text d`, [off])).d

// ═════════════════════════ 一、稱號收藏 ═════════════════════════
{
    const T = await mk('tester'), T2 = await mk('tester'), P = await mk('player'), GM = await mk('gm')
    let r = await call(P, 'title_list', {}, PROD); ok(r.ok && r.on === false, '正式站預設關閉：一般玩家 on=false', r)
    r = await call(P, 'title_list', {}, BETA); ok(r.ok && r.on === false, 'Beta 只開放測試帳號：一般玩家送 Beta 標頭也是 on=false', r)
    r = await call(T, 'title_list', {}, PROD); ok(r.ok && r.on === false, '測試帳號在正式站（off）也看不到', r)
    r = await call(T, 'title_list'); ok(r.ok && r.on && r.own.length === 0 && r.wear === null && r.defs.pvp1 && r.defs.pvp1.n === '奧蘭德戰神' && r.defs.pvp5.c === '#8fe08a', '測試帳號在 Beta：收藏是空的、看得到稱號定義', r)
    const grant = async (U, env, code, days, ref) => (await q1(`select public._title_grant($1, $2, $3, $4, '測試來源', $5) g`, [U.u, env, code, days, ref])).g
    const own = (U, env, code) => q1(`select *, extract(epoch from exp_at - now()) / 86400 as left_d from public.title_owned where user_id = $1 and env = $2 and code = $3`, [U.u, env, code])
    ok(await grant(T, 'beta', 'pvp3', 7, 'r1') === true, '_title_grant：第一次發放')
    ok(await grant(T, 'beta', 'pvp3', 7, 'r1') === false, '同一個來源憑證再發一次：不重複（false）')
    let o = await own(T, 'beta', 'pvp3'); ok(o.n === 1 && o.left_d > 6.9 && o.left_d < 7.1 && (await qa(`select 1 from public.title_log where user_id = $1`, [T.u])).length === 1, '收藏 1 次、7 天後到期、取得紀錄 1 筆', { n: o.n, d: o.left_d })
    ok(await grant(T, 'beta', 'nope', 7, 'r2') === false && await grant(T, 'beta', 'pvp3', 7, '') === false && await grant(T, 'mars', 'pvp3', 7, 'r3') === false, '不在定義裡的代碼、沒有憑證、站別不對：不發')
    await db.query(`update public.title_owned set exp_at = now() + interval '2 days' where user_id = $1 and code = 'pvp3'`, [T.u])
    ok(await grant(T, 'beta', 'pvp3', 7, 'r4') === true, '再次取得同一個限時稱號（新的憑證）')
    o = await own(T, 'beta', 'pvp3'); ok(o.n === 2 && o.left_d > 6.9, '期限更新成新的、取得次數 2', { n: o.n, d: o.left_d })
    await db.query(`update public.title_owned set exp_at = now() + interval '30 days' where user_id = $1 and code = 'pvp3'`, [T.u])
    await grant(T, 'beta', 'pvp3', 7, 'r5'); o = await own(T, 'beta', 'pvp3'); ok(o.left_d > 29, '原本的期限比較晚：不會被縮短', o.left_d)
    ok(await grant(T, 'beta', 'pvp5', null, 'perm1') === true && (await own(T, 'beta', 'pvp5')).exp_at === null, '永久稱號：沒有期限')
    await grant(T, 'beta', 'pvp5', 7, 'perm2'); ok((await own(T, 'beta', 'pvp5')).exp_at === null, '永久的不會被限時的蓋回去')
    await grant(T, 'beta', 'pvp4', 7, 'x1'); await grant(T, 'beta', 'pvp4', 0, 'x2'); ok((await own(T, 'beta', 'pvp4')).exp_at === null, '限時的再拿到永久的：變永久')
    r = await call(T, 'title_list'); ok(r.own.length === 3 && r.own[0].c === 'pvp3' && r.own.every((x) => x.live) && r.own.find((x) => x.c === 'pvp5').exp === null && r.own[0].n === 3 && r.own[0].src === '測試來源', '收藏清單：依階級排序、有效、來源與次數', r.own)
    // 佩戴
    r = await call(T, 'title_wear', { p_code: 'pvp1' }); ok(r.ok === false && r.reason === 'none', '沒有的稱號不能佩戴', r)
    r = await call(T, 'title_wear', { p_code: 'pvp3' }); ok(r.ok && r.wear === 'pvp3', '佩戴 pvp3', r)
    r = await call(T, 'title_wear', { p_code: 'pvp5' }); ok(r.ok && r.wear === 'pvp5' && (await qa(`select 1 from public.title_worn where user_id = $1`, [T.u])).length === 1, '換成 pvp5：同一時間只有一個')
    r = await call(P, 'title_wear', { p_code: 'pvp5' }); ok(r.reason === 'off', '沒開放的人不能佩戴', r)
    r = await call(T, 'title_wear', { p_code: '' }); ok(r.ok && r.wear === null && (await call(T, 'title_list')).wear === null, '可以選擇不顯示稱號')
    await call(T, 'title_wear', { p_code: 'pvp3' })
    // 切換職業不影響
    await db.query(`update public.saves set data = data || '{"cls":"mage"}'::jsonb where user_id = $1`, [T.u])
    ok((await call(T, 'title_list')).wear === 'pvp3', '切換職業：佩戴的稱號不變（所有職業共用）')
    // 展示憑證
    const tk = await call(T, 'title_tok'); ok(tk.ok && tk.c === 'pvp3' && /^[0-9a-f]{16}$/.test(tk.tok), '展示憑證', tk)
    const show = async (U, q, ch = BETA) => call(U, 'title_show_ok', { p_q: q }, ch)
    r = await show(T2, [[T.name, 'pvp3', tk.tok], [T.name.toUpperCase(), 'pvp3', tk.tok], [T.name, 'pvp1', tk.tok], [T2.name, 'pvp3', tk.tok], [T.name, 'pvp3', '0'.repeat(16)], 'x']);
    ok(JSON.stringify(r) === '[true,true,false,false,false,false]', '核對：本人＋這個稱號＋憑證才成立（名稱不分大小寫）；換稱號、換名字、假憑證都不行', r)
    const yt = (await q1(`select public._title_tok('beta', $1, 'pvp3', (now() at time zone 'utc')::date - 1) t`, [T.name])).t, ot = (await q1(`select public._title_tok('beta', $1, 'pvp3', (now() at time zone 'utc')::date - 2) t`, [T.name])).t
    r = await show(P, [[T.name, 'pvp3', yt], [T.name, 'pvp3', ot]]); ok(JSON.stringify(r) === '[true,false]', '昨天的憑證還收、前天的不收（一般玩家也能核對）', r)
    ok(JSON.stringify(await show(T2, [[T.name, 'pvp3', tk.tok]], PROD)) === '[false]', '正式站（off）核對一律 false：Beta 的稱號不會出現在內測服')
    ok(JSON.stringify(await show(T2, Array(41).fill([T.name, 'pvp3', tk.tok]))) === '[]', '一次超過 40 筆不處理')
    await call(T, 'title_wear', { p_code: 'pvp5' }); ok(JSON.stringify(await show(T2, [[T.name, 'pvp3', tk.tok]])) === '[false]', '換了稱號：舊稱號的憑證立刻失效（伺服器看現在戴的是哪一個）')
    await call(T, 'title_wear', { p_code: 'pvp3' })
    // 到期：自動取消佩戴，收藏與紀錄保留；再次取得後可以再戴
    const nlog = (await qa(`select 1 from public.title_log where user_id = $1`, [T.u])).length
    await db.query(`update public.title_owned set exp_at = now() - interval '1 minute' where user_id = $1 and code = 'pvp3'`, [T.u])
    ok((await call(T, 'title_tok')).c === null && JSON.stringify(await show(T2, [[T.name, 'pvp3', tk.tok]])) === '[false]', '到期：憑證與核對立刻失效（不等清理）')
    r = await call(T, 'title_list'); const e3 = r.own.find((x) => x.c === 'pvp3')
    ok(r.wear === null && e3 && e3.live === false && e3.n === 3 && (await qa(`select 1 from public.title_worn where user_id = $1`, [T.u])).length === 0 && (await qa(`select 1 from public.title_log where user_id = $1`, [T.u])).length === nlog, '到期：自動取消佩戴，收藏（次數）與取得紀錄都保留', { wear: r.wear, e3 })
    r = await call(T, 'title_wear', { p_code: 'pvp3' }); ok(r.reason === 'exp', '到期的不能佩戴', r)
    await grant(T, 'beta', 'pvp3', 7, 'r9'); r = await call(T, 'title_wear', { p_code: 'pvp3' }); ok(r.ok && (await call(T, 'title_list')).own.find((x) => x.c === 'pvp3').live, '再次取得：期限更新，可以再戴')
    // 站別
    await titleCfg({ on: { prod: 'all', beta: 'tester' } })
    r = await call(T, 'title_list', {}, PROD); ok(r.on && r.own.length === 0 && r.wear === null, 'Beta 拿到的稱號不在正式站的收藏裡（各站各記各的）', r)
    r = await call(P, 'title_list', {}, PROD); ok(r.on && r.own.length === 0, '正式站全面開放：一般玩家看得到自己的收藏')
    await grant(P, 'prod', 'pvp2', 7, 'p1'); r = await call(P, 'title_wear', { p_code: 'pvp2' }, PROD); ok(r.ok, '一般玩家在正式站佩戴')
    const G = await mk('player', { guest: true }); await grant(G, 'prod', 'pvp2', 7, 'g1')
    r = await call(G, 'title_wear', { p_code: 'pvp2' }, PROD); ok(r.ok && (await call(G, 'title_tok', {}, PROD)).c === 'pvp2', '訪客帳號和一般帳號完全相同')
    // 定義被拿掉
    await db.query(`update public.game_config set v = v #- '{defs,pvp2}' where k = 'titles'`)
    ok((await call(P, 'title_tok', {}, PROD)).c === null && (await call(P, 'title_list', {}, PROD)).own.length === 0, '稱號定義被移除：不顯示（資料還在）')
    await db.query(`update public.game_config set v = jsonb_set(v, '{defs,pvp2}', '{"n":"不敗戰將","c":"#ff6a5a","t":4,"src":"競技場每週排名第 2～3 名"}') where k = 'titles'`)
    ok((await call(P, 'title_tok', {}, PROD)).c === 'pvp2', '定義回來：原樣顯示')
    await titleCfg({ on: { prod: 'off', beta: 'tester' } })
    // GM
    r = await call(T, 'gm_title_give', { p_name: T2.name, p_code: 'pvp1', p_days: 3, p_note: '測試發放' }); ok(r._err === 403, '不是 GM 不能發稱號', r)
    r = await call(T, 'gm_title_list', { p_name: T2.name }); ok(r._err === 403, '不是 GM 不能查別人的稱號', r)
    r = await call(GM, 'gm_title_give', { p_name: T2.name, p_code: 'nope', p_days: 3, p_note: '測試發放' }); ok(r.reason === 'code', 'GM：沒有這個稱號', r)
    r = await call(GM, 'gm_title_give', { p_name: '沒有這個人', p_code: 'pvp1', p_days: 3, p_note: '測試發放' }); ok(r.reason === 'none', 'GM：找不到玩家', r)
    r = await call(GM, 'gm_title_give', { p_name: T2.name, p_code: 'pvp1', p_days: 3, p_note: '' }); ok(r.reason === 'bad', 'GM：要填原因', r)
    r = await call(GM, 'gm_title_give', { p_name: T2.name, p_code: 'pvp1', p_days: 3, p_note: '測試發放' }); ok(r.ok && r.env === 'beta' && r.exp, 'GM 發稱號（記在 GM 所在的站）', r)
    ok((await qa(`select 1 from public.audit_log where action = 'title_give' and target = $1`, [T2.u])).length === 1, 'GM 發稱號有稽核紀錄')
    r = await call(GM, 'gm_title_list', { p_name: T2.name }); ok(r.ok && r.own.length === 1 && r.own[0].c === 'pvp1' && r.log.length === 1 && r.log[0].ref.startsWith('gm:'), 'GM 查詢玩家的稱號', r)
    ok((await rpc(null, 'title_list', {})).status !== 200 && (await rpc(null, 'title_wear', { p_code: 'pvp1' })).status !== 200, '沒登入不能用')
    ok(!JSON.stringify(await call(T, 'title_list')).includes(T.u) && !Object.keys((await q1(`select data from public.saves where user_id = $1`, [T.u])).data).some((k) => /title/i.test(k)), '回應裡沒有帳號編號；存檔裡沒有稱號（不帶屬性、不進存檔）')
}

// ═════════════════════════ 二、競技場：開關、站別、角色 ═════════════════════════
KB = await mkKey('beta', 'test-beta'); KP = await mkKey('prod', 'test-prod')
const T = []; for (let i = 0; i < 8; i++) T.push(await mk('tester'))
const GM = await mk('gm'), PL = await mk('player')
{
    let r = await call(PL, 'pvp_state'); ok(r.ok && r.on === false, 'Beta 只開放測試帳號：一般玩家 on=false', r)
    r = await call(T[0], 'pvp_state', {}, PROD); ok(r.ok && r.on === false, '正式站預設關閉（同一個資料庫的內測服不受影響）', r)
    r = await call(PL, 'pvp_start', { p_name: T[0].name, p_key: 'abcdefgh1' }); ok(r.reason === 'off', '沒開放：不能開始挑戰', r)
    for (const f of [['pvp_board', {}], ['pvp_list', { p_kind: 'pub' }], ['pvp_replay', { p_id: crypto.randomUUID() }], ['pvp_result', { p_id: crypto.randomUUID() }]]) { r = await call(PL, f[0], f[1]); ok(r.ok === false && r.reason === 'off', `沒開放：${f[0]} 回 off`, r) }
    await pvpCfg({ cv: { prod: 0, beta: 999999 } }); r = await call(T[0], 'pvp_state'); ok(r.ok === false && r.reason === 'cv', '舊版頁面（低於 pvp.cv）：請更新', r)
    ok((await qa(`select 1 from public.pvp_ladder`)).length === 0, '被擋下的請求沒有副作用（沒有人進排行榜）')
    await pvpCfg({ cv: { prod: 0, beta: 0 } })
    for (let i = 0; i < 8; i++) { r = await call(T[i], 'pvp_state'); if (!(r.ok && r.on && r.me && r.me.rk === i + 1)) ok(false, `第 ${i + 1} 位進排行榜`, r) }
    ok(r.me.rk === 8 && r.me.best === 8 && r.me.left === 5 && r.me.day === 5 && r.me.wkn === 0 && r.me.minw === 5 && r.staff === false && r.open === null && r.cfg.tmax === 60 && r.cfg.grace === 45, '新玩家從最後一名開始；每日 5 次', r.me)
    ok(JSON.stringify(r.tg.map((x) => x.rk)) === '[7,6,5,4,3]' && r.tg[0].n === T[6].name && r.tg[0].c === 'knight' && r.tg[0].lv === 1 && r.tg[0].dy === 0 && r.tg[0].sk === '', '對手清單：前方 5 個名次（由近到遠），帶名稱、職業、等級、外觀', r.tg)
    ok(r.top.length === 3 && r.top[0].rk === 1 && r.top[0].n === T[0].name && r.wk.rw.length === 5 && r.wk.rw[0][2] === 'pvp1' && r.wk.tdays === 7, '前三名與每週獎勵表', r.top)
    const end = await q1(`select to_char($1::timestamptz at time zone 'Asia/Taipei', 'D HH24:MI:SS') x, $1::timestamptz > now() as fut, $1::timestamptz < now() + interval '7 days 1 minute' as soon`, [r.wk.end])
    ok(end.x === '2 00:00:00' && end.fut && end.soon, '下次結算＝下週一 00:00（台灣時間）', end)
    ok(!JSON.stringify(r).includes(T[6].u) && !JSON.stringify(r).includes(T[7].u), '狀態回應沒有任何帳號編號')
    r = await call(T[7], 'pvp_state'); ok(r.me.rk === 8 && (await qa(`select 1 from public.pvp_ladder where env = 'beta'`)).length === 8, '再呼叫一次：不會重複加入')
    r = await call(T[2], 'pvp_state'); ok(JSON.stringify(r.tg.map((x) => x.rk)) === '[2,1]', '第 3 名：只有 2 位對手')
    r = await call(T[0], 'pvp_state'); ok(r.tg.length === 0, '第 1 名：沒有對手')
    r = await call(T[0], 'pvp_board'); ok(r.ok && r.total === 8 && r.rows.length === 8 && r.rows[0].rk === 1 && r.rows[7].n === T[7].name && r.rows[0].w === 0 && r.rows[0].champ === 0 && !JSON.stringify(r).includes(T[0].u), '排行榜：依名次、沒有帳號編號', r.rows[0])
    r = await call(T[0], 'pvp_board', { p_off: 5 }); ok(r.rows.length === 3 && r.rows[0].rk === 6, '排行榜翻頁')
    r = await call(T[0], 'pvp_board', {}, PROD); ok(r.reason === 'off', '正式站看不到 Beta 的排行榜')
    // 沒有角色的帳號
    const NS = await mk('tester', { save: false }); r = await call(NS, 'pvp_state'); ok(r.ok && r.on && r.me === null && r.tg.length === 0, '還沒有存檔的帳號：看得到，但不進排行榜', r)
    r = await call(NS, 'pvp_start', { p_name: T[0].name, p_key: 'abcdefgh1' }); ok(r.reason === 'join', '不在排行榜上不能挑戰', r)
    // 個別暫停（營運管理中心）
    r = await call(GM, 'gm_ops_set', { p_site: 'beta', p_mode: 'normal', p_pause: ['pvp'], p_msg: '', p_reason: '測試暫停競技場' }); ok(r.ok, 'GM 可以個別暫停競技場（pvp 在可暫停的名單裡）', r)
    r = await call(T[7], 'pvp_state'); ok(r.ok === false && r.reason === 'ops', '暫停中：狀態回 ops', r)
    r = await call(T[7], 'pvp_start', { p_name: T[6].name, p_key: 'abcdefgh1' }); ok(r.reason === 'ops', '暫停中：不能開始挑戰', r)
    r = await call(GM, 'gm_ops_set', { p_site: 'beta', p_mode: 'normal', p_pause: [], p_msg: '', p_reason: '測試恢復競技場' }); ok(r.ok, '恢復')
}

// ═════════════════════════ 三、戰鬥配置（只讀伺服器資料） ═════════════════════════
{
    const kw = Object.keys(CFG.items).find((k) => CFG.items[k].c === 'knight' && CFG.items[k].w === 1 && !CFG.items[k].a), mw = Object.keys(CFG.items).find((k) => CFG.items[k].c === 'mage' && CFG.items[k].w === 1 && !CFG.items[k].a)
    const hd = Object.keys(CFG.items).find((k) => !CFG.items[k].c && /head/.test(k)), nodes = Object.keys(CFG.job.nodes.knight), mx = CFG.job.max
    const snap = async (U, env = 'beta') => (await q1(`select public._pvp_snap($1, $2) s`, [U.u, env])).s
    const E = await mk('tester', { save: false }); let s = await snap(E)
    ok(s.n === E.name && s.c === 'knight' && s.lv === 1 && JSON.stringify(s.eq) === '{}' && s.job.knight.lv === 1 && JSON.stringify(s.job.knight.n) === '{}' && s.job.knight.load === null && JSON.stringify(s.un) === '[]' && s.soul === null, '沒有存檔：仍然是合法的配置（Lv 1、沒有裝備）', s)
    const A = await mk('tester', { patch: { cls: 'knight', gold: 99999, eq: { weapon: { k: kw, u: 7, e: 25 }, hand: { k: mw, u: 8, e: 3 }, head: { k: hd, u: 9, e: 2.7 }, body: { k: 'no_such_item', u: 10, e: 1 }, ring1: 'junk', tail: { k: hd, u: 11 } },
        job: { knight: { lv: 30, xp: 5, xv: 2, n: { [nodes[0]]: 1, [nodes[1]]: 99, bogus: 3, [nodes[2]]: 0 }, load: [nodes[0], 'BAD KEY', nodes[1], 5] } }, set: { soul: 'slime' } } })
    await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, 'slime', 'beta'), ($1, 'goblin', 'beta'), ($1, 'skel', 'prod')`, [A.u])
    s = await snap(A)
    ok(JSON.stringify(s.eq.weapon) === JSON.stringify([kw, 20]) && JSON.stringify(s.eq.head) === JSON.stringify([hd, 2]) && !s.eq.hand && !s.eq.body && !s.eq.ring1 && !s.eq.tail, '裝備：強化等級夾在範圍內；別的職業的武器、不存在的道具、不認得的欄位都不算', s.eq)
    ok(s.job.knight.lv === 30 && s.job.knight.n[nodes[0]] === 1 && s.job.knight.n[nodes[1]] === CFG.job.nodes.knight[nodes[1]][0] && !('bogus' in s.job.knight.n) && !(nodes[2] in s.job.knight.n) && JSON.stringify(s.job.knight.load) === JSON.stringify([nodes[0], nodes[1]]), '技能：節點等級夾在上限內、不存在的節點不算、攜帶技能只留合法的代碼', s.job.knight)
    ok(JSON.stringify(s.un) === '["goblin","slime"]' && s.soul === 'slime' && JSON.stringify((await snap(A, 'prod')).un) === '["skel"]' && (await snap(A, 'prod')).soul === null, '魂魄：只算這一站收服的')
    const js = JSON.stringify(s); ok(!js.includes(A.u) && !/"u":/.test(js) && Object.keys(s).sort().join() === 'c,dy,eq,job,lv,n,sk,soul,un', '配置裡沒有帳號編號、金幣、背包、資產識別碼', js.slice(0, 200))
    // 進階職業：沒有資格＝一轉職業；有資格＝進階職業，路線上的職業都帶
    await db.query(`update public.saves set data = data || '{"cls":"paladin"}'::jsonb where user_id = $1`, [A.u]); s = await snap(A)
    ok(s.c === 'knight' && Object.keys(s.job).join() === 'knight', '存檔寫著進階職業但一轉還沒滿級：當成一轉職業', { c: s.c, job: Object.keys(s.job) })
    await db.query(`update public.saves set data = jsonb_set(jsonb_set(data, '{job,knight,lv}', $2::text::jsonb), '{job,paladin}', '{"lv":12,"xp":0,"xv":2,"n":{},"load":null}') where user_id = $1`, [A.u, mx]); s = await snap(A)
    ok(s.c === 'paladin' && s.lv === 12 && Object.keys(s.job).join() === 'knight,paladin' && s.job.knight.lv === mx && JSON.stringify(s.eq.weapon) === JSON.stringify([kw, 20]), '一轉滿級：進階職業（沿用一轉的武器），配置帶一轉與二轉的技能', { c: s.c, lv: s.lv, job: Object.keys(s.job) })
    await db.query(`update public.saves set data = data || '{"cls":"DROP TABLE"}'::jsonb where user_id = $1`, [A.u]); ok((await snap(A)).c === 'knight', '不認得的職業：knight')
    const C1 = (await q1(`select public._pvp_card($1, 'beta') c`, [A.u])).c; ok(C1.n === A.name && C1.c === 'knight' && Object.keys(C1).sort().join() === 'c,dy,lv,n,sk', '名片只有 名稱／職業／等級／外觀／染色', C1)
}

// ═════════════════════════ 四、挑戰流程與防濫用（Beta） ═════════════════════════
const A = T[7]
let B1, W_SC = false
{
    let r = await call(A, 'pvp_start', { p_name: T[6].name, p_key: 'short' }); ok(r.reason === 'bad', '重送識別碼格式不對', r)
    r = await call(A, 'pvp_start', { p_name: T[0].name, p_key: 'abcdefgh1' }); ok(r.reason === 'gone', '不在對手清單裡的人（第 1 名）不能挑戰', r)
    r = await call(A, 'pvp_start', { p_name: A.name, p_key: 'abcdefgh1' }); ok(r.reason === 'self', '不能挑戰自己', r)
    r = await call(A, 'pvp_start', { p_name: '沒有這個人', p_key: 'abcdefgh1' }); ok(r.reason === 'gone', '找不到對手', r)
    ok((await qa(`select 1 from public.pvp_battles`)).length === 0 && (await qa(`select 1 from public.pvp_day`)).length === 0, '被拒絕的請求不扣次數、不建立戰鬥')
    const sv0 = await q1(`select md5(data::text) m, rev from public.saves where user_id = $1`, [T[6].u])
    await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"all"}') where k = 'tf'`) // 魂魄附體（PLAN-011）：招魂系統與 'tf'.pvp 都對這一站開放時，開場資料帶 sc
    r = await call(A, 'pvp_start', { p_name: T[6].name.toLowerCase(), p_key: 'key-00000001' }); B1 = r
    ok(r.init.sc && r.init.sc.r['3'] === 0.15 && r.init.sc.r['4'] === 0.23 && r.init.sc.reso === 2 && r.init.sc.resoT === 4, '魂魄附體開放的站：開場資料帶 sc（靈魂追擊比例與共鳴）', r.init.sc)
    await db.query(`update public.game_config set v = jsonb_set(v, '{pvp,beta}', '"off"') where k = 'tf'`); W_SC = true // 之後的場次都不帶 sc（最後一起驗）
    ok(r.ok && r.again === false && r.left === 4 && Number.isSafeInteger(r.seed) && r.seed > 0 && r.init.v === 1 && r.init.tmax === 60 && typeof r.init.bal === 'object' && r.init.a.n === A.name && r.init.a.rk === 8 && r.init.d.n === T[6].name && r.init.d.rk === 7 && r.init.a.job.knight && r.init.d.eq, '開始挑戰：伺服器發出種子與雙方配置，扣 1 次', { left: r.left, seed: r.seed })
    ok(!JSON.stringify(r).includes(T[6].u) && !JSON.stringify(r).includes(A.u), '開場資料沒有帳號編號')
    const sv1 = await q1(`select md5(data::text) m, rev from public.saves where user_id = $1`, [T[6].u]); ok(sv0.m === sv1.m && sv0.rev === sv1.rev, '防守方的存檔完全沒動')
    r = await call(A, 'pvp_start', { p_name: T[6].name, p_key: 'key-00000001' }); ok(r.ok && r.again === true && r.id === B1.id && r.seed === B1.seed && r.left === 4, '同一個識別碼重送：拿回同一場，不多扣', { again: r.again, left: r.left })
    r = await call(A, 'pvp_start', { p_name: T[5].name, p_key: 'key-00000002' }); ok(r.reason === 'busy' && r.id === B1.id, '還有一場進行中：不能再開', r)
    r = await call(A, 'pvp_state'); ok(r.open && r.open.id === B1.id && r.open.seed === B1.seed && r.open.key === 'key-00000001' && r.open.init.d.n === T[6].name && r.me.left === 4 && r.me.wkn === 1, '重新整理後：狀態帶出進行中的那一場', r.open && r.open.id)
    // 換裝備不影響這一場
    await db.query(`update public.saves set data = data || '{"cls":"mage"}'::jsonb where user_id = $1`, [T[6].u])
    ok((await q1(`select init -> 'd' ->> 'c' c from public.pvp_battles where id = $1`, [B1.id])).c === 'knight', '開場後防守方換職業：這一場的配置不變')
    await db.query(`update public.saves set data = data || '{"cls":"knight"}'::jsonb where user_id = $1`, [T[6].u])
    // 交操作紀錄
    r = await call(T[5], 'pvp_submit', { p_id: B1.id, p_inp: 'm1', p_claim: { w: 1 } }); ok(r.reason === 'none', '不是自己的戰鬥不能交', r)
    r = await call(T[6], 'pvp_submit', { p_id: B1.id, p_inp: 'm1', p_claim: { w: 0 } }); ok(r.reason === 'none', '防守方也不能交', r)
    r = await call(A, 'pvp_submit', { p_id: B1.id, p_inp: 'm1;drop table', p_claim: { w: 1 } }); ok(r.reason === 'bad', '操作紀錄有不允許的字元', r)
    r = await call(A, 'pvp_submit', { p_id: B1.id, p_inp: 'a'.repeat(20001), p_claim: { w: 1 } }); ok(r.reason === 'bad', '操作紀錄太長', r)
    ok((await q1(`select st from public.pvp_battles where id = $1`, [B1.id])).st === 'open', '格式不對的不改變狀態')
    r = await call(A, 'pvp_result', { p_id: B1.id }); ok(r.ok && r.st === 'open' && r.mine === 'atk' && r.win === null, '發起的人隨時可以看自己的戰鬥', r.st)
    r = await call(T[5], 'pvp_result', { p_id: B1.id }); ok(r.reason === 'none', '還沒結算：其他人看不到', r)
    r = await call(T[5], 'pvp_replay', { p_id: B1.id }); ok(r.reason === 'none', '還沒結算：沒有回放', r)
    r = await call(A, 'pvp_submit', { p_id: B1.id, p_inp: 'm1.2,3:d-4_5', p_claim: { w: 1, t: 600 } }); ok(r.ok && r.st === 'sub', '交出操作紀錄', r)
    r = await call(A, 'pvp_submit', { p_id: B1.id, p_inp: 'zzz', p_claim: { w: 0 } }); ok(r.ok && r.dup && r.st === 'sub' && (await q1(`select inp from public.pvp_battles where id = $1`, [B1.id])).inp === 'm1.2,3:d-4_5', '再交一次：不改任何東西', r)
    r = await call(A, 'pvp_state'); ok(r.open === null, '交出後沒有進行中的戰鬥')
    r = await call(T[6], 'pvp_result', { p_id: B1.id }); ok(r.ok && r.st === 'sub' && r.mine === 'def', '防守方看得到')
    r = await call(A, 'pvp_list', { p_kind: 'atk' }); ok(r.ok && r.rows.length === 1 && r.rows[0].st === 'sub' && r.rows[0].win === null, '我的挑戰：含等待驗證的', r.rows)
    r = await call(T[6], 'pvp_list', { p_kind: 'def' }); ok(r.rows.length === 0, '我的防守：只列已結算的')
    r = await call(T[5], 'pvp_list', { p_kind: 'pub' }); ok(r.rows.length === 0, '公開戰報：只列通過驗證的')
    // 驗證服務
    ok((await svc(null, 'next')).st === 401 && (await svc('olp_' + 'A'.repeat(43), 'next')).st === 401 && (await svc('olw_' + KB.slice(4), 'next')).st === 401, '沒有金鑰／錯的金鑰 → 401')
    const pr = await rpc(A.u, 'pvp_svc', { p_what: 'next', p_arg: {} }, BETA, A.d.sid, A.d.ctx, { 'x-ol-pvp-key': KB }); ok(pr.status === 403, '登入的玩家不能呼叫驗證接口（就算拿到金鑰）', pr.status)
    let s = await svc(KB, 'ping'); ok(s.ok && s.env === 'beta', '金鑰決定站別', s)
    s = await svc(KP, 'next'); ok(s.ok && s.jobs.length === 0, '正式站的金鑰拿不到 Beta 的戰鬥', s)
    s = await svc(KB, 'next'); ok(s.ok && s.jobs.length === 1 && s.jobs[0].id === B1.id && s.jobs[0].seed === B1.seed && s.jobs[0].inp === 'm1.2,3:d-4_5' && s.jobs[0].init.a.n === A.name && typeof s.jobs[0].el === 'number' && s.jobs[0].tries === 1, '驗證服務取得工作：種子、配置、操作紀錄、經過秒數', s.jobs[0] && { el: s.jobs[0].el })
    s = await svc(KB, 'next'); ok(s.jobs.length === 0, '10 秒內不重複交出同一場')
    await db.query(`update public.pvp_battles set try_at = now() - interval '11 seconds' where id = $1`, [B1.id]); s = await svc(KB, 'next'); ok(s.jobs.length === 1 && s.jobs[0].tries === 2, '沒有交回結果：之後再給一次')
    ok((await svc(KP, 'done', { id: B1.id, res: RES(1) })).reason === 'none', '別的站的金鑰不能結算這一場')
    ok((await svc(KB, 'done', { id: B1.id, res: { w: 2 } })).reason === 'bad' && (await svc(KB, 'done', { id: B1.id, res: 'x' })).reason === 'bad' && (await svc(KB, 'done', { id: 'zz' })).reason === 'none' && (await q1(`select st from public.pvp_battles where id = $1`, [B1.id])).st === 'sub', '結果格式不對：不結算')
    await db.query(`update public.pvp_keys set revoked_at = now() where label = 'test-beta'`); ok((await svc(KB, 'next')).st === 401, '撤銷的金鑰 → 401'); await db.query(`update public.pvp_keys set revoked_at = null where label = 'test-beta'`)
    s = await svc(KB, 'done', { id: B1.id, res: RES(1, { junk: 'x'.repeat(10) }), rep: 'REPLAY-DATA-1' }); ok(s.ok && s.win === true && s.sw === true && s.ark1 === 7 && s.drk1 === 8, '結算：挑戰成功，交換名次', s)
    let a = await lad(A), d = await lad(T[6]); ok(a.rk === 7 && a.best === 7 && a.w === 1 && a.l === 0 && d.rk === 8 && d.best === 7 && d.dl === 1 && d.dw === 0, '排行榜：名次互換、歷史最高、勝敗紀錄', { a, d })
    s = await svc(KB, 'done', { id: B1.id, res: RES(0), rep: 'OTHER' }); ok(s.ok && s.dup === true, '結算重送：dup')
    a = await lad(A); ok(a.rk === 7 && a.w === 1 && a.l === 0 && (await q1(`select data from public.pvp_replays where battle = $1`, [B1.id])).data === 'REPLAY-DATA-1', '重送沒有改變名次、戰績與回放')
    const bt = await q1(`select * from public.pvp_battles where id = $1`, [B1.id]); ok(bt.st === 'done' && bt.win === true && bt.vok === true && bt.ark1 === 7 && bt.drk1 === 8 && bt.inp === null && bt.flag === null && bt.res.w === 1 && bt.res.s === 30.5 && bt.res.h === 'abc123', '戰鬥紀錄：已結算、驗證通過；操作紀錄不留（回放就是紀錄）', { st: bt.st, res: bt.res })
    // 公開戰報與回放
    r = await call(T[5], 'pvp_result', { p_id: B1.id }); ok(r.ok && r.st === 'done' && r.win === true && r.sw === true && r.mine === null && r.t === 30.5 && r.rep === true, '已結算：任何人都能看結果', r)
    r = await call(T[5], 'pvp_list', { p_kind: 'pub' }); ok(r.ok && r.rows.length === 1 && r.rows[0].id === B1.id && r.rows[0].an === A.name && r.rows[0].dn === T[6].name && r.rows[0].ark === 8 && r.rows[0].drk === 7 && r.rows[0].sw && r.rows[0].rep && r.more === false && !JSON.stringify(r).includes(A.u) && !JSON.stringify(r).includes(T[6].u), '公開戰報：雙方名稱、職業、名次、勝負；沒有帳號編號', r.rows[0])
    r = await call(T[6], 'pvp_list', { p_kind: 'def' }); ok(r.rows.length === 1 && r.rows[0].win === true, '我的防守紀錄')
    r = await call(T[5], 'pvp_list', { p_kind: 'xxx' }); ok(r.reason === 'bad', '戰報種類不對')
    r = await call(T[5], 'pvp_replay', { p_id: B1.id }); ok(r.ok && r.data === 'REPLAY-DATA-1' && r.bytes === 13 && r.meta.an === A.name && r.meta.win === true && r.meta.v === 1 && !JSON.stringify(r).includes(A.u), '任何登入玩家都能取回放（不限攻守雙方）', r.meta)
    r = await call(T[5], 'pvp_replay', { p_id: B1.id }, PROD); ok(r.reason === 'off', '正式站拿不到 Beta 的回放', r)
    for (let i = 0; i < 10; i++) r = await call(T[5], 'pvp_replay', { p_id: B1.id }); ok(r.ok, '一分鐘內第 12 次：還可以')
    r = await call(T[5], 'pvp_replay', { p_id: B1.id }); ok(r.reason === 'slow', '第 13 次：太頻繁（slow）', r)
    await db.query(`update public.pvp_rl set w = now() - interval '61 seconds' where user_id = $1`, [T[5].u]); r = await call(T[5], 'pvp_replay', { p_id: B1.id }); ok(r.ok, '過了一分鐘：恢復')
    for (let i = 0; i < 40; i++) r = await call(T[4], 'pvp_board'); ok(r.ok, '排行榜一分鐘 40 次以內'); r = await call(T[4], 'pvp_list', { p_kind: 'pub' }); ok(r.reason === 'slow', '排行榜／戰報查太快：slow')
}
// 放棄、逾時、次數、換日
{
    await newDay(A); await age(A)
    let r = await call(A, 'pvp_start', { p_name: T[5].name, p_key: 'key-abandon-1' }); const id = r.id; ok(r.ok && r.left === 4, '開始第二場')
    const l0 = await lad(A), d0 = await lad(T[5])
    await db.query(`update public.pvp_battles set t0 = now() - interval '104 seconds' where id = $1`, [id]); r = await call(A, 'pvp_state'); ok(r.open && r.open.id === id, '期限內（tmax＋grace＝105 秒）還算進行中')
    await db.query(`update public.pvp_battles set t0 = now() - interval '106 seconds' where id = $1`, [id])
    r = await call(A, 'pvp_state'); const l1 = await lad(A), d1 = await lad(T[5])
    ok(r.open === null && r.me.left === 4 && l1.l === l0.l + 1 && l1.rk === l0.rk && d1.dw === d0.dw + 1 && d1.rk === d0.rk, '放棄（沒交操作紀錄）：逾時落敗，次數不會還，名次不動', { left: r.me.left, l: l1.l })
    const b = await q1(`select st, win, res, vok from public.pvp_battles where id = $1`, [id]); ok(b.st === 'done' && b.win === false && b.res.why === 'timeout' && b.vok === false, '逾時的戰鬥：落敗、不列入公開戰報', b)
    r = await call(A, 'pvp_submit', { p_id: id, p_inp: 'm1', p_claim: { w: 1 } }); ok(r.ok && r.dup && r.st === 'done' && (await lad(A)).l === l1.l, '逾時後才交：不改結果')
    r = await call(T[6], 'pvp_list', { p_kind: 'pub' }); ok(r.rows.every((x) => x.id !== id), '公開戰報沒有逾時的那一場')
    // 太晚交
    r = await call(A, 'pvp_start', { p_name: T[5].name, p_key: 'key-late-0001' }); const id2 = r.id; ok(r.ok && r.left === 3, '第三場')
    await db.query(`update public.pvp_battles set t0 = now() - interval '110 seconds' where id = $1`, [id2])
    r = await call(A, 'pvp_submit', { p_id: id2, p_inp: 'm1', p_claim: { w: 1 } }); ok(r.ok && r.late === true && r.st === 'done' && (await q1(`select win from public.pvp_battles where id = $1`, [id2])).win === false, '超過期限才交：逾時落敗', r)
    ok((await svc(KB, 'done', { id: id2, res: RES(1) })).dup === true && (await lad(A)).w === 1, '逾時的戰鬥不能再被結算成勝利')
    // 服務順手結掉別人逾時的
    r = await call(T[4], 'pvp_start', { p_name: T[3].name, p_key: 'key-other-001' }); await db.query(`update public.pvp_battles set t0 = now() - interval '140 seconds' where id = $1`, [r.id]); await svc(KB, 'next')
    ok((await q1(`select st from public.pvp_battles where id = $1`, [r.id])).st === 'done', '驗證服務取工作時順手結掉逾時的戰鬥')
    // 用完次數
    let f = await fight(A, T[5].name, { w: 0 }); ok(f.d.ok && f.d.win === false && f.d.sw === false && (await rk(A)) === 7, '挑戰失敗：名次不變', f.d)
    f = await fight(A, T[5].name, { w: 0 }); ok(f.s.ok && f.s.left === 1, '第四場，剩 1 次')
    f = await fight(A, T[5].name, { w: 0 }); ok(f.s.ok && f.s.left === 0, '第五場，剩 0 次')
    f = await fight(A, T[5].name); ok(f.s.reason === 'left', '今天的次數用完了', f.s)
    r = await call(A, 'pvp_state'); ok(r.me.left === 0 && r.me.wkn === 6, '狀態：剩 0 次；這一週發起 6 次', r.me)
    r = await call(A, 'pvp_test_reset'); ok(r.ok && r.left === 5, 'Beta：測試用的次數重置', r)
    r = await call(A, 'pvp_state'); ok(r.me.left === 5 && r.me.wkn === 6 && (await rk(A)) === 7, '重置只歸零今天的次數：名次與每週場次不變', r.me)
    await db.query(`insert into public.pvp_day (env, user_id, day, n) values ('beta', $1, public._today(), 5) on conflict (env, user_id, day) do update set n = 5`, [A.u])
    await db.query(`update public.pvp_day set day = to_char((now() at time zone 'Asia/Taipei')::date - 1, 'YYYY-MM-DD') where user_id = $1`, [A.u])
    r = await call(A, 'pvp_state'); ok(r.me.left === 5, '台灣時間換日：次數恢復', r.me.left)
    // 開場頻率上限
    await pvpCfg({ day: 100 }); await db.query(`update public.pvp_battles set t0 = now() - interval '1 minute' where atk = $1`, [A.u])
    const nb = (await qa(`select 1 from public.pvp_battles where atk = $1`, [A.u])).length; for (let i = nb; i < 12; i++) { f = await fight(A, T[5].name, { w: 0 }); if (!f.s.ok) ok(false, '頻率上限前應該能開場', f.s) }
    f = await fight(A, T[5].name); ok(f.s.reason === 'slow' && (await qa(`select 1 from public.asset_flags where user_id = $1 and kind = 'pvp_rate'`, [A.u])).length === 1, '10 分鐘 12 場的上限：第 13 場 slow，留下異常紀錄', f.s)
    await pvpCfg({ day: 5 }); await age(A); await newDay(A)
}
// 名次在結算當下重新判斷
{
    for (const u of T) { await age(u); await newDay(u) }
    const order = async () => (await qa(`select p.name from public.pvp_ladder l join public.profiles p on p.id = l.user_id where l.env = 'beta' order by l.rk`)).map((x) => x.name)
    const by = async (i) => { const nm = (await order())[i - 1]; return T.find((x) => x.name === nm) }
    const X = await by(6), Y = await by(5), D = await by(3)
    // X（6）與 Y（5）都打贏 D（3）：先結算的 X 換到第 3 名，D 掉到第 6 名；Y 結算時已經在 D 前面 → 不交換
    const fx = await fight(X, D.name, { settle: false }), fy = await fight(Y, D.name, { settle: false })
    let s = await svc(KB, 'done', { id: fx.id, res: RES(1), rep: 'RX' }); ok(s.sw && s.ark1 === 3 && s.drk1 === 6, '兩個人打同一位防守方：先結算的換到名次', s)
    s = await svc(KB, 'done', { id: fy.id, res: RES(1), rep: 'RY' }); ok(s.ok && s.win && s.sw === false && (await rk(Y)) === 5 && (await rk(D)) === 6 && (await rk(X)) === 3 && (await lad(Y)).w >= 1, '後結算的那一個：對手已經掉到他後面，勝場照算但不交換', s)
    const ranks = (await qa(`select rk from public.pvp_ladder where env = 'beta' order by rk`)).map((x) => x.rk); ok(JSON.stringify(ranks) === JSON.stringify(ranks.map((_, i) => i + 1)), '名次仍然是 1～N、沒有重複', ranks)
    // 防守方在這期間往上爬：挑戰者拿到的是對手「現在」的名次
    for (const u of T) { await age(u) }
    const X2 = await by(7), D2 = await by(4), U3 = await by(3)
    const f2 = await fight(X2, D2.name, { settle: false }); ok(f2.s.ok && f2.s.init.d.rk === 4, 'X2（第 7 名）挑戰第 4 名', f2.s.reason)
    const f3 = await fight(D2, U3.name); ok(f3.d.sw && (await rk(D2)) === 3, '期間防守方自己打贏第 3 名，升到第 3 名')
    s = await svc(KB, 'done', { id: f2.id, res: RES(1), rep: 'R2' }); ok(s.sw && s.ark1 === 3 && s.drk1 === 7 && (await rk(X2)) === 3 && (await rk(D2)) === 7, '結算時用對手現在的名次（第 3 名）交換，不是開場時的第 4 名', s)
    const b2 = await q1(`select ark, drk, ark1, drk1 from public.pvp_battles where id = $1`, [f2.id]); ok(b2.ark === 7 && b2.drk === 4 && b2.ark1 === 3 && b2.drk1 === 7, '戰報同時留下開場時與結算後的名次', b2)
}
// 操作不合法、不同步、回放過大、驗證一直失敗、互刷
{
    for (const u of T) { await age(u); await newDay(u) }
    const order = async () => (await qa(`select p.name from public.pvp_ladder l join public.profiles p on p.id = l.user_id where l.env = 'beta' order by l.rk`)).map((x) => x.name)
    const by = async (i) => { const nm = (await order())[i - 1]; return T.find((x) => x.name === nm) }
    const X = await by(8), D = await by(7), l0 = await lad(X)
    let f = await fight(X, D.name, { w: 1, bad: 'speed', claim: { w: 1 } }); const bb = await q1(`select * from public.pvp_battles where id = $1`, [f.id])
    ok(f.d.ok && f.d.win === false && f.d.sw === false && (await rk(X)) === 8 && (await lad(X)).l === l0.l + 1 && bb.vok === false && bb.flag === 'speed' && bb.res.w === 0 && bb.res.why === 'bad' && bb.inp !== null, '操作不合法（超速）：就算重演是贏也判落敗，留下操作紀錄當證據', { d: f.d, flag: bb.flag })
    ok((await qa(`select 1 from public.asset_flags where user_id = $1 and kind = 'pvp_bad'`, [X.u])).length === 1, '異常紀錄 pvp_bad')
    ok((await call(D, 'pvp_list', { p_kind: 'pub' })).rows.every((x) => x.id !== f.id) && (await call(X, 'pvp_list', { p_kind: 'atk' })).rows.some((x) => x.id === f.id && x.why === 'bad'), '沒通過驗證的不列入公開戰報；發起的人看得到原因')
    f = await fight(X, D.name, { w: 1, claim: { w: 0 } }); const bd = await q1(`select * from public.pvp_battles where id = $1`, [f.id])
    ok(f.d.win && f.d.sw && bd.flag === 'desync' && bd.vok && bd.inp !== null && (await qa(`select 1 from public.asset_flags where user_id = $1 and kind = 'pvp_desync'`, [X.u])).length === 1, '用戶端自己算的勝負和重演不同：以重演為準，標記不同步（不處分）', { flag: bd.flag })
    f = await fight(D, X.name, { w: 1, claim: null, rep: 'x'.repeat(96 * 1024 + 1) }); const bg = await q1(`select flag, st, win from public.pvp_battles where id = $1`, [f.id])
    ok(f.d.ok && f.d.sw && bg.st === 'done' && bg.flag === 'big' && (await qa(`select 1 from public.pvp_replays where battle = $1`, [f.id])).length === 0 && (await call(X, 'pvp_replay', { p_id: f.id })).reason === 'gone', '回放超過單份上限：不存（勝負照常結算）', bg)
    // 驗證一直失敗 → 作廢
    const l1 = await lad(X); f = await fight(X, D.name, { settle: false }); await db.query(`update public.pvp_battles set tries = 20, try_at = null where id = $1`, [f.id])
    const ev0 = (await qa(`select 1 from public.ops_events where dkey like 'pvp_verify:beta:%'`)).length
    let s = await svc(KB, 'next'); const bv = await q1(`select st, flag from public.pvp_battles where id = $1`, [f.id]), l2 = await lad(X)
    ok(s.jobs.every((j) => j.id !== f.id) && bv.st === 'void' && bv.flag === 'verify' && l2.l === l1.l && l2.w === l1.w && (await qa(`select 1 from public.ops_events where dkey like 'pvp_verify:beta:%'`)).length === ev0 + 1, '給了 20 次都沒有結果：作廢（不算落敗），通知營運', bv)
    ok((await svc(KB, 'done', { id: f.id, res: RES(1) })).dup === true && (await call(X, 'pvp_state')).me.left === 5 - 3, '作廢的戰鬥不能再結算；次數不退')
    // 同一對 24 小時內贏 3 次以上
    for (const u of T) { await age(u); await newDay(u) }
    const P1 = await by(8), P2 = await by(7)
    for (let i = 0; i < 3; i++) { await fight(P1, P2.name); await newDay(P2); await age(P2); await fight(P2, P1.name); await age(P1) }
    ok((await qa(`select 1 from public.asset_flags where kind = 'pvp_pair' and user_id in ($1, $2)`, [P1.u, P2.u])).length >= 1, '同一對互相輪流贏：標記 pvp_pair（只記錄）')
    ok((await q1(`select count(*)::int c from public.profiles where banned`)).c === 0, '所有異常都只記錄，沒有任何帳號被自動停權')
}
// 停權、改名
{
    for (const u of T) { await age(u); await newDay(u) }
    const order = async () => (await qa(`select l.user_id from public.pvp_ladder l where l.env = 'beta' order by l.rk`)).map((x) => T.find((t) => t.u === x.user_id))
    let O = await order(); const X = O[7], Bn = O[6]
    await db.query(`update public.profiles set banned = true where id = $1`, [Bn.u])
    let r = await call(X, 'pvp_state'); ok(JSON.stringify(r.tg.map((x) => x.rk)) === '[6,5,4,3,2]' && r.tg.every((x) => x.n !== Bn.name), '停權的人不會出現在對手清單（往前遞補）', r.tg.map((x) => x.rk))
    r = await call(X, 'pvp_start', { p_name: Bn.name, p_key: 'key-banned-01' }); ok(r.reason === 'gone', '不能挑戰停權的人', r)
    r = await call(X, 'pvp_board'); ok(r.total === 7 && r.rows.every((x) => x.n !== Bn.name), '排行榜不列停權的人')
    ok((await call(Bn, 'pvp_state')).reason === 'banned' && (await call(Bn, 'pvp_start', { p_name: O[5].name, p_key: 'key-banned-02' })).reason === 'banned' && (await rk(Bn)) === 7, '停權的人不能用競技場；名次保留（由 GM 處理）')
    // 停權的挑戰者在結算前被停權：不交換
    const f = await fight(X, O[5].name, { settle: false }); await db.query(`update public.profiles set banned = true where id = $1`, [X.u])
    let s = await svc(KB, 'done', { id: f.id, res: RES(1), rep: 'RB' }); ok(s.ok && s.sw === false && (await rk(X)) === 8, '結算前挑戰者被停權：不交換名次', s)
    await db.query(`update public.profiles set banned = false where id = $1`, [X.u])
    // GM 把占著名次的帳號移到最後
    r = await call(X, 'gm_pvp_drop', { p_env: 'beta', p_name: Bn.name, p_reason: '停權帳號占著名次' }); ok(r._err === 403, '不是 GM 不能移動名次')
    r = await call(GM, 'gm_pvp_drop', { p_env: 'beta', p_name: Bn.name, p_reason: '停權帳號占著名次' }); ok(r.ok && r.from === 7 && r.to === 8 && (await rk(Bn)) === 8 && (await rk(X)) === 7, 'GM 把停權帳號移到最後一名，後面的人各往前一名', r)
    ok((await qa(`select 1 from public.audit_log where action = 'pvp_drop'`)).length === 1, '有稽核紀錄')
    await db.query(`update public.profiles set banned = false where id = $1`, [Bn.u])
    // 改名：戰報是當時的名字，排行榜是現在的名字
    const old = A.name; await db.query(`update public.profiles set name = '改名後的勇者' where id = $1`, [A.u]); A.name = '改名後的勇者'
    r = await call(T[5], 'pvp_result', { p_id: B1.id }); ok(r.an === old, '戰報保留當時的名稱')
    r = await call(T[3], 'pvp_board'); ok(r.rows.some((x) => x.n === '改名後的勇者') && r.rows.every((x) => x.n !== old), '排行榜顯示現在的名稱')
}
// 單一操作權
{
    for (const u of T) { await age(u); await newDay(u) }
    await db.query(`update public.game_config set v = '{"on":{"prod":"off","beta":"all"}}'::jsonb where k = 'seat'`)
    const X = T[0], d1 = dev(), d2 = dev(), mv = (r) => r._err === 400 && r.message === 'moved'
    const O = (await qa(`select l.user_id, l.rk from public.pvp_ladder l where l.env = 'beta' order by l.rk`)); const xr = O.find((x) => x.user_id === X.u).rk
    const tgt = T.find((t) => t.u === O[xr >= 2 ? xr - 2 : 1].user_id), me = xr >= 2 ? X : T.find((t) => t.u === O[1].user_id), you = xr >= 2 ? tgt : T.find((t) => t.u === O[0].user_id)
    await call(me, 'seat_claim', {}, BETA, d1)
    let r = await call(me, 'pvp_start', { p_name: you.name, p_key: 'key-seat-0001' }, BETA, d1); ok(r.ok, '裝置 1 持有操作權：開始挑戰', r)
    const sg = (await q1(`select sg from public.pvp_battles where id = $1`, [r.id])).sg; ok(Number(sg) >= 1, '戰鬥記下開場時的操作權世代', sg)
    await call(me, 'seat_claim', {}, BETA, d2)
    ok(mv(await call(me, 'pvp_submit', { p_id: r.id, p_inp: 'm1', p_claim: { w: 1 } }, BETA, d1)) && mv(await call(me, 'pvp_state', {}, BETA, d1)) && mv(await call(me, 'pvp_start', { p_name: you.name, p_key: 'key-seat-0002' }, BETA, d1)) && mv(await call(me, 'title_wear', { p_code: '' }, BETA, d1)), '被別的裝置取代：舊裝置的挑戰、交付、狀態、佩戴稱號都被拒（moved）')
    ok((await call(me, 'pvp_state', {}, BETA, d2)).open.id === r.id, '新裝置看得到進行中的那一場')
    ok((await call(me, 'pvp_board', {}, BETA, d1)).ok && (await call(me, 'title_list', {}, BETA, d1)).ok, '唯讀查詢不受影響')
    await db.query(`update public.game_config set v = '{"on":{"prod":"off","beta":"off"}}'::jsonb where k = 'seat'`)
    await db.query(`update public.pvp_battles set t0 = now() - interval '200 seconds' where st = 'open'`); await svc(KB, 'next')
}
// 停機維護：已經開始的一場照樣能交（和副本結算相同）
{
    for (const u of T) { await age(u); await newDay(u) }
    const O = (await qa(`select l.user_id from public.pvp_ladder l where l.env = 'beta' order by l.rk`)).map((x) => T.find((t) => t.u === x.user_id)), X = O[7], D = O[6]
    let r = await call(X, 'pvp_start', { p_name: D.name, p_key: 'key-pause-001' }); ok(r.ok, '開始一場')
    await call(GM, 'gm_ops_set', { p_site: 'beta', p_mode: 'normal', p_pause: ['pvp'], p_msg: '', p_reason: '測試暫停競技場' })
    const s = await call(X, 'pvp_submit', { p_id: r.id, p_inp: 'm1', p_claim: { w: 1 } }); ok(s.ok && s.st === 'sub', '競技場暫停中：已經開始的那一場照樣能交', s)
    ok((await svc(KB, 'done', { id: r.id, res: RES(1), rep: 'RP' })).ok, '照樣結算')
    await call(GM, 'gm_ops_set', { p_site: 'beta', p_mode: 'normal', p_pause: [], p_msg: '', p_reason: '測試恢復競技場' })
}

// ═════════════════════════ 五、每週結算（Beta：測試錢包，不寄真的鑽石） ═════════════════════════
{
    const prev = await weekOf(-7), cur = await weekOf(0)
    ok((await qa(`select 1 from public.pvp_weeks where env = 'beta' and wk = $1`, [prev])).length === 1 && (await qa(`select 1 from public.pvp_week_rw`)).length === 0, '上一週（功能開放前）已經記為結算過、沒有人領獎（沒有人達到門檻）')
    ok((await qa(`select 1 from public.pvp_wk where wk = $1 and env = 'beta'`, [cur])).length >= 4, '這一週的挑戰次數記在這一週')
    await db.query(`delete from public.pvp_weeks where true`)
    const O = (await qa(`select l.user_id from public.pvp_ladder l where l.env = 'beta' order by l.rk`)).map((x) => T.find((t) => t.u === x.user_id))
    const setWk = (U, k) => db.query(`insert into public.pvp_wk (env, user_id, wk, n) values ('beta', $1, $2, $3) on conflict (env, user_id, wk) do update set n = excluded.n`, [U.u, prev, k])
    await setWk(O[0], 5); await setWk(O[1], 4); await setWk(O[2], 9); await setWk(O[3], 6); await db.query(`update public.profiles set banned = true where id = $1`, [O[2].u])
    const mails0 = (await q1(`select count(*)::int c from public.mails`)).c, td0 = Number(((await q1(`select n from public.soul_tdia where user_id = $1`, [O[0].u])) || { n: 0 }).n), sv0 = await q1(`select md5(data::text) m from public.saves where user_id = $1`, [O[0].u])
    let r = await call(GM, 'gm_pvp_week', { p_env: 'beta', p_wk: prev }); ok(r.ok && r.dry && r.done === null && r.rows.length === 2 && r.rows[0].rk === 1 && r.rows[0].code === 'pvp1' && r.rows[0].dia === 3000 && r.rows[1].rk === 4 && r.rows[1].code === 'pvp3' && r.rows[1].dia === 1000, 'GM 試算：誰會拿到什麼（不寫入）', r.rows)
    ok((await qa(`select 1 from public.pvp_weeks`)).length === 0, '試算沒有寫入')
    r = await call(O[7], 'pvp_state'); ok(r.ok, '跨週後第一個動作觸發結算')
    const wk = await qa(`select * from public.pvp_weeks where env = 'beta'`), rw = await qa(`select * from public.pvp_week_rw where env = 'beta' order by rk`)
    ok(wk.length === 1 && wk[0].n === 2 && rw.length === 2 && rw[0].user_id === O[0].u && rw[0].code === 'pvp1' && rw[0].dia === 3000 && rw[0].mail_id === null && rw[1].user_id === O[3].u && rw[1].dia === 1000, '結算：第 1 名與第 4 名領獎；次數不夠的第 2 名、停權的第 3 名沒有', rw.map((x) => [x.rk, x.code, x.dia]))
    ok((await q1(`select count(*)::int c from public.mails`)).c === mails0 && Number((await q1(`select n from public.soul_tdia where user_id = $1`, [O[0].u])).n) === td0 + 3000 && (await q1(`select md5(data::text) m from public.saves where user_id = $1`, [O[0].u])).m === sv0.m, 'Beta：鑽石只進測試錢包，不寄信、不動存檔')
    const to = await q1(`select *, extract(epoch from exp_at - now()) / 86400 d from public.title_owned where user_id = $1 and env = 'beta' and code = 'pvp1'`, [O[0].u])
    ok(to && to.d > 6.9 && to.d < 7.1 && to.src === '競技場每週排名第 1 名' && (await lad(O[0])).champ === 1 && (await lad(O[3])).champ === 0, '稱號入收藏（7 天）、第 1 名的冠軍次數 +1', to && to.d)
    ok((await qa(`select 1 from public.title_owned where user_id in ($1, $2)`, [O[1].u, O[2].u])).length === 0, '沒資格的人沒有稱號')
    ok((await q1(`select coalesce(sum(v), 0)::int v from public.econ_daily where env = 'beta' and m = 'tdia_in:pvp'`)).v === 4000 && (await qa(`select 1 from public.audit_log where action = 'pvp_week' and detail ->> 'n' = '2' and detail ->> 'cur' = 'tdia'`)).length === 1, '經濟統計記成測試貨幣（Beta）；有稽核紀錄')
    // 只做一次
    for (let i = 0; i < 3; i++) await call(O[6], 'pvp_state'); await db.query(`select public._pvp_cron()`); await db.query(`select public._pvp_tick('beta')`)
    r = (await q1(`select public._pvp_week_settle('beta', $1::date) r`, [prev])).r
    ok(r.dup === true && (await qa(`select 1 from public.pvp_week_rw`)).length === 2 && Number((await q1(`select n from public.soul_tdia where user_id = $1`, [O[0].u])).n) === td0 + 3000 && (await lad(O[0])).champ === 1 && (await q1(`select n from public.title_owned where user_id = $1 and code = 'pvp1'`, [O[0].u])).n === 1, '再觸發很多次（玩家動作、排程、直接呼叫）：一週只結算一次、獎勵不重複')
    r = await call(GM, 'gm_pvp_week', { p_env: 'beta', p_wk: prev, p_dry: false }); ok(r.ok && r.dup === true, 'GM 手動執行已結算的週：dup', r)
    r = await call(GM, 'gm_pvp_week', { p_env: 'beta', p_wk: cur, p_dry: false }); ok(r.reason === 'bad', '還沒結束的這一週不能結算', r)
    r = await call(GM, 'gm_pvp_week', { p_env: 'beta', p_wk: await weekOf(-6), p_dry: false }); ok(r.reason === 'bad', '不是週一的日期不收')
    r = await call(O[0], 'gm_pvp_week', { p_env: 'beta', p_wk: prev }); ok(r._err === 403, '不是 GM 不能用')
    r = await call(GM, 'gm_pvp_week', { p_env: 'beta', p_wk: prev }); ok(r.done && r.done.n === 2 && r.paid.length === 2 && r.paid[0].dia === 3000, 'GM 查詢已結算的週：看得到發了什麼', r.paid)
    // 主鍵保護：就算結算紀錄被刪、重新結算，同一個帳號同一期也只領一次
    await db.query(`delete from public.pvp_weeks where true`); await db.query(`select public._pvp_tick('beta')`)
    ok((await qa(`select 1 from public.pvp_week_rw`)).length === 2 && Number((await q1(`select n from public.soul_tdia where user_id = $1`, [O[0].u])).n) === td0 + 3000 && (await lad(O[0])).champ === 1, '同一期同一個帳號只領一次（pvp_week_rw 主鍵＋稱號憑證）')
    // 漏掉好幾週：只結算剛結束的那一週，更早的記 missed、不補發
    await db.query(`delete from public.pvp_weeks where true`); await db.query(`delete from public.pvp_week_rw where true`)
    await db.query(`insert into public.pvp_weeks (env, wk) values ('beta', $1::date - 21)`, [prev]); await db.query(`select public._pvp_tick('beta')`)
    const ws = await qa(`select (wk - $1::date) off, n, note from public.pvp_weeks where env = 'beta' order by wk`, [prev])
    ok(JSON.stringify(ws.map((x) => [x.off, x.note])) === '[[-21,null],[-14,"missed"],[-7,"missed"],[0,null]]' && (await qa(`select 1 from public.pvp_week_rw where wk <> $1`, [prev])).length === 0, '超過一週沒有結算：更早的週記為 missed、不補發', ws)
    ok(Number((await q1(`select n from public.soul_tdia where user_id = $1`, [O[0].u])).n) === td0 + 6000, '（這次是刪了領獎紀錄重新結算，所以測試錢包多一份——正式流程不會刪領獎紀錄）')
    // 功能關閉時不結算；結算失敗不影響玩家
    await db.query(`delete from public.pvp_weeks where true`); await pvpCfg({ on: { prod: 'off', beta: 'off' } }); await db.query(`select public._pvp_cron()`)
    ok((await qa(`select 1 from public.pvp_weeks`)).length === 0, '功能關閉：不結算')
    await pvpCfg({ on: { prod: 'off', beta: 'tester' }, rw: [['x', 'y', 'pvp1', 5]] })
    r = await call(O[7], 'pvp_state'); ok(r.ok && r.on && (await qa(`select 1 from public.pvp_weeks`)).length === 0 && (await qa(`select 1 from public.ops_events where dkey = $1`, ['pvp_week:beta:' + prev])).length === 1, '獎勵表格式錯誤：結算失敗整段復原、進事件中心，玩家的請求照常', { ok: r.ok })
    await pvpCfg({ rw: [[1, 1, 'pvp1', 3000], [2, 3, 'pvp2', 2000], [4, 10, 'pvp3', 1000], [11, 30, 'pvp4', 500], [31, 100, 'pvp5', 200]] })
    await call(O[7], 'pvp_state'); ok((await qa(`select 1 from public.pvp_weeks where wk = $1`, [prev])).length === 1, '設定修好後：下一個動作補結算')
    await db.query(`update public.profiles set banned = false where id = $1`, [O[2].u])
    // 佩戴每週稱號（端到端）
    r = await call(O[0], 'title_wear', { p_code: 'pvp1' }); ok(r.ok && (await call(O[0], 'title_tok')).c === 'pvp1', '領到的每週稱號可以佩戴')
}

// ═════════════════════════ 六、正式站（一般玩家與訪客；測試帳號不上榜；寄真的獎勵信） ═════════════════════════
{
    await pvpCfg({ on: { prod: 'all', beta: 'tester' } }); await titleCfg({ on: { prod: 'all', beta: 'tester' } })
    // 對手清單的範圍（大排行榜）：200 人，第 200 名、pct 10% → 範圍 20，平均取 5 位
    await db.query(`insert into auth.users (email) select 'bulk' || g || '@example.test' from generate_series(1, 200) g`)
    await db.query(`insert into public.profiles (id, role, name) select id, 'player', 'Bulk' || substr(email, 5, position('@' in email) - 5) from auth.users where email like 'bulk%'`)
    await db.query(`insert into public.saves (user_id, data) select id, '{"cls":"knight"}'::jsonb from auth.users where email like 'bulk%'`)
    await db.query(`insert into public.pvp_ladder (env, user_id, rk, best) select 'prod', p.id, substr(p.name, 5)::int, substr(p.name, 5)::int from public.profiles p where p.name like 'Bulk%'`)
    const tg = async (i) => (await qa(`select t_rk from public._pvp_targets('prod', (select id from public.profiles where name = $1)) order by t_rk desc`, ['Bulk' + i])).map((x) => x.t_rk)
    ok(JSON.stringify(await tg(200)) === '[199,195,190,185,180]', '第 200 名：前方 10%（20 名）平均取 5 位，一定包含前一名', await tg(200))
    ok(JSON.stringify(await tg(100)) === '[99,97,95,93,90]' && JSON.stringify(await tg(50)) === '[49,48,47,46,45]' && JSON.stringify(await tg(3)) === '[2,1]' && (await tg(1)).length === 0, '第 100／50／3／1 名的對手範圍', [await tg(100), await tg(50)])
    await db.query(`update public.profiles set banned = true where name in ('Bulk199', 'Bulk190')`); ok(JSON.stringify(await tg(200)) === '[198,194,188,183,178]', '停權的人不占對手名額（往前遞補）', await tg(200))
    const bd = (await q1(`select public.pvp_board(150) b from (select set_config('request.jwt.sub', (select id::text from public.profiles where name = 'Bulk1'), true)) s`)).b; ok(bd.total === 198 && bd.rows.length === 48 && bd.rows[0].rk === 151, '排行榜一頁 50 筆、可以翻頁', { t: bd.total, n: bd.rows.length })
    await db.query(`delete from public.pvp_ladder where env = 'prod'`); await db.query(`delete from auth.users where email like 'bulk%'`)
    // 一般玩家＋訪客
    const P = []; for (let i = 0; i < 5; i++) P.push(await mk('player', { guest: i === 2 }))
    let r
    for (let i = 0; i < 5; i++) { r = await call(P[i], 'pvp_state', {}, PROD); if (!(r.ok && r.on && r.me && r.me.rk === i + 1)) ok(false, '正式站一般玩家進排行榜', r) }
    ok((await q1(`select public._is_guest($1) g`, [P[2].u])).g === true && (await rk(P[2], 'prod')) === 3, '訪客帳號和一般帳號一樣進排行榜')
    ok((await call(P[0], 'pvp_state')).on === false && (await qa(`select 1 from public.pvp_ladder where env = 'beta' and user_id = $1`, [P[0].u])).length === 0, '一般玩家送 Beta 標頭：進不了 Beta 的排行榜')
    r = await call(P[4], 'pvp_board', {}, PROD); ok(r.total === 5 && r.rows.every((x) => !T.some((t) => t.name === x.n)), '正式站的排行榜看不到 Beta 的人')
    r = await call(T[0], 'pvp_board'); ok(r.total === 8 && r.rows.every((x) => !P.some((p) => p.name === x.n)), 'Beta 的排行榜看不到正式站的人')
    r = await call(P[0], 'pvp_result', { p_id: B1.id }, PROD); ok(r.reason === 'none', '正式站看不到 Beta 的戰鬥結果', r)
    r = await call(P[0], 'pvp_test_reset', {}, PROD); ok(r.ok === false && r.reason === 'env', '正式站不能重置挑戰次數', r)
    r = await call(P[0], 'pvp_replay', { p_id: B1.id }, PROD); ok(r.reason === 'none', '正式站拿不到 Beta 的回放', r)
    // 測試帳號與 GM 在正式站：只能看
    r = await call(T[0], 'pvp_state', {}, PROD); ok(r.ok && r.on && r.staff === true && r.me === null && r.tg.length === 0 && r.top.length === 3 && (await qa(`select 1 from public.pvp_ladder where env = 'prod' and user_id = $1`, [T[0].u])).length === 0, '測試帳號在正式站：看得到、不上榜', { staff: r.staff, me: r.me })
    r = await call(GM, 'pvp_start', { p_name: P[0].name, p_key: 'key-staff-001' }, PROD); ok(r.reason === 'staff', 'GM 在正式站不能挑戰（staff）', r)
    ok((await call(T[0], 'pvp_board', {}, PROD)).ok && (await call(T[0], 'pvp_list', { p_kind: 'pub' }, PROD)).ok, '測試帳號在正式站可以看排行榜與公開戰報')
    // 正式站的一場（訪客挑戰）
    let f = await fight(P[2], P[1].name, { ch: PROD }); ok(f.d && f.d.ok && f.d.sw && (await rk(P[2], 'prod')) === 2 && (await rk(P[1], 'prod')) === 3, '訪客在正式站挑戰成功、交換名次', f.d || f.s)
    ok((await svc(KB, 'done', { id: f.id, res: RES(0) })).reason === 'none' && (await svc(KB, 'next')).jobs.every((j) => j.id !== f.id), 'Beta 的金鑰碰不到正式站的戰鬥')
    r = await call(P[4], 'pvp_replay', { p_id: f.id }, PROD); ok(r.ok && r.meta.an === P[2].name, '正式站任何玩家都能看回放')
    ok((await call(T[0], 'pvp_replay', { p_id: f.id })).reason === 'none', 'Beta 拿不到正式站的回放')
    // 舊資料：全面開放前在正式站上榜的測試帳號（留在榜上也不會被挑到、不會領獎）
    await db.query(`insert into public.pvp_ladder (env, user_id, rk, best) values ('prod', $1, 6, 6)`, [T[1].u])
    await db.query(`update public.pvp_ladder set rk = case when user_id = $1 then 1 when rk = 1 then 6 else rk end where env = 'prod' and (user_id = $1 or rk = 1)`, [T[1].u])
    const O = (await qa(`select l.user_id, l.rk, p.role from public.pvp_ladder l join public.profiles p on p.id = l.user_id where l.env = 'prod' order by l.rk`))
    ok(O[0].user_id === T[1].u && O[0].role === 'tester', '（準備）測試帳號占著正式站第 1 名')
    const who = (uid) => P.find((p) => p.u === uid)
    r = await call(who(O[1].user_id), 'pvp_state', {}, PROD); ok(r.tg.length === 0, '占著名次的測試帳號不會成為玩家的對手', r.tg)
    // 每週結算（正式站）：寄信
    const prev = await weekOf(-7)
    await db.query(`delete from public.pvp_weeks where env = 'prod'`)
    for (const x of O) await db.query(`insert into public.pvp_wk (env, user_id, wk, n) values ('prod', $1, $2, 7) on conflict (env, user_id, wk) do update set n = 7`, [x.user_id, prev])
    const td0 = (await q1(`select coalesce(sum(n), 0)::int s from public.soul_tdia`)).s, m0 = (await q1(`select count(*)::int c from public.mails`)).c
    r = await call(who(O[1].user_id), 'pvp_state', {}, PROD); ok(r.ok, '正式站跨週後第一個動作')
    const rw = await qa(`select * from public.pvp_week_rw where env = 'prod' order by rk`), ml = await qa(`select m.*, b.recipients, b.target_name from public.mails m join public.mail_batches b on b.id = m.batch_id where m.sender = '競技場管理員' order by m.id`)
    ok(rw.length === 5 && rw.every((x) => x.user_id !== T[1].u) && JSON.stringify(rw.map((x) => [x.rk, x.code, x.dia])) === '[[2,"pvp2",2000],[3,"pvp2",2000],[4,"pvp3",1000],[5,"pvp3",1000],[6,"pvp3",1000]]', '正式站結算：一般玩家依名次領獎；占著第 1 名的測試帳號沒有（也不遞補）', rw.map((x) => [x.rk, x.code, x.dia]))
    ok(ml.length === 5 && (await q1(`select count(*)::int c from public.mails`)).c === m0 + 5 && rw.every((x) => ml.some((m) => m.id == x.mail_id && m.user_id === x.user_id && JSON.stringify(m.items) === JSON.stringify([{ k: 'dia', n: x.dia }]))) && ml[0].title === '競技場每週排名獎勵' && /第 2 名/.test(ml[0].body) && /不敗戰將/.test(ml[0].body), '每人一封系統信：寄件人競技場管理員、附件是鑽石、信件編號記在領獎紀錄', ml[0] && { t: ml[0].title, b: ml[0].body, i: ml[0].items })
    ok(ml.filter((m) => m.items[0].n === 2000).every((m) => m.recipients === 2) && ml.filter((m) => m.items[0].n === 1000).every((m) => m.recipients === 3), '同一級獎勵一個批次、人數正確')
    ok((await q1(`select coalesce(sum(n), 0)::int s from public.soul_tdia`)).s === td0 && (await lad(T[1], 'prod')).champ === 0, '正式站不動測試錢包；沒資格的第 1 名冠軍次數不加')
    ok((await q1(`select public._mail_items($1::jsonb, (select v from public.game_config where k = 'loot')) i`, [JSON.stringify(ml[0].items)])).i[0].n === 2000, '附件格式通過信件系統的檢查')
    const gm = ml.find((m) => m.user_id === P[2].u); ok(!!gm, '訪客也收到獎勵信（和一般帳號相同）')
    // 領信：鑽石真的進存檔
    const s0 = await q1(`select rev, (data ->> 'dia')::numeric dia from public.saves where user_id = $1`, [P[2].u])
    const cl = await rpc(P[2].u, 'mail_claim', { p_ids: [Number(gm.id)], p_rev: s0.rev }, PROD, P[2].d.sid, P[2].d.ctx)
    const s1 = await q1(`select (data ->> 'dia')::numeric dia from public.saves where user_id = $1`, [P[2].u])
    ok(cl.status === 200 && cl.body.ok && Number(s1.dia) === Number(s0.dia) + gm.items[0].n, '玩家領信：鑽石進存檔（走既有的信件領取）', { st: cl.status, b: cl.body && cl.body.reason, d0: s0.dia, d1: s1.dia })
    ok((await qa(`select 1 from public.title_owned where env = 'prod' and code in ('pvp2', 'pvp3') and user_id = any($1::uuid[])`, [P.map((p) => p.u)])).length === 5 && (await qa(`select 1 from public.title_owned where env = 'beta' and user_id = any($1::uuid[])`, [P.map((p) => p.u)])).length === 0, '稱號記在正式站')
    await db.query(`select public._pvp_cron()`); ok((await qa(`select 1 from public.mails where sender = '競技場管理員'`)).length === 5, '排程再跑：不重複寄信')
    ok((await q1(`select coalesce(sum(v), 0)::int v from public.econ_daily where env = 'prod' and m = 'pvp_rw_dia'`)).v === 7000, '經濟統計：正式站記發出的總額（實際入帳在領信時算）')
    await pvpCfg({ on: { prod: 'off', beta: 'tester' } }); await titleCfg({ on: { prod: 'off', beta: 'tester' } })
}

// ═════════════════════════ 七、回放的保存與清理 ═════════════════════════
{
    const reps = await qa(`select r.battle, r.keep, b.env from public.pvp_replays r join public.pvp_battles b on b.id = r.battle where b.env = 'beta' order by r.at`)
    ok(reps.length >= 5, '（準備）有好幾份回放', reps.length)
    const [r1, r2, r3] = reps.map((x) => x.battle)
    let r = await call(T[0], 'gm_pvp_keep', { p_id: r2, p_on: true }); ok(r._err === 403, '不是 GM 不能封存')
    r = await call(GM, 'gm_pvp_keep', { p_id: r2, p_on: true }); ok(r.ok && r.keep === true && (await qa(`select 1 from public.audit_log where action = 'pvp_keep'`)).length === 1, 'GM 封存一份回放（有稽核紀錄）', r)
    await db.query(`update public.pvp_replays set at = now() - interval '25 hours' where battle in ($1, $2)`, [r1, r2])
    await db.query(`update public.pvp_battles set done_at = now() - interval '25 hours', init = coalesce(init, '{}'::jsonb) where id in ($1, $2)`, [r1, r2])
    await db.query(`select public._pvp_sweep()`)
    ok((await qa(`select 1 from public.pvp_replays where battle = $1`, [r1])).length === 0 && (await qa(`select 1 from public.pvp_replays where battle = $1`, [r2])).length === 1 && (await qa(`select 1 from public.pvp_replays where battle = $1`, [r3])).length === 1, '超過 24 小時的回放清除；封存的與還沒到期的留著')
    const b1 = await q1(`select st, win, ark, drk, init, inp from public.pvp_battles where id = $1`, [r1]); ok(b1.st === 'done' && b1.win !== null && b1.init === null && b1.inp === null, '回放到期後：勝負與名次紀錄留著，開場條件與操作紀錄清掉', b1)
    ok((await q1(`select init from public.pvp_battles where id = $1`, [r2])).init !== null, '封存的那一場：開場條件留著')
    r = await call(T[3], 'pvp_replay', { p_id: r1 }); ok(r.reason === 'gone', '回放到期：gone', r)
    r = await call(T[3], 'pvp_result', { p_id: r1 }); ok(r.ok && r.rep === false && r.st === 'done', '戰報還在，標示回放已經沒有了')
    r = await call(T[3], 'pvp_replay', { p_id: r2 }); ok(r.ok && r.keep === true, '封存的回放仍然取得到')
    r = await call(GM, 'gm_pvp_keep', { p_id: r1, p_on: true }); ok(r.reason === 'gone', '已經清掉的不能封存')
    // 總量上限
    await pvpCfg({ all_mb: 1 }); await db.query(`update public.pvp_replays set bytes = 400000 where true`); const n0 = (await q1(`select count(*)::int c from public.pvp_replays`)).c
    await db.query(`select public._pvp_sweep()`); const left = await qa(`select battle, keep from public.pvp_replays order by at desc`)
    ok(n0 > 2 && left.length === 2 && left.some((x) => x.keep) && left.reduce((s) => s + 400000, 0) <= 1048576, '全部回放超過總量上限：從最舊的刪到低於上限（封存的不刪）', { n0, left: left.length })
    await pvpCfg({ all_mb: 80 })
    // 戰鬥紀錄至少保留 180 天（P0-19，2026-12-28；之前是 30 天）
    const nb = (await q1(`select count(*)::int c from public.pvp_battles`)).c, lw = (await q1(`select sum(w + l)::int s from public.pvp_ladder`)).s
    const aged = (d) => db.query(`update public.pvp_battles set done_at = now() - make_interval(days => $3), t0 = now() - make_interval(days => $3) where id in ($1, $2)`, [r1, r2, d])
    await aged(179); await db.query(`select public._pvp_sweep()`); ok((await q1(`select count(*)::int c from public.pvp_battles`)).c === nb, '179 天前的戰鬥紀錄還在')
    await aged(181); await db.query(`select public._pvp_sweep()`)
    ok((await q1(`select count(*)::int c from public.pvp_battles`)).c === nb - 1 && (await qa(`select 1 from public.pvp_battles where id = $1`, [r2])).length === 1 && (await q1(`select sum(w + l)::int s from public.pvp_ladder`)).s === lw, '超過 180 天的戰鬥紀錄刪除（封存的留著）；排行榜的戰績不受影響')
    r = await call(GM, 'gm_pvp_recent', { p_env: 'beta', p_n: 5 }); ok(r.ok && r.rows.length === 5 && r.rows[0].atk && 'flag' in r.rows[0], 'GM 查看最近的戰鬥（含帳號編號與異常標記）')
    ok((await call(T[0], 'gm_pvp_recent', { p_env: 'beta', p_n: 5 }))._err === 403, '不是 GM 不能查')
    // 3 天沒驗證到的作廢
    for (const u of T) { await age(u); await newDay(u) }
    const O = (await qa(`select l.user_id from public.pvp_ladder l where l.env = 'beta' order by l.rk`)).map((x) => T.find((t) => t.u === x.user_id))
    const f = await fight(O[7], O[6].name, { settle: false }); await db.query(`update public.pvp_battles set sub_at = now() - interval '4 days' where id = $1`, [f.id]); await db.query(`select public._pvp_sweep()`)
    ok((await q1(`select st, flag from public.pvp_battles where id = $1`, [f.id])).flag === 'stale', '驗證服務停擺 3 天以上：等驗證的戰鬥作廢')
}

// ═════════════════════════ 八、權限 ═════════════════════════
{
    const fns = await qa(`select p.oid::regprocedure::text s, p.proname n, p.prosecdef d, coalesce(p.proconfig::text, '') c, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u
        from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname ~ '^(_?pvp_|_?title_|gm_pvp_|gm_title_)'`)
    ok(fns.length === 49, '稱號 12 個＋競技場 37 個函式', fns.length)
    ok(fns.filter((f) => f.n.startsWith('_')).every((f) => !f.a && !f.u), '內部函式（_ 開頭）不對 anon／authenticated 開放', fns.filter((f) => f.n.startsWith('_') && (f.a || f.u)).map((f) => f.s))
    ok(fns.filter((f) => f.n === 'pvp_svc').every((f) => f.a && !f.u) && fns.filter((f) => f.n !== 'pvp_svc').every((f) => !f.a), '只有 pvp_svc 開放給 anon，而且不開放給登入玩家')
    ok(fns.filter((f) => f.d).every((f) => /search_path=/.test(f.c)) && fns.filter((f) => !f.n.startsWith('_')).every((f) => f.d), 'security definer 都固定 search_path')
    const tb = await qa(`select c.relname n, c.relrowsecurity rls, has_table_privilege('anon', c.oid, 'select') a, has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') u, (select count(*)::int from pg_policy pl where pl.polrelid = c.oid) pols
        from pg_class c join pg_namespace ns on ns.oid = c.relnamespace where ns.nspname = 'public' and c.relkind = 'r' and c.relname ~ '^(pvp_|title_)'`)
    ok(tb.length === 12 && tb.every((t) => t.rls && !t.a && !t.u && t.pols === 0), '12 張表都開 RLS、沒有 policy、用戶端角色沒有任何權限', tb.filter((t) => !t.rls || t.a || t.u))
    for (const fn of ['pvp_state', 'pvp_board', 'pvp_list', 'pvp_replay', 'pvp_result', 'pvp_start', 'pvp_submit', 'title_tok']) {
        const a = { pvp_list: { p_kind: 'pub' }, pvp_replay: { p_id: B1.id }, pvp_result: { p_id: B1.id }, pvp_start: { p_name: 'x', p_key: 'abcdefgh1' }, pvp_submit: { p_id: B1.id, p_inp: 'm', p_claim: {} } }[fn] || {}
        const r = await rpc(null, fn, a, BETA); if (r.status === 200) ok(false, `沒登入不能呼叫 ${fn}`, r)
    }
    ok(true, '沒登入不能呼叫任何玩家函式')
    ok(JSON.stringify(await call(T[0], 'title_show_ok', { p_q: { a: 1 } })) === '[]', '核對的參數不是陣列：空結果')
}

if (W_SC) { const c = (await q1(`select count(*) filter (where init ? 'sc' and id <> $1)::int a, count(*)::int n from public.pvp_battles`, [B1.id])); ok(c.a === 0 && c.n > 3, '魂魄附體關閉之後的場次：開場資料不帶 sc（和以前一樣）', c) }
// ═════════════════════════ 九、歷史演練（v1.23.0，2026-12-23）：舊版＋patch-pvp.sql（套兩次）＝當時的新版；還原檔；正式開放與還原。現在的升級路徑由 test-p0-upgrade.mjs 驗證 ═════════════════════════
{
    const BASE = process.env.PVP_BASE || '5442e2b', REL = 'b97c7d1', was = (c, f) => execSync(`git show ${c}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
    const root = new URL('../', import.meta.url), rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
    const old = execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
    const beta = fs.existsSync(new URL('supabase/loot-beta.sql', root)) ? [rd('supabase/loot-beta.sql')] : []
    const Aold = await boot({ sql: [old, rd('supabase/loot.sql'), ...beta] }), Anew = await boot({ sql: [was(REL, 'supabase/schema.sql'), rd('supabase/loot.sql'), ...beta] }), patch = rd('supabase/patch-pvp.sql')
    const fnSig = async (d) => new Map((await d.query(`select p.oid::regprocedure::text s, md5(replace(p.prosrc, chr(13), '')) h, p.prosecdef, p.provolatile, coalesce(p.proconfig::text, '') c, coalesce(p.proacl::text, '') a
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows.map((r) => [r.s, JSON.stringify(r)]))
    const cols = async (d) => (await d.query(`select table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') x from information_schema.columns
        where table_schema = 'public' and (table_name like 'pvp\\_%' or table_name like 'title\\_%') order by 1`)).rows.map((r) => r.x).join('\n')
    const idx = async (d) => (await d.query(`select indexdef x from pg_indexes where schemaname = 'public' and (tablename like 'pvp\\_%' or tablename like 'title\\_%') order by 1`)).rows.map((r) => r.x).join('\n')
    const cons = async (d) => (await d.query(`select conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid) x from pg_constraint where connamespace = 'public'::regnamespace and (conrelid::regclass::text like 'pvp\\_%' or conrelid::regclass::text like 'title\\_%') order by 1`)).rows.map((r) => r.x).join('\n')
    const O0 = await fnSig(Aold.db)
    const sv0 = (await Aold.db.query(`select md5(coalesce(string_agg(k || v::text, ',' order by k), '')) m from public.game_config where k not in ('pvp', 'titles')`)).rows[0].m
    await Aold.db.exec(patch); await Aold.db.exec(patch)
    const N = await fnSig(Anew.db), Pt = await fnSig(Aold.db)
    const diff = [...new Set([...N.keys(), ...Pt.keys()])].filter((k) => N.get(k) !== Pt.get(k))
    ok(diff.length === 0, `舊版＋patch-pvp.sql 兩次＝當時的新版 schema.sql（${N.size} 個函式：內容、權限、security definer、search_path 都相同）`, diff)
    ok(await cols(Aold.db) === await cols(Anew.db) && (await cols(Anew.db)).split('\n').length > 80, '欄位相同（pvp_*、title_* 共 12 張表）')
    ok(await idx(Aold.db) === await idx(Anew.db) && await cons(Aold.db) === await cons(Anew.db) && /DEFERRABLE INITIALLY DEFERRED/.test(await cons(Anew.db)), '索引與條件約束相同（名次的唯一條件是延後檢查）')
    const cv = (await Aold.db.query(`select k, v from public.game_config where k in ('pvp', 'titles') order by k`)).rows
    ok(cv.length === 2 && cv[0].v.on.prod === 'off' && cv[1].v.on.prod === 'off' && cv[0].v.on.beta === 'tester' && cv[0].v.day === 5 && cv[1].v.defs.pvp1.n === '奧蘭德戰神', '套用後的設定：正式站 off、Beta tester')
    ok((await Aold.db.query(`select md5(coalesce(string_agg(k || v::text, ',' order by k), '')) m from public.game_config where k not in ('pvp', 'titles')`)).rows[0].m === sv0, '其他設定（掉落、營運、世界 BOSS…）完全沒動')
    const chg = [...Pt.keys()].filter((k) => O0.has(k) && O0.get(k) !== Pt.get(k)); ok(chg.length === 1 && chg[0].startsWith('gm_ops_set('), '既有函式只改了 gm_ops_set（可暫停的功能多一個 pvp）', chg)
    // 還原檔
    await Aold.db.query(`insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000aa', 'rb@example.test')`)
    await Aold.db.query(`insert into public.pvp_ladder (env, user_id, rk, best) values ('beta', '00000000-0000-0000-0000-0000000000aa', 1, 1)`)
    await Aold.db.exec(rd('supabase/patch-pvp-rollback.sql')); await Aold.db.exec(rd('supabase/patch-pvp-rollback.sql'))
    const R = await fnSig(Aold.db), back = [...new Set([...O0.keys(), ...R.keys()])].filter((k) => O0.get(k) !== R.get(k))
    const on = (await Aold.db.query(`select k, v -> 'on' o from public.game_config where k in ('pvp', 'titles') order by k`)).rows
    ok(back.length === 0, '還原檔（套兩次）：函式回到套用前（競技場與稱號的函式移除、gm_ops_set 還原）', back)
    ok(on.length === 2 && on.every((x) => x.o.prod === 'off' && x.o.beta === 'off') && (await Aold.db.query(`select 1 from public.pvp_ladder`)).rows.length === 1, '還原檔：兩站都關閉；資料表與資料保留')
    await Aold.db.exec(patch); ok((await Aold.db.query(`select v -> 'on' ->> 'beta' b from public.game_config where k = 'pvp'`)).rows[0].b === 'off' && [...(await fnSig(Aold.db)).keys()].length === N.size, '還原後重新套用更新檔：函式回來，開關維持關閉（要再開由人決定）')
    // 正式開放／還原
    const rel = rd('supabase/release-pvp.sql'), rrb = rd('supabase/release-pvp-rollback.sql'), onOf = async (d) => Object.fromEntries((await d.query(`select k, v -> 'on' o from public.game_config where k in ('pvp', 'titles')`)).rows.map((x) => [x.k, x.o]))
    const B = await boot({ beta: true })
    let bad = null; try { const E = await boot({ sql: [old, rd('supabase/loot.sql')] }); await E.db.exec(rel) } catch (e) { bad = e.message }
    ok(bad && /patch-pvp/.test(bad), '還沒套 patch-pvp.sql 就套 release-pvp.sql：停下來', bad)
    await B.db.exec(rel); await B.db.exec(rel); let o = await onOf(B.db)
    ok(o.pvp.prod === 'all' && o.titles.prod === 'all' && o.pvp.beta === 'tester' && o.titles.beta === 'tester', 'release-pvp.sql 套兩次：正式站 all、Beta 維持 tester', o)
    await B.db.query(`insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000ab', 'rl@example.test')`); await B.db.query(`insert into public.pvp_ladder (env, user_id, rk, best) values ('prod', '00000000-0000-0000-0000-0000000000ab', 1, 1)`)
    await B.db.exec(rrb); await B.db.exec(rrb); o = await onOf(B.db)
    ok(o.pvp.prod === 'off' && o.titles.prod === 'off' && o.pvp.beta === 'tester' && (await B.db.query(`select 1 from public.pvp_ladder`)).rows.length === 1, '還原檔套兩次：正式站 off、Beta 不變、排行榜資料留著', o)
    // 倉庫裡的更新檔就是當時上線的那一份（產生器以現在的 schema.sql 為準，之後改過 gm_ops_set 就不能再重新產生）
    ok(['patch-pvp.sql', 'patch-pvp-rollback.sql'].every((f) => rd('supabase/' + f) === was(REL, 'supabase/' + f)), '更新檔與還原檔和上線時相同，沒有被改過')
    ok(!/^\s*(update|delete)\b(?![^;]*\bwhere\b)[^;]*;/im.test(patch.replace(/--[^\n]*/g, '')), '更新檔沒有不帶 where 的 update／delete（正式資料庫開著 pg_safeupdate）')
}

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
