// 營運管理中心（2026-12-08）的伺服器測試：營運狀態（局部暫停、全服緊急維護、正式／Beta 分開）、緊急維護前後的結算、
// 測試補給只在 Beta、正式市集不開放測試帳號與 GM 交易、GM 攤位轉成 GM 供應（全額回收）、經濟統計口徑、異常的唯讀檢查／記錄／整理分開、
// 每場結束方式與每日遊玩摘要、監控門檻的版本化修改、設定變更紀錄、營運事件與通知佇列、GM 函式的權限。
//   node tools/test-ops.mjs
// PGlite 只有一條連線：切換與進行中交易的互斥（交易鎖）另外在真的 PostgreSQL 上驗證（tools/test-ops-concurrency.mjs）。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.111.0', PROD = 'prod.111.0'
const call = async (uid, fn, args = {}, cl = PROD) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, p) => (await db.query(q, p)).rows[0]
const getSave = async (uid) => one(`select data, rev from public.saves where user_id = $1`, [uid])
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items, size = C.bag) => { const b = Array(size).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const gear = (q) => Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].c)
const G3 = gear(3), DG = Object.keys(C.dg)[0], DG2 = Object.keys(C.dg)[1]
const rev = async (u) => (await getSave(u)).rev
const ops = (u, site, mode, pause = [], o = {}) => call(u, 'gm_ops_set', { p_site: site, p_mode: mode, p_pause: pause, p_msg: o.msg ?? '維護中', p_reason: o.reason ?? '測試', p_check: o.check ?? null })
const CHK = { cause: true, consistency: true, versions: true, settle: true }

