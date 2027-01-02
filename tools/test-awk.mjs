// 高階強化覺醒（v1.10.0）的伺服器測試（PGlite）：node tools/test-awk.mjs
// 展示代碼（裝備欄最高的 +10 以上那一件、同階段取高品質）、展示憑證（核對、竄改、換名、換站、昨天的仍有效）、
// Beta 試穿（只有 Beta 站的測試帳號；存檔不動）、正式站預設 off、內部函式不能呼叫。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)) } else console.log('✓ ' + msg) }
const BETA = 'beta.130.1', PROD = 'prod.130.1'
const call = async (u, fn, a = {}, ch = PROD) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const setSave = async (u, d) => { await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)]) }
const mk = async (email, role) => { const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]]); await call(u, 'save_put', { p_data: mkSave({}), p_rev: 0 }); return u }
const mkSave = (eq) => ({ ep: 1, gold: 100, cls: 'knight', bag: Array(C.bag).fill(null), eq, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: 'x' })
const k = (q, slot) => Object.keys(C.items).find((x) => C.items[x].q === q && (slot === 'weapon' ? C.items[x].w === 1 : C.items[x].w === 0 && C.items[x].sell !== undefined) && !x.startsWith('t_'))
const T = await mk('tester1@x', 'tester'), P = await mk('player1@x', 'player')
await db.query(`update public.game_config set v = jsonb_set(coalesce(v, '{}'::jsonb), '{key}', '"k3y"') where k = 'spec'`)
await db.query(`insert into public.game_config (k, v) values ('spec', '{"key":"k3y"}') on conflict (k) do nothing`)

