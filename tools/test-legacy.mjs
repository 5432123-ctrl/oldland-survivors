// 舊版訪客進度移植（v1.0.6）的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-legacy.mjs
// 驗證：玩家送出申請（世代、空存檔、重複、同一份舊存檔換帳號申請）；審核摘要與異常提示；GM 權限；
//       replace／merge 兩種核准方式的結果（角色名稱、職業、JOB、金幣、鑽石、穿戴、背包、倉庫、強化、通關紀錄）；
//       目標帳號已有的東西不會減少；核准前備份；資產履歷 migrate；回收看得到移入的紫裝；同一份不能移植兩次；拒絕；開遊戲看得到狀態；
//       移植後一般存檔照常（存檔檢查不會把移入的東西拿掉）。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args, client) => { const r = await rpc(uid, fn, args, client); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const mkSave = (o = {}) => ({ ep: 2, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
const inv = (d) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].filter(Boolean)
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((x, i) => { b[i] = x }); return b }

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
await db.query(`update public.game_config set v = '2'::jsonb where k = 'epoch'`)
await db.query(`update public.game_config set v = jsonb_set(v, '{town}', '{"on":"all"}'::jsonb) || '{"lock": false}'::jsonb where k = 'loot'`)
const GM = await user('gm@example.com'); await call(GM, 'account_bootstrap', {}); await db.query(`update public.profiles set role = 'gm', name = '營運GM' where id = $1`, [GM])

// 小宇的舊本機存檔（瀏覽器裡的原文）
const OLD = {
    ep: 2, name: '小宇', cls: 'mage', gold: 12345, wins: 7, best: 640, uid: 11, mute: true, gift: { novice: 1 }, meta: { atk: 2 }, tester: true, skin: 'royal',
    eq: { weapon: { u: 1, k: 'g_staff3', e: 4 }, ring1: { u: 2, k: 'g_ring3' }, ring: { u: 10, k: 'g_ring1' }, head: { u: 11, k: 'g_sword1' }, foot: null },
    bag: bagOf([{ u: 3, k: 'g_sword2', e: 20 }, { u: 4, k: 'stone', n: 150 }, { u: 5, k: 'hax_item' }, null, { u: 6, k: 'purse', n: 3 }]),
    box: [{ u: 7, k: 'w_belt1' }], wh: [{ u: 8, k: 'g_head4', e: 2 }, { u: 9, k: 'jobbook', n: 2 }],
    job: { mage: { lv: 12, xp: 300, n: {}, xv: C.job ? C.job.xv : 2 }, knight: { lv: 3, xp: 5, n: {}, xv: 1 } },
    dg: { goblin: { m: [1, 1, 0], best: 640, clear: 5 }, 'goblin@1': { m: [1, 0, 0], best: 700, clear: 2 } }
}

// ── 申請
const G = await anon(); await call(G, 'account_bootstrap', {}); await call(G, 'save_put', { p_data: mkSave(), p_rev: 0 })
let cid
{
    let r = await call(G, 'legacy_submit', { p_data: { ...OLD, ep: 1 } }); ok(r.ok === false && r.reason === 'epoch', '資料重置前（舊世代）的存檔不受理', r)
    r = await call(G, 'legacy_submit', { p_data: { ep: 2, gold: 0, bag: [] } }); ok(r.ok === false && r.reason === 'empty', '沒有進度的存檔不受理', r)
    r = await call(null, 'legacy_submit', { p_data: OLD }); ok(r._err, '沒有登入不能申請', r._err)
    r = await call(G, 'legacy_submit', { p_data: OLD }); cid = r.id; ok(r.ok && cid, '訪客帳號送出申請', r)
    r = await call(G, 'legacy_submit', { p_data: OLD }); ok(r.ok === false && r.reason === 'pending', '審核中不能再送一份', r)
    const X = await anon(); await call(X, 'account_bootstrap', {})
    r = await call(X, 'legacy_submit', { p_data: OLD }); ok(r.ok === false && r.reason === 'dup', '同一份舊存檔不能從另一個帳號再申請（防止複製）', r)
    const s = await getSave(G); ok(s.rev === 1 && inv(s.data).length === 0, '送出申請不會改動帳號的存檔（還沒有寫入任何資產）', s.rev)
    r = await call(G, 'account_bootstrap', {}); ok(r.legacy && r.legacy.id === cid && r.legacy.state === 'pending', '開遊戲時看得到申請狀態（不用另外發請求）', r.legacy)
}

