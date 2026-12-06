// 訪客帳號（v1.0.6）的自動測試：訪客＝Supabase 匿名帳號，和 Google 玩家同一套伺服器規則。
//   node tools/test-guest.mjs
// 驗證：訪客建立帳號、取名、存檔、出征、掉落、結算、強化、存檔檢查都和 Google 玩家一樣（同一套函式，沒有分支）；
//       資產監控與回收看得到訪客的資產；綁定 Google 後同一個帳號、進度原封不動；綁定與新帳號的統計；
//       綁定的信箱在角色名單上會套用角色；GM 看得到「訪客」標示；_is_guest 不開放給用戶端。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user, anon, link } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args, client) => { const r = await rpc(uid, fn, args, client); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
const econ = async (m, dim = '') => +((await q1(`select coalesce(sum(v), 0) v from public.econ_daily where m = $1 and dim = $2`, [m, dim])).v)
const has = (d, u) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].some((x) => x && x.u === u)
const skip = (s) => db.query(`update public.runs set started_at = started_at - make_interval(secs => $1)`, [s])

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
await db.query(`update public.game_config set v = jsonb_set(v, '{town}', '{"on":"all"}'::jsonb) || '{"lock": false}'::jsonb where k = 'loot'`)
const GM = await user('gm@example.com'); await call(GM, 'account_bootstrap', {}); await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])

// ── 建立：訪客與 Google 玩家
const G = await anon(), P = await user('player@example.com')
{
    let r = await call(G, 'account_bootstrap', {})
    ok(r.guest === true && r.role === 'player' && !r.banned && r.rev === 0, '訪客建立帳號：一般玩家角色，回傳 guest = true', r)
    r = await call(P, 'account_bootstrap', {})
    ok(r.guest === false && r.role === 'player', 'Google 玩家：guest = false', r)
    await call(G, 'account_bootstrap', {}); await call(P, 'account_bootstrap', {})
    ok(await econ('acct_new', 'guest') === 1 && await econ('acct_new', 'google') === 2, '每日統計：新訪客 1、新 Google 帳號 2（含 GM），重複開遊戲不重算')
    ok((await q1(`select guest from public.profiles where id = $1`, [G])).guest === true, 'profiles.guest 記下訪客狀態')
    r = await call(G, 'claim_name', { p_name: '訪客小宇' }); ok(r && !r._err, '訪客可以取名（同一套名稱規則）', r)
    r = await call(G, 'claim_name', { p_name: '訪客小宇' }); const r2 = await call(P, 'claim_name', { p_name: '訪客小宇' })
    ok(r2._err || r2.ok === false || r2.error, '名稱唯一性對訪客與 Google 玩家一視同仁', r2)
    for (const u of [G, P]) await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
}

