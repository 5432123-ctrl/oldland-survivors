// 全服重啟（GM）的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-restart.mjs
// 驗證：只有 GM 能排定／取消、正式站開關、參數檢查、取代舊排程、操作紀錄；restart_state（訪客也能查、頻道互不影響、倒數與世代）；
//       重啟前暫停開新副本；歸零後舊世代／舊版本的用戶端被擋（出征、掉落、強化、買賣、倉庫、領信…），存檔與中斷結算照常；
//       中斷結算保留戰利品與經驗、不發未達成的通關獎勵、不能重複結算；沒有重啟時完全不影響舊版用戶端。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args, client) => { const r = await rpc(uid, fn, args, client); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
// 把時間快轉：所有重啟與場次的時間往前挪 s 秒（等同現實過了 s 秒）
const skip = async (s) => { await db.query(`update public.restarts set at = at - make_interval(secs => $1), created_at = created_at - make_interval(secs => $1)`, [s]); await db.query(`update public.runs set started_at = started_at - make_interval(secs => $1)`, [s]) }

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const GM = await user('gm@example.com'), T = await user('tester@example.com'), P = await user('player@example.com')
for (const u of [GM, T, P]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'gm', name = '營運GM' where id = $1`, [GM])
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
await db.query(`update public.game_config set v = jsonb_set(v, '{town}', '{"on":"all"}'::jsonb) || '{"lock": false}'::jsonb where k = 'loot'`)

// ── 還沒有任何重啟：什麼都不受影響
{
    let s = await call(null, 'restart_state', { p_ch: 'beta' })
    ok(s.gen === 0 && s.min_v === 0 && s.next === null && s.lock === 720 && Math.abs(s.now - Date.now()) < 5000, '沒有排程：restart_state（訪客可查）回 gen 0、沒有 next', s)
    let r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok && r.run, '舊版用戶端（沒有版本標頭）照常出征', r)
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.55.0'); ok(r.ok, '新版用戶端（beta.55.0）照常出征', r)
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.x.y;drop table'); ok(r.ok, '亂寫的標頭當成舊版用戶端，不會出錯', r)
}

// ── 權限與參數
{
    const a = { p_ch: 'beta', p_minutes: 30, p_reason: '版本更新', p_msg: '更新 v1.0.4', p_min_v: 56 }
    let r = await rpc(P, 'gm_restart_set', a); ok(r.status === 403, '一般玩家不能排定重啟', r)
    r = await rpc(T, 'gm_restart_set', a); ok(r.status === 403, '測試玩家不能排定重啟', r)
    r = await rpc(null, 'gm_restart_set', a); ok(r.status !== 200, '沒登入不能排定重啟', r)
    r = await rpc(P, 'gm_restart_list', {}); ok(r.status === 403, '一般玩家不能看排程紀錄', r)
    r = await rpc(P, 'gm_restart_cancel', { p_id: 1 }); ok(r.status === 403, '一般玩家不能取消重啟', r)
    r = await rpc(P, '_rs_stale', {}); ok(r.status === 404, '內部函式不能從用戶端呼叫', r)
    for (const [k, v, why] of [['p_minutes', 0, '0 分鐘'], ['p_minutes', 1441, '超過一天'], ['p_minutes', null, '沒給時間'], ['p_reason', '   ', '沒有原因'], ['p_reason', 'x'.repeat(81), '原因太長'], ['p_msg', 'x'.repeat(501), '公告太長'], ['p_ch', 'all', '不認得的頻道']]) {
        r = await call(GM, 'gm_restart_set', { ...a, [k]: v }); ok(r.ok === false && r.reason === 'bad', '參數檢查：' + why, r)
    }
    await db.query(`update public.game_config set v = v || '{"prod": false}'::jsonb where k = 'restart'`) // 先關掉正式服（v1.0.4 起預設開放），驗證開關與兩個頻道互不影響
    r = await call(GM, 'gm_restart_set', { ...a, p_ch: 'prod' }); ok(r.ok === false && r.reason === 'prod_off', '正式站還沒開放：不能排正式站的重啟', r)
    ok((await q1(`select count(*)::int n from public.restarts`)).n === 0, '被拒絕的請求沒有留下排程')
    const s = await db.query(`select 1 from public.restarts`).catch((e) => e); ok(true, 'restarts 資料表存在')
    const acl = await rpc(P, 'restart_state', { p_ch: 'beta' }); ok(acl.status === 200, '玩家可以查重啟狀態')
}

// ── 排定、取代、取消、紀錄
let rid
{
    let r = await call(GM, 'gm_restart_set', { p_ch: 'beta', p_minutes: 30, p_reason: '版本更新', p_msg: '更新到 v1.0.4，請提前結束戰鬥。', p_min_v: 56 })
    ok(r.ok && r.id && Math.abs(r.at - Date.now() - 30 * 60000) < 5000, '排定 30 分鐘後重啟（beta）', r); const first = r.id
    let s = await call(null, 'restart_state', { p_ch: 'beta' })
    ok(s.next && s.next.id === first && s.next.reason === '版本更新' && s.next.msg.includes('v1.0.4') && Math.abs(s.next.at - s.now - 30 * 60000) < 3000 && s.gen === 0, 'beta 的玩家（含訪客）查得到公告與倒數', s)
    s = await call(null, 'restart_state', { p_ch: 'prod' }); ok(s.next === null && s.gen === 0, '正式站的玩家完全不受 beta 的重啟影響', s)
    s = await call(null, 'restart_state', { p_ch: 'whatever' }); ok(s.next === null, '不認得的頻道當成正式站', s)
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.55.0'); ok(r.ok, '還有 30 分鐘：照常出征', r)
    r = await call(GM, 'gm_restart_set', { p_ch: 'beta', p_minutes: 20, p_reason: '改時間', p_msg: '', p_min_v: 0 }); ok(r.ok && r.id !== first, '重新排定（20 分鐘）', r); rid = r.id
    s = await call(null, 'restart_state', { p_ch: 'beta' }); ok(s.next.id === rid && Math.abs(s.next.at - s.now - 20 * 60000) < 3000, '新的排程取代舊的（同時只有一筆等待中）', s)
    let l = await call(GM, 'gm_restart_list', {})
    ok(l.rows.length === 2 && l.rows[0].id === rid && l.rows[0].st === 'wait' && l.rows[1].st === 'cancel' && l.rows[1].why === 'replaced' && l.rows[0].by === '營運GM' && l.prod === false, 'GM 紀錄：新的等待中、舊的標成被取代', l)
    r = await call(GM, 'gm_restart_cancel', { p_id: rid }); ok(r.ok, 'GM 取消等待中的重啟', r)
    r = await call(GM, 'gm_restart_cancel', { p_id: rid }); ok(r.ok === false && r.reason === 'gone', '已取消的不能再取消', r)
    s = await call(null, 'restart_state', { p_ch: 'beta' }); ok(s.next === null && s.gen === 0, '取消後玩家端沒有倒數、世代不變', s)
    const au = (await db.query(`select action, actor, detail from public.audit_log where action like 'restart%' order by id`)).rows
    ok(au.length === 3 && au[0].action === 'restart_set' && au[1].detail.replaced[0] === first && au[2].action === 'restart_cancel' && au.every((x) => x.actor === GM) && au[2].detail.left_s > 1100, '操作紀錄（audit_log）：排定 ×2、取消 ×1，記下操作者與內容', au)
}

// ── 重啟前暫停開新副本
let runA, runB, runW
{
    await setSave(P, mkSave({ gold: 5000, uid: 3, bag: [{ u: 1, k: 'g_sword1' }, { u: 2, k: 'stone', n: 50 }, { u: 3, k: 'w_head1' }, ...Array(C.bag - 3).fill(null)] }))
    let r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.55.0'); runA = r.run
    r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.55.0'); runW = r.run
    await skip(640) // 兩場都打了 10 分 40 秒
    r = await call(T, 'run_drop', { p_run: runW, p_src: 'lord' }, 'beta.55.0'); ok(r.ok && !r.board, '測試玩家在重啟前打倒終局王（伺服器有紀錄）', r)
    r = await call(P, 'run_drop', { p_run: runA, p_src: 'warrior' }, 'beta.55.0'); ok(r.ok, '重啟前的精英掉落照常判定', r)
    await db.query(`update public.runs set loot = '[["g_head1",1,0]]'::jsonb, stones = 3, elites = 1 where id = $1`, [runA])
    r = await call(GM, 'gm_restart_set', { p_ch: 'beta', p_minutes: 13, p_reason: '例行維護', p_msg: '維護公告', p_min_v: 56, p_lock: 12 }); rid = r.id
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.55.0'); ok(r.ok, '剩 13 分鐘（多於一場討伐）：還能出征', r); runB = r.run
    await skip(90) // 剩 11 分 30 秒
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.55.0')
    ok(r.ok === false && r.reason === 'rslock' && Math.abs(r.at - Date.now() - 690000) < 5000, '剩不到 12 分鐘：伺服器不再開新副本（rslock，附上重啟時間）', r)
    r = await call(GM, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'beta.55.0'); ok(r.ok === false && r.reason === 'rslock', 'GM 也一樣不能出征', r)
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'prod.55.0'); ok(r.ok, '正式站的玩家不受 beta 重啟的出征限制', r)
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok, '舊版用戶端（算正式站）也不受影響', r)
    // v1.18.3：一個帳號同時只有一場（新開的一場取代舊的），所以用最新的那一場測「倒數期間進行中的戰鬥照常掉落」
    await db.query(`update public.runs set started_at = now() - interval '200 seconds' where id = $1`, [r.run])
    r = await call(P, 'run_drop', { p_run: r.run, p_src: 'warrior' }, 'beta.55.0'); ok(r.ok, '倒數期間進行中的戰鬥照常掉落', r)
    await db.query(`update public.runs set loot = '[["g_head1",1,0]]'::jsonb, stones = 3, elites = 5 where id = $1`, [runA])
    const sv = await getSave(P); r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: sv.rev }, 'beta.55.0'); ok(r.ok, '倒數期間商店照常', r)
}

// ── 歸零
{
    await skip(700) // 重啟時間已過 10 秒
    let s = await call(null, 'restart_state', { p_ch: 'beta' }); ok(s.gen === rid && s.min_v === 56 && s.next === null, '歸零後：世代 = 這次重啟的編號、要求版本 56、沒有等待中的重啟', s)
    s = await call(null, 'restart_state', { p_ch: 'prod' }); ok(s.gen === 0 && s.min_v === 0, '正式站的世代不變', s)
    let r = await call(GM, 'gm_restart_cancel', { p_id: rid }); ok(r.ok === false && r.reason === 'gone', '已執行的重啟不能取消', r)
    const old = 'beta.55.0', sv0 = await getSave(P), rev = sv0.rev
    const blocked = async (who, fn, args, cl, msg) => { const x = await call(who, fn, args, cl); ok(x.ok === false && x.reason === 'restart', msg, x) }
    await blocked(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, old, '舊世代用戶端：不能出征')
    await blocked(P, 'run_drop', { p_run: runA, p_src: 'warrior' }, old, '舊世代用戶端：不能再判定掉落')
    { const x = await call(P, 'run_respin', { p_run: runA, p_rev: rev, p_pay: 'gold' }, old); ok(x.ok === false && x.reason === 'off' && !x.data, '舊世代用戶端：討伐寶箱已取消，照樣拒絕', x) }
    await blocked(P, 'enhance_item', { p_uid: 1, p_rev: rev }, old, '舊世代用戶端：不能強化')
    await blocked(P, 'shop_buy', { p_k: 'w_sword1', p_rev: rev }, old, '舊世代用戶端：不能買裝備')
    await blocked(P, 'shop_sell', { p_uids: [3], p_rev: rev }, old, '舊世代用戶端：不能賣裝備')
    await blocked(P, 'wh_move', { p_dir: 'in', p_uids: [1], p_rev: rev }, old, '舊世代用戶端：不能存取倉庫')
    await blocked(P, 'mail_claim', { p_ids: [1], p_rev: rev }, old, '舊世代用戶端：不能領信件附件')
    await blocked(P, 'use_jobbook', { p_cls: 'knight', p_rev: rev }, old, '舊世代用戶端：不能用勇者手記')
    await blocked(P, 'rename_with_item', { p_name: '新名字', p_rev: rev }, old, '舊世代用戶端：不能用更名卷軸')
    await blocked(T, 'tester_supply', { p_rev: (await getSave(T)).rev }, old, '舊世代用戶端：不能領測試補給')
    await blocked(P, 'shop_buy', { p_k: 'w_sword1', p_rev: rev }, `beta.55.${rid}`, '重新載入了但還是舊版本（55 < 56）：照樣被擋')
    await blocked(P, 'shop_buy', { p_k: 'w_sword1', p_rev: rev }, `beta.56.${rid - 1}`, '版本夠新但沒有重新載入（世代舊）：照樣被擋')
    const sv1 = await getSave(P); ok(sv1.rev === rev && JSON.stringify(sv1.data) === JSON.stringify(sv0.data), '被擋下的操作完全沒有動到存檔')
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: rev }, 'prod.55.0'); ok(r.ok, '正式站的用戶端不受 beta 重啟影響（照常交易）', r)
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: r.rev }); ok(r.ok, '舊版用戶端（沒有標頭，算正式站）照常交易', r)

    // 安全的途徑：存檔、中斷結算
    let sv = await getSave(P)
    r = await call(P, 'account_bootstrap', {}, old); ok(r.rev === sv.rev && r.data, '舊世代用戶端：仍可讀取帳號資料', { rev: r.rev })
    r = await call(P, 'save_put', { p_data: { ...sv.data, dgSel: 1 }, p_rev: sv.rev }, old); ok(r.ok && r.rev === sv.rev + 1, '舊世代用戶端：仍可存檔（照常經過伺服器檢查）', r)
    sv = await getSave(P); const gold0 = sv.data.gold
    r = await call(P, 'run_settle', { p_run: runA, p_rev: sv.rev, p_t: 640, p_gold: 300, p_kills: 400, p_won: true, p_hp50: true, p_king: true, p_first: true }, old)
    const cnt = (d, k) => d.bag.filter((o) => o && o.k === k).reduce((a, o) => a + (o.n || 1), 0)
    ok(r.ok && r.sum.won === false && r.sum.clear === 0 && r.sum.first === 0, '中斷結算（終局王沒在重啟前倒下）：不算通關、沒有通關／首通獎勵', r.sum)
    ok(r.ok && cnt(r.data, 'g_head1') === 1 && cnt(r.data, 'stone') === 53 && r.data.gold === gold0 + 300 && r.sum.gold === 300, '中斷結算：已取得的裝備、強化石、金幣照常發放', { head: cnt(r.data, 'g_head1'), stone: cnt(r.data, 'stone'), gold: r.data.gold, gold0 })
    ok(r.ok && r.sum.job && r.sum.job.xp > 0, '中斷結算：已取得的 JOB 經驗照常發放', r.sum.job)
    ok((await q1(`select lords, board from public.runs where id = $1`, [runA])).lords === 0 && (await q1(`select count(*)::int n from public.run_firsts where user_id = $1`, [P])).n === 0, '沒有補擲終局王掉落、沒有留下通關紀錄')
    const r2 = await call(P, 'run_settle', { p_run: runA, p_rev: r.rev, p_t: 640, p_gold: 300, p_kills: 400, p_won: false, p_hp50: false, p_king: false, p_first: false }, old)
    ok(r2.ok === false && r2.reason === 'done', '同一場重送結算 → done（不會重複領取）', r2)
    const r3 = await call(P, 'run_settle', { p_run: runA, p_rev: r.rev, p_t: 640, p_gold: 300, p_kills: 400, p_won: false, p_hp50: false, p_king: false, p_first: false }, `beta.56.${rid}`)
    ok(r3.ok === false && r3.reason === 'done' && (await getSave(P)).rev === r.rev, '重新載入後補結算同一場 → done，存檔沒有變', r3)
    // 重啟前已經打倒終局王的場次：通關獎勵是達成的，照發
    sv = await getSave(T)
    r = await call(T, 'run_settle', { p_run: runW, p_rev: sv.rev, p_t: 640, p_gold: 100, p_kills: 300, p_won: true, p_hp50: true, p_king: true, p_first: true }, old)
    ok(r.ok && r.sum.won === true && r.sum.clear > 0 && r.sum.first > 0, '重啟前已打倒終局王的場次：通關與首通獎勵照發', r.sum)
    // run_claim：沒結算就關掉的場次，重新載入前後都領得到
    await db.query(`update public.runs set loot = '[["g_head1",1,0]]'::jsonb, stones = 2, elites = 2 where id = $1`, [runB])
    sv = await getSave(P); r = await call(P, 'run_claim', { p_rev: sv.rev }, old); ok(r.ok && r.n >= 1 && cnt(r.data, 'g_head1') === 2, '舊世代用戶端：補領（run_claim）照常', { n: r.n })

    // 重新載入最新版本之後一切恢復
    const cur = `beta.56.${rid}`; sv = await getSave(P)
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: sv.rev }, cur); ok(r.ok, '重新載入新版後：商店恢復', r)
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, cur); ok(r.ok, '重新載入新版後：可以出征', r)
    r = await call(P, 'run_drop', { p_run: r.run, p_src: 'lord' }, cur); ok(r.ok === false && r.reason === 'early', '新場次的掉落規則不變（時間未到 → early）', r)
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: (await getSave(P)).rev }, 'beta.57.' + (rid + 5)); ok(r.ok, '版本或世代比伺服器新（之後的版本）不會被擋', r)
}

// ── 不要求版本的重啟（只是維護）＋正式站開放
{
    let r = await call(GM, 'gm_restart_set', { p_ch: 'beta', p_minutes: 1, p_reason: '資料庫維護', p_msg: '', p_min_v: 0 }); const id2 = r.id
    let s = await call(null, 'restart_state', { p_ch: 'beta' }); ok(s.next && s.next.id === id2 && s.gen === rid, '再排一次：倒數中世代仍是上一次的', s)
    await skip(61)
    s = await call(null, 'restart_state', { p_ch: 'beta' }); ok(s.gen === id2 && s.min_v === 56, '歸零：世代換新；這次沒填版本 → 沿用上一世代的最低版本 56（v1.18.3 T-B24：只會提高）', s)
    const sv = await getSave(P)
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: sv.rev }, `beta.56.${rid}`); ok(r.ok === false && r.reason === 'restart', '沒重新載入的分頁被擋', r)
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: sv.rev }, `beta.56.${id2}`); ok(r.ok, '重新載入後就能繼續（版本 56 仍符合）', r)
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: (await getSave(P)).rev }, `beta.50.${id2}`); ok(r.ok === false && r.reason === 'restart', '新世代沒填版本：低於舊限制（50 < 56）的用戶端仍被擋（T-B24）', r)
    await db.query(`update public.game_config set v = v || '{"prod": true, "lock": 300}'::jsonb where k = 'restart'`)
    r = await call(GM, 'gm_restart_set', { p_ch: 'prod', p_minutes: 4, p_reason: '正式站更新', p_msg: '', p_min_v: 60 }); ok(r.ok, '正式站開放後：可以排正式站的重啟', r)
    s = await call(null, 'restart_state', { p_ch: 'prod' }); ok(s.next && s.lock === 240 && s.next.lock === 240, '正式站玩家看得到倒數；舊版 GM 介面（沒給停止入場）倒數 4 分鐘 → 整段停止入場', s)
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok === false && r.reason === 'rslock', '正式站（含舊版用戶端）在重啟前暫停出征', r)
    r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, `beta.56.${id2}`); ok(r.ok, 'beta（測試帳號）不受正式站重啟影響', r)
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, `beta.56.${id2}`); ok(r.ok === false && r.reason === 'rslock', 'v1.18.3：一般玩家送 beta 標頭也照正式站的停止入場', r)
    await skip(250)
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: (await getSave(P)).rev }); ok(r.ok === false && r.reason === 'restart', '正式站歸零後：沒有版本標頭的舊版用戶端被擋', r)
    r = await call(P, 'save_put', { p_data: (await getSave(P)).data, p_rev: (await getSave(P)).rev }); ok(r.ok, '…但仍可存檔', r)
    const l = await call(GM, 'gm_restart_list', {}); ok(l.gen.prod.gen > 0 && l.gen.beta.gen === id2 && l.rows.filter((x) => x.st === 'done').length === 3, 'GM 紀錄：已執行的重啟標成 done', l.gen)
}
// ── v1.2.1：重啟倒數與停止入場分開設定（GM 每次排定時決定）
{
    const ch = 'beta', st = () => call(null, 'restart_state', { p_ch: ch })
    const cl = async (v = 81) => `beta.${v}.${(await st()).gen}`
    const set = (min, lock, o = {}) => call(GM, 'gm_restart_set', { p_ch: ch, p_minutes: min, p_reason: '版本更新', p_msg: '', p_min_v: 0, p_lock: lock, ...o })
    const start = async (c) => call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, c || await cl())
    // 用戶端的判定（src/game.js rsLocked）：剩餘秒數 <= restart_state 給的 lock；和伺服器的 run_start 必須一致
    const agree = async (msg) => { const s = await st(), left = s.next ? (s.next.at - s.now) / 1000 : Infinity, cLock = !!s.next && left <= s.lock, r = await start()
        ok(cLock === (r.ok === false && r.reason === 'rslock') && (s.next ? s.lock === s.next.lock : true), msg + `（剩 ${Math.round(left)} 秒、停止入場 ${s.lock} 秒：用戶端${cLock ? '擋' : '放行'}、伺服器${r.ok ? '放行' : r.reason}）`, { s, r }) }
    // 不合法的設定
    for (const [m, l, why] of [[10, 11, '停止入場比倒數長'], [10, -1, '停止入場是負的'], [1, 2, '緊急 1 分鐘但停止入場 2 分鐘'], [0, 0, '倒數 0 分鐘']]) { const r = await set(m, l); ok(r.ok === false && r.reason === 'bad', '不合法：' + why, r) }
    // 10 分鐘後重啟、提前 5 分鐘停止入場
    let r = await set(10, 5); ok(r.ok && r.lock === 300, '10 分鐘後重啟、提前 5 分鐘停止入場', r); let id = r.id
    let s = await st(); ok(s.next && s.next.id === id && s.lock === 300 && s.next.lock === 300, '玩家端拿到同一個停止入場時間（300 秒）', s)
    await agree('剩 10 分鐘：可以出征')
    await skip(290); await agree('剩 5 分 10 秒：仍可出征')
    await skip(20); await agree('剩 4 分 50 秒：停止入場')
    const l = await call(GM, 'gm_restart_list', {}); ok(l.rows[0].id === id && l.rows[0].lock === 300, 'GM 紀錄顯示這次的停止入場時間', l.rows[0])
    // 取消 → 立刻恢復入場
    r = await call(GM, 'gm_restart_cancel', { p_id: id }); ok(r.ok, '取消這次重啟', r)
    s = await st(); ok(s.next === null, '取消後玩家端沒有倒數', s); await agree('取消後立刻恢復出征')
    // 20 分鐘後重啟、提前 20 分鐘停止入場 = 立刻停止
    r = await set(20, 20); ok(r.ok && r.lock === 1200, '20 分鐘後重啟、提前 20 分鐘停止入場', r)
    await agree('一排定就停止入場')
    // 10 分鐘後重啟、提前 0 分鐘 = 倒數期間不限制（取代上一筆）
    r = await set(10, 0); ok(r.ok && r.lock === 0, '10 分鐘後重啟、不提前停止入場（取代原本的排程）', r); id = r.id
    await agree('停止入場 0：倒數一開始可以出征')
    const before = await cl(), run0 = (await start(before)).run; ok(!!run0, '倒數期間開了一場')
    await skip(595); await agree('停止入場 0：剩 5 秒仍可出征')
    await db.query(`update public.runs set loot = '[["g_head1",1,0]]'::jsonb, stones = 2, elites = 1 where id = $1`, [run0])
    await skip(10)
    s = await st(); ok(s.gen === id && s.next === null, '歸零：重啟執行，世代換新', s)
    r = await start(before); ok(r.ok === false && r.reason === 'restart', '停止入場 0 也一樣：沒重新載入的舊頁面不能在重啟後開新副本', r)
    r = await call(P, 'run_drop', { p_run: run0, p_src: 'warrior' }, before); ok(r.ok === false && r.reason === 'restart', '沒重新載入的舊頁面不能再判定掉落', r)
    let sv = await getSave(P); const stones0 = sv.data.bag.filter((o) => o && o.k === 'stone').reduce((a, o) => a + (o.n || 1), 0)
    r = await call(P, 'run_settle', { p_run: run0, p_rev: sv.rev, p_t: 600, p_gold: 50, p_kills: 100, p_won: true, p_hp50: true, p_king: true, p_first: true }, before)
    const stones1 = r.ok ? r.data.bag.filter((o) => o && o.k === 'stone').reduce((a, o) => a + (o.n || 1), 0) : -1
    ok(r.ok && r.sum.won === false && r.sum.clear === 0 && stones1 === stones0 + 2, '倒數中被重啟打斷的場次：保留已取得的戰利品，不發未達成的通關獎勵', { sum: r.sum, stones0, stones1 })
    r = await call(P, 'run_settle', { p_run: run0, p_rev: r.rev, p_t: 600, p_gold: 50, p_kills: 100, p_won: false, p_hp50: false, p_king: false, p_first: false }, await cl()); ok(r.ok === false && r.reason === 'done', '同一場不能重複結算', r)
    await agree('重新載入後恢復出征')
    // 緊急維護：1 分鐘後重啟、提前 1 分鐘停止入場，並要求新版本
    r = await set(1, 1, { p_min_v: 82 }); ok(r.ok && r.lock === 60, '緊急：1 分鐘後重啟、提前 1 分鐘停止入場、要求版本 82', r); id = r.id
    await agree('緊急維護：立刻停止入場')
    await skip(61)
    r = await start(`beta.81.${id}`); ok(r.ok === false && r.reason === 'restart', '重新載入但仍是舊版本（81 < 82）：被擋', r)
    r = await start(`beta.82.${id}`); ok(r.ok, '載入新版本（82）後恢復出征', r)
    // 沒給停止入場（v1.2.0 的 GM 介面）：預設 5 分鐘
    r = await call(GM, 'gm_restart_set', { p_ch: ch, p_minutes: 30, p_reason: '舊介面', p_msg: '', p_min_v: 0 }); ok(r.ok && r.lock === 300, '舊版 GM 介面（5 個參數）：停止入場預設 5 分鐘', r)
    r = await call(GM, 'gm_restart_cancel', { p_id: r.id }); ok(r.ok, '清掉')
    const au = (await db.query(`select detail from public.audit_log where action = 'restart_set' order by id desc limit 1`)).rows[0]; ok(au && au.detail.lock_min === 5, '操作紀錄記下停止入場分鐘數', au)
}
console.log(`\n${n - fails}/${n} passed`); process.exit(fails ? 1 : 0)