const P = await user('p@x'), Q = await user('q@x'), T = await user('t@x'), GM = await user('gm@x')
for (const u of [P, Q, T, GM]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester', name = '測試員' where id = $1`, [T])
await db.query(`update public.profiles set role = 'gm', name = '管理員' where id = $1`, [GM])
await db.query(`update public.profiles set name = case id when $1 then '玩家甲' else '玩家乙' end where id = any($2)`, [P, [P, Q]])
for (const u of [P, Q, T, GM]) for (const d of Object.keys(C.dg)) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, 0) on conflict do nothing`, [u, d]) // 先解鎖所有副本的普通難度

// ── 0. 結構與權限
ok((await call(null, 'ops_state', {})).mode === 'normal', '未登入也能查營運狀態（正常營運）')
ok((await call(P, 'restart_state', { p_ch: 'prod' })).ops?.mode === 'normal', 'restart_state 順便帶營運狀態（不另外增加請求）')
for (const fn of ['gm_ops_get', 'gm_overview', 'gm_check', 'gm_events', 'gm_audit', 'gm_cfg_log']) ok((await call(P, fn, {}))._err === 403, `一般玩家不能呼叫 ${fn}`)
ok((await call(P, 'gm_ops_set', { p_site: 'prod', p_mode: 'emergency', p_pause: [], p_msg: '', p_reason: 'x' }))._err === 403, '一般玩家不能切換營運狀態')
ok((await call(GM, 'ops_notify_pending', {}))._err === 403, 'GM 也不能呼叫通知佇列（只開給服務端）')
ok((await call(GM, '_ops_gate', { p_feat: null, p_dg: null }))._err === 404, '內部函式不開放給用戶端')

// ── 1. 局部功能暫停（只擋那項功能）
ok((await ops(GM, 'prod', 'normal', ['market', 'bogus'])).reason === 'pause', '不認識的功能名稱 → 拒絕')
ok((await ops(GM, 'prod', 'normal', ['market'], { reason: '' })).reason === 'reason', '沒寫原因 → 拒絕')
let r = await ops(GM, 'prod', 'normal', ['market', 'dg:' + DG])
ok(r.ok && r.event, '正式站暫停市場與指定副本', r)
ok((await call(P, 'stall_close', {}, PROD)).reason === 'ops', '市場暫停：收攤也不行（伺服器擋下，不只是隱藏按鈕）')
ok((await call(P, 'stall_buy', { p_item: 1, p_price: 1, p_rev: await rev(P), p_cur: 'dia' }, PROD)).reason === 'ops', '市場暫停：購買 → ops')
ok((await call(P, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, PROD)).reason === 'ops', '暫停的副本不能入場')
const run2 = await call(P, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'knight' }, PROD)
ok(run2.ok, '其他副本照常入場', run2)
ok((await call(P, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, BETA)).reason === 'ops', '正式站的暫停也擋 Beta 的請求（站別標頭可以偽造）')
ok((await call(P, 'save_put', { p_data: { ...(await getSave(P)).data, name: '勇者' }, p_rev: await rev(P) }, PROD)).ok, '局部暫停不影響存檔')
await ops(GM, 'prod', 'normal', [])
ok((await call(P, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, PROD)).ok, '恢復後可以入場')

// ── 2. Beta 的全服緊急維護只影響 Beta 的請求
r = await ops(GM, 'beta', 'emergency', [], { msg: 'Beta 緊急維護測試' })
ok(r.ok, 'Beta 進入全服緊急維護', r)
ok((await call(null, 'ops_state', {}, BETA)).mode === 'emergency' && (await call(null, 'ops_state', {}, PROD)).mode === 'normal', 'Beta 緊急維護：Beta 看到緊急、正式站看到正常')
ok((await call(P, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'knight' }, BETA)).reason === 'ops', 'Beta：不能出征')
const sp = await call(P, 'save_put', { p_data: (await getSave(P)).data, p_rev: await rev(P) }, BETA)
ok(sp._err === 400 && /ops/.test(sp.message), 'Beta：存檔丟出錯誤（用戶端照網路錯誤退避重試、保留本機進度）', sp)
ok((await call(P, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'knight' }, PROD)).ok, '正式站照常出征（Beta 的測試不影響正式站）')
ok((await ops(GM, 'beta', 'normal', [])).reason === 'check', '解除緊急維護：沒有完成恢復前確認 → 拒絕')
r = await ops(GM, 'beta', 'normal', [], { check: CHK })
ok(r.ok && typeof r.safety === 'number', '完成四項確認後解除（附上當下的高風險系統安全項目數）', r)

// ── 3. 正式站全服緊急維護：所有站別都擋；緊急前開始的場次在恢復後只承認伺服器紀錄
await db.query(`update public.saves set data = data || '{"gold": 5000}' where user_id = $1`, [Q])
const rq = await call(Q, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'knight' }, PROD)
ok(rq.ok, '緊急維護前開始一場')
await db.query(`update public.runs set started_at = now() - interval '10 minutes' where id = $1`, [rq.run])
r = await ops(GM, 'all', 'emergency', [], { msg: '發現重大漏洞，緊急維護中', reason: '演練：市場漏洞' })
ok(r.ok, '正式＋Beta 進入全服緊急維護')
for (const [fn, a] of [['run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'knight' }], ['run_drop', { p_run: rq.run, p_src: 'king' }], ['run_claim', { p_rev: 0 }],
    ['enhance_item', { p_uid: 1, p_rev: 0 }], ['mail_claim', { p_ids: [1], p_rev: 0 }], ['shop_buy', { p_k: 'pot_r', p_rev: 0, p_n: 1 }], ['shop_sell', { p_uids: [1], p_rev: 0 }],
    ['wh_move', { p_dir: 'in', p_uids: [1], p_rev: 0 }], ['use_jobbook', { p_cls: 'knight', p_rev: 0 }], ['tester_supply', { p_rev: 0 }]]) {
    const x = await call(fn === 'tester_supply' ? T : Q, fn, a, fn === 'tester_supply' ? BETA : PROD)
    ok(x.reason === 'ops', `緊急維護：${fn} → ops`, x)
}
ok((await call(Q, 'run_settle', { p_run: rq.run, p_rev: await rev(Q), p_t: 300, p_gold: 400, p_kills: 200, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'dead' }, PROD)).reason === 'ops', '緊急維護：結算暫緩（場次保留）')
ok((await call(GM, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'knight' }, PROD)).reason === 'ops', 'GM 的遊戲操作也一樣被擋（只有管理函式可用）')
ok((await call(GM, 'gm_overview', {})).ops?.prod?.mode === 'emergency', 'GM 管理函式照常可用')
ok((await call(Q, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'knight' }, BETA)).reason === 'ops', '偽造成 Beta 的請求一樣被擋')
r = await ops(GM, 'all', 'normal', [], { check: CHK, reason: '漏洞已修正，恢復營運' })
ok(r.ok, '解除全服緊急維護')
const s0 = (await getSave(Q)).data.gold
r = await call(Q, 'run_settle', { p_run: rq.run, p_rev: await rev(Q), p_t: 300, p_gold: 400, p_kills: 200, p_won: true, p_hp50: false, p_king: false, p_first: false, p_end: 'win' }, PROD)
const rq2 = await one(`select outcome, play_s from public.runs where id = $1`, [rq.run])
ok(r.ok && r.sum.won === false && r.sum.gold === 0 && rq2.outcome === 'emg', '緊急維護前開始的場次：恢復後結算只承認伺服器紀錄（不採用回報的金幣與通關、記為 emg）', { sum: r.sum, rq2 })
ok((await getSave(Q)).data.gold === s0, '沒有發未驗證的金幣')

// ── 4. 結束方式與每日遊玩摘要
const rp = await call(P, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'mage' }, PROD)
r = await call(P, 'run_settle', { p_run: rp.run, p_rev: await rev(P), p_t: 250, p_gold: 30, p_kills: 50, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'retreat' }, PROD)
ok(r.ok && (await one(`select outcome from public.runs where id = $1`, [rp.run])).outcome === 'retreat', '撤退 → retreat')
const rp2 = await call(P, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'mage' }, PROD)
r = await call(P, 'run_settle', { p_run: rp2.run, p_rev: await rev(P), p_t: 9999, p_gold: 0, p_kills: 3, p_won: false, p_hp50: false, p_king: false, p_first: false }, PROD)
const o2 = await one(`select outcome, play_s from public.runs where id = $1`, [rp2.run])
ok(r.ok && o2.outcome === 'end' && o2.play_s <= 61, '舊版用戶端（沒帶結束方式）→ end；遊玩秒數不超過實際經過時間', o2)
const pd = await one(`select * from public.play_day where user_id = $1`, [P])
ok(pd && pd.runs === 2 && pd.oc.retreat === 1 && pd.oc.end === 1 && pd.cls.mage === 2 && pd.dg[DG2 + '@0'][0] === 2, '每日遊玩摘要：場數、結束方式、職業、副本', pd)
const rp3 = await call(P, 'run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'mage' }, PROD); if (!rp3.ok) console.log('rp3', rp3)
// 把緊急時間戳移到更早，再讓這場看起來已打了 10 分鐘（王的掉落有最短時間）
await db.query("update public.game_config set v = jsonb_set(v, '{prod,emg_at}', to_jsonb((now() - interval '1 hour')::text)) where k = 'ops'")
await db.query("update public.runs set started_at = now() - interval '10 minutes' where id = $1", [rp3.run])
const dr3 = await call(P, 'run_drop', { p_run: rp3.run, p_src: 'king' }, PROD)
r = await call(P, 'run_claim', { p_rev: await rev(P) }, PROD)
ok(dr3.ok, '王掉落已記錄（之後斷線）', dr3)
ok(r.ok && (await one(`select outcome from public.runs where id = $1`, [rp3.run])).outcome === 'claim', '斷線後補領 → claim')

// ── 5. 測試補給：只在 Beta、20 小時一次
await setSave(T, mkSave({ uid: 500 }))
ok((await call(T, 'tester_supply', { p_rev: await rev(T) }, PROD)).reason === 'prod', '正式站：測試補給一律拒絕')
ok((await call(T, 'tester_supply', { p_rev: await rev(T) })).reason === 'prod', '沒有站別標頭（舊版用戶端）= 正式站 → 拒絕')
r = await call(T, 'tester_supply', { p_rev: await rev(T) }, BETA)
ok(r.ok, 'Beta：測試帳號可以領')
ok((await call(T, 'tester_supply', { p_rev: await rev(T) }, BETA)).reason === 'cooldown', 'Beta：20 小時內第二次 → cooldown')
ok((await call(P, 'tester_supply', { p_rev: await rev(P) }, BETA)).reason === 'role', '一般玩家不能領')

// ── 6. 正式市集不開放測試帳號與 GM 交易；Beta 市集照常給測試帳號
await setSave(GM, mkSave({ gold: 999999, uid: 900, bag: bagOf([{ u: 801, k: G3 }, { u: 802, k: G3 }, { u: 803, k: G3 }]) }))
const spot = [1104, 872]
ok((await call(GM, 'stall_open', { p_name: '紫武小舖', p_x: spot[0], p_y: spot[1], p_tint: 1, p_items: [{ u: 801, price: 50000 }], p_rev: await rev(GM), p_cur: 'dia' }, PROD)).reason === 'staff', '正式站：GM 不能開一般攤位')
ok((await call(T, 'stall_open', { p_name: '測試小舖', p_x: spot[0], p_y: spot[1], p_tint: 1, p_items: [{ u: 1, price: 50 }], p_rev: await rev(T), p_cur: 'dia' }, PROD)).reason === 'staff', '正式站：測試帳號不能開一般攤位')
// 模擬「GM 在這條規則之前就開好的一般攤位」（正式服的 #9）：暫時開放 staff 開張，再關回去
await db.query(`update public.game_config set v = v || '{"staff": true}' where k = 'stall'`)
r = await call(GM, 'stall_open', { p_name: '紫武小舖', p_x: spot[0], p_y: spot[1], p_tint: 1, p_items: [{ u: 801, price: 50000 }, { u: 802, price: 50000 }, { u: 803, price: 50000 }], p_rev: await rev(GM), p_cur: 'dia' }, PROD)
ok(r.ok, '（模擬既有狀態）GM 的一般攤位在正式站營業', r)
await db.query(`update public.game_config set v = v - 'staff' where k = 'stall'`)
const sid = r.stall ?? (await one(`select id from public.stalls where user_id = $1 and closed_at is null`, [GM])).id
const items = (await db.query(`select id, u, k, price from public.stall_items where stall_id = $1 order by id`, [sid])).rows
ok((await call(GM, 'stall_buy', { p_item: items[0].id, p_price: 50000, p_rev: await rev(GM), p_cur: 'dia' }, PROD)).reason === 'staff', '正式站：GM 不能買玩家市場的商品')
await setSave(P, { ...(await getSave(P)).data, dia: 200000 })
r = await call(P, 'stall_buy', { p_item: items[0].id, p_price: 50000, p_rev: await rev(P), p_cur: 'dia' }, PROD)
const m1 = await one(`select m.id, m.items, m.claimed_at from public.stall_items i join public.mails m on m.id = i.mail_id where i.id = $1`, [items[0].id])
ok(r.ok && m1 && m1.items[0].n === 47500, '轉換前成交：照一般攤位寄所得信給 GM（95%）', m1)

// ── 7. 轉成 GM 供應：保留商品與識別碼，之後全額回收；未領的所得信一起作廢；已完成的交易不撤銷
ok((await call(P, 'gm_stall_sink', { p_id: sid, p_reason: '經濟調控' }))._err === 403, '一般玩家不能轉換')
ok((await call(GM, 'gm_stall_sink', { p_id: sid, p_reason: '' })).reason === 'reason', '沒寫原因 → 拒絕')
const before = (await db.query(`select id, u, k, e, price, state from public.stall_items where stall_id = $1 order by id`, [sid])).rows
r = await call(GM, 'gm_stall_sink', { p_id: sid, p_reason: '經營者授權：紫武供應回收玩家金幣' })
ok(r.ok && r.on === 2 && r.sold === 1 && r.mails === 1 && r.mail_gold === 47500, '轉換：2 件販售中、1 件已成交、作廢 1 封未領所得信', r)
const after = (await db.query(`select id, u, k, e, price, state from public.stall_items where stall_id = $1 order by id`, [sid])).rows
ok(JSON.stringify(before) === JSON.stringify(after), '商品、識別碼、價格、已成交狀態都沒變（沒有重新生成商品）')
ok((await one(`select deleted_at from public.mails where id = $1`, [m1.id])).deleted_at !== null, '未領所得信作廢（鑽石不進 GM 的資產）')
ok((await one(`select buyer from public.stall_items where id = $1`, [items[0].id])).buyer === P, '已完成的交易不撤銷（買家仍持有）')
ok((await call(GM, 'gm_stall_sink', { p_id: sid, p_reason: '再一次' })).reason === 'done', '重複轉換 → done')
const g0 = (await getSave(P)).data.dia, mails0 = (await one(`select count(*)::int n from public.mails where user_id = $1`, [GM])).n
r = await call(P, 'stall_buy', { p_item: items[1].id, p_price: 50000, p_rev: await rev(P), p_cur: 'dia' }, PROD)
const it1 = await one(`select state, buyer_u, fee, net, mail_id from public.stall_items where id = $1`, [items[1].id])
ok(r.ok && (await getSave(P)).data.dia === g0 - 50000 && it1.net === '0' && it1.mail_id === null, '轉換後成交：買家付全額、GM 沒有所得信、全額回收', it1)
ok((await one(`select count(*)::int n from public.mails where user_id = $1`, [GM])).n === mails0, 'GM 沒有收到任何新信')
const al = await one(`select ref from public.asset_log where user_id = $1 and ev = 'stall_buy' and u = $2`, [P, it1.buyer_u])
ok(al && al.ref.from === GM && al.ref.from_u === items[1].u && al.ref.gm === true, '買家的履歷指向 GM 原本那一件（帳號＋識別碼）', al)
const ev = await one(`select * from public.ops_events where dkey = $1`, ['stall_sink:' + sid])
ok(ev && ev.kind === 'econ_control' && ev.detail.items.length === 3, '記錄為經營者授權的經濟調控事件（含商品清單）')

// ── 8. 經濟統計口徑
const kinds = await one(`select public._econ_kind('gold_out:stall_buy') a, public._econ_kind('gold_in:stall') b, public._econ_kind('stall_fee') c, public._econ_kind('gold_out:gm_stall') d,
    public._econ_kind('gold_in:supply') e, public._econ_kind('gold_in:mail') f, public._econ_kind('gold_in:pickup') g, public._econ_kind('gold_out:enhance') h, public._econ_kind('dia_in:mail') i,
    public._econ_kind('dia_out:stall_buy') j, public._econ_kind('dia_in:trade') k, public._econ_kind('dia_fee:stall') l, public._econ_kind('dia_out:gm_stall') m`)
ok(kinds.a === 'xfer' && kinds.b === 'xfer' && kinds.c === 'sink' && kinds.d === 'sink' && kinds.e === 'test' && kinds.f === 'gm' && kinds.g === 'faucet' && kinds.h === 'sink' && kinds.i === 'dia_gm' && kinds.j === 'dia_xfer' && kinds.k === 'dia_xfer' && kinds.l === 'dia_sink' && kinds.m === 'dia_sink', '口徑（鑽石自己一組，不和金幣加總）：交易本金是流通、手續費與 GM 供應是回收、測試補給與 GM 郵件分開', kinds)
const snap0 = (await one(`select count(*)::int n from public.econ_snap`)).n
const E = await call(GM, 'gm_econ', { p_days: 7 })
ok(E.kinds && E.kinds['dia_out:stall_buy'] === 'dia_xfer' && E.kinds['dia_out:gm_stall'] === 'dia_sink', 'GM 經濟頁拿到同一份口徑', E.kinds)
ok((await one(`select count(*)::int n from public.econ_snap`)).n === snap0, '打開經濟頁不寫快照')
ok((await call(GM, 'gm_econ_snap', {})).fresh === true && (await one(`select count(*)::int n from public.econ_snap`)).n === snap0 + 1, '按下更新才寫快照')
const ov = await call(GM, 'gm_overview', {})
ok(ov.econ.length >= 1 && Number(ov.econ[0].dia_fee) === 2500 && Number(ov.econ[0].dia_trade) === 50000 && !Number(ov.econ[0].trade), '營運總覽：鑽石的交易本金與手續費分開列、不混進金幣', ov.econ)

// ── 9. 異常：唯讀檢查／記錄／整理分開
await setSave(Q, { ...(await getSave(Q)).data, gold: 5000000 })
await db.query(`insert into public.asset_log (user_id, ev, k, u, q, at) values ($1, 'drop', 'g_sword1', 1, 1, now() - interval '400 days')`, [Q])
const f0 = (await one(`select count(*)::int n from public.asset_flags`)).n, a0 = (await one(`select count(*)::int n from public.asset_log`)).n
const ck = await call(GM, 'gm_check', {})
ok(ck.kinds.gold_high && ck.kinds.gold_high.new >= 1 && (await one(`select count(*)::int n from public.asset_flags`)).n === f0, '唯讀檢查：找得到、不寫任何異常紀錄', ck.kinds)
r = await call(GM, 'gm_scan', {})
ok(r.ok && (await one(`select count(*)::int n from public.asset_flags`)).n > f0 && (await one(`select count(*)::int n from public.asset_log`)).n === a0, '立即掃描：只記錄異常，不刪除任何履歷')
r = await call(GM, 'gm_upkeep', { p_prune: false })
ok(r.ok && !r.pruned && (await one(`select count(*)::int n from public.asset_log`)).n === a0, '例行整理（不清理）：不刪履歷')
r = await call(GM, 'gm_upkeep', { p_prune: true })
ok(r.ok && r.pruned && !('asset_log' in r.pruned) && r.retain && (await one(`select count(*)::int n from public.asset_log`)).n === a0, '清理只在明確要求時執行，而且不刪裝備履歷（P0-19 長期保存）', r)

// ── 10. 監控門檻：白名單、版本、原因、修改前後
ok((await call(GM, 'gm_rule_set', { p_k: 'loot', p_patch: { qmax: 9 }, p_reason: '試著改掉寶表' })).reason === 'bad', '不能透過監控規則改經濟或掉寶設定')
ok((await call(GM, 'gm_rule_set', { p_k: 'stall', p_patch: { fee: 0 }, p_reason: '試著改手續費' })).reason === 'field', '不能改市場的經濟參數（只能改監控門檻）')
ok((await call(GM, 'gm_rule_set', { p_k: 'assets', p_patch: { keep_days: 3 }, p_reason: '想縮短履歷保留天數' })).reason === 'field', '履歷保留天數不能從這裡改（長期保存）')
ok((await call(GM, 'gm_rule_set', { p_k: 'assets', p_patch: { lucky: 5 }, p_reason: '短' })).reason === 'reason', '原因太短 → 拒絕')
r = await call(GM, 'gm_rule_set', { p_k: 'assets', p_patch: { lucky: 5 }, p_reason: '樣本累積後，24 小時 4 件紫裝的誤報偏多' })
ok(r.ok && r.before.lucky === 4 && r.after.lucky === 5 && r.ver === 2, '修改監控門檻：保留修改前後、版本 +1', r)
const ai = (await db.query(`select public._rule_set('assets', '{"lucky": 4}'::jsonb, 'AI：回復前一版，新門檻漏掉真實案例', 'ai') r`)).rows[0].r
ok(ai.ok && ai.ver === 3, 'AI 從服務端呼叫（記為 ai）', ai)
const cl = (await db.query(`select actor_kind, reason, old_v ->> 'lucky' o, new_v ->> 'lucky' n from public.config_log where k = 'assets' order by id desc limit 2`)).rows
ok(cl[0].actor_kind === 'ai' && cl[0].o === '5' && cl[0].n === '4' && cl[1].actor_kind === 'gm' && /誤報/.test(cl[1].reason), '設定變更紀錄：操作者類別、原因、修改前後', cl)
ok((await db.query(`select count(*)::int n from public.config_log where k = 'assets' and new_v ? 'scan_at' and (old_v - 'scan_at' - 'scan_n') = (new_v - 'scan_at' - 'scan_n')`)).rows[0].n === 0, '掃描時間的更新不算設定變更')
const opsLog = (await db.query(`select reason, actor_kind from public.config_log where k = 'ops' order by id`)).rows
ok(opsLog.length >= 6 && opsLog.some((x) => x.reason === '演練：市場漏洞'), '營運狀態的每次切換都在設定變更紀錄（含原因）')
const cfl = await call(GM, 'gm_cfg_log', { p_k: 'assets' })
ok(cfl.length && cfl[0].diff.lucky, 'GM 看得到每一筆設定變更改了什麼', cfl[0])

// ── 11. 營運事件與通知佇列
const evs = await call(GM, 'gm_events', { p_state: 'all' })
ok(evs.some((e) => e.kind === 'emergency' && e.notify === 'urgent' && e.nstate === 'pending'), '全服緊急維護 → 立即通知等級、等待送出（尚未串接，不算已通知）')
ok(evs.some((e) => e.kind === 'resume' && e.detail.check.consistency === true), '解除事件留下恢復前確認')
r = await call(GM, 'gm_event_add', { p_kind: 'decision', p_sev: 2, p_title: '是否開放 GM 在正式市集交易', p_detail: { q: 'staff' }, p_notify: 'decide', p_dkey: 'decide:staff' })
await call(GM, 'gm_event_add', { p_kind: 'decision', p_sev: 2, p_title: '是否開放 GM 在正式市集交易', p_detail: { q: 'staff' }, p_notify: 'decide', p_dkey: 'decide:staff' })
ok((await one(`select n from public.ops_events where dkey = 'decide:staff'`)).n === 2, '同一件事合併（累加次數，不重複建立）')
const pend = (await db.query(`select public.ops_notify_pending(50) r`)).rows[0].r
ok(pend.length >= 2, '通知佇列（服務端）取得待送通知')
await db.query(`select public.ops_notify_mark($1, false, 'timeout')`, [pend[0].id])
ok((await one(`select nstate, ntries, nerr from public.ops_events where id = $1`, [pend[0].id])).nstate === 'failed', '送出失敗 → failed（會重試，不算已通知）')
await db.query(`select public.ops_notify_mark($1, true, null)`, [pend[0].id])
ok((await one(`select nstate from public.ops_events where id = $1`, [pend[0].id])).nstate === 'sent', '外部通道回報成功才記 sent')
ok((await call(GM, 'gm_event_set', { p_id: pend[0].id, p_state: 'closed', p_note: '已處理' })).ok, 'GM 結案')

// ── 12. 玩家檔案、操作履歷
const pf = await call(GM, 'gm_player', { p_user: P })
ok(pf.runs.length >= 3 && pf.days.length === 1 && pf.trades.some((t) => t.side === 'buy'), '玩家檔案：場次（含結束方式）、遊玩摘要、交易', { runs: pf.runs.length, days: pf.days.length, trades: pf.trades.length })
const au = await call(GM, 'gm_audit', { p_action: 'ops_set' })
ok(au.rows.length >= 6 && au.rows[0].actor_name === '管理員', '操作履歷：可依動作篩選，顯示操作者')

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
