// 郵件系統的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-mail.mjs
// 驗證：只有 GM 能寄信、單一／全體收件、離線玩家也收得到、附件不能重複領、背包不夠整封不領（不會遺失）、
//       全部領取、刪除規則、鑽石只能由伺服器發放、附件檢查、發送紀錄、資料重置會清信但保留紀錄。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const cnt = (d, k) => [...(d.bag || []), ...(d.box || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)

const GM = await user('gm@example.com'), A = await user('a@example.com'), B = await user('b@example.com'), C = await user('c@example.com')
for (const u of [GM, A, B, C]) await call(u, 'account_bootstrap', {})
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
await db.query(`update public.profiles set name = '小明' where id = $1`, [A])
for (const u of [GM, A, B]) await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) // C：有帳號、還沒建角色、一直沒上線
await setSave(A, mkSave({ name: '小明', gold: 100 }))

// ── 權限
let r = await call(A, 'gm_mail_send', { p_target: 'one', p_user: A, p_sender: '', p_title: '我自己', p_body: '', p_items: [{ k: 'gold', n: 1 }] })
ok(r._err === 403, '一般玩家不能寄信（gm only）', r)
r = await call(A, 'gm_mail_log', {}); ok(r._err === 403, '一般玩家看不到發送紀錄', r)
r = await call(A, 'gm_mail_scope', { p_target: 'all', p_user: null }); ok(r._err === 403, '一般玩家查不到收件範圍', r)
r = await rpc(null, 'mail_list', {}); ok(r.status === 403, '沒登入：不能讀信箱', r)

// ── 附件檢查
const bad = async (items, why) => { const x = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: A, p_sender: '', p_title: 't', p_body: '', p_items: items }); ok(x._err === 400, '拒絕不合法的附件：' + why, x) }
await bad([{ k: 'nope', n: 1 }], '不存在的道具')
await bad([{ k: 'potion', n: 1 }], '已移除的紅色藥水')
await bad([{ k: 'g_hand5', n: 1 }], '還沒開放的金裝')
await bad([{ k: 'stone', n: 0 }], '數量 0')
await bad([{ k: 'stone', n: 1.5 }], '小數')
await bad([{ k: 'g_sword1', n: 21 }], '裝備一次超過 20 件')
await bad([{ k: 'gold', n: 1e9 }], '金幣超過上限')
await bad(Array.from({ length: 11 }, (_, i) => ({ k: ['stone', 'purse', 'purse2', 'jobbook', 'rename', 'gold', 'dia', 'g_sword1', 'g_staff1', 'g_head1', 'g_foot1'][i], n: 1 })), '超過 10 種附件')
r = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: A, p_sender: '', p_title: '', p_body: '', p_items: [] }); ok(r._err === 400, '標題不能空白', r)
r = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: GM.replace(/.$/, '0'), p_sender: '', p_title: 'x', p_body: '', p_items: [] }); ok(r._err === 400, '收件人不存在', r)

// ── 單一玩家
r = await call(GM, 'gm_mail_scope', { p_target: 'one', p_user: A }); ok(r.n === 1 && r.name === '小明', '收件範圍（單一）：顯示對方名稱', r)
r = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: A, p_sender: '', p_title: '維修補償', p_body: '感謝耐心等候', p_items: [{ k: 'gold', n: 5000 }, { k: 'stone', n: 120 }, { k: 'g_sword2', n: 1 }, { k: 'dia', n: 50 }, { k: 'stone', n: 30 }] })
ok(r.ok && r.n === 1, 'GM 寄信給單一玩家', r)
let list = await call(A, 'mail_list', {}), m1 = list[0]
ok(list.length === 1 && m1.sender === '奧蘭德營運團隊' && m1.to === '小明' && m1.title === '維修補償' && !m1.read && !m1.claimed, '收件人看得到：寄件人（預設營運團隊）、收件人、標題、未讀', m1)
ok(JSON.stringify(m1.items) === JSON.stringify([{ k: 'gold', n: 5000 }, { k: 'stone', n: 150 }, { k: 'g_sword2', n: 1 }, { k: 'dia', n: 50 }]), '同一種附件會合併（強化石 120 + 30 = 150）', m1.items)
ok((await call(B, 'mail_list', {})).length === 0, '其他玩家看不到這封信')
r = await call(A, 'mail_count', {}); ok(r.unread === 1 && r.unclaimed === 1, '紅點：未讀 1、未領 1', r)
await call(A, 'mail_read', { p_id: m1.id }); r = await call(A, 'mail_count', {}); ok(r.unread === 0 && r.unclaimed === 1, '已讀之後：未讀 0，但附件還沒領（紅點仍亮）', r)
await call(B, 'mail_read', { p_id: m1.id }) // 別人不能幫你標已讀
r = await call(A, 'mail_delete', { p_ids: [m1.id] }); ok(r.n === 0 && r.kept === 1, '附件還沒領的信不能刪', r)

