// 資產監控・回收・經濟統計（v1.0.5）的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-assets.mjs
// 驗證：既有裝備標成舊版資產（不捏造來源）；結算／強化／買賣／領信／存檔的履歷與每日彙總；異常偵測（即時＋掃描）；
//       GM 權限（玩家、測試玩家不能呼叫；資料表讀不到）；回收的預覽、建立、凍結、執行、補償、返還、作廢；
//       不會重複回收／重複補償；舊的用戶端存檔不會把回收掉的裝備寫回來；exec = 'tester' 時動不到一般玩家；監控壞掉不影響結算。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args, client) => { const r = await rpc(uid, fn, args, client); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
const qa = async (sql, a) => (await db.query(sql, a)).rows
const logs = (uid, ev) => qa(`select ev, k, u, q, e, env, role, ref from public.asset_log where user_id = $1 and ($2::text is null or ev = $2) order by id`, [uid, ev || null])
const econ = async (m, dim = '') => +((await q1(`select coalesce(sum(v), 0) v from public.econ_daily where m = $1 and dim = $2`, [m, dim])).v)
const flags = (uid, kind) => qa(`select kind, sev, n, dkey, detail, state from public.asset_flags where user_id = $1 and ($2::text is null or kind = $2) order by id`, [uid, kind || null])
const skip = (s) => db.query(`update public.runs set started_at = started_at - make_interval(secs => $1)`, [s])
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((x, i) => { b[i] = x }); return b }
const has = (d, u) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].some((x) => x && x.u === u)

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
await db.query(`update public.game_config set v = jsonb_set(v, '{town}', '{"on":"all"}'::jsonb) || '{"lock": false}'::jsonb where k = 'loot'`)
const GM = await user('gm@example.com'), T = await user('tester@example.com'), P = await user('player@example.com'), P2 = await user('p2@example.com')
for (const u of [GM, T, P, P2]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'gm', name = '營運GM' where id = $1`, [GM])
await db.query(`update public.profiles set role = 'tester', name = '測試員甲' where id = $1`, [T])
await db.query(`update public.profiles set name = '玩家一號' where id = $1`, [P])
await db.query(`update public.profiles set name = '玩家二號' where id = $1`, [P2])

// ── 基準：既有裝備 → 舊版資產
{
    await setSave(P, mkSave({ gold: 5000, uid: 12, bag: bagOf([{ u: 3, k: 'w_sword1' }, { u: 7, k: 'g_sword2', e: 3 }, { u: 9, k: 'stone', n: 40 }]), eq: { belt: { u: 5, k: 'g_belt3', e: 5 }, foot: { u: 6, k: 'g_foot3' } }, box: [{ u: 11, k: 'g_ring3' }], wh: [{ u: 12, k: 'c_head3', e: 2 }] }))
    await setSave(T, mkSave({ gold: 90000, uid: 4, bag: bagOf([{ u: 1, k: 'g_belt3', e: 5 }, { u: 2, k: 'g_foot3' }, { u: 3, k: 'stone', n: 99 }, { u: 4, k: 'c_neck3', e: 6 }]) }))
    const a = await q1(`select public._asset_baseline() n`), b = await q1(`select public._asset_baseline() n`)
    ok(a.n === 9 && b.n === 0, '基準：9 件既有裝備標成舊版資產，重複執行不會再寫', [a, b])
    const l = await logs(P, 'legacy')
    ok(l.length === 6 && l.every((x) => x.ref === null && x.env === null) && l.find((x) => x.k === 'g_belt3').e === 5 && l.find((x) => x.k === 'g_belt3').q === 3, '舊版資產不帶來源（ref 為空）、保留強化等級與品質', l)
    const s = await getSave(P); ok(s.data.eq.belt.e === 5 && s.data.gold === 5000, '基準不動存檔')
}

// ── 結算：裝備履歷＋每日彙總
let runId
{
    let r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }, 'beta.59.0'); runId = r.run
    await db.query(`update public.runs set loot = '[["g_ring3",1,0],["g_sword1",1,1],["stone",5,1],["g_staff2",1,2]]'::jsonb, lords = 1, kings = 2, elites = 30, stones = 4, spins = 1 where id = $1`, [runId])
    await skip(700)
    const s0 = await getSave(P)
    r = await call(P, 'run_settle', { p_run: runId, p_rev: s0.rev, p_t: 660, p_gold: 99999, p_kills: 900000, p_won: true, p_hp50: false, p_king: true, p_first: true }, 'beta.59.0')
    ok(r.ok && r.sum.won, '結算成功（監控掛在同一個交易裡）', r)
    const l = (await logs(P)).filter((x) => x.ref && x.ref.run === runId)
    ok(l.length === 3 && l.map((x) => x.ev).join() === 'drop,wheel,spin' && l.every((x) => x.env === 'beta' && x.role === 'player' && x.ref.dg === 'goblin' && x.ref.diff === 2), '掉落／免費轉盤／付費轉盤各記一筆履歷，帶場次、副本、難度與環境', l)
    ok(l.every((x) => has(r.data, x.u)) && new Set(l.map((x) => x.u)).size === 3 && l[0].q === 3, '履歷的識別碼就是存檔裡那一件', l)
    ok(await econ('runs', 'goblin@2') === 1 && await econ('clears', 'goblin@2') === 1 && await econ('gear:q3:0', 'goblin@2') === 1 && await econ('gear:q1:1', 'goblin@2') === 1 && await econ('gear:q2:2', 'goblin@2') === 1 && await econ('wheel_out:stone', 'goblin@2') === 5, '每日彙總：場次、通關、各品質各來源的裝備產量、轉盤道具支出')
    ok(await econ('gold_in:pickup', 'goblin@2') === r.sum.gold && await econ('gold_in:clear', 'goblin@2') === r.sum.clear + r.sum.first && await econ('stone_in', 'goblin@2') === r.sum.stones, '每日彙總：金幣與強化石產出和結算結果一致')
    const d = await q1(`select env, role from public.econ_daily where m = 'runs'`); ok(d.env === 'beta' && d.role === 'player', '彙總依環境（beta）與角色（player）分開', d)
    let f = await flags(P, 'gold_cap'); ok(f.length === 1 && f[0].sev === 1 && f[0].detail.gold === 99999, '回報金幣超過上限：記一筆低風險異常（已裁切）', f)
    f = await flags(P, 'kills_cap'); ok(f.length === 1 && f[0].sev === 1, '回報擊殺數超過上限：記一筆低風險異常', f)
    r = await call(P, 'run_settle', { p_run: runId, p_rev: (await getSave(P)).rev, p_t: 660, p_gold: 1, p_kills: 1, p_won: true, p_hp50: false, p_king: true, p_first: true })
    f = await flags(P, 'dup_settle'); ok(r.reason === 'done' && f.length === 1, '重複結算被擋下並記錄', [r, f])
    ok((await logs(P)).filter((x) => x.ref && x.ref.run === runId).length === 3 && await econ('runs', 'goblin@2') === 1, '重複結算不會重複記帳')
    // 太早要求王的掉落
    r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const r2 = r.run
    r = await call(P, 'run_drop', { p_run: r2, p_src: 'king' }); f = await flags(P, 'drop_reject')
    ok(r.reason === 'early' && f.length === 1 && f[0].sev === 2 && f[0].detail.src === 'king', '掉落判定被伺服器拒絕（時間還沒到）記一筆中風險異常', [r, f])
    await call(P, 'run_drop', { p_run: r2, p_src: 'king' }); f = await flags(P, 'drop_reject'); ok(f.length === 1 && f[0].n === 2, '同一天同一種異常累加次數，不會洗版', f)
    await db.query(`update public.runs set settled_at = now() where id = $1`, [r2])
}

// ── 強化、買賣
{
    let s = await getSave(P)
    let r = await call(P, 'enhance_item', { p_uid: 3, p_rev: s.rev }) // 白裝 +0 → +1：一定成功，只記彙總
    ok(r.ok && r.success && (await logs(P, 'enh_ok')).length === 0 && await econ('gold_out:enhance') === 50 && await econ('stone_out:enhance') === 1 && await econ('enh_ok', 'q0') === 1, '安定值內的強化只記每日彙總（金幣、強化石、成功次數），不寫履歷', r)
    r = await call(P, 'enhance_item', { p_uid: 6, p_rev: r.rev }) // 紫裝 +0 → +1：寫履歷
    let l = await logs(P, 'enh_ok'); ok(r.ok && l.length === 1 && l[0].u === 6 && l[0].e === 1 && l[0].ref.from === 0, '紫裝的強化寫進裝備履歷', l)
    r = await call(P, 'shop_buy', { p_k: 'w_head1', p_rev: r.rev }); l = await logs(P, 'buy')
    ok(r.ok && l.length === 1 && l[0].u === r.u && l[0].ref.gold === r.price && await econ('gold_out:shop_buy') === r.price, '商店購買：履歷＋彙總', [r.u, l])
    const bu = r.u
    r = await call(P, 'shop_sell', { p_uids: [bu, 7], p_rev: r.rev }); l = await logs(P, 'sell')
    ok(r.ok && r.n === 2 && l.length === 2 && l.find((x) => x.u === 7).e === 3 && await econ('gold_in:shop_sell') === r.gold && await econ('shop_sell_n') === 2, '賣給商人：每件一筆履歷（含當下強化等級與賣價）＋彙總', l)
}

// ── 郵件
{
    let r = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: P, p_sender: '', p_title: '測試補償', p_body: '', p_items: [{ k: 'g_sword3', n: 2 }, { k: 'dia', n: 30 }, { k: 'gold', n: 500 }] })
    const s = await getSave(P), ids = (await qa(`select id from public.mails where user_id = $1`, [P])).map((x) => +x.id)
    r = await call(P, 'mail_claim', { p_ids: ids, p_rev: s.rev })
    const l = await logs(P, 'mail')
    ok(r.ok && l.length === 2 && l.every((x) => x.k === 'g_sword3' && has(r.data, x.u) && x.ref.mail === ids[0]) && l[0].u !== l[1].u, '領取郵件：附件裡的裝備各記一筆履歷（識別碼、信件編號）', l)
    ok(await econ('dia_in:mail') === 30 && await econ('gold_in:mail') === 500, '領取郵件：鑽石與金幣記進彙總')
}

// ── save_put：只有金幣或道具欄有變動才記
{
    let s = await getSave(P)
    const c0 = +(await q1(`select count(*) c from public.asset_log`)).c, e0 = +(await q1(`select count(*) c from public.econ_daily`)).c
    let r = await call(P, 'save_put', { p_data: { ...s.data, dgSel: 'crypt' }, p_rev: s.rev })
    ok(r.ok && !r.fixed && +(await q1(`select count(*) c from public.asset_log`)).c === c0 && +(await q1(`select count(*) c from public.econ_daily`)).c === e0, '一般存檔（沒動到金幣與道具）不產生任何額外寫入', r)
    s = await getSave(P)
    const d = JSON.parse(JSON.stringify(s.data)); d.box = []; d.gold -= 300 // 用戶端丟掉暫存箱裡的紫裝、花掉 300 金幣
    r = await call(P, 'save_put', { p_data: d, p_rev: s.rev })
    // patch-keep（2026-12-12）起：有識別碼的裝備不會因為存檔少了它而消失——伺服器放回去、記 keep（不是 gone）；金幣照常
    const l = await logs(P, 'keep'); ok(r.ok && r.fixed && has(r.data, 11) && l.length === 1 && l[0].k === 'g_ring3' && l[0].u === 11 && !(await logs(P, 'gone')).length && r.data.gold === s.data.gold && await econ('gold_out:client') === 0, '存檔少了紫裝：伺服器放回並記一筆履歷（keep）；用戶端少掉的金幣也以雲端為準（P0-14）', l)
    { const x = (await getSave(P)).data; x.bag = x.bag.map((o) => o && o.u === 11 ? null : o); x.box = x.box.filter((o) => !o || o.u !== 11); await db.query(`update public.saves set data = $2::jsonb where user_id = $1`, [P, JSON.stringify(x)]) } // 後面的案例沿用「這件已經不在」的狀態（測試設定）
    s = await getSave(P)
    const bad = JSON.parse(JSON.stringify(s.data)); bad.bag[20] = { u: 999, k: 'g_sword4' } // 憑空多一件紅裝
    r = await call(P, 'save_put', { p_data: bad, p_rev: s.rev })
    const f = await flags(P, 'gear_keep'); ok(r.ok && r.fixed && !has(r.data, 999) && f.length === 1 && f[0].sev === 2, '存檔憑空多出裝備：伺服器拿掉並記一筆中風險異常（gear_keep）', [r.fixed, f])
}

// ── 掃描型異常
{
    await setSave(P2, mkSave({ gold: 2000000, dia: 77, uid: 5, bag: bagOf([{ u: 1, k: 'g_sword3' }, { u: 1, k: 'g_staff3' }, { u: 9, k: 'g_ring5' }, { u: 3, k: 'g_sword2', e: 20 }, { u: 4, k: 'hax_item' }, { u: 5, k: 'stone', n: 500 }]) }))
    let r = await call(P, 'gm_scan', {}); ok(r._err === 403, '一般玩家不能執行異常掃描', r)
    r = await call(GM, 'gm_scan', {}); ok(r.ok && r.found > 0, 'GM 執行異常掃描', r)
    const f = await flags(P2), kinds = new Set(f.map((x) => x.kind))
    ok(['dup_uid', 'uid_ahead', 'unknown_item', 'locked_q', 'enh_bad', 'stack_bad', 'no_origin', 'gold_high', 'dia_mismatch'].every((k) => kinds.has(k)), '掃描找出：重複識別碼、識別碼超前、不明道具、未開放品質、強化等級、堆疊數量、沒有履歷、金幣偏高、鑽石來源不符', [...kinds])
    ok(f.find((x) => x.kind === 'dup_uid').sev === 3 && f.find((x) => x.kind === 'gold_high').sev === 1 && f.find((x) => x.kind === 'dup_uid').detail.items.length === 2, '風險程度與證據：重複識別碼 = 高、金幣偏高 = 低（統計註記）', f.slice(0, 3))
    ok((await flags(P)).every((x) => !['dup_uid', 'no_origin', 'locked_q', 'enh_bad'].includes(x.kind)), '正常帳號（有基準與履歷）不會被掃描誤判', await flags(P))
    const sv = await getSave(P2); ok(sv.data.gold === 2000000 && sv.data.bag[2].k === 'g_ring5', '掃描只記錄：不改存檔、不回收、不停權')
    const list = await call(GM, 'gm_flags', { p_state: 'open', p_limit: 100, p_offset: 0 })
    ok(list.rows.length >= 9 && list.rows[0].sev === 3 && list.rows[0].name && list.scan_at, '異常清單：高風險排前面，帶玩家名稱與最後掃描時間', list.rows[0])
    const id = list.rows.find((x) => x.kind === 'gold_high').id
    r = await call(GM, 'gm_flag_set', { p_id: id, p_state: 'ok', p_note: '活動獎勵，確認正常' }); await call(GM, 'gm_scan', {})
    const g = (await flags(P2, 'gold_high'))[0]; ok(r.ok && g.state === 'ok' && g.n === 2, 'GM 標成「沒問題」之後，再掃描只累加次數，不會重新打開', g)
    ok((await call(T, 'gm_flags', {}))._err === 403 && (await call(T, 'gm_flag_set', { p_id: id, p_state: 'open', p_note: '' }))._err === 403, '測試玩家不能讀取或修改異常紀錄')
}

// ── 權限：資料表與內部函式
{
    const t = await q1(`select bool_or(has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('anon', c.oid, 'select')) x from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relname in ('asset_log', 'econ_daily', 'econ_snap', 'asset_flags', 'recall_cases', 'recall_items', 'recall_comps')`)
    ok(t.x === false, '一般玩家讀不到監控、統計與回收的資料表')
    const f = await qa(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like '\\_%' and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))`)
    ok(f.length === 0, '內部函式（_alog、_econ、_recall_match…）都沒有開放給用戶端', f)
    for (const [fn, a] of [['gm_assets', { p_user: P }], ['gm_asset_log', { p_user: P, p_u: 5 }], ['gm_econ', { p_days: 7 }], ['gm_recall_preview', { p_filter: {}, p_comp: {} }], ['gm_recall_list', {}], ['gm_recall_get', { p_id: 1 }],
        ['gm_recall_create', { p_title: 'x', p_reason: 'x', p_filter: {}, p_comp: {}, p_mail: {} }], ['gm_recall_freeze', { p_id: 1, p_on: true }], ['gm_recall_exec', { p_id: 1, p_confirm: 'RECALL 1' }], ['gm_recall_return', { p_id: 1, p_items: null }], ['gm_recall_void', { p_id: 1 }]]) {
        const a1 = await call(P, fn, a), a2 = await call(T, fn, a), a3 = await call(null, fn, a)
        if (!(a1._err === 403 && a2._err === 403 && a3._err >= 400)) ok(false, fn + ' 應該只有 GM 能呼叫', [a1, a2, a3])
    }
    ok(true, '所有 gm_ 資產／回收函式：玩家、測試玩家、未登入都被伺服器拒絕')
}