// ── 同一套規則：出征、掉落、結算、存檔檢查
const run = async (uid) => {
    let r = await call(uid, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }, 'beta.60.0'); const id = r.run
    await db.query(`update public.runs set loot = '[["g_ring3",1,0],["stone",5,1]]'::jsonb, lords = 1, kings = 1, elites = 10, stones = 2, spins = 0 where id = $1`, [id])
    await skip(700)
    return call(uid, 'run_settle', { p_run: id, p_rev: (await getSave(uid)).rev, p_t: 660, p_gold: 99999, p_kills: 500, p_won: true, p_hp50: false, p_king: true, p_first: true }, 'beta.60.0')
}
{
    const a = await run(G), b = await run(P)
    ok(a.ok && b.ok, '訪客與 Google 玩家都能出征、結算', [a.ok, b.ok])
    ok(a.sum.gold === b.sum.gold && a.sum.clear === b.sum.clear && a.sum.first === b.sum.first && a.sum.stones === b.sum.stones, '同樣的戰果拿到同樣的金幣、通關獎勵、強化石（金幣上限同樣裁切）', [a.sum, b.sum])
    const la = (await db.query(`select ev, k, role from public.asset_log where user_id = $1 and ev = 'drop'`, [G])).rows
    ok(la.length === 1 && la[0].k === 'g_ring3' && la[0].role === 'player', '訪客的掉落一樣記進資產履歷（資產監控涵蓋訪客）', la)
    const fa = (await db.query(`select kind from public.asset_flags where user_id = $1`, [G])).rows, fb = (await db.query(`select kind from public.asset_flags where user_id = $1`, [P])).rows
    ok(fa.map((x) => x.kind).join() === fb.map((x) => x.kind).join(), '異常偵測對兩種登入方式結果相同', [fa, fb])
    const s = await getSave(G), bad = JSON.parse(JSON.stringify(s.data)); bad.bag[20] = { u: 999, k: 'g_sword4' }
    const r = await call(G, 'save_put', { p_data: bad, p_rev: s.rev })
    ok(r.ok && r.fixed && !has(r.data, 999), '訪客的存檔憑空多出裝備：一樣被伺服器拿掉', r.fixed)
    const g = await call(GM, 'gm_assets', { p_user: G }), gp = await call(GM, 'gm_assets', { p_user: P })
    ok(g.guest === true && gp.guest === false, 'GM 資產頁標示訪客／Google', [g.guest, gp.guest])
    const pv = await call(GM, 'gm_recall_preview', { p_filter: { q: [3], roles: ['player'] }, p_comp: {} })
    const users = JSON.stringify(pv); ok(users.includes(G) && users.includes(P), '回收預覽涵蓋訪客的裝備', pv && pv._err ? pv : undefined)
}

// ── 綁定 Google：同一個帳號、進度不變
{
    const before = await getSave(G), prof0 = await q1(`select * from public.profiles where id = $1`, [G])
    ok(await link(G, 'guest-bound@example.com'), '綁定成功（同一個使用者 id）')
    const r = await call(G, 'account_bootstrap', {})
    const after = await getSave(G), prof1 = await q1(`select * from public.profiles where id = $1`, [G])
    ok(r.guest === false && JSON.stringify(after.data) === JSON.stringify(before.data) && after.rev === before.rev, '綁定後：guest = false，存檔與版本原封不動', [r.guest, before.rev, after.rev])
    ok(prof1.name === prof0.name && prof1.role === prof0.role && prof1.guest === false, '名稱、角色保留', prof1)
    ok(await econ('acct_link', 'google') === 1 && (await q1(`select count(*) c from public.audit_log where action = 'link_google' and actor = $1`, [G])).c == 1, '綁定記一筆統計與稽核紀錄', await econ('acct_link', 'google'))
    await call(G, 'account_bootstrap', {}); ok(await econ('acct_link', 'google') === 1, '之後再開遊戲不重算')
    ok(+(await q1(`select count(*) c from public.asset_log where user_id = $1`, [G])).c >= 1, '資產履歷跟著同一個帳號（綁定前的紀錄仍在）')
    const b = await run(G); ok(b.ok, '綁定後照常遊玩', b.ok)
    ok(!(await link(await anon(), 'player@example.com')), '另一個訪客綁到已經有帳號的 Google：拒絕（不合併）')
}

// ── 綁定的信箱在角色名單上：套用角色（和直接用 Google 登入一樣）
{
    const T = await anon(); await call(T, 'account_bootstrap', {})
    await db.query(`insert into public.role_grants (email, role) values ('newtester@example.com', 'tester')`)
    await link(T, 'newtester@example.com'); const r = await call(T, 'account_bootstrap', {})
    ok(r.role === 'tester', '綁定後角色名單上的信箱套用 tester', r.role)
}

// ── 權限
{
    const p = await q1(`select has_function_privilege('authenticated', 'public._is_guest(uuid)', 'execute') a, has_function_privilege('anon', 'public._is_guest(uuid)', 'execute') b`)
    ok(!p.a && !p.b, '_is_guest 不開放給用戶端', p)
    const r = await call(G, 'gm_assets', { p_user: P }); ok(r._err, '玩家不能看 GM 資產頁', r._err)
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