// 領取
let s = await getSave(A)
r = await call(A, 'mail_claim', { p_ids: [m1.id], p_rev: s.rev - 1 }); ok(!r.ok && r.reason === 'stale', '存檔版本不符：不領（請用戶端先同步）', r)
r = await call(B, 'mail_claim', { p_ids: [m1.id], p_rev: (await getSave(B)).rev }); ok(!r.ok && r.reason === 'none', '別人的信領不到', r)
r = await call(A, 'mail_claim', { p_ids: [m1.id], p_rev: s.rev })
ok(r.ok && r.rev === s.rev + 1 && r.data.gold === 5100 && r.data.dia === 50 && cnt(r.data, 'stone') === 150 && cnt(r.data, 'g_sword2') === 1 && r.data.bagNew === true, '領取：金幣 +5000、鑽石 +50、強化石 150（分 2 格堆疊）、裝備進背包', r.data && { gold: r.data.gold, dia: r.data.dia })
ok(r.data.bag.filter((o) => o && o.k === 'stone').length === 2, '強化石照堆疊上限 99 分格')
let rev = r.rev, data = r.data
r = await call(A, 'mail_claim', { p_ids: [m1.id], p_rev: rev }); ok(!r.ok && r.reason === 'none', '同一封不能再領一次', r)
s = await getSave(A); ok(s.data.gold === 5100 && cnt(s.data, 'stone') === 150, '重複領取沒有多給')
r = await call(A, 'mail_count', {}); ok(r.unread === 0 && r.unclaimed === 0, '領完：紅點消失', r)
ok((await db.query(`select count(*)::int c from public.audit_log where action = 'mail_claim' and target = $1`, [A])).rows[0].c === 1, '領取寫進營運紀錄')

// 領到的東西能正常存檔（嚴格模式的存檔檢查不會把它們當成憑空變出來的）
r = await call(A, 'save_put', { p_data: data, p_rev: rev }); ok(r.ok && !r.fixed, '領到的裝備、強化石、金幣、鑽石可以正常存檔', r)
rev = r.rev
// 鑽石只能由伺服器發放
r = await call(A, 'save_put', { p_data: { ...data, dia: 99999 }, p_rev: rev }); ok(r.ok && r.fixed && r.data.dia === 50, '存檔把鑽石改多：伺服器改回 50', r.data && r.data.dia)
rev = r.rev
r = await call(A, 'save_put', { p_data: { ...data, dia: 'x' }, p_rev: rev }); ok(r.ok && r.fixed && r.data.dia === 50, '鑽石欄位亂填：改回雲端的數量', r.data && r.data.dia)
rev = r.rev
r = await call(A, 'save_put', { p_data: { ...data, dia: 20 }, p_rev: rev }); ok(r.ok && r.fixed && r.data.dia === 50, '存檔把鑽石改少：也改回 50（花鑽石只能由伺服器函式，P0-14）', r)
rev = r.rev
r = await call(B, 'save_put', { p_data: mkSave({ dia: 500 }), p_rev: (await getSave(B)).rev }); ok(r.ok && r.fixed && !('dia' in r.data), '沒收過鑽石的人不能自己加鑽石', r.data)

r = await call(A, 'mail_delete', { p_ids: [m1.id] }); ok(r.n === 1 && r.kept === 0, '領完的信可以刪除', r)
ok((await call(A, 'mail_list', {})).length === 0, '刪除後信箱看不到')
ok((await db.query(`select count(*)::int c from public.mails where id = $1`, [m1.id])).rows[0].c === 1, '刪除只是隱藏，紀錄還在')

// ── 背包空間不足
const full = mkSave({ gold: 10, bag: Array.from({ length: 48 }, (_, i) => ({ u: i + 1, k: 'w_sword1' })), uid: 48 })
await db.query(`update public.saves set data = $2 where user_id = $1`, [B, JSON.stringify(full)])
r = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: B, p_sender: 'GM 小葛', p_title: '活動獎勵', p_body: '', p_items: [{ k: 'gold', n: 300 }, { k: 'g_ring1', n: 2 }, { k: 'stone', n: 10 }] })
const mb = (await call(B, 'mail_list', {}))[0]
ok(mb.sender === 'GM 小葛', '可以自訂寄件人名稱')
let sb = await getSave(B)
r = await call(B, 'mail_claim', { p_ids: [mb.id], p_rev: sb.rev }); ok(!r.ok && r.reason === 'room' && r.need === 3, '背包滿：整封不領，告訴玩家還差 3 格', r)
let sb2 = await getSave(B); ok(sb2.rev === sb.rev && sb2.data.gold === 10 && sb2.data.box.length === 0, '背包滿時存檔完全沒變（金幣也沒先給，不會進暫存箱、不會折金幣）')
ok(!(await call(B, 'mail_list', {}))[0].claimed, '信還在、附件還沒領')
full.bag[0] = null; full.bag[1] = null; await db.query(`update public.saves set data = $2 where user_id = $1`, [B, JSON.stringify(full)])
r = await call(B, 'mail_claim', { p_ids: [mb.id], p_rev: sb.rev }); ok(!r.ok && r.reason === 'room' && r.need === 1, '空出 2 格還差 1 格', r)
full.bag[2] = null; await db.query(`update public.saves set data = $2 where user_id = $1`, [B, JSON.stringify(full)])
r = await call(B, 'mail_claim', { p_ids: [mb.id], p_rev: sb.rev }); ok(r.ok && r.need === 0 && cnt(r.data, 'g_ring1') === 2 && cnt(r.data, 'stone') === 10 && r.data.gold === 310, '空出 3 格就能整封領取', r)