// ── GM 查詢
{
    const a = await call(GM, 'gm_assets', { p_user: P })
    const belt = a.items.find((x) => x.k === 'g_belt3'), sw = a.items.find((x) => x.k === 'g_sword3')
    ok(a.name === '玩家一號' && a.role === 'player' && belt.loc === 'eq' && belt.src === 'legacy' && belt.at === null && belt.e === 5 && belt.q === 3 && belt.gear, '玩家資產：穿戴中的舊版資產標成 legacy、沒有取得時間', belt)
    ok(sw.src === 'mail' && sw.at && a.items.some((x) => x.loc === 'wh' && x.k === 'c_head3') && a.items.some((x) => x.k === 'stone' && x.n > 30) && a.dia === 30, '玩家資產：涵蓋倉庫、道具數量、鑽石；郵件取得的裝備有來源與時間', sw)
    ok(a.log.length > 5 && a.flags.length >= 3 && a.job !== undefined, '玩家資產：最近履歷與異常紀錄')
    const h = await call(GM, 'gm_asset_log', { p_user: P, p_u: 6 }); ok(h.length === 2 && h[0].ev === 'legacy' && h[1].ev === 'enh_ok', '單件裝備的流通紀錄（舊版資產 → 強化）', h)
    ok(!(await call(GM, 'gm_econ', { p_days: 7 })).snaps.length && !(await q1(`select count(*)::int c from public.econ_snap`)).c, '打開經濟頁不寫快照（2026-12-08 起查詢與記錄分開）')
    await call(GM, 'gm_econ_snap', {})
    const e = await call(GM, 'gm_econ', { p_days: 7 })
    ok(e.hold.player.n === 2 && e.hold.player.gold === (await getSave(P)).data.gold + 2000000 && e.hold.tester.gear[3] === 3 && e.hold.gm.n === 1 && e.hold.player.dia === 107, '全服經濟：金幣、鑽石、各品質裝備持有量依角色分開（player／tester／gm）', e.hold)
    ok(e.daily.length > 10 && e.daily.every((x) => x.length === 6) && e.exec === 'tester' && e.snaps.length === 1, '全服經濟：每日彙總、持有量快照', e.daily[0])
    const c0 = (await q1(`select at from public.econ_snap`)).at; await call(GM, 'gm_econ_snap', {})
    ok(String((await q1(`select at from public.econ_snap`)).at) === String(c0), '10 分鐘內重複更新快照用同一份（不重掃所有存檔）')
}

