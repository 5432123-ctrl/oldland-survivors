// 多人團本（raid）伺服器規則的自動測試（PGlite，schema.sql＋loot.sql）
//   node tools/test-raid.mjs
// 驗證：開關與站別隔離、組隊（建立／代碼加入／公開清單／邀請／踢人／準備）、隨機匹配、開戰條件、
//       結算（過半數一致、時間下限、掛機不發、重送不重複）、每週 5 免費＋5 鑽石追加、Beta 用測試錢包且不寫存檔、
//       正式站扣存檔鑽石並把裝備放進背包、逾時隊員清理、戰鬥中離開、週重置、更新檔可重複執行。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
await db.query(`update public.game_config set v = '{"on":{"prod":"all","beta":"off"}}' where k = 'potdrop'`) // 隨機藥水預設停用（test-potsrc.mjs）；這支驗證道具抽樣的機率，用打開的開關測
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.227.0', PROD = 'prod.155.0' // Beta 的團本最低用戶端版本 raid.cv.beta = 227（v1.18.3 封包簽章；團本 1.20 時是 213）
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const ep = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1
const mk = async (name, role, guest, noHell) => {
    const u = guest ? await anon() : await user(name + '@example.com')
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave({ ep: typeof ep === 'number' ? ep : 1 }), p_rev: 0 })
    await setSave(u, mkSave({ name, cls: 'knight', ep: typeof ep === 'number' ? ep : 1 }))
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role || 'tester'])
    if (!noHell) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 1), ($1, 'goblin', 2) on conflict do nothing`, [u]) // 入場資格：曾經通關哥布林之夜・地獄
    return u
}
const back = (room, s) => db.query(`update public.raid_rooms set started_at = now() - make_interval(secs => $2) where id = $1`, [room, s])
// v3（2026-12-16）無獎勵參與：這支測試驗證的是舊規則（次數用完／付不起追加不能匹配與開戰、用完免費次數後自動扣追加鑽石），所以先把開關關掉；新規則在 tools/test-raid-norw.mjs
await db.query(`update public.game_config set v = v || '{"norw":{"on":{"prod":"off","beta":"off"}}}'::jsonb where k = 'raid'`)
const A = await mk('ra'), B = await mk('rb'), C = await mk('rc', 'tester', true), D = await mk('rd'), E = await mk('re'), P1 = await mk('rp', 'player')

// ── 1. 開關 ──
let r = await call(P1, 'raid_state')
ok(r.ok === false && r.reason === 'off', 'Beta：一般玩家拿到 off', r)
r = await call(A, 'raid_state', {}, PROD)
ok(r.ok === false && r.reason === 'off', '正式站：預設關閉（測試玩家也是 off）', r)
r = await call(A, 'raid_create', { p_boss: 'gobking', p_pub: false }, PROD)
ok(r.ok === false && r.reason === 'off', '正式站：不能開房', r)
r = await call(A, 'raid_state')
ok(r.ok && r.week.free === 5 && r.week.extra === 5 && r.week.left === 10 && r.week.cost === 0 && r.room === null, 'Beta 測試玩家：5 免費＋5 追加，尚未入隊', r.week)
ok(r.cfg.boss.gobking && r.cfg.boss.gobking.limit === 480 && r.cfg.price.length === 5, '設定：哥布林王、時限與追加價格', r.cfg)
const rs = new Date(r.week.reset), tw = new Date(rs.getTime() + 8 * 3600e3)
ok(tw.getUTCDay() === 1 && tw.getUTCHours() === 0 && tw.getUTCMinutes() === 0 && r.week.reset > Date.now() && r.week.reset - Date.now() <= 7 * 86400e3, '重置時間＝下週一台灣時間 00:00', rs.toISOString())

// ── 1b. 入場資格（v2）：曾經通關哥布林之夜・地獄 ──
{
    const NH = await mk('rnh', 'tester', false, true)
    r = await call(NH, 'raid_state'); ok(r.ok && r.unl && r.unl.gobking === false && r.cfg.boss.gobking.need && r.cfg.boss.gobking.need.dg === 'goblin' && r.cfg.boss.gobking.need.df === 2, '沒有地獄通關：狀態顯示鎖定與解鎖條件', { unl: r.unl, need: r.cfg.boss.gobking.need })
    r = await call(A, 'raid_state'); ok(r.unl && r.unl.gobking === true, '有地獄通關：已解鎖', r.unl)
    r = await call(NH, 'raid_create', { p_boss: 'gobking', p_pub: true }); ok(r.reason === 'need', '鎖定：不能建立隊伍', r)
    r = await call(NH, 'raid_match', { p_boss: 'gobking' }); ok(r.reason === 'need', '鎖定：不能隨機匹配', r)
    ok((await one(`select count(*)::int c from public.raid_rooms where leader = $1`, [NH])).c === 0, '鎖定：沒有留下空房間')
    r = await call(A, 'raid_create', { p_boss: 'gobking', p_pub: true }); const nr = r.room
    r = await call(NH, 'raid_join', { p_room: null, p_code: nr.code }); ok(r.reason === 'need', '鎖定：隊伍代碼加入被擋', r)
    r = await call(NH, 'raid_join', { p_room: nr.id, p_code: null }); ok(r.reason === 'need', '鎖定：公開招募加入被擋', r)
    r = await call(A, 'raid_invite', { p_name: 'rnh' }); ok(r.reason === 'tneed', '鎖定：邀請時就告知對方尚未解鎖', r)
    await db.query(`insert into public.raid_invites (room, from_name, to_uid) values ($1, 'ra', $2)`, [nr.id, NH])
    const iv = await one(`select id from public.raid_invites where to_uid = $1`, [NH])
    r = await call(NH, 'raid_inv', { p_id: iv.id, p_yes: true }); ok(r.reason === 'need', '鎖定：就算拿到邀請也加入不了', r)
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 1)`, [NH])
    r = await call(NH, 'raid_join', { p_room: null, p_code: nr.code }); ok(r.reason === 'need', '只通關困難：仍然鎖定', r)
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2)`, [NH])
    r = await call(NH, 'raid_join', { p_room: null, p_code: nr.code }); ok(r.ok && r.room && r.room.mem.length === 2, '補上地獄通關紀錄（既有紀錄承認）：可以加入', r.room && r.room.mem)
    await call(NH, 'raid_set', { p_op: 'ready' })
    await db.query(`delete from public.run_firsts where user_id = $1 and diff = 2`, [NH]) // 模擬資格在等待室裡失效（正常不會發生）：開戰時再檢查一次
    r = await call(A, 'raid_start'); ok(r.reason === 'need' && r.who === 'rnh', '開戰時伺服器再驗證每一位隊員的資格', r)
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2)`, [NH])
    await call(NH, 'raid_set', { p_op: 'leave' }); await call(A, 'raid_set', { p_op: 'leave' })
    const cfg0 = (await one(`select v from public.game_config where k = 'raid'`)).v
    await db.query(`update public.game_config set v = jsonb_set(v, '{boss,gobking,need}', '[{"dg":"goblin","df":2},{"dg":"crypt","df":0}]') where k = 'raid'`)
    r = await call(A, 'raid_state'); ok(r.unl.gobking === false, '可擴充：多個條件全部都要符合（陣列）', r.unl)
    await db.query(`update public.game_config set v = $1 where k = 'raid'`, [JSON.stringify(cfg0)])
}