// 前半段先測「沒有設定最低品質」（內測服、公開服目前的規則：全部品質都有覺醒），最後再測 Beta 的新規則（只有紫裝以上）
await db.query(`update public.game_config set v = v - 'minq' where k = 'awk'`)
let r = await call(P, 'awk_state'); ok(r.ok && r.on === false, '正式站預設 off：一般玩家沒有展示', r)
r = await call(T, 'awk_state'); ok(r.ok && r.on === false, '正式站預設 off：測試帳號也沒有', r)
r = await call(P, 'awk_state', {}, BETA); ok(r.ok && r.on === false, 'Beta：一般玩家沒有開放', r)
// 代碼：最高等級那一件；同階段取高品質
await setSave(T, mkSave({ weapon: { u: 1, k: k(1, 'weapon'), e: 10 }, head: { u: 2, k: k(3), e: 11 }, foot: { u: 3, k: k(4), e: 9 } }))
r = await call(T, 'awk_state', {}, BETA); ok(r.ok && r.on && r.code === 103 && r.tok.length === 16 && r.test === true && r.t === 0, '+10 綠武器＋+11 紫頭盔＋+9 紅鞋：代碼 103（+10 階段、紫色）', r)
await setSave(T, mkSave({ weapon: { u: 1, k: k(0, 'weapon'), e: 15 }, head: { u: 2, k: k(4), e: 14 } }))
r = await call(T, 'awk_state', {}, BETA); ok(r.code === 150, '+15 白武器勝過 +14 紅頭盔：代碼 150', r)
const tok = r.tok
await setSave(T, mkSave({ weapon: { u: 1, k: k(2, 'weapon'), e: 9 } }))
r = await call(T, 'awk_state', {}, BETA); ok(r.code === 0 && r.tok === '', '+9 以下：沒有展示、沒有憑證', r)
// 核對
r = await call(P, 'awk_show_ok', { p_q: [['tester1', '150', tok], ['tester1', '154', tok], ['Tester1', '150', tok], ['player1', '150', tok], ['tester1', '150', 'deadbeefdeadbeef'], ['tester1', '999', tok]] }, BETA)
ok(JSON.stringify(r) === '[true,false,true,false,false,false]', '核對：正確 true；改代碼、換人、假憑證、不合法代碼 false；名稱不分大小寫', r)
const y = (await db.query(`select public._awk_tok('beta', 'tester1', 150, (now() at time zone 'utc')::date - 1) a, public._awk_tok('beta', 'tester1', 150, (now() at time zone 'utc')::date - 2) b`)).rows[0]
r = await call(P, 'awk_show_ok', { p_q: [['tester1', '150', y.a], ['tester1', '150', y.b]] }, BETA); ok(JSON.stringify(r) === '[true,false]', '昨天的憑證仍有效、前天的失效', r)
r = await call(P, 'awk_show_ok', { p_q: [['tester1', '150', tok]] }, PROD); ok(JSON.stringify(r) === '[false]', 'Beta 的憑證在正式站核對不過（正式站 off）', r)
await db.query(`update public.game_config set v = '{"on":{"prod":"all","beta":"tester"}}' where k = 'awk'`)
r = await call(P, 'awk_show_ok', { p_q: [['tester1', '150', tok]] }, PROD); ok(JSON.stringify(r) === '[false]', '正式站開放後：Beta 的憑證仍然核對不過（站別不同）', r)
await db.query(`update public.game_config set v = '{"on":{"prod":"off","beta":"tester"}}' where k = 'awk'`)
r = await call(P, 'awk_show_ok', { p_q: Array(41).fill(['a', '150', tok]) }, BETA); ok(Array.isArray(r) && r.length === 0, '一次超過 40 筆：拒絕', r)
// Beta 試穿
const s0 = JSON.stringify((await sv(T)).data)
r = await call(T, 'awk_test_set', { p_lv: 15 }, PROD); ok(!r.ok && r.reason === 'prod', '正式站不能試穿', r)
r = await call(P, 'awk_test_set', { p_lv: 15 }, BETA); ok(!r.ok && r.reason === 'role', '一般玩家不能試穿', r)
r = await call(T, 'awk_test_set', { p_lv: 13 }, BETA); ok(!r.ok && r.reason === 'bad', '試穿只能 0／10／12／15', r)
r = await call(T, 'awk_test_set', { p_lv: 15 }, BETA); ok(r.ok && r.t === 15 && r.code === 152, '試穿 +15：身上的藍武器 +9 照 +15 算（代碼 152）', r)
ok(JSON.stringify((await sv(T)).data) === s0, '試穿不改存檔')
r = await call(T, 'awk_state', {}, PROD); ok(r.on === false, '試穿只在 Beta：正式站看不到', r)
await db.query(`update public.game_config set v = '{"on":{"prod":"tester","beta":"tester"}}' where k = 'awk'`)
r = await call(T, 'awk_state', {}, PROD); ok(r.on === true && r.t === 0 && r.code === 0 && r.test === false, '正式站開放給測試帳號時：不套用試穿等級（照真實存檔，+9 = 0）', r)
await db.query(`update public.game_config set v = '{"on":{"prod":"off","beta":"tester"}}' where k = 'awk'`)
r = await call(T, 'awk_test_set', { p_lv: 0 }, BETA); ok(r.ok && r.t === 0 && r.code === 0, '取消試穿', r)
// T-AWQ：白、綠、藍裝沒有覺醒（minq = 3）；存檔的裝備、強化等級不變；正式站（minq 0）照舊
await db.query(`update public.game_config set v = '{"on":{"prod":"all","beta":"tester"},"minq":{"prod":0,"beta":3}}' where k = 'awk'`)
await setSave(T, mkSave({ weapon: { u: 1, k: k(0, 'weapon'), e: 15 }, head: { u: 2, k: k(2), e: 12 } })); const aq0 = JSON.stringify((await sv(T)).data)
r = await call(T, 'awk_state', {}, BETA); ok(r.on && r.code === 0 && r.tok === '', '新規則：+15 白武器＋+12 藍頭盔沒有覺醒展示', r)
r = await call(T, 'awk_state', {}, PROD); ok(r.on && r.code === 150, '同一份存檔在正式站照舊（代碼 150）', r)
ok(JSON.stringify((await sv(T)).data) === aq0, '新規則不動存檔（強化等級照舊）')
await setSave(T, mkSave({ weapon: { u: 1, k: k(2, 'weapon'), e: 15 }, head: { u: 2, k: k(3), e: 10 }, foot: { u: 3, k: k(4), e: 12 } }))
r = await call(T, 'awk_state', {}, BETA); ok(r.code === 124, '新規則：略過 +15 藍武器，取 +12 紅鞋（代碼 124）', r)
r = await call(P, 'awk_show_ok', { p_q: [['tester1', '124', r.tok], ['tester1', '150', y.a]] }, BETA); ok(JSON.stringify(r) === '[true,false]', '新規則：紅裝的憑證有效；以前發出的白裝憑證不再有效', r)
r = (await db.query(`select (select public._awk_minq()) n`)).rows[0].n; ok(r === 0 || r === 3, '最低品質可以讀到', r)
for (const bad of ['"x"', '9', 'null', '-1']) { await db.query(`update public.game_config set v = jsonb_set(v, '{minq,beta}', $1::jsonb) where k = 'awk'`, [bad]); r = await call(T, 'awk_state', {}, BETA); ok(r.ok && r.code === 152, '設定值不合法（' + bad + '）：當成沒有設定，不會出錯', r) }
// 內部函式
for (const fn of ['_awk_on', '_awk_code', '_awk_tok', '_awk_minq']) { const x = await rpc(T, fn, {}, BETA); ok(x.status === 404, `內部函式 ${fn} 不能從外面呼叫`, x.status) }
console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