// ── 回收：預覽、補償計算、建立、門檻
await setSave(P2, mkSave({ gold: 500 }))
const RULE = { dia: { 3: 50 }, enh: true }, MAILT = { sender: '', title: '封測紫裝回收補償', body: '封測期間的經濟平衡調整。' }
let caseP, caseT
{
    // 玩家一號另外有：未領郵件裡的紫裝、未結算場次裡的紫裝
    await call(GM, 'gm_mail_send', { p_target: 'one', p_user: P, p_sender: '', p_title: '活動獎勵', p_body: '', p_items: [{ k: 'c_foot3', n: 2 }, { k: 'gold', n: 100 }] })
    let r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }); const pend = r.run
    await db.query(`update public.runs set loot = '[["g_belt3",1,0],["stone",2,0]]'::jsonb, elites = 3 where id = $1`, [pend])
    const pv = await call(GM, 'gm_recall_preview', { p_filter: { q: [3], roles: ['player'] }, p_comp: RULE })
    const locs = pv.items.map((x) => x.loc + ':' + x.k).sort().join()
    ok(pv.items.every((x) => x.role === 'player' && x.q === 3) && locs === 'bag:g_ring3,bag:g_sword3,bag:g_sword3,eq:g_belt3,eq:g_foot3,mail:c_foot3,run:g_belt3,wh:c_head3', '預覽：背包、身上、倉庫、未領郵件、未結算場次的紫裝都列出（只列一般玩家）', locs)
    const belt = pv.items.find((x) => x.loc === 'eq' && x.k === 'g_belt3'), head = pv.items.find((x) => x.k === 'c_head3'), ml = pv.items.find((x) => x.loc === 'mail')
    ok(belt.comp.dia === 50 && belt.comp.gold === 750 && belt.comp.stone === 9 && head.comp.gold === 150 && head.comp.stone === 2 && ml.n === 2 && ml.comp.dia === 100 && ml.src === 'pending', '補償：每件 50 鑽＋強化投入原樣返還（+5 = 750 金、9 顆強化石；+2 = 150 金、2 顆）', [belt.comp, head.comp, ml])
    ok(pv.total.n === 9 && pv.total.users === 1 && pv.total.dia === 450 && pv.total.gold === 950 && pv.total.stone === 12 && pv.users[0].name === '玩家一號', '預覽：每位玩家與全服的補償合計', pv.total)
    ok(pv.items.find((x) => x.loc === 'eq' && x.k === 'g_foot3').e === 1 && belt.src === 'legacy' && pv.items.find((x) => x.k === 'g_sword3').src === 'mail', '預覽：取得來源（舊版資產／郵件）', pv.items.map((x) => x.src))
    const s0 = JSON.stringify(await getSave(P)), cnt0 = +(await q1(`select count(*) c from public.recall_items`)).c
    ok(cnt0 === 0, '預覽不寫任何資料')
    const f2 = await call(GM, 'gm_recall_preview', { p_filter: { q: [3], src: ['mail'], emin: 0, k: ['g_sword3'], user: P }, p_comp: {} }); ok(f2.items.length === 2 && f2.total.dia === 0, '篩選：指定玩家＋指定裝備＋來源', f2.total)
    const f3 = await call(GM, 'gm_recall_preview', { p_filter: { q: [3], from: new Date(Date.now() - 3600e3).toISOString() }, p_comp: {} }); ok(f3.items.every((x) => x.src !== 'legacy') && f3.items.length >= 3, '篩選：取得時間（沒有取得時間的舊版資產不會被時間條件選中）', f3.items.map((x) => x.src))
    r = await call(GM, 'gm_recall_create', { p_title: '', p_reason: 'x', p_filter: {}, p_comp: {}, p_mail: {} }); ok(r.reason === 'bad', '建立案件要有標題與原因', r)
    r = await call(GM, 'gm_recall_create', { p_title: '沒有東西', p_reason: 'x', p_filter: { q: [5] }, p_comp: {}, p_mail: {} }); ok(r.reason === 'none' && +(await q1(`select count(*) c from public.recall_cases`)).c === 0, '沒有符合的裝備不會建立案件', r)
    r = await call(GM, 'gm_recall_create', { p_title: '封測紫裝回收', p_reason: '早期版本掉寶率過高', p_filter: { q: [3], roles: ['player'] }, p_comp: RULE, p_mail: MAILT }); caseP = r.id
    ok(r.ok && r.n === 8 && JSON.stringify(await getSave(P)) === s0, '建立案件（draft）：列入 8 筆（9 件），玩家存檔完全沒動', r)
    r = await call(GM, 'gm_recall_create', { p_title: '重複', p_reason: 'x', p_filter: { q: [3], user: P }, p_comp: RULE, p_mail: {} }); ok(r.reason === 'overlap' && +(await q1(`select count(*) c from public.recall_cases`)).c === 1, '同一件裝備不能同時在兩個進行中的案件裡', r)
    r = await call(GM, 'gm_recall_freeze', { p_id: caseP, p_on: true }); ok(r.reason === 'gate', 'exec = tester：不能凍結一般玩家的裝備', r)
    r = await call(GM, 'gm_recall_exec', { p_id: caseP, p_confirm: 'RECALL ' + caseP }); ok(r.reason === 'gate' && JSON.stringify(await getSave(P)) === s0 && +(await q1(`select count(*) c from public.mails where title = '封測紫裝回收補償'`)).c === 0, 'exec = tester：不能對一般玩家執行回收，沒有回收、沒有補償', r)
    const g = await call(GM, 'gm_recall_get', { p_id: caseP }); ok(g.ok && g.state === 'draft' && g.gate === false && g.items.length === 8 && g.items.every((x) => x.state === 'listed'), '案件內容：清單、狀態、是否可執行', g.state)
}