// ── 審核摘要
{
    const r = await call(G, 'gm_legacy_list', { p_state: 'pending' }); ok(r._err, '玩家不能看 GM 的移植列表', r._err)
    const l = await call(GM, 'gm_legacy_list', { p_state: 'pending' })
    ok(l.length === 1 && l[0].name === '小宇' && l[0].guest === true && l[0].sum.gold === 12345 && l[0].sev === 3, 'GM 列表：名稱、訪客標示、金幣、最高異常等級', l[0])
    const g = await call(GM, 'gm_legacy_get', { p_id: cid }), kinds = g.review.flags.map((f) => f.k)
    ok(['unknown_item', 'enh_bad', 'high_q', 'stack_bad', 'meta', 'job_old', 'eq_slot'].every((k) => kinds.includes(k)), '異常提示：不明道具、強化超出上限、紫裝以上、堆疊超過上限、舊王國強化、舊 JOB 格式、穿戴欄位不符', kinds)
    ok(g.review.sum.wins === 7 && g.review.sum.job.mage === 12 && g.review.sum.clears.goblin === 5 && g.review.sum.items === 11, '摘要：討伐次數、JOB 等級、通關紀錄、道具件數', g.review.sum)
    ok(g.target.blank === true && g.preview.replace.ok && g.preview.merge.ok, '目標是空白的新帳號：兩種方式都可以', g.preview)
    ok(g.preview.replace.dropped.length === 1 && g.preview.replace.dropped[0].k === 'hax_item', '預覽：不明道具不移入', g.preview.replace.dropped)
}

