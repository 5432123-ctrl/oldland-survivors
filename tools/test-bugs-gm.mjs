// 問題回報、更名卷軸、GM 的玩家管理（正式開服每天要用的）：node tools/test-bugs-gm.mjs
//   2026-12-29 補：用 tools/coverage-rpc.mjs 量出來，這 12 個對外開放的函式之前沒有任何測試真的呼叫成功過
import '../src/loot.js'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot(), C = globalThis.OL_LOOT.CFG, CL = 'prod.400.0'
await db.exec(`insert into public.game_config (k, v) values ('loot_strict', '"all"'), ('keep', '"all"') on conflict (k) do update set v = excluded.v`) // 開服設定：資產守恆全開
let n = 0, fail = 0
const ok = (c, m, x) => { n++; if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const one = async (q, a) => (await db.query(q, a)).rows[0], cnt = async (q, a) => +(await one(`select count(*)::int n from ${q}`, a)).n
const call = async (u, f, a = {}) => { const r = await rpc(u, f, a, CL); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const mk = async (u, name) => { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 900, gift: {}, meta: {}, job: {} }, p_rev: 0 }); if (name) { const r = await call(u, 'claim_name', { p_name: name }); if (!r.ok) throw new Error('claim_name ' + JSON.stringify(r)) } return u }
const sv = (u) => one('select data, rev from public.saves where user_id = $1', [u])
const A = await mk(await user('a@x'), '回報甲'), B = await mk(await anon(), '訪客乙'), N = await mk(await user('c@x')), G = await mk(await user('gm@x'), '值班人')
await db.query(`update public.profiles set role = 'gm' where id = $1`, [G])

// ── 1. 問題回報
const png = (kb = 1) => ({ mime: 'image/png', data: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(kb * 1024)]).toString('base64') })
const send = (u, t = '畫面卡住', o = {}) => call(u, 'bug_submit', { p_title: t, p_body: '進副本後畫面不動了', p_info: { v: '1.26.0', cls: 'knight', other: '不收' }, p_shots: null, ...o })
let r = await send(A, '畫面卡住', { p_shots: [png(), png(2)] }); const id = r.id; ok(r.ok && id, '送出回報（附 2 張截圖）', r)
r = await send(B, '訪客也能回報'); ok(r.ok, '訪客一樣可以回報', r); const idB = r.id
r = await send(N); ok(!r.ok && r.reason === 'noname', '還沒有角色名稱：不能回報', r)
for (const [m, o, why] of [['標題太短', { p_title: '卡' }, 'title'], ['內容太短', { p_body: '卡住' }, 'body'], ['內容太長', { p_body: 'x'.repeat(1001) }, 'body'], ['3 張截圖', { p_shots: [png(), png(), png()] }, 'shot'], ['截圖超過 300 KB', { p_shots: [png(301)] }, 'shot'],
    ['內容不是圖片', { p_shots: [{ mime: 'image/png', data: Buffer.alloc(500).toString('base64') }] }, 'shot'], ['不支援的格式', { p_shots: [{ ...png(), mime: 'image/svg+xml' }] }, 'shot']]) { r = await send(B, '不該收的回報', o); ok(!r.ok && r.reason === why, `${m}：不收`, r) }
ok(await cnt('public.bug_reports') === 2 && await cnt('public.bug_shots') === 2, '不收的完全沒有寫入')
r = await send(A); ok(!r.ok && r.reason === 'dup', '同樣的標題 7 天內不重複收', r)
await send(A, '第二則回報'); await send(A, '第三則回報'); r = await send(A, '第四則回報'); ok(!r.ok && r.reason === 'many', '24 小時最多 3 則', r)
r = await call(A, 'bug_mine'); const mine = r.find((x) => x.id === id); ok(r.length === 3 && mine && mine.shots === 2 && mine.state === 'open' && mine.new === false && !('other' in mine.info) && mine.info.v === '1.26.0', '我的回報：3 則，只留需要的環境資料', mine)
ok((await call(A, 'bug_shot', { p_id: id, p_idx: 1 })).mime === 'image/png' && !(await call(B, 'bug_shot', { p_id: id, p_idx: 1 }))?.data && (await call(G, 'bug_shot', { p_id: id, p_idx: 0 })).data === png().data, '截圖只有本人和 GM 看得到')
r = await call(G, 'gm_bug_list', { p_state: 'open' }); ok(r.rows.length === 4 && r.counts.open === 4 && r.rows.find((x) => x.id === id).name === '回報甲', 'GM 看到全部回報', r.counts)
r = await call(G, 'gm_bug_set', { p_id: id, p_state: 'fixed', p_reply: '已經修好了' }); ok(r.ok && await call(A, 'bug_unseen') === 1 && await call(B, 'bug_unseen') === 0, 'GM 回覆：只有本人出現未讀', r)
r = (await call(A, 'bug_mine')).find((x) => x.id === id); ok(r.new && r.reply === '已經修好了' && r.state === 'fixed' && await call(A, 'bug_unseen') === 0, '看過之後未讀消失', r)
ok((await call(G, 'gm_bug_set', { p_id: id, p_state: 'nope', p_reply: '' })).reason === 'bad' && (await call(G, 'gm_bug_set', { p_id: 9999, p_state: 'ack', p_reply: '' })).reason === 'gone' && await cnt(`public.audit_log where action = 'bug_set'`) === 1, '不正確的處理不生效；成功的留操作紀錄')