// ── 回收：測試玩家的完整流程（凍結 → 執行 → 防重複 → 舊存檔 → 補償 → 返還）
{
    let r = await call(GM, 'gm_recall_create', { p_title: '測試回收', p_reason: '流程測試', p_filter: { q: [3], roles: ['tester'] }, p_comp: RULE, p_mail: MAILT }); caseT = r.id
    ok(r.ok && r.n === 3, '測試玩家的案件：3 件紫裝', r)
    r = await call(GM, 'gm_recall_freeze', { p_id: caseT, p_on: true }); ok(r.ok && r.n === 3, '凍結', r)
    let s = await getSave(T)
    r = await call(T, 'enhance_item', { p_uid: 2, p_rev: s.rev }); ok(r.reason === 'frozen', '凍結中的裝備不能強化', r)
    r = await call(T, 'shop_sell', { p_uids: [1], p_rev: s.rev }); ok(r.reason === 'frozen' && (await getSave(T)).rev === s.rev, '凍結中的裝備不能賣（存檔沒有變動）', r)
    ok((await call(GM, 'gm_assets', { p_user: T })).items.filter((x) => x.frozen).length === 3, '玩家資產頁標示凍結中的裝備')
    r = await call(GM, 'gm_recall_freeze', { p_id: caseT, p_on: false }); ok(r.ok, '解除凍結', r)
    r = await call(T, 'enhance_item', { p_uid: 2, p_rev: s.rev }); ok(r.ok && r.e === 1, '解除凍結後可以強化（建立案件之後 +0 → +1）', r)
    await call(GM, 'gm_recall_freeze', { p_id: caseT, p_on: true })
    const old = await getSave(T) // 玩家還開著的舊畫面
    r = await call(GM, 'gm_recall_exec', { p_id: caseT, p_confirm: 'RECALL' }); ok(r.reason === 'confirm' && (await getSave(T)).rev === old.rev, '確認字串不對不會執行', r)
    r = await call(GM, 'gm_recall_exec', { p_id: caseT, p_confirm: 'RECALL ' + caseT })
    ok(r.ok && r.recalled === 3 && r.missing === 0 && r.users === 1 && r.dia === 150, '執行回收：3 件', r)
    // +5 腰帶 750/9、+1 綁腿 50/1（以執行當下的強化等級為準）、+6 項鍊 1050/12
    ok(r.gold === 750 + 50 + 1050 && r.stone === 9 + 1 + 12, '補償以執行當下的強化等級重算（建立案件後多強化的一級也退）', r)
    s = await getSave(T)
    ok(!has(s.data, 1) && !has(s.data, 2) && !has(s.data, 4) && s.rev === old.rev + 1 && s.data.bag[2].k === 'stone' && s.data.gold === old.data.gold, '裝備從存檔拿掉、存檔版本 +1；其他道具與金幣不變')
    const it = await qa(`select k, u, e, state, item, comp from public.recall_items where case_id = $1 order by id`, [caseT])
    ok(it.every((x) => x.state === 'recalled' && x.item.k === x.k && x.item.u === x.u) && it.find((x) => x.u === 1).item.e === 5 && it.find((x) => x.u === 2).e === 1, '原始資料（含強化等級）完整保留在回收紀錄，不刪除', it)
    ok(+(await q1(`select count(*) c from public.save_backups where user_id = $1 and reason = 'recall'`, [T])).c === 1, '回收前自動備份存檔')
    ok((await logs(T, 'recall')).length === 3 && (await q1(`select detail from public.audit_log where action = 'recall_exec'`)).detail.recalled === 3, '回收寫進裝備履歷與營運紀錄（GM、時間、案件、補償合計）')
    const c = await q1(`select rc.done_by, rc.state, rc.sum from public.recall_cases rc where id = $1`, [caseT]); ok(c.state === 'done' && c.done_by === GM && c.sum.dia === 150, '案件記錄執行的 GM 與合計', c)
    r = await call(GM, 'gm_recall_exec', { p_id: caseT, p_confirm: 'RECALL ' + caseT })
    ok(r.reason === 'state' && +(await q1(`select count(*) c from public.mails where user_id = $1 and title = '封測紫裝回收補償'`, [T])).c === 1 && +(await q1(`select count(*) c from public.recall_comps where case_id = $1`, [caseT])).c === 1, '同一個案件不能執行第二次：不會重複回收、不會重複補償', r)
    // 舊畫面把舊存檔送上來
    r = await call(T, 'save_put', { p_data: old.data, p_rev: old.rev }); ok(r.conflict && !has(r.data, 1), '在線玩家的舊畫面存檔：版本不符，拿到伺服器的進度（沒有被回收的裝備）', { conflict: r.conflict })
    r = await call(T, 'save_put', { p_data: old.data, p_rev: s.rev }); const s2 = await getSave(T)
    ok(r.ok && r.fixed && !has(s2.data, 1) && !has(s2.data, 2) && !has(s2.data, 4), '就算用新的版本號送舊存檔：存檔檢查拿掉多出來的裝備，回收掉的不會重新出現', { fixed: r.fixed })
    r = await call(T, 'save_put', { p_data: old.data, p_rev: s2.rev, p_force: true }); ok(!has((await getSave(T)).data, 1), '「用這台裝置的進度覆蓋雲端」也寫不回來')
    // 補償信
    const m = await q1(`select id, items, sender, title, body from public.mails where user_id = $1 and title = '封測紫裝回收補償'`, [T])
    ok(JSON.stringify(m.items) === JSON.stringify([{ k: 'dia', n: 150 }, { k: 'gold', n: 1850 }, { k: 'stone', n: 22 }]) && m.sender === '奧蘭德營運團隊' && m.body.includes('經濟平衡'), '補償透過系統郵件發放（鑽石＋強化退還的金幣與強化石）', m)
    s = await getSave(T); r = await call(T, 'mail_claim', { p_ids: [+m.id], p_rev: s.rev })
    ok(r.ok && r.data.dia === 150 && r.data.gold === s.data.gold + 1850, '玩家領取補償', [r.data && r.data.dia])
    r = await call(T, 'mail_claim', { p_ids: [+m.id], p_rev: r.rev }); ok(r.reason === 'none', '補償信只能領一次', r)
    // 返還其中一件
    const one = +(await q1(`select id from public.recall_items where case_id = $1 and u = 1`, [caseT])).id
    r = await call(GM, 'gm_recall_return', { p_id: caseT, p_items: [one] }); s = await getSave(T)
    const back = s.data.bag.find((x) => x && x.k === 'g_belt3')
    ok(r.ok && r.returned === 1 && back && back.e === 5 && back.u > 4 && s.data.dia === 150, '返還：裝備照原始資料（+5）回到背包，配新的識別碼', [r, back])
    r = await call(GM, 'gm_recall_return', { p_id: caseT, p_items: [one] }); ok(r.reason === 'none' && (await getSave(T)).data.bag.filter((x) => x && x.k === 'g_belt3').length === 1, '同一件不能返還第二次', r)
    r = await call(GM, 'gm_recall_return', { p_id: caseT, p_items: null }); ok(r.ok && r.returned === 2 && r.kept === 1 && r.revoked === 0, '全部返還：補償已經領取的不追回，結果裡註明', r)
    const h = await call(GM, 'gm_asset_log', { p_user: T, p_u: back.u }); ok(h.length === 1 && h[0].ev === 'return' && h[0].ref.old_u === 1 && h[0].ref.case === caseT, '返還的裝備履歷接得回原本的識別碼與案件', h)
    r = await call(T, 'enhance_item', { p_uid: back.u, p_rev: (await getSave(T)).rev }); ok(r.ok || r.reason === 'gold' || r.reason === 'stone', '返還後的裝備恢復正常（不再凍結）', r)
}