// ── 2. 自行組隊 ──
r = await call(A, 'raid_create', { p_boss: 'nope', p_pub: false }); ok(r.reason === 'bad', '不存在的 BOSS：bad', r)
r = await call(A, 'raid_create', { p_boss: 'gobking', p_pub: false })
ok(r.ok && r.room && r.room.lead && r.room.mem.length === 1 && r.room.mem[0].r && /^[0-9A-F]{6}$/.test(r.room.code) && r.room.key === null, '建立隊伍：隊長、已準備、有代碼；房間金鑰開戰前不發（v1.18.3）', r.room)
const room1 = r.room.id, code1 = r.room.code
r = await call(A, 'raid_start'); ok(r.reason === 'few', '一個人不能開戰', r)
r = await call(B, 'raid_state', { p_list: true }); ok(r.list.length === 0, '不公開的隊伍不在清單上', r.list)
r = await call(B, 'raid_join', { p_room: room1, p_code: null }); ok(r.reason === 'gone', '不公開的隊伍不能用清單加入', r)
r = await call(B, 'raid_join', { p_room: null, p_code: code1.toLowerCase() })
ok(r.ok && r.room.id === room1 && r.room.mem.length === 2 && !r.room.lead && r.room.me === 1 && !r.room.mem[1].r, '用代碼加入（不分大小寫），尚未準備', r.room)
r = await call(A, 'raid_start'); ok(r.reason === 'unready' && r.who === 'rb', '有人沒準備不能開戰', r)
r = await call(B, 'raid_start'); ok(r.reason === 'gone', '不是隊長不能開戰', r)
r = await call(A, 'raid_set', { p_op: 'pub' }); ok(r.ok && r.room.pub, '隊長改成公開招募')
r = await call(C, 'raid_state', { p_list: true }); ok(r.list.length === 1 && r.list[0].id === room1 && r.list[0].n === 2 && r.list[0].lead === 'ra', '公開清單看得到（人數、隊長）', r.list)
r = await call(C, 'raid_join', { p_room: room1, p_code: null }); ok(r.ok && r.room.mem.length === 3 && r.room.me === 2, '訪客帳號從清單加入（和 Google 帳號同規則）', r.room)
r = await call(B, 'raid_set', { p_op: 'kick', p_slot: 2 }); ok(r.reason === 'bad', '隊員不能踢人', r)
r = await call(A, 'raid_set', { p_op: 'kick', p_slot: 2 }); ok(r.ok && r.room.mem.length === 2, '隊長踢人')
r = await call(C, 'raid_state'); ok(r.ok && r.room === null, '被踢的人回到沒有隊伍')
// 邀請
r = await call(A, 'raid_invite', { p_name: 'nobody' }); ok(r.reason === 'nouser', '邀請不存在的名字：nouser', r)
r = await call(A, 'raid_invite', { p_name: 'rp' }); ok(r.reason === 'nouser', '邀請沒有開放資格的玩家：nouser', r)
r = await call(A, 'raid_invite', { p_name: 'RD' }); ok(r.ok, '邀請（名字不分大小寫）', r)
r = await call(D, 'raid_state'); ok(r.inv.length === 1 && r.inv[0].n === 'ra' && r.inv[0].boss === 'gobking', '被邀請的人看到邀請', r.inv)
const inv1 = r.inv[0].id
r = await call(E, 'raid_inv', { p_id: inv1, p_yes: true }); ok(r.reason === 'gone', '別人不能用我的邀請', r)
r = await call(D, 'raid_inv', { p_id: inv1, p_yes: true }); ok(r.ok && r.room.id === room1 && r.room.mem.length === 3, '接受邀請加入', r.room)
r = await call(D, 'raid_state'); ok(r.inv.length === 0, '邀請用過就消失')
r = await call(A, 'raid_invite', { p_name: 're' }); r = await call(E, 'raid_state'); r = await call(E, 'raid_inv', { p_id: r.inv[0].id, p_yes: false })
ok(r.ok && r.room === null, '拒絕邀請', r); r = await call(E, 'raid_state'); ok(r.inv.length === 0, '拒絕後邀請消失')
r = await call(E, 'raid_join', { p_room: room1, p_code: null }); r = await call(C, 'raid_join', { p_room: room1, p_code: null })
ok(r.reason === 'full', '4 人滿了', r)
r = await call(E, 'raid_set', { p_op: 'leave' }); ok(r.ok && r.room === null, '離開隊伍')
r = await call(D, 'raid_set', { p_op: 'leave' })
// 一個帳號同時只在一個隊伍
r = await call(B, 'raid_create', { p_boss: 'gobking', p_pub: true }); const room2 = r.room.id
ok(r.ok && room2 !== room1 && r.room.lead, 'B 另開隊伍')
r = await call(A, 'raid_state'); ok(r.room.mem.length === 1, 'B 自動離開原本的隊伍', r.room.mem)
r = await call(B, 'raid_join', { p_room: null, p_code: code1 }); ok(r.ok && r.room.id === room1, 'B 回到 A 的隊伍')
ok((await one(`select state from public.raid_rooms where id = $1`, [room2])).state === 'open', '（B 的空房間等清理）')
// 逾時清理
await db.query(`update public.raid_members set seen_at = now() - interval '40 seconds' where room = $1 and user_id = $2`, [room1, B])
r = await call(A, 'raid_state'); ok(r.room.mem.length === 1, '25 秒沒回報的隊員被清掉', r.room.mem)
r = await call(B, 'raid_join', { p_room: null, p_code: code1 }); r = await call(B, 'raid_set', { p_op: 'ready' }); ok(r.room.mem[1].r, 'B 準備')
// 隊長離開 → 換隊長
r = await call(A, 'raid_set', { p_op: 'leave' }); r = await call(B, 'raid_state'); ok(r.room.lead && r.room.mem.length === 1, '隊長離開，隊長換人', r.room)
r = await call(A, 'raid_join', { p_room: null, p_code: code1 }); r = await call(A, 'raid_set', { p_op: 'ready' })

