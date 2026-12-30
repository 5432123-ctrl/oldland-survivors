// 查看其他勇者（角色資訊，2026-12-14 Beta）的自動測試：supabase/schema.sql 的 @peek 段落（PGlite，真的 SQL）。
//   node tools/test-char-view.mjs
// 驗證：
//   ① 身分與輸入：沒登入拒絕、停權的人不能查、查不到停權／不存在的角色、名稱長度、不分大小寫；訪客帳號和 Google 帳號一樣能查、一樣被查
//   ② 只公開必要的：回應只有固定的欄位；沒有帳號 id、語音代號、email、背包、倉庫、金幣、鑽石、信件、資產識別碼
//   ③ 裝備來自伺服器的存檔：10 個欄位、[道具, 強化]；強化等級夾在 0～20、格式不對的道具與欄位丟掉
//   ④ 魂魄：選的魂魄要是這一站收服的（正式站／Beta 分開）；收藏數依站別
//   ⑤ 名次與成就：勇者榜目前的快照、首次通關取最高難度、全服最快（和 dg_fast_get 同一套判定）、JOB 等級（滿級／玩過的職業）
//   ⑥ 只讀：查詢前後存檔、版本、更新時間都不變
//   ⑦ 權限與更新檔：只有登入的玩家能呼叫；舊版＋更新檔（執行兩次）＝整份新版；還原檔回到舊版
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'

let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const { db, rpc, user, anon } = await boot()
const call = async (uid, fn, args = {}, cl = 'prod.300.1') => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
const mk = async (email, name, role = 'player') => {
    const u = email ? await user(email) : await anon()
    await call(u, 'account_bootstrap', {})
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role])
    return u
}
const setSave = (u, d) => db.query(`insert into public.saves (user_id, data, rev, updated_at) values ($1, $2::jsonb, 1, now() - interval '1 hour')
    on conflict (user_id) do update set data = excluded.data, rev = public.saves.rev + 1, updated_at = excluded.updated_at`, [u, JSON.stringify(d)])
const P = await mk('v-player@example.com', 'Hero路人'), V = await mk(null, '訪客乙'), Q = await mk('v-q@example.com', '對手丙')
const G = await mk('v-gm@example.com', '巡守者', 'gm'), T = await mk('v-tester@example.com', '測試丁', 'tester'), B = await mk('v-ban@example.com', '壞人')
await db.query(`update public.profiles set banned = true where id = $1`, [B])
const cfg = (await q1(`select v from public.game_config where k = 'loot'`)).v
const peekCfg = (v) => v ? db.query(`insert into public.game_config (k, v) values ('peek', $1::jsonb) on conflict (k) do update set v = excluded.v`, [JSON.stringify(v)]) : db.query(`delete from public.game_config where k = 'peek'`)
await peekCfg({ on: { prod: 'all', beta: 'all' }, rl: 100000 }) // ①～⑥ 測內容：兩站都開、頻率不設限；開放範圍在 ⑦、頻率在 ⑧ 測
const jobOf = (lv) => ({ lv, xp: 0, xv: cfg.job.xv || 2 })
const SAVE = {
    name: 'Hero路人', cls: 'knight', gold: 987654, dia: 4321, uid: 77, skin: 'royal',
    eq: {
        weapon: { u: 11, k: 'g_sword4', e: 12 }, head: { u: 12, k: 'g_head4', e: 99 }, foot: { u: 13, k: 'g_foot3', e: -3 }, hand: { u: 14, k: 'g_hand5', e: '7' },
        ring1: { u: 15, k: 'g_ring5' }, ring2: { u: 16, k: 'X<script>' }, neck: null, bag: { u: 17, k: 'g_neck5', e: 3 }, body: 'g_body2k',
    },
    bag: [{ u: 21, k: 'g_neck5', e: 9 }, null], wh: [{ u: 31, k: 'g_staff4', e: 10 }], box: [], mail: 'secret', email: 'v-player@example.com',
    job: { knight: jobOf(50), mage: jobOf(3), archer: jobOf(1), nope: jobOf(9) },
    set: { soul: 'slime', blk: [['v0123456789abcde', '某人']] },
}
await setSave(P, SAVE)