// ── 回收：執行時已經不在、補償信收回、作廢
{
    await setSave(T, mkSave({ gold: 100000, uid: 30, bag: bagOf([{ u: 21, k: 'c_sword3' }, { u: 22, k: 'c_staff3' }, { u: 23, k: 'stone', n: 50 }]) })); await q1(`select public._asset_baseline()`)
    let r = await call(GM, 'gm_recall_create', { p_title: '測試二', p_reason: 'x', p_filter: { k: ['c_sword3', 'c_staff3'], roles: ['tester'] }, p_comp: { dia: { 3: 10 }, gold: { 3: 100 } }, p_mail: {} }); const c2 = r.id
    let s = await getSave(T); r = await call(T, 'shop_sell', { p_uids: [21], p_rev: s.rev }); ok(r.ok, '建立案件後、凍結前，玩家把其中一件賣掉')
    r = await call(GM, 'gm_recall_exec', { p_id: c2, p_confirm: 'RECALL ' + c2 })
    ok(r.ok && r.recalled === 1 && r.missing === 1 && r.dia === 10 && r.gold === 100, '執行時已經不在的標成 missing：不回收、不補償', r)
    const m = await q1(`select id, title, claimed_at from public.mails where user_id = $1 order by id desc limit 1`, [T]); ok(m.title === '測試二', '沒填補償信標題時用案件名稱')
    { // 只返還一部分、補償信還沒領：補償信改成剩下那幾件的補償
        await setSave(P2, mkSave({ uid: 3, bag: bagOf([{ u: 1, k: 'c_sword3', e: 5 }, { u: 2, k: 'c_staff3' }]) })); await db.query(`update public.profiles set role = 'tester' where id = $1`, [P2]); await q1(`select public._asset_baseline()`)
        let x = await call(GM, 'gm_recall_create', { p_title: '部分返還', p_reason: 'x', p_filter: { user: P2 }, p_comp: RULE, p_mail: {} }); const c4 = x.id
        x = await call(GM, 'gm_recall_exec', { p_id: c4, p_confirm: 'RECALL ' + c4 })
        const one = +(await q1(`select id from public.recall_items where case_id = $1 and u = 1`, [c4])).id
        x = await call(GM, 'gm_recall_return', { p_id: c4, p_items: [one] })
        const pm = await q1(`select items, deleted_at from public.mails where user_id = $1 and title = '部分返還'`, [P2])
        ok(x.ok && x.returned === 1 && x.revoked === 0 && !pm.deleted_at && JSON.stringify(pm.items) === JSON.stringify([{ k: 'dia', n: 50 }]), '只返還一部分：還沒領的補償信改成剩下那件的補償（不會裝備拿回去、補償也全領）', [x, pm])
        await call(GM, 'gm_recall_void', { p_id: c4 }); await db.query(`update public.profiles set role = 'player' where id = $1`, [P2]); await db.query(`delete from public.recall_items where case_id = $1`, [c4]); await db.query(`delete from public.recall_comps where case_id = $1`, [c4]); await db.query(`delete from public.recall_cases where id = $1`, [c4]); await db.query(`delete from public.mails where user_id = $1`, [P2])
        await setSave(P2, mkSave({ gold: 500 }))
    }
    r = await call(GM, 'gm_recall_return', { p_id: c2, p_items: null })
    ok(r.ok && r.returned === 1 && r.revoked === 1 && r.kept === 0 && (await q1(`select deleted_at from public.mails where id = $1`, [m.id])).deleted_at, '返還時補償信還沒領：一併收回', r)
    s = await getSave(T); r = await call(T, 'mail_claim', { p_ids: [+m.id], p_rev: s.rev }); ok(r.reason === 'none', '被收回的補償信不能再領', r)
    r = await call(GM, 'gm_recall_create', { p_title: '測試三', p_reason: 'x', p_filter: { k: ['c_staff3'], roles: ['tester'] }, p_comp: {}, p_mail: {} }); const c3 = r.id
    await call(GM, 'gm_recall_freeze', { p_id: c3, p_on: true }); r = await call(GM, 'gm_recall_void', { p_id: c3 })
    ok(r.ok && !(await call(GM, 'gm_assets', { p_user: T })).items.some((x) => x.frozen) && (await call(GM, 'gm_recall_exec', { p_id: c3, p_confirm: 'RECALL ' + c3 })).reason === 'state', '作廢案件：解除凍結，之後不能執行', r)
}