// ── 核准（replace：以舊角色為主）
{
    const before = await getSave(G)
    let r = await call(GM, 'gm_legacy_decide', { p_id: cid, p_ok: true, p_mode: 'bogus' }); ok(r.ok === false && r.reason === 'mode', '核准方式不正確會被擋下', r)
    r = await call(GM, 'gm_legacy_decide', { p_id: cid, p_ok: true, p_mode: 'replace', p_note: '確認是小宇本人' })
    ok(r.ok && r.state === 'approved' && r.name === '小宇', '核准移植，沿用舊名稱「小宇」', r)
    const s = await getSave(G), d = s.data, all = inv(d)
    ok(s.rev === before.rev + 1, '存檔版本 +1（在線的用戶端會同步成伺服器的版本）')
    ok(d.name === '小宇' && d.cls === 'mage' && d.wins === 7 && d.best === 640, '名稱、職業、討伐次數、最佳時間', [d.name, d.cls, d.wins, d.best])
    ok(d.gold === 12345 + 120 && d.dia === 0, '金幣（含舊王國強化依規則換成的 120 金幣）、鑽石', [d.gold, d.dia])
    ok(d.eq.weapon && d.eq.weapon.k === 'g_staff3' && d.eq.weapon.e === 4 && d.eq.ring1.k === 'g_ring3', '穿戴中的裝備與強化等級', d.eq)
    ok(!('ring' in d.eq) && !d.eq.head && d.box.some((x) => x.k === 'g_ring1') && d.box.some((x) => x.k === 'g_sword1'), '不合理的穿戴欄位（舊的 eq.ring、武器穿在頭上）改放暫存箱，不會遺失', [d.eq, d.box])
    ok(d.bag[0].k === 'g_sword2' && d.bag[0].e === 15 && d.bag[1].k === 'stone' && d.bag[1].n === 99 && d.bag[4].k === 'purse' && d.bag[4].n === 3, '背包原位置；強化裁切到 +15、強化石裁切到 99', d.bag.slice(0, 5))
    ok(!all.some((x) => x.k === 'hax_item') && d.wh.length === 2 && d.wh[0].k === 'g_head4' && d.box.some((x) => x.k === 'w_belt1'), '倉庫、暫存箱照搬；不明道具沒有移入', [d.wh, d.box])
    ok(new Set(all.map((x) => x.u)).size === all.length && d.uid >= Math.max(...all.map((x) => x.u)), '識別碼重新配號、不重複，配號計數正確', d.uid)
    ok(d.job.mage.lv === 12 && d.job.mage.xp === 300 && d.job.knight.lv === 3 && d.job.knight.xp === 0, 'JOB：法師 12 級保留經驗；舊格式的騎士 3 級、經驗歸零', d.job)
    ok(d.dg.goblin.clear === 5 && d.dg['goblin@1'].clear === 2, '副本通關與解鎖紀錄', d.dg)
    ok(d.ep === 2 && !('tester' in d) && !('skin' in d) && d.set === undefined && d.mute === undefined, '不帶入測試開關、GM 造型；世代是目前的', Object.keys(d))
    const bk = await q1(`select count(*)::int c from public.save_backups where user_id = $1 and reason = 'legacy_import'`, [G]), cl = await q1(`select before, result, state, gm from public.legacy_claims where id = $1`, [cid])
    ok(bk.c === 1 && cl.before.rev === before.rev && JSON.stringify(cl.before.data) === JSON.stringify(before.data) && cl.gm === GM, '核准前目標存檔已備份（save_backups 與申請紀錄各一份）')
    const al = (await db.query(`select k, u, e, ref from public.asset_log where user_id = $1 and ev = 'migrate' order by u`, [G])).rows
    ok(al.length === 7 && al.every((x) => x.ref.claim === cid) && al.some((x) => x.k === 'g_staff3' && x.e === 4), '每件移入的裝備記一筆履歷（來源：舊版訪客資料移植）', al)
    const ec = await q1(`select coalesce(sum(v) filter (where m = 'legacy_in' and dim = 'gold'), 0) g, coalesce(sum(v) filter (where m = 'legacy_in' and dim = 'gear'), 0) n from public.econ_daily`)
    ok(+ec.g === 12465 && +ec.n === 7, '每日彙總：移入的金幣與裝備件數', ec)
    const pv = await call(GM, 'gm_recall_preview', { p_filter: { q: [3], roles: ['player'] }, p_comp: {} }), mine = (pv.items || []).filter((x) => x.user_id === G || x.name === '小宇')
    ok(mine.length === 2 && mine.every((x) => x.src === 'migrate'), '全服紫裝回收看得到移入的紫裝，來源標成移植', mine.map((x) => [x.k, x.src]))
    const a = await call(GM, 'gm_assets', { p_user: G }); ok(a.items.filter((x) => x.src === 'migrate').length === 7, 'GM 資產頁：移入裝備的來源是 migrate')
    r = await call(G, 'account_bootstrap', {}); ok(r.legacy.state === 'approved' && r.name === '小宇', '玩家開遊戲：申請已核准、角色名稱是小宇', r.legacy)
    // 移植後照常存檔：存檔檢查不會把移入的東西拿掉
    const s2 = await getSave(G), d2 = JSON.parse(JSON.stringify(s2.data)); d2.dgSel = 'goblin'
    r = await call(G, 'save_put', { p_data: d2, p_rev: s2.rev }); ok(r.ok && !r.fixed, '移植後一般存檔照常，不會被伺服器修正', r)
    r = await call(GM, 'gm_legacy_decide', { p_id: cid, p_ok: true, p_mode: 'merge' }); ok(r.ok === false && r.reason === 'state', '同一筆申請不能核准兩次', r)
    r = await call(G, 'legacy_submit', { p_data: { ...OLD, name: '小宇二號' } }); ok(r.ok === false && r.reason === 'done', '已經移植過的帳號不能再申請', r)
}

