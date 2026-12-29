// 回溯沙漏（全職業 JOB 重置，v1.4.0）的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-jobreset.mjs
// 驗證：返還公式（各職業累積經驗先加總、÷300 四捨五入一次）與臨界值、四個職業回到 Lv 1、技能樹清空、其他資產不動、
//       沒有沙漏／沒有經驗／放不下／戰鬥中都不扣沙漏、重送與多視窗只成功一次、舊存檔寫不回 JOB、確認後數量變動要重新確認、
//       大量手記的堆疊與暫存箱、GM 信件發放與領取、稽核紀錄、gm_assets 的重置紀錄、舊版用戶端在重啟後被擋。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args, client) => { const r = await rpc(uid, fn, args, client); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const cnt = (d, k) => [...(d.bag || []), ...(d.box || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const J = (await db.query(`select v -> 'job' as j from public.game_config where k = 'loot'`)).rows[0].j
const need = (l) => { const [a, b, c] = J.curve; return Math.round((a + b * (l - 1) + c * (l - 1) ** 2) / 10) * 10 }
const MAXCUM = Array.from({ length: J.max - 1 }, (_, i) => need(i + 1)).reduce((a, b) => a + b, 0)
// 累積經驗 → { lv, xp }（同一條升級曲線）
const rec = (cum, extra = {}) => { let lv = 1, xp = cum; while (lv < J.max && xp >= need(lv)) { xp -= need(lv); lv++ } if (lv >= J.max) xp = 0; return { lv, xp, xv: J.xv, n: {}, load: null, rs: 0, ...extra } }
const HG = (n = 1) => ({ u: 900, k: 'jobreset', n })
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)