// ── ① 身分與輸入
{
    let r = await call(null, 'char_view', { p_name: 'Hero路人' }); ok(r._err === 401 || r._err === 403, '沒登入不能查', r)
    r = await call(B, 'char_view', { p_name: 'Hero路人' }); ok(r.reason === 'banned', '停權的帳號不能查別人', r)
    r = await call(V, 'char_view', { p_name: '壞人' }); ok(r.reason === 'gone', '查不到停權的角色', r)
    r = await call(V, 'char_view', { p_name: '不存在的人' }); ok(r.reason === 'gone', '查不到不存在的角色', r)
    for (const x of ['', null, 'x'.repeat(21)]) { r = await call(V, 'char_view', { p_name: x }); ok(r.reason === 'bad', `名稱格式不對（${JSON.stringify(x).slice(0, 12)}）`, r) }
    r = await call(V, 'char_view', { p_name: 'hero路人' }); ok(r.ok && r.n === 'Hero路人', '名稱不分大小寫；回傳伺服器上的正式名稱', r)
    r = await call(V, 'char_view', { p_name: 'Hero路人', p_uid: P }); ok(r._err, '只收名稱一個參數（不能用帳號 id 查）', r)
    const vs = { name: '訪客乙', cls: 'mage', eq: { weapon: { u: 1, k: 'g_staff1', e: 2 } }, job: { mage: jobOf(7) } }
    await setSave(V, vs)
    r = await call(P, 'char_view', { p_name: '訪客乙' }); ok(r.ok && r.c === 'mage' && r.eq.weapon[0] === 'g_staff1' && r.job.mage[0] === 7, '訪客帳號和 Google 帳號一樣被查（同一套規則）', r)
    r = await call(V, 'char_view', { p_name: '訪客乙' }); ok(r.ok, '可以查自己', r)
}
// ── ② 只公開必要的
let R
{
    R = await call(V, 'char_view', { p_name: 'Hero路人' })
    ok(JSON.stringify(Object.keys(R).sort()) === JSON.stringify(['c', 'clr', 'dy', 'eq', 'fast', 'g', 'job', 'n', 'ok', 'rk', 'sk', 'sn', 'soul', 'th'].sort()) && R.dy === 0 && R.th === false, '回應只有固定的欄位（dy＝角色染色的配色代碼，沒染色是 0；th＝稱號不對外顯示）', Object.keys(R))
    const j = JSON.stringify(R)
    for (const [w, why] of [[P, '帳號 id'], ['v-player@example.com', 'email'], ['987654', '金幣'], ['4321', '鑽石'], ['secret', '信件'], ['g_staff4', '倉庫'], ['"u"', '資產識別碼'], ['v0123456789abcde', '封鎖名單'], ['"bag"', '背包']]) ok(!j.includes(w), `不含${why}`, j.slice(0, 200))
    const vid = (await q1(`select vid from public.voice_ids where user_id = $1`, [P]) || {}).vid; ok(!vid || !j.includes(vid), '不含語音代號')
}
// ── ③ 裝備
{
    ok(JSON.stringify(R.eq.weapon) === '["g_sword4",12]', '武器：[道具, 強化]', R.eq)
    ok(R.eq.head[1] === 20 && R.eq.foot[1] === 0 && R.eq.hand[1] === 0 && R.eq.ring1[1] === 0, '強化等級夾在 0～20；不是數字（或沒有）當 0', R.eq)
    ok(!('ring2' in R.eq) && !('neck' in R.eq) && !('body' in R.eq) && !('bag' in R.eq), '格式不對的道具、空格、不是 10 個裝備欄位的都不回傳', R.eq)
    ok(R.c === 'knight' && R.sk === '' && R.g === 0, '職業來自存檔；王族造型只給 GM（一般玩家存檔寫了也不算）', R)
    await setSave(G, { name: '巡守者', cls: 'knight', skin: 'royal', eq: {} })
    const g = await call(V, 'char_view', { p_name: '巡守者' }); ok(g.ok && g.g === 1 && g.sk === 'royal', 'GM：有 GM 標記與王族造型', g)
    await setSave(Q, { name: '對手丙', cls: 'bad cls!', eq: 'x' })
    const q = await call(V, 'char_view', { p_name: '對手丙' }); ok(q.ok && q.c === 'knight' && JSON.stringify(q.eq) === '{}', '存檔的職業或裝備格式壞掉：不會出錯，職業當騎士、沒有裝備', q)
}
// ── ④ 魂魄
{
    ok(R.soul === null && R.sn === 0, '存檔設定選了魂魄但沒有收服：不顯示', R)
    await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, 'slime', 'prod'), ($1, 'rabbit', 'prod'), ($1, 'goblin', 'beta')`, [P])
    let r = await call(V, 'char_view', { p_name: 'Hero路人' }); ok(r.soul === 'slime' && r.sn === 2, '收服了：顯示魂魄；收藏數只算這一站', r)
    r = await call(T, 'char_view', { p_name: 'Hero路人' }, 'beta.300.1'); ok(r.soul === null && r.sn === 1, 'Beta 站看：正式站收服的魂魄不算（魂魄依站別）', r)
    await setSave(P, { ...SAVE, set: { soul: "x' or 1=1" } })
    r = await call(V, 'char_view', { p_name: 'Hero路人' }); ok(r.soul === null, '魂魄代碼格式不對：不顯示', r)
    await setSave(P, SAVE)
}
// ── ⑤ 名次與成就
{
    ok(Object.keys(R.job).length === 2 && JSON.stringify(R.job.knight) === '[50,1]' && JSON.stringify(R.job.mage) === '[3,0]', 'JOB：滿級標 1、玩過的才列、沒開放的職業不列', R.job)
    await db.query(`delete from public.rank_board where true`) // 存檔寫入時伺服器已經算過一份真的快照：換成這裡指定的名次（第 5 代＝目前；第 4 代＝舊的）
    await db.query(`insert into public.rank_meta (id, gen, at) values (1, 5, now()) on conflict (id) do update set gen = 5, at = now()`)
    await db.query(`insert into public.rank_board (b, user_id, gen, rk, ord, cls, st, lv, mx, name) values ('all', $1, 5, 3, 3, 'knight', 1, 50, true, 'Hero路人'), ('knight', $1, 5, 1, 1, 'knight', 1, 50, true, 'Hero路人'), ('mage', $1, 4, 9, 9, 'mage', 1, 3, false, 'Hero路人')`, [P])
    const goodS = (dg, df) => Math.max(400, +((cfg.dg[dg].p2 || cfg.dg[dg]).lt || 0) + 30), pv = (dg) => (cfg.dg[dg].p2 ? 2 : 0)
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 2), ($1, 'crypt', 0), ($2, 'goblin', 0), ($2, 'goblin', 2)`, [P, Q])
    await db.query(`insert into public.clear_records (dungeon, diff, user_id, secs, cls, pv, sv) values ('goblin', 2, $1, $3, 'knight', $5, true), ('goblin', 2, $2, $4, 'mage', $5, true), ('goblin', 0, $1, $4, 'knight', $5, true), ('goblin', 0, $2, $3, 'mage', $5, true)`, [P, Q, goodS('goblin'), goodS('goblin') + 50, pv('goblin')])
    const r = await call(V, 'char_view', { p_name: 'Hero路人' })
    ok(Object.keys(r.rk).length === 2 && r.rk.all === 3 && r.rk.knight === 1, '勇者榜：只看目前這一份快照', r.rk)
    ok(Object.keys(r.clr).length === 2 && r.clr.crypt === 0 && r.clr.goblin === 2, '首次通關：每個副本取最高難度', r.clr)
    ok(JSON.stringify(r.fast) === JSON.stringify([['goblin', 2, goodS('goblin')]]), '全服最快：只有自己是第一名的（對手較快的不算）', r.fast)
    const top = await call(V, 'dg_fast_get', {})
    ok(top.top['goblin@2'] && top.top['goblin@2'].n === 'Hero路人' && top.top['goblin@0'].n === '對手丙', '和討伐委託的全服最快（dg_fast_get）一致', top.top)
    await db.query(`update public.profiles set role = 'tester' where id = $1`, [Q]) // 測試帳號的紀錄不算（和 dg_fast_get 一樣）
    const r2 = await call(V, 'char_view', { p_name: 'Hero路人' }); ok(r2.fast.length === 2, '對手是測試帳號：他的紀錄不算，兩個都是第一', r2.fast)
    await db.query(`update public.profiles set role = 'player' where id = $1`, [Q])
}
// ── ⑥ 只讀
{
    const before = await q1(`select md5(data::text) h, rev, updated_at from public.saves where user_id = $1`, [P])
    const c0 = await q1(`select (select count(*) from public.audit_log) a, (select count(*) from public.asset_log) l`)
    for (let i = 0; i < 5; i++) await call(V, 'char_view', { p_name: 'Hero路人' })
    const after = await q1(`select md5(data::text) h, rev, updated_at from public.saves where user_id = $1`, [P])
    const c1 = await q1(`select (select count(*) from public.audit_log) a, (select count(*) from public.asset_log) l`)
    ok(before.h === after.h && before.rev === after.rev && +before.updated_at === +after.updated_at, '查詢前後存檔、版本、更新時間都不變', { before, after })
    ok(c0.a === c1.a && c0.l === c1.l, '不寫任何紀錄', { c0, c1 })
    const v = await q1(`select provolatile v, prosecdef s from pg_proc where proname = 'char_view'`); ok(v.v === 'v' && v.s, '函式 security definer（volatile：只為了寫頻率紀錄）')
    const rl = await q1(`select count(*)::int c, max(n) n from public.peek_rl`); ok(rl.c >= 1 && rl.n >= 5, '唯一的寫入是頻率紀錄 peek_rl（每個帳號一列）', rl)
    const pr = await db.query(`select has_table_privilege('authenticated', 'public.peek_rl', 'select') a, has_table_privilege('anon', 'public.peek_rl', 'select') b`); ok(!pr.rows[0].a && !pr.rows[0].b, '頻率表玩家讀不到也寫不到')
}
// ── ⑦ 開放範圍（公開前只有 Beta 站的測試員）
{
    const can = async (u, cl) => (await call(u, 'char_view', { p_name: 'Hero路人' }, cl)).ok === true
    await peekCfg(null)
    ok(!(await can(V, 'prod.300.1')) && !(await can(G, 'prod.300.1')) && !(await can(T, 'prod.300.1')), '沒有設定：正式站誰都不能用（含 GM、測試員）')
    ok((await call(V, 'char_view', { p_name: 'Hero路人' })).reason === 'off', '關閉時回傳 reason off（不洩漏查不查得到這個人）')
    ok(!(await can(V, 'beta.300.1')) && !(await can(P, 'beta.300.1')), '沒有設定：Beta 站的一般玩家、訪客不能用')
    ok((await can(T, 'beta.300.1')) && (await can(G, 'beta.300.1')), '沒有設定：Beta 站的測試員與 GM 可以用')
    await peekCfg({ on: { prod: 'tester' } })
    ok((await can(T, 'prod.300.1')) && !(await can(V, 'prod.300.1')), 'prod tester：正式站只有測試員')
    await peekCfg({ on: { prod: 'all', beta: 'tester' } })
    ok((await can(V, 'prod.300.1')) && (await can(P, 'prod.300.1')) && !(await can(V, 'beta.300.1')) && (await can(T, 'beta.300.1')), '正式公開（prod all）：正式站所有人（含訪客）可以用；Beta 照設定')
    await peekCfg({ on: { prod: 'off', beta: 'tester' } })
    ok(!(await can(T, 'prod.300.1')), 'prod off：正式站關閉')
    await peekCfg(null)
    const rel = fs.readFileSync(new URL('../supabase/release-peek.sql', import.meta.url), 'utf8'), relRb = fs.readFileSync(new URL('../supabase/release-peek-rollback.sql', import.meta.url), 'utf8')
    await db.exec(rel); await db.exec(rel)
    await db.query(`delete from public.peek_rl where true`) // 上面已經呼叫很多次（正式設定沒有 rl＝每分鐘 20 次）
    ok((await can(V, 'prod.300.1')) && !(await can(P, 'beta.300.1')) && (await can(T, 'beta.300.1')), 'release-peek.sql（執行兩次）：正式站所有人、Beta 測試員')
    await db.exec(relRb)
    ok(!(await can(V, 'prod.300.1')) && !(await can(T, 'prod.300.1')) && (await can(T, 'beta.300.1')), 'release-peek-rollback.sql：正式站關閉、Beta 測試員照常')
    await peekCfg({ on: { prod: 'all', beta: 'all' }, rl: 100000 })
}
// ── ⑧ 查詢頻率上限（每個帳號每分鐘）
{
    await peekCfg({ on: { prod: 'all' } }); await db.query(`delete from public.peek_rl where true`)
    const one = async (u) => (await call(u, 'char_view', { p_name: 'Hero路人' }))
    let okN = 0, last = null; for (let i = 0; i < 25; i++) { last = await one(V); if (last.ok) okN++ }
    ok(okN === 20 && last.ok === false && last.reason === 'slow' && !last.eq, '預設每分鐘 20 次：第 21 次起回傳 slow、不回傳任何資料', { okN, last })
    ok((await one(Q)).ok === true, '別的帳號不受影響')
    await db.query(`update public.peek_rl set w = now() - interval '61 seconds' where user_id = $1`, [V])
    ok((await one(V)).ok === true, '過了一分鐘恢復')
    ok((await q1(`select n from public.peek_rl where user_id = $1`, [V])).n === 1, '新的一分鐘從 1 重算')
    await peekCfg({ on: { prod: 'all' }, rl: 3 }); await db.query(`delete from public.peek_rl where true`)
    for (let i = 0; i < 3; i++) await one(V)
    ok((await one(V)).reason === 'slow', 'game_config peek.rl 可以調整上限')
    await peekCfg({ on: { prod: 'all' }, rl: 'x' }); await db.query(`delete from public.peek_rl where true`)
    ok((await one(V)).ok === true, 'rl 不是數字：當成預設')
    await peekCfg({ on: { prod: 'off' } }); await db.query(`delete from public.peek_rl where true`)
    for (let i = 0; i < 30; i++) await one(V)
    ok(!(await q1(`select 1 x from public.peek_rl where user_id = $1`, [V])), '關閉時不寫頻率紀錄')
    await peekCfg({ on: { prod: 'all', beta: 'all' }, rl: 100000 })
}
// ── ⑨ 出征魂魄存在帳號存檔（set.soul）：走玩家真正的存檔路徑 save_put
{
    const row = async () => (await q1(`select data, rev from public.saves where user_id = $1`, [P]))
    const put = async (mut) => { const r0 = await row(), d = JSON.parse(JSON.stringify(r0.data)); mut(d); return { r: await call(P, 'save_put', { p_data: d, p_rev: r0.rev }), before: r0 } }
    const strip = (d) => { const x = JSON.parse(JSON.stringify(d)); delete x.set; return JSON.stringify(Object.keys(x).sort().map((k) => [k, x[k]])) }
    await put(() => { }) // 先照原樣存一次：測試用的存檔是直接寫進資料庫、故意帶不合法的強化值，第一次經過 save_put 會被既有的檢查整理（強化夾在範圍內、補 ep）
    let { r, before } = await put((d) => { d.set = { ...d.set, soul: 'rabbit' } })
    let after = await row()
    ok(r.ok === true && after.data.set.soul === 'rabbit', 'save_put 保存 set.soul', r)
    if (strip(after.data) !== strip(before.data)) for (const k of new Set([...Object.keys(after.data), ...Object.keys(before.data)])) if (JSON.stringify(after.data[k]) !== JSON.stringify(before.data[k])) console.log('  diff', k, String(JSON.stringify(before.data[k])).slice(0, 200), '→', String(JSON.stringify(after.data[k])).slice(0, 200))
    ok(strip(after.data) === strip(before.data), '只有設定變了：裝備、背包、倉庫、金幣、JOB 等其他欄位完全不變')
    ok(JSON.stringify(after.data.set.blk) === JSON.stringify(before.data.set.blk), '同一份設定裡的封鎖名單不受影響')
    ok((await call(V, 'char_view', { p_name: 'Hero路人' })).soul === 'rabbit', '別人看到的是存檔裡選的魂魄（本站已收服）')
    await put((d) => { d.set.soul = 'goblin' })
    ok((await call(V, 'char_view', { p_name: 'Hero路人' })).soul === null, '存檔寫了沒收服的魂魄（只在 Beta 收服）：正式站看不到')
    await put((d) => { d.set.soul = 'lich' })
    ok((await call(V, 'char_view', { p_name: 'Hero路人' })).soul === null, '存檔寫了從沒收服的魂魄：看不到（不會因為改存檔就得到魂魄）')
    const tf0 = await q1(`select count(*)::int c from public.tf_unlocks where user_id = $1`, [P])
    ;({ r } = await put((d) => { d.set.soul = 'x'.repeat(5000) }))
    ok((await call(V, 'char_view', { p_name: 'Hero路人' })).soul === null, '格式不對的魂魄代碼：看不到')
    ok((await q1(`select count(*)::int c from public.tf_unlocks where user_id = $1`, [P])).c === tf0.c, '改存檔的魂魄選擇不會新增或改變收服紀錄（魂魄資產只在 tf_unlocks）')
    await put((d) => { d.set.soul = '' })
    ok((await call(V, 'char_view', { p_name: 'Hero路人' })).soul === null && (await row()).data.set.soul === '', '選「不帶魂魄」：存成空字串，別人看到沒有')
    await put((d) => { delete d.set.soul })
    ok(!('soul' in (await row()).data.set), '舊版用戶端（不認得 soul）存檔：沒有 soul 欄位，伺服器不補也不報錯')
    await setSave(P, SAVE)
}
// ── ⑩ 權限、更新檔與還原檔
{
    const r = await db.query(`select has_function_privilege('anon', 'public.char_view(text)', 'execute') a, has_function_privilege('authenticated', 'public.char_view(text)', 'execute') u`)
    ok(!r.rows[0].a && r.rows[0].u, 'char_view：只有登入的玩家能呼叫')
    const { execSync } = await import('node:child_process')
    // 舊版固定在查看角色之前的 main（f5a829e，v1.18.0），不跟著 main 移動（合併後 main 就已經含有 char_view）
    const oldSchema = execSync('git show f5a829e:supabase/schema.sql', { encoding: 'utf8', maxBuffer: 64 << 20 })
    const loot = execSync('git show f5a829e:supabase/loot.sql', { encoding: 'utf8', maxBuffer: 64 << 20 }), patch = fs.readFileSync(new URL('../supabase/patch-peek.sql', import.meta.url), 'utf8')
    const rollback = fs.readFileSync(new URL('../supabase/patch-peek-rollback.sql', import.meta.url), 'utf8')
    const A = await boot({ sql: [oldSchema, loot] })
    await A.db.exec(patch.replace(/notify pgrst[^;]*;/, '')); await A.db.exec(patch.replace(/notify pgrst[^;]*;/, ''))
    const fdef = async (D) => (await D.db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' f, md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows.map((r) => r.f + ':' + r.h)
    const cols = async (D) => (await D.db.query(`select table_name || '.' || column_name || ':' || data_type c from information_schema.columns where table_schema = 'public' order by 1`)).rows.map((r) => r.c)
    const dif = (x, y) => x.filter((v) => !y.includes(v))
    // 新版也固定在 v1.19.0 正式發布的 commit（10bebc4）：之後的改版（例如團本 1.20 的招募函式）不屬於這個更新檔
    const NB = await boot({ sql: [execSync('git show 10bebc4:supabase/schema.sql', { encoding: 'utf8', maxBuffer: 64 << 20 }), execSync('git show 10bebc4:supabase/loot.sql', { encoding: 'utf8', maxBuffer: 64 << 20 })] })
    const fa = await fdef(A), fb = await fdef(NB), ca = await cols(A), cb = await cols(NB)
    ok(dif(fa, fb).length === 0 && dif(fb, fa).length === 0, '舊版＋更新檔（執行兩次）的函式和整份新版完全相同', { only_patch: dif(fa, fb).slice(0, 5), only_new: dif(fb, fa).slice(0, 5) })
    ok(dif(ca, cb).length === 0 && dif(cb, ca).length === 0, '資料表沒有任何變動', { a: dif(ca, cb).slice(0, 5), b: dif(cb, ca).slice(0, 5) })
    await A.db.exec(rollback.replace(/notify pgrst[^;]*;/, ''))
    const O = await boot({ sql: [oldSchema, loot] }), fr = await fdef(A), fo = await fdef(O)
    ok(dif(fr, fo).length === 0 && dif(fo, fr).length === 0, '還原檔執行後回到舊版', { a: dif(fr, fo).slice(0, 5), b: dif(fo, fr).slice(0, 5) })
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