// ── 3. 開戰與結算（2 人） ──
r = await call(B, 'raid_start'); ok(r.ok && r.room.state === 'run' && r.room.el >= 0 && r.room.el < 5 && r.room.key.length === 64, '開戰：state run、有經過秒數', r.room)
r = await call(B, 'raid_start'); ok(r.ok && r.room.state === 'run', '重送開戰：回傳同一場')
r = await call(C, 'raid_join', { p_room: null, p_code: code1 }); ok(r.reason === 'gone', '開戰後不能加入', r)
r = await call(A, 'raid_create', { p_boss: 'gobking', p_pub: false }); ok(r.reason === 'busy', '戰鬥中不能另開隊伍', r)
r = await call(A, 'raid_end', { p_room: room1, p_res: 'win', p_t: 10, p_act: [0, 1], p_rev: 0 }); ok(r.reason === 'early', '太早回報通關：early', r)
ok((await one(`select count(*)::int c from public.asset_flags where kind = 'raid_early'`)).c === 1, '太早通關記一筆異常')
await back(room1, 200)
r = await call(P1, 'raid_end', { p_room: room1, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.reason === 'gone', '不是隊員不能結算', r)
r = await call(A, 'raid_end', { p_room: room1, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.wait === true, '2 人：只有 1 票通關 → 等隊友', r)
const svA0 = await getSave(A)
r = await call(B, 'raid_end', { p_room: room1, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 })
ok(r.ok && r.win && !r.wait && Array.isArray(r.items) && r.test === true && r.cost === 0 && r.week.fu === 1 && r.week.left === 9, '第 2 票到：B 拿到結果、扣 1 次免費', r)
ok(Array.isArray(r.bag) && r.bag.length >= 1 && r.bag[0][0] === 'purse2' && !r.data, 'Beta：通關道具至少一樣（金幣袋），只展示、不回傳存檔', r.bag)
const resB = JSON.stringify(r.items)
r = await call(B, 'raid_end', { p_room: room1, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 })
ok(r.ok && r.dup && JSON.stringify(r.items) === resB && r.week.fu === 1, '重送結算：同一份結果、不再扣次數', r)
r = await call(A, 'raid_end', { p_room: room1, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win && r.week.fu === 1, 'A 重送拿到自己的結果', r)
const svA1 = await getSave(A)
ok(svA1.rev === svA0.rev && JSON.stringify(svA1.data) === JSON.stringify(svA0.data), 'Beta：存檔完全不變（掉落只記在結果裡）')
r = await call(A, 'raid_state'); ok(r.room === null && r.week.fu === 1, '結算後離開房間')
ok((await one(`select count(*)::int c from public.audit_log where action = 'raid_end'`)).c === 2, '兩筆結算紀錄')

// ── 4. 失敗不扣次數／掛機不發／戰鬥中離開 ──
const fight = async (us, auto) => { let q = await call(us[0], 'raid_create', { p_boss: 'gobking', p_pub: false }); const id = q.room.id, cd = q.room.code; for (const u of us.slice(1)) { await call(u, 'raid_join', { p_room: null, p_code: cd }); await call(u, 'raid_set', { p_op: 'ready' }) } q = await call(us[0], 'raid_start'); if (!q.ok) throw new Error('start ' + JSON.stringify(q)); await back(id, 200); return id }
let rm = await fight([A, B])
r = await call(A, 'raid_end', { p_room: rm, p_res: 'fail', p_t: 480, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win === false && r.week.fu === 1, '失敗（超時／全滅）：不扣次數', r)
r = await call(B, 'raid_end', { p_room: rm, p_res: 'win', p_t: 480, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win === false, '房間已判定失敗：之後回報通關也沒用', r)
rm = await fight([A, B, C])
r = await call(A, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.wait, '3 人：1 票等待')
r = await call(B, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win && !r.afk && r.week.fu === 2, '3 人：2 票過半通關', r)
r = await call(C, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1, 2], p_rev: 0 })
ok(r.ok && r.win && r.afk && r.items.length === 0 && r.week.fu === 0, '隊友都說 C 沒參與：C 沒有獎勵、不扣次數（自己說有也沒用）', r)
rm = await fight([A, B])
r = await call(B, 'raid_set', { p_op: 'leave' }); ok(r.ok, '戰鬥中離開')
r = await call(B, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.reason === 'left', '離開的人不能結算', r)
r = await call(A, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0], p_rev: 0 }); ok(r.ok && r.win && r.week.fu === 2, '隊友離開後剩下的人照常通關', r)
// 隊友斷線沒回報：第一票 10 秒後放行
rm = await fight([A, B])
r = await call(A, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.wait, '隊友沒回報：先等')
await db.query(`update public.raid_rooms set first_win = now() - interval '11 seconds' where id = $1`, [rm])
r = await call(A, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win && r.week.fu === 3, '10 秒後隊友仍沒回報：放行並記一筆留意', r)
ok((await one(`select count(*)::int c from public.asset_flags where kind = 'raid_minority'`)).c === 1, '少數票通關有留意紀錄')
r = await call(B, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win && r.week.fu === 3, '斷線回來的隊友（A 看到他有參與）補領自己的結果', r)
// 超過時限才回報的通關
rm = await fight([A, B]); await back(rm, 480 + 141)
r = await call(A, 'raid_end', { p_room: rm, p_res: 'win', p_t: 621, p_act: [0, 1], p_rev: 0 }); ok(r.ok && r.win === false, '超過時限＋結算緩衝才回報的通關＝失敗', r)
await call(B, 'raid_end', { p_room: rm, p_res: 'fail', p_t: 541, p_act: [0, 1], p_rev: 0 })

// ── 5. 每週次數與鑽石（Beta 測試錢包） ──
const win2 = async (cl) => { const id = await fight2(cl); return id }
const fight2 = async () => { const id = await fight([A, B]); return id }
const both = async (id) => { await call(A, 'raid_end', { p_room: id, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); const b = await call(B, 'raid_end', { p_room: id, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); const a = await call(A, 'raid_end', { p_room: id, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); return [a, b] }
await db.query(`update public.raid_week set free = case when user_id = $1 then 4 else 3 end where env = 'beta' and user_id in ($1, $2)`, [A, B])
rm = await fight2(); let [a, b] = await both(rm)
ok(a.week.fu === 5 && a.week.cost === 200 && a.week.left === 5, 'A 用完 5 次免費：下一次 200 鑽（固定價）', a.week)
r = await call(A, 'raid_match', { p_boss: 'gobking' }); ok(r.reason === 'dia', '沒鑽石不能匹配', r)
r = await call(B, 'raid_create', { p_boss: 'gobking', p_pub: false }); await call(A, 'raid_join', { p_room: null, p_code: r.room.code }); await call(A, 'raid_set', { p_op: 'ready' })
r = await call(B, 'raid_start'); ok(r.reason === 'dia' && r.who === 'ra', '隊員沒鑽石：不能開戰並指出是誰', r)
await db.query(`insert into public.soul_tdia (user_id, n) values ($1, 1000) on conflict (user_id) do update set n = 1000`, [A])
r = await call(B, 'raid_start'); ok(r.ok && r.room.state === 'run', '有測試鑽石就能開戰'); await back(r.room.id, 200)
;[a, b] = await both(r.room.id)
ok(a.win && a.cost === 200 && a.cur === 'tdia' && a.week.pu === 1 && a.week.dia === 800 && a.week.cost === 200, '成功才扣：測試鑽石 −200，下一次仍是 200', a)
ok(JSON.stringify((await getSave(A)).data) === JSON.stringify(svA0.data), 'Beta 追加：存檔的鑽石與背包都沒動')
ok(b.week.fu === 5 && b.cost === 0 && b.week.pu === 0, 'B 用的是最後一次免費', b.week)
await db.query(`insert into public.soul_tdia (user_id, n) values ($1, 1000) on conflict (user_id) do update set n = 1000`, [B])
// 失敗不扣鑽石
rm = await fight2(); await call(A, 'raid_end', { p_room: rm, p_res: 'fail', p_t: 480, p_act: [0, 1], p_rev: 0 }); await call(B, 'raid_end', { p_room: rm, p_res: 'fail', p_t: 480, p_act: [0, 1], p_rev: 0 })
r = await call(A, 'raid_state'); ok(r.week.dia === 800 && r.week.pu === 1, '失敗不扣鑽石也不扣次數', r.week)
// 開戰後鑽石不夠
rm = await fight2(); await db.query(`update public.soul_tdia set n = 5 where user_id = $1`, [A]); [a, b] = await both(rm)
ok(a.win && a.nodia && a.items.length === 0 && a.week.pu === 1 && a.week.dia === 5, '開戰後鑽石被花掉：沒有獎勵、不扣次數、不扣成負數', a)
await db.query(`update public.soul_tdia set n = 1000 where user_id = $1`, [A])
await db.query(`insert into public.soul_tdia (user_id, n) values ($1, 1000) on conflict (user_id) do update set n = 1000`, [B])
for (let i = 2; i <= 5; i++) { rm = await fight2(); [a, b] = await both(rm); ok(a.cost === 200, `追加第 ${i} 次：200 鑽`, a.cost) }
ok(a.week.left === 0 && a.week.cost === null && a.week.pu === 5 && a.week.dia === 1000 - 800, '10 次用完：left 0，總共花 1,000（其中 200 在補鑽前）', a.week)
ok(+(await one(`select spent from public.raid_week where user_id = $1 and env = 'beta'`, [A])).spent === 1000, 'raid_week.spent = 1000')
r = await call(B, 'raid_create', { p_boss: 'gobking', p_pub: false }); await call(A, 'raid_join', { p_room: null, p_code: r.room.code }); await call(A, 'raid_set', { p_op: 'ready' })
r = await call(B, 'raid_start'); ok(r.reason === 'quota', '本週 10 次用完：不能再開戰', r)
await call(A, 'raid_set', { p_op: 'leave' }); await call(B, 'raid_set', { p_op: 'leave' })
// 週重置：把紀錄改成上週
await db.query(`update public.raid_week set wk = wk - 7 where user_id in ($1, $2)`, [A, B])
r = await call(A, 'raid_state'); ok(r.week.fu === 0 && r.week.pu === 0 && r.week.left === 10, '新的一週：次數重置', r.week)
ok((await one(`select public._raid_wk() = date_trunc('week', now() at time zone 'Asia/Taipei')::date as ok, extract(isodow from public._raid_wk())::int as d`)).d === 1, '_raid_wk 是週一')

// ── 6. 隨機匹配 ──
for (const u of [A, B, C, D, E]) await call(u, 'raid_set', { p_op: 'leave' })
r = await call(C, 'raid_match', { p_boss: 'gobking' }); ok(r.ok && r.room.auto && r.room.lead && r.room.mem.length === 1 && r.room.mem[0].r, '匹配：沒有房間就開一個等人', r.room)
const mroom = r.room.id
r = await call(C, 'raid_match', { p_boss: 'gobking' }); ok(r.ok && r.room.id === mroom, '重複按匹配：還是同一個房間')
r = await call(D, 'raid_match', { p_boss: 'gobking' }); ok(r.ok && r.room.id === mroom && r.room.mem.length === 2 && r.room.mem[1].r && typeof r.room.idle === 'number', '第二個人配進同一個房間、自動準備', r.room)
r = await call(E, 'raid_state', { p_list: true }); ok(!r.list.some((x) => x.id === mroom), '匹配房間不在公開清單')
r = await call(D, 'raid_set', { p_op: 'leave' }); r = await call(C, 'raid_state'); ok(r.room.mem.length === 1, '匹配取消：離開')
r = await call(D, 'raid_match', { p_boss: 'gobking' }); r = await call(E, 'raid_match', { p_boss: 'gobking' }); r = await call(A, 'raid_match', { p_boss: 'gobking' })
ok(r.ok && r.room.id === mroom && r.room.mem.length === 4, '配滿 4 人', r.room.mem.length)
r = await call(B, 'raid_match', { p_boss: 'gobking' }); ok(r.ok && r.room.id !== mroom && r.room.mem.length === 1, '第 5 個人開新房間')
await call(B, 'raid_set', { p_op: 'leave' })
r = await call(D, 'raid_start'); ok(r.ok && r.room && r.room.state === 'run', '匹配房間配滿 4 人：伺服器自動開戰（v1.18.5 T-A28，不再只靠隊長）', r)
r = await call(C, 'raid_start'); ok(r.ok && r.room.state === 'run' && r.room.mem.length === 4, '4 人開戰'); await back(mroom, 300)
// 4 人：3 票才過半
r = await call(C, 'raid_end', { p_room: mroom, p_res: 'win', p_t: 300, p_act: [0, 1, 2, 3], p_rev: 0 }); ok(r.wait, '4 人：1 票等')
r = await call(D, 'raid_end', { p_room: mroom, p_res: 'win', p_t: 300, p_act: [0, 1, 2, 3], p_rev: 0 }); ok(r.wait, '4 人：2 票還是等')
r = await call(E, 'raid_end', { p_room: mroom, p_res: 'win', p_t: 300, p_act: [0, 1, 2, 3], p_rev: 0 }); ok(r.ok && r.win && !r.afk, '4 人：3 票通關', r)
r = await call(A, 'raid_end', { p_room: mroom, p_res: 'fail', p_t: 300, p_act: [0, 1, 2, 3], p_rev: 0 }); ok(r.ok && r.win && r.week.fu === 1, '第 4 人回報失敗但房間已通關、隊友看到他有參與：照樣有獎勵', r)

// ── 7. 正式站：扣存檔鑽石、裝備進背包 ──
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{boss,gobking,pq}', '[0,0,60,30,10,0]'), '{boss,gobking,bag}', '[[100,[["purse2",1,1,1]]]]') where k = 'raid'`)
const lc0 = (await one(`select v from public.game_config where k = 'loot'`)).v, gearOf = (b) => b.filter((x) => x && !(x.k in lc0.stack))
const P2 = await mk('rq', 'player'), P3 = await mk('rr', 'player', true)
r = await call(P2, 'raid_state', {}, PROD); ok(r.ok && r.env === 'prod' && r.week.dia === 0, '正式站開放後一般玩家可用', r.week)
r = await call(P2, 'raid_state', {}, BETA); ok(r.reason === 'off', '一般玩家在 Beta 站仍是 off')
r = await call(P2, 'raid_create', { p_boss: 'gobking', p_pub: true }, PROD); const proom = r.room.id
r = await call(A, 'raid_state', { p_list: true }, BETA); ok(!r.list.some((x) => x.id === proom), '正式站的隊伍不會出現在 Beta 清單')
r = await call(A, 'raid_join', { p_room: proom, p_code: null }, BETA); ok(r.reason === 'gone', 'Beta 不能加入正式站的隊伍')
r = await call(P3, 'raid_join', { p_room: proom, p_code: null }, PROD); await call(P3, 'raid_set', { p_op: 'ready' }, PROD)
r = await call(P2, 'raid_start', {}, PROD); ok(r.ok && r.room.state === 'run', '正式站開戰（Google＋訪客）'); await back(proom, 200)
let s2 = await getSave(P2)
r = await call(P2, 'raid_end', { p_room: proom, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: s2.rev }, PROD); ok(r.wait, '正式站：等隊友')
r = await call(P3, 'raid_end', { p_room: proom, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 1 }, PROD); ok(r.reason === 'stale' && typeof r.rev === 'number', '存檔版本不符：stale（不發、不扣）', r)
const s3 = await getSave(P3)
r = await call(P3, 'raid_end', { p_room: proom, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: s3.rev }, PROD)
ok(r.ok && r.win && r.items.length === 1 && r.bag.length === 1 && r.test === false && r.rev === s3.rev + 1 && r.data, '正式站：必掉設定下拿到 1 件裝備＋1 個金幣袋、存檔版本 +1（同一次寫入）', { items: r.items, bag: r.bag, rev: r.rev })
const s3b = await getSave(P3), got = gearOf(s3b.data.bag)
ok(got.length === 1 && got[0].k === r.items[0] && got[0].u === 1 && s3b.rev === s3.rev + 1, '裝備進了背包並配了實體編號', got)
ok(s3b.data.bag.some((x) => x && x.k === 'purse2' && (x.n || 1) === 1) && s3b.data.bagNew === true, '金幣袋進了背包（可堆疊道具）', s3b.data.bag.filter(Boolean))
const lc = (await one(`select v from public.game_config where k = 'loot'`)).v
ok((lc.items[got[0].k].q | 0) >= 2 && lc.dg.goblin.lord.some((x) => x[0] === got[0].k) || (lc.dg.goblin.g2 && lc.dg.goblin.g2.lord.some((x) => x[0] === got[0].k)), '掉的是哥布林終局王掉落池裡藍色以上的裝備', got[0].k)
ok((await one(`select count(*)::int c from public.asset_log where user_id = $1 and ev = 'drop' and ref ->> 'raid' = $2`, [P3, proom])).c === 1, '資產履歷有一筆（ref.raid）')
r = await call(P3, 'raid_end', { p_room: proom, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: s3b.rev }, PROD)
ok(r.dup && (await getSave(P3)).rev === s3b.rev && gearOf((await getSave(P3)).data.bag).length === 1 && (await getSave(P3)).data.bag.filter((x) => x && x.k === 'purse2').length === 1, '正式站重送：不重複發裝備與道具')
s2 = await getSave(P2); r = await call(P2, 'raid_end', { p_room: proom, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: s2.rev }, PROD); ok(r.ok && r.win && r.items.length === 1, 'P2 拿到自己獨立的一件', r.items)
ok(!!(await one(`select 1 as x from public.world_bc where ukey = $1`, ['r:' + proom + ':' + P2])), '藍色以上：世界廣播一筆（唯一鍵）')
// 正式站追加：扣存檔的鑽石
await db.query(`update public.raid_week set free = 5 where user_id = $1 and env = 'prod'`, [P2])
s2 = await getSave(P2); await setSave(P2, { ...s2.data, dia: 250 })
r = await call(P2, 'raid_state', {}, PROD); ok(r.week.cost === 200 && r.week.dia === 250, '正式站：下一次 200 鑽、存檔有 250', r.week)
r = await call(P2, 'raid_create', { p_boss: 'gobking', p_pub: false }, PROD); const pc = r.room.code, proom2 = r.room.id
await call(P3, 'raid_join', { p_room: null, p_code: pc }, PROD); await call(P3, 'raid_set', { p_op: 'ready' }, PROD); await call(P2, 'raid_start', {}, PROD); await back(proom2, 200)
await call(P3, 'raid_end', { p_room: proom2, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: (await getSave(P3)).rev }, PROD)
s2 = await getSave(P2); r = await call(P2, 'raid_end', { p_room: proom2, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: s2.rev }, PROD)
ok(r.ok && r.win && r.cost === 200 && r.cur === 'dia' && r.data.dia === 50 && (await getSave(P2)).data.dia === 50, '正式站追加：存檔鑽石 250 → 50', { cost: r.cost, dia: r.data && r.data.dia })
ok(+(await one(`select coalesce(sum(v), 0) s from public.econ_daily where m = 'dia_out:raid'`)).s === 200, '經濟彙總：dia_out:raid 200（測試鑽石記在 tdia_out）')
// 背包滿：寄 48 小時戰利品信
await db.query(`update public.raid_week set free = 0, paid = 0 where user_id = $1 and env = 'prod'`, [P3])
let s = await getSave(P3); await setSave(P3, { ...s.data, bag: Array(48).fill(0).map((_, i) => ({ u: 100 + i, k: got[0].k })), uid: 200 })
r = await call(P2, 'raid_create', { p_boss: 'gobking', p_pub: false }, PROD); const proom3 = r.room.id
await call(P3, 'raid_join', { p_room: null, p_code: r.room.code }, PROD); await call(P3, 'raid_set', { p_op: 'ready' }, PROD)
await db.query(`update public.raid_week set free = 0, paid = 0 where user_id = $1 and env = 'prod'`, [P2]); r = await call(P2, 'raid_start', {}, PROD); await back(proom3, 200)
await call(P2, 'raid_end', { p_room: proom3, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: (await getSave(P2)).rev }, PROD)
r = await call(P3, 'raid_end', { p_room: proom3, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: (await getSave(P3)).rev }, PROD)
const ml = await one(`select items, kind, expires_at from public.mails where user_id = $1 and kind = 'loot' order by id desc limit 1`, [P3])
ok(r.ok && r.win && r.mail && ml && ml.items.length === 2 && ml.items[0].k === r.items[0] && ml.items[0].u === 201 && ml.items[1].k === 'purse2' && ml.items[1].n === 1, '背包滿：裝備與金幣袋合併寄一封 48 小時戰利品信（裝備帶實體編號）', { mail: r.mail, ml })
ok(+(await one(`select coalesce(sum(v), 0) s from public.econ_daily where m = 'drop_out:purse2' and dim = 'raid:gobking'`)).s >= 2, '經濟彙總：記下團本產出的道具（drop_out:purse2|raid）')
// 全掉落率 0：沒掉東西也算一次有效討伐
await db.query(`update public.game_config set v = jsonb_set(v, '{boss,gobking,pq}', '[0,0,0,0,0,0]') where k = 'raid'`)
rm = await fight([D, E]); await call(D, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); r = await call(E, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 })
ok(r.ok && r.win && r.items.length === 0 && r.bag.length === 1 && r.week.fu === 2, '沒掉裝備：仍然至少一樣道具、照樣算一次有效討伐', r)
// 設定漏填 pq：不發
await db.query(`update public.game_config set v = v #- '{boss,gobking,pq}' where k = 'raid'`)
rm = await fight([D, E]); r = await call(D, 'raid_end', { p_room: rm, p_res: 'win', p_t: 200, p_act: [0, 1], p_rev: 0 }); ok(r.reason === 'off', '設定漏填掉落機率：拒絕（預設不發）', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{boss,gobking,pq}', '[0,0,50,6,1,0]') where k = 'raid'`)
// 逾時的戰鬥房間
await back(rm, 480 + 200); r = await call(D, 'raid_state'); ok(r.room === null, '超過時限很久的戰鬥：查詢時順便關閉', r.room)
ok((await one(`select state, result from public.raid_rooms where id = $1`, [rm])).result === 'fail', '逾時房間記為失敗')

// ── 8. 掉落機率抽樣（預設 50／6／1） ──
{
    const N = 4000, cnt = { 2: 0, 3: 0, 4: 0, x: 0 }
    const rows = (await db.query(`select public._gear_pick(v -> 'dg' -> 'goblin' -> 'lord', v -> 'dg' -> 'goblin' -> 'all', '[0,0,50,6,1,0]'::jsonb, v, 'knight') k from public.game_config, generate_series(1, ${N}) where k = 'loot'`)).rows
    for (const x of rows) { const q = x.k ? lc.items[x.k].q | 0 : 'x'; cnt[q] = (cnt[q] || 0) + 1 }
    ok(Math.abs(cnt[2] / N - 0.5) < 0.04 && Math.abs(cnt[3] / N - 0.06) < 0.02 && cnt[4] / N < 0.025 && !cnt[0] && !cnt[1] && !cnt[5], `抽樣 ${N} 次：藍 ${(cnt[2] / N * 100).toFixed(1)}%、紫 ${(cnt[3] / N * 100).toFixed(1)}%、紅 ${(cnt[4] / N * 100).toFixed(2)}%，沒有白綠金`, cnt)
}

// ── 8b. 通關道具抽樣（預設 bag） ──
{
    const N = 4000, raid = (await one(`select v from public.game_config where k = 'raid'`)).v
    await db.query(`update public.game_config set v = jsonb_set(v, '{boss,gobking,bag}', (select v -> 'boss' -> 'gobking' -> 'bag' from public.game_config where k = 'raid')) where k = 'raid'`)
    const bag0 = [[100, [['purse2', 75, 1, 1], ['purse2', 25, 2, 2]]], [60, [['stone', 1, 3, 5]]], [20, [['jobbook', 1, 1, 1]]], [30, [['pot_w', 1, 2, 2]]]]
    const rows = (await db.query(`select public._raid_bag($1::jsonb) b, public._gear_pick(v -> 'dg' -> 'goblin' -> 'lord', v -> 'dg' -> 'goblin' -> 'all', '[0,0,50,6,1,0]'::jsonb, v, 'knight') k from public.game_config, generate_series(1, ${N}) where k = 'loot'`, [JSON.stringify(bag0)])).rows
    const c = { p1: 0, p2: 0, st: 0, stn: 0, jb: 0, pw: 0, tot: [0, 0, 0, 0, 0, 0, 0] }
    for (const x of rows) { for (const [k, q] of x.b) { if (k === 'purse2') c[q === 1 ? 'p1' : 'p2']++; if (k === 'stone') { c.st++; c.stn += q; if (q < 3 || q > 5) c.bad = 1 } if (k === 'jobbook') c.jb++; if (k === 'pot_w') c.pw++ } c.tot[x.b.length + (x.k ? 1 : 0)]++ }
    ok(c.p1 + c.p2 === N && Math.abs(c.p2 / N - 0.25) < 0.03 && Math.abs(c.st / N - 0.6) < 0.03 && !c.bad && Math.abs(c.jb / N - 0.2) < 0.03 && Math.abs(c.pw / N - 0.3) < 0.03, `道具抽樣 ${N} 次：金幣袋 100%（2 袋 ${(c.p2 / N * 100).toFixed(1)}%）、強化石 ${(c.st / N * 100).toFixed(1)}%（平均 ${(c.stn / c.st).toFixed(2)} 顆）、手記 ${(c.jb / N * 100).toFixed(1)}%、藥水 ${(c.pw / N * 100).toFixed(1)}%`, c)
    ok(c.tot[0] === 0 && c.tot[6] === 0 && c.tot[1] > 0 && c.tot[5] > 0, `每人總件數 1～5：${c.tot.slice(1, 6).map((v, i) => (i + 1) + ' 樣 ' + (v / N * 100).toFixed(1) + '%').join('、')}`, c.tot)
    await db.query(`update public.game_config set v = $1 where k = 'raid'`, [JSON.stringify(raid)])
}

// ── 9. 權限與更新檔 ──
r = await rpc(A, '_raid_sweep', { p_room: room1 }); ok(r.status === 404, '內部函式不對外')
r = await db.query(`select has_function_privilege('authenticated', 'public._raid_enter(uuid, uuid, boolean)', 'execute') a, has_function_privilege('anon', 'public.raid_state(boolean)', 'execute') b, has_table_privilege('authenticated', 'public.raid_rooms', 'select') c`)
ok(!r.rows[0].a && !r.rows[0].b && !r.rows[0].c, '內部函式、未登入、資料表都沒有權限', r.rows[0])
r = await rpc(null, 'raid_state', {}); ok(r.status !== 200, '未登入不能呼叫')
{
    const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'), patch = fs.readFileSync(new URL('../supabase/patch-raid.sql', import.meta.url), 'utf8')
    // v1.18.2：停機維護（patch-maint.sql）改了團本段落的 _raid_gate、raid_end——正式資料庫的順序是 patch-raid.sql → … → patch-maint.sql，「更新檔」＝依序執行
    const maint = fs.readFileSync(new URL('../supabase/patch-maint.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    const a = schema.indexOf('-- @raid-begin'), z = schema.indexOf('-- @raid-end')
    const blocks = schema.replace(/\r\n/g, '\n').slice(a, z + 12).split(/(?=\ncreate or replace function )/).map((b) => (b.startsWith('\ncreate') && b.includes('\nend $$;') ? b.slice(0, b.indexOf('\nend $$;') + 8) : b))
    const p0 = patch.replace(/\r\n/g, '\n')
    ok(a > 0 && blocks.every((b) => p0.includes(b) || maint.includes(b.replace(/^\n/, ''))), 'patch-raid.sql（＋之後的 patch-maint.sql）含 schema.sql 的團本段落（gen-patch-raid.mjs）', blocks.filter((b) => !p0.includes(b) && !maint.includes(b.replace(/^\n/, ''))).map((b) => b.slice(0, 80)))
    const before = (await one(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`)).h
    const wk = (await one(`select count(*)::int c from public.raid_week`)).c
    await db.exec(patch); await db.exec(maint); await db.exec(patch); await db.exec(maint)
    const after = (await one(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`)).h
    ok(before === after && (await one(`select count(*)::int c from public.raid_week`)).c === wk && (await one(`select v -> 'on' ->> 'prod' p from public.game_config where k = 'raid'`)).p === 'all', '更新檔重複執行兩次：函式不變、資料與設定不被覆蓋')
    const rb = fs.readFileSync(new URL('../supabase/patch-raid-rollback.sql', import.meta.url), 'utf8')
    await db.exec(rb); await db.exec(rb)
    ok((await one(`select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like '%raid%'`)).c === 0 && !(await one(`select to_regclass('public.raid_rooms') t`)).t, '還原檔：團本的函式與資料表都移除（可重複執行）')
    r = await call(P2, 'save_put', { p_data: (await getSave(P2)).data, p_rev: (await getSave(P2)).rev }, PROD); ok(r.ok, '還原後既有功能照常（存檔）', r)
}
console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