// ── 回收：開放正式執行（exec = all）後的一般玩家案件——涵蓋穿戴、背包、倉庫、未領郵件、未結算場次
{
    await db.query(`update public.game_config set v = v || '{"exec": "all"}'::jsonb where k = 'assets'`)
    const old = await getSave(P)
    let r = await call(GM, 'gm_recall_exec', { p_id: caseP, p_confirm: 'RECALL ' + caseP })
    ok(r.ok && r.recalled === 9 && r.missing === 0 && r.users === 1 && r.dia === 450, 'exec = all：執行一般玩家的案件（9 件）', r)
    const s = await getSave(P)
    ok(!s.data.eq.belt && !s.data.eq.foot && s.data.wh.length === 0 && !s.data.bag.some((x) => x && x.k === 'g_sword3') && s.rev === old.rev + 1, '穿戴欄、背包、倉庫的紫裝都拿掉')
    const ml = await q1(`select items, claimed_at from public.mails where user_id = $1 and title = '活動獎勵'`, [P]); ok(JSON.stringify(ml.items) === JSON.stringify([{ k: 'gold', n: 100 }]), '未領郵件：只拿掉紫裝附件，其他附件（金幣）保留', ml)
    const rn = await q1(`select loot from public.runs where user_id = $1 and settled_at is null`, [P]); ok(JSON.stringify(rn.loot) === JSON.stringify([['stone', 2, 0]]), '未結算場次：只拿掉紫裝，其他戰利品保留', rn)
    r = await call(P, 'run_claim', { p_rev: s.rev }); ok(r.ok && !r.data.bag.some((x) => x && x.k === 'g_belt3') && !r.data.box.some((x) => x.k === 'g_belt3'), '之後補領那一場：紫裝不會重新出現', r.ok)
    const pm = await q1(`select items from public.mails where user_id = $1 and title = '封測紫裝回收補償'`, [P])
    // 腰帶 +5（750/9）、綁腿 +1（50/1）、塔盔 +2（150/2）、其餘 +0；鑽石 8 × 50
    ok(JSON.stringify(pm.items) === JSON.stringify([{ k: 'dia', n: 450 }, { k: 'gold', n: 950 }, { k: 'stone', n: 12 }]), '補償信內容與預覽一致', pm)
    ok(await econ('recall_n') === 3 + 1 + 2 + 9 && await econ('comp:dia') === 150 + 10 + 100 + 450, '回收與補償記進每日彙總')
    const e = await call(GM, 'gm_econ', { p_days: 7 }); ok(e.recalls.length === 4 && e.recalls.find((x) => x.id === caseP).sum.recalled === 9, '經濟頁列出回收紀錄', e.recalls.length)
    const l = await call(GM, 'gm_recall_list', {}); ok(l.rows.length === 4 && l.exec === 'all' && l.rows.find((x) => x.id === caseP).state === 'done', '案件清單', l.rows.map((x) => x.state))
}