const GM = await user('gm@example.com'), A = await user('a@example.com'), B = await user('b@example.com')
for (const u of [GM, A, B]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
// 一個帳號：給定各職業累積經驗與背包，回傳 rev
const prep = async (uid, cums, o = {}) => {
    const job = {}; for (const [k, c] of Object.entries(cums)) job[k] = rec(c, o.jobx && o.jobx[k])
    const bag = Array(48).fill(null); (o.bag || [HG()]).forEach((x, i) => { bag[i] = x })
    await db.query(`delete from public.runs where user_id = $1`, [uid])
    await setSave(uid, mkSave({ name: 'A', cls: 'archer', gold: 5000, dia: 7, job, bag, box: o.box || [], uid: 1000, wins: 12, eq: o.eq || {}, ...(o.extra || {}) }))
    return (await getSave(uid)).rev
}

// ── 道具設定
const cfg = (await db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v
ok(cfg.items.jobreset && cfg.items.jobreset.q === 3 && cfg.stack.jobreset === 99 && cfg.v === globalThis.OL_LOOT.CFG.v, '道具 jobreset 在伺服器設定裡（紫色、可堆疊 99）；伺服器掉落表和用戶端同一版', { it: cfg.items.jobreset, st: cfg.stack.jobreset, v: cfg.v })
ok(!JSON.stringify(cfg.dg || {}).includes('jobreset') && !JSON.stringify(cfg.shop || {}).includes('jobreset'), '沙漏不在任何掉落池、討伐寶箱或商店')
ok(MAXCUM === 160860, `一個職業 JOB 1 → 50 = ${MAXCUM} 經驗（範例表的 160,860）`, MAXCUM)

// ── 返還公式與臨界值（單一職業）
for (const [c, b] of [[149, 0], [150, 1], [300, 1], [449, 1], [450, 2], [10000, 33], [10350, 35], [160860, 536]]) {
    const rev = await prep(A, { knight: c })
    const p = await call(A, 'jobreset_preview', {})
    ok(p.ok && p.total === c && p.books === b && p.rev === rev && p.have === 1 && p.room && !p.busy, `預覽：累積 ${c} → ${b} 本`, p)
}
// ── 先加總再四捨五入（各職業單獨四捨五入會得到不同結果）
let rev = await prep(A, { knight: 100, mage: 100, archer: 100 })
let p = await call(A, 'jobreset_preview', {}); ok(p.total === 300 && p.books === 1, '三個職業各 100（單獨四捨五入都是 0）→ 加總 300 → 1 本', p)
rev = await prep(A, { knight: 225, mage: 225, archer: 225, swordsman: 225 })
p = await call(A, 'jobreset_preview', {}); ok(p.total === 900 && p.books === 3, '四個職業各 225（單獨四捨五入各 1 本＝4）→ 加總 900 → 3 本', p)
// ── 四職業滿級
rev = await prep(A, { knight: MAXCUM, mage: MAXCUM, archer: MAXCUM, swordsman: MAXCUM })
p = await call(A, 'jobreset_preview', {}); ok(p.total === 643440 && p.books === 2145 && p.cls.knight.lv === 50 && p.cls.knight.xp === 0, '四職業都 JOB 50：643,440 → 2,145 本', p)

// ── 實際使用：多職業、含未滿一級的剩餘經驗
const eq0 = { weapon: { u: 5, k: 'g_bow4', e: 7 } }
rev = await prep(A, { knight: 2345, mage: 0, archer: MAXCUM, swordsman: 777 }, {
    bag: [HG(2), { u: 10, k: 'jobbook', n: 5 }, { u: 11, k: 'stone', n: 30 }, { u: 12, k: 'pot_r', n: 200 }, { u: 13, k: 'g_blade4', e: 3 }],
    eq: eq0, jobx: { archer: { n: { ap_bow: 3, ap_eye: 2, rain: 1, rain_m: 5 }, load: ['bow', 'multi', 'rain', 'snipe'], rs: 4 } },
    extra: { dg: { goblin: { clear: 3, best: 400, m: [1, 0, 0] } }, gift: { novice: 1 } }
})
const before = (await getSave(A)).data
const tot = 2345 + 0 + MAXCUM + 777, bk = Math.round(tot / 300)
p = await call(A, 'jobreset_preview', {}); ok(p.total === tot && p.books === bk && p.cls.knight.lv > 1 && p.cls.knight.xp > 0, `多職業（含剩餘經驗）：${tot} → ${bk} 本`, p)
let r = await call(A, 'use_jobreset', { p_rev: rev, p_books: bk })
ok(r.ok && r.books === bk && r.total === tot && r.rev === rev + 1 && /^[0-9a-f-]{36}$/.test(r.tx), '使用成功：回傳交易編號、返還數量、新版本', r)
let s = (await getSave(A)).data
ok(['knight', 'mage', 'archer', 'swordsman'].every((k) => s.job[k].lv === 1 && s.job[k].xp === 0 && Object.keys(s.job[k].n).length === 0 && s.job[k].load === null), '四個職業都是 Lv 1、經驗 0、技能樹與攜帶技能清空', s.job)
ok(s.job.archer.rs === 4, '洗點次數保留（不是 JOB 養成）', s.job.archer)
ok(cnt(s, 'jobbook') === 5 + bk && cnt(s, 'jobreset') === 1, `手記 5 → ${5 + bk}（原有的不動）、沙漏 2 → 1`, { b: cnt(s, 'jobbook'), h: cnt(s, 'jobreset') })
ok(s.bag.filter((x) => x && x.k === 'jobbook').every((x) => x.n <= 99), '手記照堆疊上限 99 分格')
const keep = ['gold', 'dia', 'name', 'cls', 'eq', 'wins', 'dg', 'gift']
ok(keep.every((k) => JSON.stringify(s[k]) === JSON.stringify(before[k])), '金幣、鑽石、名稱、目前職業、裝備（含強化）、討伐與通關紀錄、禮包標記都沒變', keep.filter((k) => JSON.stringify(s[k]) !== JSON.stringify(before[k])))
ok(['stone', 'pot_r', 'g_blade4'].every((k) => cnt(s, k) === cnt(before, k)) && s.bag.find((x) => x && x.k === 'g_blade4').e === 3, '強化石、藥水、背包裝備（含強化）都沒變')
const al = (await db.query(`select * from public.audit_log where action = 'job_reset' and target = $1 order by id desc limit 1`, [A])).rows[0]
ok(al && al.detail.tx === r.tx && al.detail.total === tot && al.detail.books === bk && al.detail.before.archer.lv === 50 && al.detail.before.knight.cum === 2345 && al.detail.after.archer === 1 && al.detail.rev === rev + 1,
    '稽核紀錄：玩家、時間、重置前各職業等級與經驗、總和、返還數量、重置後、交易編號', al && al.detail)

// ── 重複請求與多視窗：同一份確認送兩次只成功一次
r = await call(A, 'use_jobreset', { p_rev: rev, p_books: bk }); ok(!r.ok && r.reason === 'stale', '同一個請求重送：版本不符，不會第二次返還', r)
s = (await getSave(A)).data; ok(cnt(s, 'jobbook') === 5 + bk && cnt(s, 'jobreset') === 1, '重送之後手記與沙漏數量不變')
// 兩個視窗同時：都拿到同一份預覽、幾乎同時按確認
rev = await prep(B, { knight: 3000, mage: 3000 }, { bag: [HG(3)] })
const both = await Promise.all([call(B, 'use_jobreset', { p_rev: rev, p_books: 20 }), call(B, 'use_jobreset', { p_rev: rev, p_books: 20 })])
s = (await getSave(B)).data
ok(both.filter((x) => x.ok).length === 1 && cnt(s, 'jobbook') === 20 && cnt(s, 'jobreset') === 2, '兩個視窗同時確認：只成功一次（手記 20、沙漏只少 1 個）', both.map((x) => x.reason || 'ok'))

// ── 舊存檔／舊分頁寫回：JOB 等級、經驗、技能點都寫不回去
const old = { ...before, job: before.job }
r = await call(A, 'save_put', { p_data: old, p_rev: rev }) // 版本已經過期
s = (await getSave(A)).data; ok(r.conflict && s.job.archer.lv === 1, '舊分頁用舊版本存檔：被擋（conflict），JOB 不會恢復', r.conflict)
const cur = await getSave(A)
r = await call(A, 'save_put', { p_data: { ...cur.data, job: before.job, bag: before.bag }, p_rev: cur.rev }) // 用最新版本號、但送舊的 JOB 與背包
s = (await getSave(A)).data
ok(s.job.archer.lv === 1 && s.job.knight.lv === 1 && Object.keys(s.job.archer.n).length === 0 && cnt(s, 'jobreset') === 1 && cnt(s, 'jobbook') <= 5 + bk,
    '偽造存檔（舊 JOB＋舊背包）：等級、經驗、技能點換回雲端的 Lv 1，沙漏不會變回 2 個、手記不會變多', { arch: s.job.archer, h: cnt(s, 'jobreset'), b: cnt(s, 'jobbook') })

// ── 拒絕的情況（都不扣沙漏）
rev = await prep(A, { knight: 0 }); p = await call(A, 'jobreset_preview', {})
r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 0 }); s = (await getSave(A)).data
ok(p.total === 0 && !r.ok && r.reason === 'nojob' && cnt(s, 'jobreset') === 1, '所有職業都沒有經驗：拒絕，不消耗沙漏', r)
rev = await prep(A, { knight: 149 }); r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 0 }); s = (await getSave(A)).data
ok(r.ok && r.books === 0 && s.job.knight.lv === 1 && s.job.knight.xp === 0 && cnt(s, 'jobreset') === 0 && cnt(s, 'jobbook') === 0, '返還 0 本（149 經驗）：確認後照樣重置、消耗沙漏（視窗會先警告）', r)
rev = await prep(A, { knight: 5000 }, { bag: [{ u: 3, k: 'stone', n: 9 }] }); r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 17 })
ok(!r.ok && r.reason === 'noitem', '背包沒有沙漏：拒絕', r)
rev = await prep(A, { knight: 5000 }, { box: [HG()], bag: [] }); r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 17 })
ok(!r.ok && r.reason === 'noitem', '沙漏在暫存箱（不在背包）：拒絕（要先放回背包）', r)
rev = await prep(A, { knight: 5000 }); r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 16 }); s = (await getSave(A)).data
ok(!r.ok && r.reason === 'changed' && r.books === 17 && s.job.knight.lv > 1 && cnt(s, 'jobreset') === 1, '確認視窗的數量和伺服器不同：拒絕並回傳最新預覽（要重新確認）', r)
// 確認期間打完一場（經驗變多）：版本變了 → stale；重新預覽後才能用
rev = await prep(A, { knight: 5000 })
await setSave(A, { ...(await getSave(A)).data, gold: 5001 }); r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 17 })
ok(!r.ok && r.reason === 'stale', '確認期間存檔有變動（版本不同）：拒絕，用戶端重新預覽', r)
// 戰鬥中／結算中
rev = await prep(A, { knight: 5000 }); const rs = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'archer' })
p = await call(A, 'jobreset_preview', {}); rev = (await getSave(A)).rev; r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 17 }); s = (await getSave(A)).data
ok(rs.ok !== false && p.busy && !r.ok && r.reason === 'busy' && cnt(s, 'jobreset') === 1, '副本進行中（還沒結算）：預覽標示、使用被拒，不扣沙漏', { rs, busy: p.busy, r })
await db.query(`update public.runs set started_at = now() - interval '2 hours' where user_id = $1`, [A]) // 很久以前中斷、沒結算的場次不擋
r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 17 }); ok(r.ok, '兩小時前中斷、沒結算的場次不會擋住使用', r)