// ── 核准（merge：目標帳號已有進度）
{
    const P = await user('p@example.com'); await call(P, 'account_bootstrap', {}); await db.query(`update public.profiles set name = '新版玩家' where id = $1`, [P])
    await call(P, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [P, JSON.stringify(mkSave({ name: '新版玩家', cls: 'knight', gold: 500, dia: 4, wins: 2, best: 700, uid: 3,
        eq: { weapon: { u: 1, k: 'g_sword1' } }, bag: bagOf([{ u: 2, k: 'stone', n: 5 }]), wh: [{ u: 3, k: 'w_head1' }], job: { knight: { lv: 5, xp: 10, n: {}, xv: 2 }, mage: { lv: 20, xp: 0, n: {}, xv: 2 } },
        dg: { goblin: { m: [1, 0, 0], best: 600, clear: 1 } } }))])
    await db.query(`insert into public.asset_log (user_id, ev, k, u) values ($1, 'drop', 'g_sword1', 40)`, [P]) // 履歷裡用過的識別碼
    const OLD2 = { ep: 2, name: '老玩家', cls: 'mage', gold: 1000, wins: 3, best: 650, uid: 2, bag: bagOf([{ u: 1, k: 'c_neck3', e: 7 }]), eq: { ring: { u: 2, k: 'g_ring2' } },
        job: { mage: { lv: 8, xp: 0, n: {}, xv: 2 }, knight: { lv: 9, xp: 0, n: {}, xv: 2 } }, dg: { goblin: { m: [1, 1, 0], best: 650, clear: 3 }, crypt: { m: [1, 0, 0], best: 900, clear: 1 } } }
    let r = await call(P, 'legacy_submit', { p_data: OLD2 }); const c2 = r.id; ok(r.ok, 'Google 玩家（已有新版進度）送出申請')
    const g = await call(GM, 'gm_legacy_get', { p_id: c2 }); ok(g.target.blank === false && !g.preview.replace.ok && g.preview.merge.ok, '目標已有進度：只能用 merge（不能以舊角色取代）', g.preview)
    r = await call(GM, 'gm_legacy_decide', { p_id: c2, p_ok: true, p_mode: 'replace' }); ok(r.ok === false && r.reason === 'progress', '伺服器也擋下對已有進度的帳號用 replace', r)
    const before = await getSave(P)
    r = await call(GM, 'gm_legacy_decide', { p_id: c2, p_ok: true, p_mode: 'merge' }); ok(r.ok && r.name === '新版玩家', 'merge 核准；帳號已經有名稱就保留', r)
    const d = (await getSave(P)).data, all = inv(d)
    ok(d.name === '新版玩家' && d.cls === 'knight' && d.gold === 1500 && d.dia === 4 && d.wins === 5 && d.best === 650, '名稱、職業不變；金幣相加、鑽石保留、討伐次數相加、最佳時間取較快', [d.name, d.cls, d.gold, d.dia, d.wins, d.best])
    ok(d.eq.weapon.u === 1 && d.bag[0].k === 'stone' && d.wh[0].u === 3, '原本穿戴、背包、倉庫的東西都在原位', [d.eq, d.bag[0], d.wh[0]])
    ok(d.wh.some((x) => x.k === 'c_neck3' && x.e === 7 && x.u > 40) && d.wh.some((x) => x.k === 'g_ring2' && x.u > 40), '舊角色的道具放進倉庫，識別碼避開履歷用過的號碼', d.wh)
    ok(d.job.knight.lv === 9 && d.job.mage.lv === 20, 'JOB 取較高者（騎士 9 > 5、法師 20 > 8）', d.job)
    ok(d.dg.goblin.clear === 3 && d.dg.goblin.best === 600 && d.dg.crypt.clear === 1 && d.dg.goblin.m.join() === '1,1,0', '副本紀錄取較好者並加上舊角色解鎖的副本', d.dg)
    ok(all.length === inv(before.data).length + 2, '目標帳號原有的道具一件都沒少', all.length)
}