// ── 監控壞掉不影響遊戲
{
    await db.exec(`alter table public.econ_daily rename to econ_daily_x; alter table public.asset_log rename to asset_log_x; alter table public.asset_flags rename to asset_flags_x`)
    let r = await call(P2, 'save_put', { p_data: mkSave({ gold: 500 }), p_rev: (await getSave(P2)).rev, p_force: false })
    await setSave(P2, mkSave({ gold: 500, uid: 0 }))
    r = await call(P2, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const rid = r.run
    await db.query(`update public.runs set loot = '[["g_sword1",1,0]]'::jsonb, lords = 1 where id = $1`, [rid]); await skip(700)
    r = await call(P2, 'run_settle', { p_run: rid, p_rev: (await getSave(P2)).rev, p_t: 660, p_gold: 99999, p_kills: 100, p_won: true, p_hp50: false, p_king: true, p_first: true })
    ok(r.ok && r.data.bag.some((x) => x && x.k === 'g_sword1') && r.sum.gold > 0, '監控資料表壞掉：結算照常完成、戰利品照發（只是少記一筆）', r)
    r = await call(P2, 'shop_buy', { p_k: 'w_head1', p_rev: r.rev }); ok(r.ok, '監控資料表壞掉：商店照常', r)
    r = await call(P2, 'enhance_item', { p_uid: r.u, p_rev: r.rev }); ok(r.ok, '監控資料表壞掉：強化照常', r)
    await db.exec(`alter table public.econ_daily_x rename to econ_daily; alter table public.asset_log_x rename to asset_log; alter table public.asset_flags_x rename to asset_flags`)
}

// ── 保留期限
{
    await db.query(`update public.asset_log set at = now() - interval '200 days'`)
    const before = await qa(`select q, ev, count(*) c from public.asset_log group by 1, 2`)
    const r0 = await call(GM, 'gm_scan', {})
    ok(r0.pruned === 0 && (await qa(`select 1 from public.asset_log`)).length === before.reduce((a, x) => a + x.c, 0), '異常掃描不刪任何履歷（掃描與清理分開）', r0)
    const r = await call(GM, 'gm_upkeep', { p_prune: true }) // P0-19（2026-12-28）：所有品質的裝備履歷都長期保存
    const left = await qa(`select coalesce(q, 0) q, ev from public.asset_log`)
    ok(r.ok && !('asset_log' in r.pruned) && left.length === before.reduce((a, x) => a + x.c, 0) && left.some((x) => x.q < 2 && !['recall', 'return'].includes(x.ev)) && left.some((x) => x.ev === 'recall') && left.some((x) => x.q === 3 && x.ev === 'legacy'), '保留期限：清理時所有品質的裝備履歷都保留（白、綠裝也長期保存）', [r, before.length, left.length])
}

console.log(`\n${n - fails} / ${n} 通過`)
process.exit(fails ? 1 : 0)