// ── 背包空間：大量手記先疊、再放空格、再進暫存箱；放不下整筆拒絕
const full = (free, stacks = 0) => { const b = []; for (let i = 0; i < 48 - free; i++) b.push({ u: 100 + i, k: 'w_head1' }); b[0] = HG(); for (let i = 1; i <= stacks; i++) b[i] = { u: 50 + i, k: 'jobbook', n: 90 }; return b }
rev = await prep(A, { knight: MAXCUM }, { bag: full(2, 1) }) // 1 疊 90 本＋2 格空格＋沙漏那一格
r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 536 }); s = (await getSave(A)).data
ok(r.ok && cnt(s, 'jobbook') === 90 + 536 && r.boxed > 0 && s.box.every((x) => x.k !== 'jobbook' || x.n <= 99), `536 本：先補滿原本的 90 本、再放空格（含沙漏空出的格子），其餘 ${r.boxed} 格進暫存箱`, { b: cnt(s, 'jobbook'), boxed: r.boxed })
const boxFull = Array.from({ length: 60 }, (_, i) => ({ u: 3000 + i, k: 'w_foot1' }))
rev = await prep(A, { knight: MAXCUM, mage: MAXCUM, archer: MAXCUM, swordsman: MAXCUM }, { bag: full(0), box: boxFull }); p = await call(A, 'jobreset_preview', {})
r = await call(A, 'use_jobreset', { p_rev: rev, p_books: p.books }); s = (await getSave(A)).data
ok(!p.room && !r.ok && r.reason === 'room' && cnt(s, 'jobreset') === 1 && s.job.knight.lv === 50 && cnt(s, 'jobbook') === 0, '背包與暫存箱都滿：預覽標示放不下、使用被拒，JOB 與沙漏都不動', { room: p.room, r })
rev = await prep(A, { knight: 1000 }, { bag: full(0), box: boxFull }) // 只有 3 本：沙漏那一格空出來就放得下
r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 3 }); s = (await getSave(A)).data
ok(r.ok && cnt(s, 'jobbook') === 3 && s.bag[0] && s.bag[0].k === 'jobbook', '背包全滿但只有 1 個沙漏：用掉後空出的格子剛好放手記', r)