// ── 拒絕
{
    const R = await anon(); await call(R, 'account_bootstrap', {})
    let r = await call(R, 'legacy_submit', { p_data: { ep: 2, name: '可疑', gold: 9999999, wins: 1, dia: 50, bag: [] } }); const c3 = r.id
    const g = await call(GM, 'gm_legacy_get', { p_id: c3 }); ok(g.review.flags.some((f) => f.k === 'gold_high' && f.sev === 3) && g.review.flags.some((f) => f.k === 'dia'), '金幣偏高、帶鑽石：高風險提示', g.review.flags)
    r = await call(GM, 'gm_legacy_decide', { p_id: c3, p_ok: false, p_note: '金幣數量與遊戲進度不符' }); ok(r.ok && r.state === 'rejected', '拒絕申請')
    const s = await getSave(R); ok(!s || inv(s.data).length === 0, '拒絕不會寫入任何資產')
    r = await call(R, 'account_bootstrap', {}); ok(r.legacy.state === 'rejected' && r.legacy.note === '金幣數量與遊戲進度不符', '玩家看得到拒絕原因', r.legacy)
    r = await call(R, 'legacy_submit', { p_data: { ep: 2, name: '可疑', gold: 9999999, wins: 1, dia: 50, bag: [] } }); ok(r.ok, '被拒絕後可以重新申請（例如補上正確的瀏覽器資料）', r)
}

// ── 舊名稱已被別的帳號用掉（正式服申請 #1 的情況：玩家先用 Google 登入時自動登記了舊名稱，再用訪客帳號申請移植）
{
    const Z = await user('same@example.com'); await call(Z, 'account_bootstrap', {}); let r = await call(Z, 'claim_name', { p_name: '同名勇者' }); ok(r.ok, '另一個帳號先登記了舊名稱', r)
    const W = await anon(); await call(W, 'account_bootstrap', {})
    r = await call(W, 'legacy_submit', { p_data: { ep: 2, name: '同名勇者', cls: 'knight', gold: 300, wins: 2, bag: bagOf([{ u: 1, k: 'g_sword1', e: 3 }]), eq: {} } }); const cw = r.id
    const g = await call(GM, 'gm_legacy_get', { p_id: cw }); ok(g.name_owner && g.name_owner.id === Z && g.name_owner.name === '同名勇者', 'GM 審核時看得到舊名稱已被哪個帳號使用', g.name_owner)
    const g0 = await call(GM, 'gm_legacy_get', { p_id: cid }); ok(g0.name_owner === null, '名稱沒有衝突時不顯示', g0.name_owner)
    r = await call(GM, 'gm_legacy_decide', { p_id: cw, p_ok: true, p_mode: 'replace' }); ok(r.ok && r.name === null, '照樣可以核准；名稱沿用不了', r)
    const pz = await q1('select name from public.profiles where id = $1', [Z]), pw = await q1('select name from public.profiles where id = $1', [W]), d = (await getSave(W)).data
    ok(pz.name === '同名勇者' && pw.name === null && d.gold === 300 && d.wins === 2 && inv(d).some((x) => x.k === 'g_sword1' && x.e === 3), '另一個帳號的名稱不動；角色與資產完整移入，玩家登入後只需要重新取名', [pz, pw, d.gold])
    r = await call(W, 'claim_name', { p_name: '新名字' }); const d2 = (await getSave(W)).data
    ok(r.ok && d2.gold === 300 && inv(d2).length === inv(d).length, '重新取名後角色與資產不變', r)
}

// ── 權限
{
    for (const fn of ['_legacy_fp(jsonb)', '_legacy_review(jsonb)', '_legacy_build(jsonb, jsonb, text, integer)', '_legacy_blank(jsonb)', '_legacy_base(uuid, jsonb)']) {
        const p = await q1(`select has_function_privilege('authenticated', 'public.${fn}', 'execute') a`); ok(!p.a, fn + ' 不開放給用戶端')
    }
    const t = await q1(`select has_table_privilege('authenticated', 'public.legacy_claims', 'select') a`); ok(!t.a, '用戶端讀不到 legacy_claims')
    const r = await call(G, 'gm_legacy_decide', { p_id: 1, p_ok: true, p_mode: 'merge' }); ok(r._err, '玩家不能核准', r._err)
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