// ── 2. 更名卷軸
const give = (u, k) => db.query(`update public.saves set data = jsonb_set(data, '{bag}', $2::jsonb), rev = rev + 1 where user_id = $1`, [u, JSON.stringify([null, { u: 5, k: 'rename', n: k }, { u: 6, k: 'stone', n: 9 }, ...Array(C.bag - 3).fill(null)])])
const ren = async (u, name, rev) => call(u, 'rename_with_item', { p_name: name, p_rev: rev ?? (await sv(u)).rev }), scr = (d) => d.bag.filter((x) => x && x.k === 'rename').reduce((a, x) => a + x.n, 0)
r = await ren(A, '新甲'); ok(!r.ok && r.reason === 'noitem', '沒有卷軸：不能改名', r)
await give(A, 2); const s0 = await sv(A)
for (const [m, name, why, rev] of [['和現在一樣', '回報甲', 'same'], ['別人在用', '訪客乙', 'taken'], ['存檔版本過舊', '新甲', 'stale', s0.rev - 1]]) { r = await ren(A, name, rev); ok(!r.ok && r.reason === why, `${m}：不改名`, r) }
r = await ren(A, '管理員GM'); ok(!r.ok, '像官方的名字：不能用', r)
ok(scr((await sv(A)).data) === 2 && (await sv(A)).rev === s0.rev, '沒改成的都不扣卷軸')
r = await ren(A, '新甲'); let s = await sv(A); ok(r.ok && r.name === '新甲' && scr(s.data) === 1 && s.data.name === '新甲' && s.rev === r.rev && (await one('select name from public.profiles where id = $1', [A])).name === '新甲', '改名成功：扣 1 張，角色與存檔的名字都換了', r)
ok(s.data.bag[2].n === 9 && (await call(A, 'save_put', { p_data: s.data, p_rev: s.rev })).ok, '其他道具不動，之後照常存檔')
r = await ren(A, '新新甲', s0.rev); ok(!r.ok && r.reason === 'stale' && scr((await sv(A)).data) === 1, '重送舊的請求：不會再扣一張', r)
r = await ren(A, '再改甲'); ok(r.ok && scr((await sv(A)).data) === 0, '最後一張用完，格子清空', r)
await give(B, 1); r = await ren(B, '回報甲'); ok(r.ok, '訪客也能改名；別人改掉的舊名字可以用', r)

// ── 3. GM：玩家清單、改名、封鎖、角色
ok(await call(G, 'is_gm') === true && await call(A, 'is_gm') === false, '判斷是不是 GM')
r = await call(G, 'gm_list_players', {}); ok(r.length === 4 && r[0].id === G, '玩家清單：4 人，GM 在最前面', r.length)
r = await call(G, 'gm_list_players', { p_search: '再改' }); ok(r.length === 1 && r[0].id === A && r[0].role === 'player' && r[0].banned === false, '用名字搜尋', r)
r = await call(G, 'gm_rename', { p_user: A, p_name: '回報甲' }); ok(!r.ok && r.reason === 'taken', 'GM 改名也不能重複', r)
r = await call(G, 'gm_rename', { p_user: A, p_name: '丙丙丙' }); ok(r.ok && (await sv(A)).data.name === '丙丙丙', 'GM 改名：存檔一起換', r)
r = await call(G, 'gm_set_banned', { p_user: A, p_banned: true }); ok(r.ok, '封鎖玩家', r)
s = await sv(A); { const a = [await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }), await send(A, '封鎖後回報'), await ren(A, '逃走')]; ok(a.every((x) => x.reason === 'banned'), '封鎖後：不能進副本、回報、改名', a)
  const x = await call(A, 'save_put', { p_data: { ...s.data, meta: { x: 1 } }, p_rev: s.rev }); ok(x.ok !== true && (await sv(A)).rev === s.rev, '封鎖後：不能存檔', x) }
r = await call(G, 'gm_set_banned', { p_user: A, p_banned: false }); ok(r.ok && (await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).ok, '解除封鎖後可以玩', r)
r = await call(G, 'gm_set_role', { p_user: A, p_role: 'tester' }); ok(r.ok && (await one('select role from public.profiles where id = $1', [A])).role === 'tester', '改成測試帳號', r)
ok((await call(G, 'gm_set_role', { p_user: A, p_role: 'boss' }))._err && (await call(G, 'gm_set_role', { p_user: G, p_role: 'player' }))._err && (await call(G, 'gm_set_banned', { p_user: G, p_banned: true }))._err, '不存在的角色、改自己、封鎖自己：都不行')
const GMF = [['gm_list_players', {}], ['gm_rename', { p_user: B, p_name: '亂改' }], ['gm_set_banned', { p_user: B, p_banned: true }], ['gm_set_role', { p_user: A, p_role: 'gm' }], ['gm_bug_list', {}], ['gm_bug_set', { p_id: idB, p_state: 'fixed', p_reply: 'x' }]]
for (const [who, u] of [['玩家', B], ['測試帳號', A], ['未登入', null]]) { const x = []; for (const [f, a] of GMF) x.push(!!(await call(u, f, a))._err); ok(x.every(Boolean), `${who}：GM 功能全部拒絕`, x) }
ok((await one('select role from public.profiles where id = $1', [A])).role === 'tester' && !(await one('select banned from public.profiles where id = $1', [B])).banned && (await one('select state from public.bug_reports where id = $1', [idB])).state === 'open', '被拒絕的都沒有生效')
await db.query(`update public.profiles set banned = true where id = $1`, [G]); ok(await call(G, 'is_gm') === false && !!(await call(G, 'gm_list_players', {}))._err, '被封鎖的 GM 立刻失去權限')
{ const a = (await db.query(`select action, count(*)::int n from public.audit_log where actor = $1 group by 1`, [G])).rows, o = Object.fromEntries(a.map((x) => [x.action, x.n])); ok(o.rename === 1 && o.set_banned === 2 && o.set_role === 1, 'GM 的操作都有紀錄', o) }
console.log(`\n${n - fail}/${n} 通過`); process.exit(fail ? 1 : 0)