// ── GM 信件：指定玩家、全服，玩家領取
rev = await prep(B, { knight: 0 }, { bag: [] })
r = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: B, p_sender: '營運團隊', p_title: '回溯沙漏', p_body: '', p_items: [{ k: 'jobreset', n: 2 }] })
ok(r.ok !== false && !r._err, 'GM 可以把回溯沙漏寄給指定玩家', r)
r = await call(A, 'gm_mail_send', { p_target: 'one', p_user: B, p_sender: 'x', p_title: 'x', p_body: '', p_items: [{ k: 'jobreset', n: 1 }] }); ok(r._err === 403, '一般玩家不能寄', r)
let ml = await call(B, 'mail_list', {}); const mid = ml.find((m) => m.items.some((i) => i.k === 'jobreset')).id
r = await call(B, 'mail_claim', { p_ids: [mid], p_rev: (await getSave(B)).rev }); s = (await getSave(B)).data
ok(r.ok && cnt(s, 'jobreset') === 2, '玩家領取信件附件：背包多 2 個沙漏', r)
r = await call(B, 'mail_claim', { p_ids: [mid], p_rev: (await getSave(B)).rev }); ok(!r.ok && r.reason === 'none' && cnt((await getSave(B)).data, 'jobreset') === 2, '同一封不能再領', r)
r = await call(GM, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: '營運團隊', p_title: '全服', p_body: '', p_items: [{ k: 'jobreset', n: 1 }] })
ok(!r._err && (r.recipients || r.n || 0) >= 3, '全服發放：每位玩家各一封', r)

// ── GM 查詢
const ga = await call(GM, 'gm_assets', { p_user: A })
ok(Array.isArray(ga.resets) && ga.resets.length >= 3 && ga.resets[0].d.tx, 'gm_assets 回傳這位玩家的重置紀錄', ga.resets && ga.resets.length)
r = await call(A, 'gm_assets', { p_user: A }); ok(r._err === 403, '一般玩家查不到', r)

// ── 權限與版本
r = await rpc(null, 'use_jobreset', { p_rev: 1, p_books: 1 }); ok(r.status !== 200, '沒登入不能使用')
r = await rpc(null, 'jobreset_preview', {}); ok(r.status !== 200, '沒登入不能預覽')
await db.query(`insert into public.restarts (ch, at, min_v, reason, msg) values ('prod', now() - interval '1 minute', 87, 'v1.4.0', '')`)
rev = await prep(A, { knight: 5000 })
r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 17 }, 'prod.85.0'); ok(!r.ok && r.reason === 'restart', '全服重啟後的舊版用戶端（v85）：被擋', r)
const gen = (await db.query(`select max(id) as g from public.restarts`)).rows[0].g
r = await call(A, 'use_jobreset', { p_rev: rev, p_books: 17 }, `prod.87.${gen}`); ok(r.ok, '新版用戶端（v87、目前世代）：可以使用', r)
r = await call(A, 'mail_claim', { p_ids: [1], p_rev: (await getSave(A)).rev }, 'prod.85.0'); ok(!r.ok && r.reason === 'restart', '舊版用戶端也不能領信（不會拿到不認識的道具）', r)

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