// ── 全部領取：放得下的先領，放不下的留著
let sa = await getSave(A); const ab = sa.data.bag.map((o, i) => o || (i < 47 ? { u: 900 + i, k: 'w_head1' } : null)) // 只剩 1 格
await db.query(`update public.saves set data = $2 where user_id = $1`, [A, JSON.stringify({ ...sa.data, bag: ab })])
for (const [t, it] of [['一', [{ k: 'g_head1', n: 2 }]], ['二', [{ k: 'gold', n: 77 }]], ['三', [{ k: 'jobbook', n: 1 }]], ['四', []]]) await call(GM, 'gm_mail_send', { p_target: 'one', p_user: A, p_sender: '', p_title: '信' + t, p_body: '', p_items: it })
list = await call(A, 'mail_list', {}); ok(list.length === 4 && list[0].title === '信四', '信箱新的在前', list.map((x) => x.title))
sa = await getSave(A)
r = await call(A, 'mail_claim', { p_ids: list.map((x) => x.id), p_rev: sa.rev })
ok(r.ok && r.got.length === 2 && r.need === 1 && r.data.gold === sa.data.gold + 77 && cnt(r.data, 'jobbook') === 1 && cnt(r.data, 'g_head1') === 0, '全部領取：金幣與勇者手記領到，2 件頭盔放不下（還差 1 格）留在信裡', r)
list = await call(A, 'mail_list', {}); ok(list.find((x) => x.title === '信一').claimed === false && list.find((x) => x.title === '信二').claimed, '放不下的那封還沒領')
r = await call(A, 'mail_count', {}); ok(r.unclaimed === 1, '紅點：還有 1 封附件沒領', r)
r = await call(A, 'mail_delete', { p_ids: list.map((x) => x.id) }); ok(r.n === 3 && r.kept === 1, '一鍵刪除：沒附件／已領的刪掉，附件沒領的保留', r)

// ── 全體玩家（含沒上線、還沒建角色的帳號）
r = await call(GM, 'gm_mail_scope', { p_target: 'all', p_user: null }); ok(r.n === 4, '收件範圍（全體）：目前 4 個帳號', r)
r = await call(GM, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: '', p_title: '開服紀念', p_body: '祝冒險順利', p_items: [{ k: 'purse2', n: 1 }] })
ok(r.ok && r.n === 4, '全體群發：4 位收件人', r)
for (const u of [GM, A, B, C]) { const l = await call(u, 'mail_list', {}); ok(l.some((x) => x.title === '開服紀念'), '每個帳號都收到（含離線、還沒建角色的帳號）') }
r = await call(C, 'mail_claim', { p_ids: [(await call(C, 'mail_list', {}))[0].id], p_rev: 0 }); ok(!r.ok && r.reason === 'nosave', '還沒建角色：先建角色才能領（信會留著）', r)
const D = await user('late@example.com'); await call(D, 'account_bootstrap', {})
ok((await call(D, 'mail_list', {})).length === 0, '寄出之後才註冊的帳號不會收到（全體 = 寄送當下的帳號）')

// ── 停權
await db.query(`update public.profiles set banned = true where id = $1`, [B])
r = await call(B, 'mail_claim', { p_ids: [(await call(B, 'mail_list', {}))[0].id], p_rev: (await getSave(B)).rev }); ok(!r.ok && r.reason === 'banned', '停權的帳號不能領', r)
await db.query(`update public.profiles set banned = false where id = $1`, [B])

// ── 發送紀錄
const log = await call(GM, 'gm_mail_log', {})
ok(Array.isArray(log) && log.length === 7 && log[0].title === '開服紀念' && log[0].target === 'all' && log[0].n === 4, '發送紀錄：新的在前、含收件範圍與人數', log[0])
const lb = log.find((x) => x.title === '活動獎勵'); ok(lb.target === 'one' && lb.n === 1 && lb.claimed === 1 && lb.read === 1 && lb.sender === 'GM 小葛' && lb.items.length === 3, '發送紀錄：已讀、已領取人數與附件', lb)
ok((await db.query(`select count(*)::int c from public.audit_log where action = 'mail_send'`)).rows[0].c === 7, '每次寄信都寫進營運紀錄')

// ── 資料重置：清信、保留發送紀錄
r = (await db.query(`select public._season_reset('RESET EPOCH 1') as r`)).rows[0].r
ok(r.ok && r.counts.mails > 0, '資料重置會先備份郵件', r.counts)
ok((await db.query(`select count(*)::int c from public.mails`)).rows[0].c === 0 && (await db.query(`select count(*)::int c from public.mail_batches`)).rows[0].c === 7, '重置後郵件清空、發送紀錄保留')

console.log(`\n${n - fails} / ${n} 通過`)
process.exit(fails ? 1 : 0)
