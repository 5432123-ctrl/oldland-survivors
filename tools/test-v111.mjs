// v1.1.1 的伺服器自動測試：在 PGlite 裡跑 schema.sql + loot.sql + loot-beta.sql（v1.1.1 公開後兩者都是 v15）。
//   node tools/test-v111.mjs
// 驗證：
//   1. 職業與裝備：借穿只限武器以外（_wear_ok）、存檔裡穿著不合法的裝備會被搬回背包／暫存箱（_eq_fix，道具總數不變）、白裝掉落不會給弓手法杖
//   2. 測試中的新道具（只在 loot_beta 的弓、刀）不會被舊版用戶端「不認得就丟掉」（_keep_new）
//   3. 堆疊：倉庫整理（wh_move 'tidy'）合併同種道具、超過上限拆格、總數不變、編號不重複；用戶端整理背包後的存檔被接受
//   4. 新裝備的掉落設定：各來源的品質機率（pe／pk／pl）和正式設定一樣，新武器都在掉落池與強化清單裡
//   5. BUG 回報：欄位檢查、防洗（24 小時 3 筆、7 天同標題）、截圖格式與大小、只看得到自己的回報與截圖、GM 列表／標記／回覆、新回覆紅點
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const bagOf = (items) => { const b = items.slice(); while (b.length < C.bag) b.push(null); return b }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {}, cls: 'knight', ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const census = (d) => { const m = {}; for (const o of [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])]) if (o && o.k) m[o.k] = (m[o.k] || 0) + (o.n || 1); return JSON.stringify(Object.keys(m).sort().map((k) => [k, m[k]])) }
const uids = (d) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].filter(Boolean).map((o) => o.u)

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const T = await user('tester@example.com'), P = await user('player@example.com'), G = await user('gm@example.com'), Q = await user('other@example.com')
for (const u of [T, P, G, Q]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
await db.query(`update public.profiles set role = 'gm' where id = $1`, [G])
for (const [u, nm] of [[T, '測試員'], [P, '玩家'], [G, '管理員'], [Q, '路人']]) await db.query(`update public.profiles set name = $2 where id = $1`, [u, nm])
const cfgOf = async (k) => (await db.query(`select v from public.game_config where k = $1`, [k])).rows[0].v
const prod = await cfgOf('loot'), beta = await cfgOf('loot_beta')

// ── 4. 新裝備與掉落設定
{
    const nw = Object.keys(L.GEAR).filter((k) => /^[gc]_(bow|blade)\d$/.test(k))
    ok(nw.length === 16, '弓手與武士各 8 把副本武器（2 副本 × 綠藍紫紅）', nw)
    ok(prod.v >= 15 && (beta.v === prod.v || (beta.gn && beta.v === prod.v + 1)), '正式設定與測試設定同一版（v1.1.1 起；Beta 測試新裝備池時測試設定可以新一版）', [prod.v, beta.v])
    ok(['pe', 'qmax', 'nofb'].every((k) => JSON.stringify(prod[k]) === JSON.stringify(beta[k])), '精英的品質機率（pe）、品質上限、不補抽規則和正式設定完全一樣（王與終局王的 pk／pl 在 v16 依每小時產量校準）')
    ok(nw.every((k) => prod.items[k] && prod.items[k].w === 1 && beta.items[k]), '新武器在正式設定裡（v1.1.1 公開）')
    const ek = (await db.query(`select k from public.enh_items`)).rows.map((r) => r.k)
    ok(nw.every((k) => ek.includes(k)), '新武器都登記在 enh_items（可以強化）')
    for (const dg of ['goblin', 'crypt']) {
        const D = beta.dg[dg], pools = [...Object.values(D.mobs), D.king, D.lord].flat().map((e) => e[0])
        const pre = dg === 'goblin' ? 'g_' : 'c_'
        ok([1, 2, 3, 4].every((q) => pools.includes(pre + 'bow' + q) && pools.includes(pre + 'blade' + q)), `${dg}：弓、刀綠～紅都在掉落池`)
        // 每把新武器的權重和同品質的騎士劍／法杖一樣（王與終局王）
        const same = ['king', 'lord'].every((s) => D[s].filter((e) => /_(bow|blade)\d$/.test(e[0])).every((e) => { const tw = D[s].find((x) => x[0] === e[0].replace(/bow/, 'staff').replace(/blade/, 'sword')); return tw && tw[1] === e[1] }))
        ok(same, `${dg}：王與終局王池裡，弓的權重 = 法杖、刀的權重 = 騎士劍`)
        ok(beta.dg[dg].wheel.includes(pre + 'bow4') && beta.dg[dg].wheel.includes(pre + 'blade4'), `${dg}：討伐寶箱也能出現紅色弓、刀`)
    }
    const atk = (k) => L.GEAR[k].st.atk
    ok(['g', 'c'].every((p) => [1, 2, 3, 4].every((q) => atk(`${p}_bow${q}`) === atk(`${p}_staff${q}`) && atk(`${p}_blade${q}`) === atk(`${p}_sword${q}`))), '固定攻擊力：弓 = 同階法杖、刀 = 同階騎士劍（v1.1.0 武器曲線）')
    ok(['archer', 'swordsman'].every((c) => [1, 2, 3, 4].every((q) => Object.keys(L.GEAR).some((k) => L.GEAR[k].cls === c && L.GEAR[k].slot === 'weapon' && L.GEAR[k].q === q))), '弓手、武士綠藍紫紅都有武器')
    const lis = Object.values({ ...L.GEAR, ...L.MISC }).map((I) => I.li).filter((x) => x != null)
    ok(new Set(lis).size === lis.length && Math.max(...lis) < 170, '圖示格號不重複，且在 loot2.png 的 10×17 範圍內（v1.13.0 起 14 列，第三章起 17 列）')
}

// ── 1. 職業與裝備
{
    const w = async (k, cls, cfg) => (await db.query(`select public._wear_ok($1, $2, $3::jsonb) as r`, [k, cls, JSON.stringify(cfg)])).rows[0].r
    ok(!(await w('g_staff2', 'archer', beta)) && !(await w('w_staff1', 'archer', beta)), '弓手不能拿法杖（有色與白色）')
    ok(!(await w('g_sword2', 'swordsman', beta)) && !(await w('w_sword2', 'swordsman', beta)), '武士不能拿騎士劍')
    ok((await w('g_body2m', 'archer', beta)) && (await w('c_body5k', 'swordsman', beta)), '借穿防具照舊：弓手穿法師袍、武士穿騎士甲')
    ok((await w('g_bow2', 'archer', beta)) && !(await w('g_bow2', 'mage', beta)) && !(await w('g_blade3', 'knight', beta)), '弓只有弓手能用、刀只有武士能用')
    ok((await w('g_staff2', 'archer', prod)) === false, '正式設定（v14）也一樣不能借武器（規則看 items.w，不必換設定）')
    // 白裝掉落：弓手永遠不會拿到法杖
    const picks = (await db.query(`select public._gear_pick($1::jsonb, $2::jsonb, '[100,0,0,0,0,0]'::jsonb, $3::jsonb, 'archer') as k from generate_series(1, 300)`,
        [JSON.stringify(beta.dg.goblin.mobs.goblin), JSON.stringify(beta.dg.goblin.all), JSON.stringify(beta)])).rows.map((r) => r.k)
    ok(picks.every((k) => !L.GEAR[k].cls || L.GEAR[k].cls === 'archer' || (L.GEAR[k].slot !== 'weapon' && L.GEAR[k].cls === 'mage')) && picks.includes('w_bow1'), '弓手的白裝掉落：300 次沒有法杖、有弓', [...new Set(picks)])

    // 存檔：弓手穿著法杖 → 搬回背包
    let d = mkSave({ cls: 'archer', uid: 5, gold: 100, bag: bagOf([{ u: 1, k: 'stone', n: 3 }]), eq: { weapon: { u: 2, k: 'g_staff2', e: 3 }, body: { u: 3, k: 'g_body2m' }, ring1: { u: 4, k: 'g_ring1' } } })
    await setSave(P, d); let s = await getSave(P); const c0 = census(s.data)
    let r = await call(P, 'save_put', { p_data: s.data, p_rev: s.rev })
    ok(r.ok && r.fixed && r.data.eq.weapon === null && r.data.bag[1] && r.data.bag[1].k === 'g_staff2' && r.data.bag[1].e === 3, '弓手穿著法杖：伺服器搬回背包第一個空格（強化等級保留）並回傳修正後的存檔', r)
    ok(r.data.eq.body && r.data.eq.body.k === 'g_body2m' && r.data.eq.ring1, '借穿的法師袍、通用戒指留在身上')
    ok(census(r.data) === c0 && new Set(uids(r.data)).size === uids(r.data).length, '道具總數不變、沒有複製')
    const fl = (await db.query(`select count(*)::int n from public.asset_flags where user_id = $1`, [P])).rows[0].n
    ok(fl === 0, '這種修正不算存檔異常（不寫 asset_flags）', fl)
    // 背包滿 → 暫存箱；暫存箱也滿 → 留在身上（不會消失）
    const full = Array.from({ length: C.bag }, (_, i) => ({ u: 100 + i, k: 'w_head1' }))
    d = mkSave({ cls: 'mage', uid: 500, bag: full, eq: { weapon: { u: 1, k: 'c_sword3' } } }); await setSave(P, d); s = await getSave(P)
    r = await call(P, 'save_put', { p_data: s.data, p_rev: s.rev })
    ok(r.ok && r.fixed && r.data.eq.weapon === null && r.data.box.length === 1 && r.data.box[0].k === 'c_sword3', '背包滿：不合法的武器放進暫存箱', r.data && r.data.box)
    const boxFull = Array.from({ length: C.box }, (_, i) => ({ u: 300 + i, k: 'w_belt1' }))
    d = mkSave({ cls: 'mage', uid: 500, bag: full, box: boxFull, eq: { weapon: { u: 1, k: 'c_sword3' } } }); await setSave(P, d); s = await getSave(P)
    r = await call(P, 'save_put', { p_data: s.data, p_rev: s.rev }); s = await getSave(P)
    ok(r.ok && s.data.eq.weapon && s.data.eq.weapon.k === 'c_sword3' && census(s.data) === census(d), '背包和暫存箱都滿：留在身上（能力不生效），不會消失', r)
    // 合法的存檔不受影響
    d = mkSave({ cls: 'knight', uid: 5, eq: { weapon: { u: 1, k: 'g_sword2' }, body: { u: 2, k: 'c_body2k' } } }); await setSave(P, d); s = await getSave(P)
    r = await call(P, 'save_put', { p_data: s.data, p_rev: s.rev })
    ok(r.ok && !r.fixed, '騎士穿騎士劍：正常存檔，沒有修正', r)
    // 沒有 cls 的舊存檔 = 騎士
    d = mkSave({ uid: 5, eq: { weapon: { u: 1, k: 'g_sword2' } } }); delete d.cls; await setSave(P, d); s = await getSave(P)
    r = await call(P, 'save_put', { p_data: s.data, p_rev: s.rev })
    ok(r.ok && !r.fixed, '沒有職業欄位的存檔當成騎士，騎士劍不動', r)
}

// ── 2. 測試中的新道具不會被舊版用戶端丟掉
{
    // 公開後弓已經在正式設定裡；暫時從正式設定拿掉，模擬「只在測試設定裡的新道具」
    const pv = JSON.parse(JSON.stringify(prod)); for (const k of ['g_bow2', 'g_bow3']) delete pv.items[k]
    await db.query(`update public.game_config set v = $1::jsonb where k = 'loot'`, [JSON.stringify(pv)])
    let d = mkSave({ cls: 'archer', uid: 9, bag: bagOf([{ u: 1, k: 'g_bow2', e: 2 }, { u: 2, k: 'w_head1' }]), eq: { weapon: { u: 3, k: 'g_bow3' } } })
    await setSave(T, d); let s = await getSave(T)
    const old = JSON.parse(JSON.stringify(s.data)); old.bag[0] = null; old.eq.weapon = null // 舊版用戶端不認得弓：丟掉
    let r = await call(T, 'save_put', { p_data: old, p_rev: s.rev }); s = await getSave(T)
    const all = [...s.data.bag, ...s.data.box, ...Object.values(s.data.eq)].filter(Boolean)
    ok(r.ok && all.some((o) => o.u === 1 && o.k === 'g_bow2' && o.e === 2) && all.some((o) => o.u === 3 && o.k === 'g_bow3'), '舊版用戶端丟掉的測試中道具，伺服器放回暫存箱（強化等級、編號都保留）', s.data.box)
    await db.query(`update public.game_config set v = $1::jsonb where k = 'loot'`, [JSON.stringify(prod)])
    // patch-keep（2026-12-12）起：正式設定裡就有的裝備也一樣，只能由伺服器移走（賣出走 shop_sell），存檔少了會被放回
    const sell = JSON.parse(JSON.stringify(s.data)); sell.bag[1] = null; sell.gold = 50
    r = await call(T, 'save_put', { p_data: sell, p_rev: s.rev }); s = await getSave(T)
    ok(r.ok && r.fixed && [...s.data.bag, ...s.data.box].some((o) => o && o.k === 'w_head1'), '正式設定裡就有的裝備：存檔少了也會被放回（patch-keep）')
}

// ── 3. 堆疊與整理
{
    const wh = [{ u: 1, k: 'stone', n: 30 }, { u: 2, k: 'g_sword1', e: 2 }, { u: 3, k: 'stone', n: 40 }, { u: 4, k: 'stone' }, { u: 5, k: 'pot_r', n: 500 }, { u: 6, k: 'stone', n: 99 }, { u: 7, k: 'pot_r', n: 700 }, { u: 8, k: 'g_sword1' }, { u: 9, k: 'purse', n: 150 }]
    await setSave(T, mkSave({ uid: 20, wh })); let s = await getSave(T); const c0 = census(s.data)
    let r = await call(T, 'wh_move', { p_dir: 'tidy', p_uids: [0], p_rev: s.rev })
    const st = r.ok ? r.data.wh.filter((o) => o.k === 'stone').map((o) => o.n) : [], pr = r.ok ? r.data.wh.filter((o) => o.k === 'pot_r').map((o) => o.n) : [], pu = r.ok ? r.data.wh.filter((o) => o.k === 'purse').map((o) => o.n) : []
    ok(r.ok && JSON.stringify(st) === '[99,71]' && JSON.stringify(pr) === '[999,201]', '倉庫整理：強化石 30+40+1+99 → 99+71；紅水 500+700 → 999+201', r.data && r.data.wh)
    ok(r.ok && JSON.stringify(pu) === '[99,51]' && r.data.uid === 21, '超過上限的舊資料（金幣袋 150）拆成 99+51，多的那格用新編號', pu)
    ok(r.ok && census(r.data) === c0 && new Set(uids(r.data)).size === uids(r.data).length, '整理前後每種道具總數完全一樣、編號不重複')
    ok(r.ok && r.data.wh.filter((o) => o.k === 'g_sword1').length === 2 && r.data.wh.find((o) => o.k === 'g_sword1' && o.e === 2), '裝備不合併（同名、同強化也各自一格）')
    ok(r.ok && r.data.wh[0].k === 'g_sword1', '排序：裝備在前、可堆疊的道具在後')
    const r2 = await call(T, 'wh_move', { p_dir: 'tidy', p_uids: [0], p_rev: s.rev }); ok(r2.ok === false && r2.reason === 'stale', '重送整理請求 → stale（不會重複執行）', r2)
    // 用戶端整理背包（合併）後的存檔：伺服器接受、不算異常
    const bag = bagOf([{ u: 1, k: 'stone', n: 30 }, { u: 2, k: 'stone', n: 40 }, { u: 3, k: 'stone' }, { u: 4, k: 'pot_o', n: 10 }, { u: 5, k: 'pot_o', n: 5 }])
    await setSave(P, mkSave({ uid: 10, bag })); s = await getSave(P)
    const merged = JSON.parse(JSON.stringify(s.data)); merged.bag = bagOf([{ u: 1, k: 'stone', n: 71 }, { u: 4, k: 'pot_o', n: 15 }])
    r = await call(P, 'save_put', { p_data: merged, p_rev: s.rev })
    ok(r.ok && !r.fixed, '背包整理合併（強化石 71、橙水 15）：伺服器接受', r)
    s = await getSave(P); const more = JSON.parse(JSON.stringify(s.data)); more.bag[0].n = 80
    r = await call(P, 'save_put', { p_data: more, p_rev: s.rev })
    ok(r.ok && r.fixed && r.data.bag[0].n === 71, '合併時多算數量 → 被存檔檢查改回 71（不能藉整理複製）', r.data && r.data.bag[0])
}

// ── 5. BUG 回報
{
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]).toString('base64')
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(300, 1)]).toString('base64')
    const fake = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(400, 1)]).toString('base64')
    const info = { v: '1.1.1 Beta（v72）', cls: '弓手', scene: '城鎮', dev: '電腦・Windows・Chrome・1280×720', email: 'x@y.z', extra: 'drop me' }
    const sub = (u, t, b, shots = [], inf = info) => call(u, 'bug_submit', { p_title: t, p_body: b, p_info: inf, p_shots: shots })
    let r = await rpc(null, 'bug_submit', { p_title: 'abc', p_body: 'hello world', p_info: {}, p_shots: [] }); ok(r.status !== 200, '沒登入不能回報', r.status)
    ok((await sub(P, 'x', '說明說明說明')).reason === 'title', '標題太短 → title')
    ok((await sub(P, '標題可以', '短')).reason === 'body', '說明太短 → body')
    ok((await sub(P, '偽裝的圖片', '這是一個測試的說明', [{ mime: 'image/jpeg', data: fake }])).reason === 'shot', '副檔名是圖、內容不是 → shot')
    ok((await sub(P, '太大的圖片', '這是一個測試的說明', [{ mime: 'image/jpeg', data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(310000)]).toString('base64') }])).reason === 'shot', '截圖超過 300 KB → shot')
    ok((await sub(P, '三張圖', '這是一個測試的說明', [{ mime: 'image/jpeg', data: jpg }, { mime: 'image/jpeg', data: jpg }, { mime: 'image/jpeg', data: jpg }])).reason === 'shot', '超過 2 張 → shot')
    ok((await sub(P, 'GIF 圖', '這是一個測試的說明', [{ mime: 'image/gif', data: jpg }])).reason === 'shot', '不支援的格式 → shot')
    const before = (await db.query(`select count(*)::int n from public.bug_reports`)).rows[0].n
    ok(before === 0, '被拒絕的回報都沒有寫進資料庫', before)
    r = await sub(P, '轉職後武器不見', '弓手轉騎士之後，背包滿了，法杖不見了。', [{ mime: 'image/jpeg', data: jpg }, { mime: 'image/webp', data: webp }])
    ok(r.ok && r.id > 0, '送出一筆有兩張截圖的回報', r); const id1 = r.id
    const row = (await db.query(`select * from public.bug_reports where id = $1`, [id1])).rows[0]
    ok(row.name === '玩家' && row.shots === 2 && row.state === 'open' && !('email' in row.info) && !('extra' in row.info) && row.info.cls === '弓手', '伺服器記下角色名稱；info 只留版本／職業／場景／裝置，其他欄位丟掉', row.info)
    ok((await sub(P, '轉職後武器不見', '再送一次一樣的標題')).reason === 'dup', '7 天內同標題 → dup')
    ok((await sub(P, '第二個問題', '另一個問題的說明')).ok && (await sub(P, '第三個問題', '另一個問題的說明')).ok, '同一天第 2、3 筆可以送')
    ok((await sub(P, '第四個問題', '另一個問題的說明')).reason === 'many', '24 小時內第 4 筆 → many')
    // 只看得到自己的
    let mine = await call(P, 'bug_mine', {}); ok(Array.isArray(mine) && mine.length === 3 && mine.every((x) => !('data' in x)), '玩家看到自己的 3 筆（不含截圖內容）', mine.length)
    ok((await call(Q, 'bug_mine', {})).length === 0, '其他玩家看不到別人的回報')
    const sh = await call(P, 'bug_shot', { p_id: id1, p_idx: 1 }); ok(sh && sh.mime === 'image/webp' && sh.data === webp, '回報者本人可以看自己的截圖')
    ok((await call(Q, 'bug_shot', { p_id: id1, p_idx: 0 })) === null, '其他玩家拿不到別人的截圖（回傳 null）')
    ok((await call(G, 'bug_shot', { p_id: id1, p_idx: 0 })).data === jpg, 'GM 看得到截圖')
    r = await call(P, 'gm_bug_list', {}); ok(r._err === 403, '一般玩家不能呼叫 GM 列表', r)
    r = await call(T, 'gm_bug_set', { p_id: id1, p_state: 'fixed', p_reply: 'x' }); ok(r._err === 403, '測試玩家也不能改狀態', r)
    const dir = await db.query(`select has_table_privilege('authenticated', 'public.bug_shots', 'select') a, has_table_privilege('authenticated', 'public.bug_reports', 'select') b`)
    ok(!dir.rows[0].a && !dir.rows[0].b, '資料表不開放直接讀取（只能透過函式）')
    // GM
    let gl = await call(G, 'gm_bug_list', { p_state: 'open' })
    ok(gl.rows.length === 3 && gl.counts.open === 3 && gl.rows[0].name === '玩家' && gl.rows[0].n7 === 3, 'GM 列表：3 筆待處理、帶角色名稱與 7 天內回報數', gl.counts)
    r = await call(G, 'gm_bug_set', { p_id: id1, p_state: 'fixed', p_reply: '已在 v1.1.1 修正，感謝回報！' }); ok(r.ok, 'GM 標記已修正並回覆')
    ok((await call(P, 'bug_unseen', {})) === 1, '玩家的信箱紅點：1 筆新回覆')
    mine = await call(P, 'bug_mine', {}); const m1 = mine.find((x) => x.id === id1)
    ok(m1.state === 'fixed' && m1.reply.startsWith('已在') && m1.new === true, '玩家看到狀態與回覆（標示新回覆）')
    ok((await call(P, 'bug_unseen', {})) === 0, '看過之後紅點消失')
    r = await call(G, 'gm_bug_set', { p_id: id1, p_state: 'fixed', p_reply: '已在 v1.1.1 修正，感謝回報！' }); ok(r.ok && (await call(P, 'bug_unseen', {})) === 0, '只改狀態、回覆沒變：不會再跳紅點')
    ok((await call(G, 'gm_bug_set', { p_id: id1, p_state: 'nope', p_reply: '' })).reason === 'bad', '不合法的狀態 → bad')
    const au = (await db.query(`select count(*)::int n from public.audit_log where action = 'bug_set'`)).rows[0].n; ok(au === 2, 'GM 的每次操作記進 audit_log', au)
    gl = await call(G, 'gm_bug_list', { p_state: 'all' }); ok(gl.rows.length === 3 && gl.counts.fixed === 1, 'GM 看全部')
    // 處理中上限 5 筆：Q 連續兩天送
    for (let i = 0; i < 3; i++) await sub(Q, '問題 ' + i, '說明文字說明文字')
    await db.query(`update public.bug_reports set created_at = now() - interval '2 days' where user_id = $1`, [Q])
    for (let i = 3; i < 5; i++) await sub(Q, '問題 ' + i, '說明文字說明文字')
    ok((await sub(Q, '問題 5', '說明文字說明文字')).reason === 'open', '同時處理中最多 5 筆 → open')
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
