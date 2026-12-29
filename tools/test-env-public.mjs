// 公開測試服（play.oldland.tw）資料庫初始化的自動測試：PGlite 跑 schema.sql＋loot.sql＋env-public-init.sql。
//   node tools/test-env-public.mjs
// 驗證：初始化當時的設定和內測服正式站一致（歷史核對：用 2026-12-16 的 schema，把刻意不同的欄位換回內測服的值後，逐鍵 md5 等於當時從內測服唯讀取得的雜湊）、
//       單一站台（beta 標頭一律當正式站：測試補給拒絕、沒有 site 設定的資料庫行為不變）、
//       開服閘門（一般玩家與訪客被停機維護擋住、GM 可以進、結束維護後玩家可以出征）、可重複執行、已有存檔的資料庫拒絕執行。
// 已知邊界（待辦 T-J04）：停機維護不擋「建立帳號、第一次取名、存檔」（維護期間玩家的進度要能收好），所以開服前直接打 API 的人可以先佔角色名稱，但不能出征、交易或取得任何資產。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const INIT = fs.readFileSync(new URL('../supabase/env-public-init.sql', import.meta.url), 'utf8')
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.233.1', PROD = 'prod.233.1'

// 內測服（odnhsczwyzajolgubmgg）正式設定的逐鍵 md5（2026-12-16 唯讀查詢；不含觀戰密鑰 spec 與觀察紀錄 obs_rel）
const REF = Object.fromEntries('assets:17b6f384ba7aa4e7614af63ea3bc9e2b awaken:481a95c104796300541f93ae7930ae2f awk:bf508c944c4519042fc4c5cfe758de32 bless:bf508c944c4519042fc4c5cfe758de32 chat:7d5ce7a30f05f801194a42db1f4ba16f epoch:c81e728d9d4c2f636f067f89cc14862c friend:f040a1b7372e9d4595100e8c44a34a34 keep:cc42010ec8e7f4ed274d8ebeb2f24eb2 loot:a80bf5103a8a67a0a3f9edb79f211376 loot_strict:cc42010ec8e7f4ed274d8ebeb2f24eb2 ng:98d50da0e9d85f51b007fb8376e1f863 ops:da0989e0dccb99905d8ad2f9c6071099 peek:bf508c944c4519042fc4c5cfe758de32 quest:871b486e9a734d87e31d76fd92b6c103 raid:451ccbed8ce5bc93de8f2a9122721e0b restart:f46aa613963bf1052577fd50b2d6e85e stall:795b2e9c0e80226448768e352d80a036 tf:bf508c944c4519042fc4c5cfe758de32 voice:987ca553957eef0b9b6666b76d498eba'.split(' ').map((x) => x.split(':')))
// 把公開測試服刻意不同的欄位換回內測服的值（用不到的 beta 欄位、since、epoch、語音開關與房名前綴），其餘原樣
const BACK = `
    update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"') where k in ('tf', 'awk', 'bless', 'peek', 'friend');
    update public.game_config set v = jsonb_set(v, '{on,beta}', '"all"') where k = 'ng';
    update public.game_config set v = jsonb_set(jsonb_set(v, '{on,beta}', '"tester"'), '{gm,beta}', '"on"') where k = 'awaken';
    update public.game_config set v = jsonb_set(jsonb_set(v, '{on,beta}', '"tester"'), '{env}', '["prod","beta"]') where k = 'stall';
    update public.game_config set v = jsonb_set(jsonb_set(v, '{on,beta}', '"tester"'), '{since}', '{"beta":"2026-12-08T10:47:00+00:00","prod":"2026-12-08T11:25:21.339995+00:00"}') where k = 'quest';
    update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(v, '{on,beta}', '"tester"'), '{rec,on,beta}', '"tester"'), '{norw,on,beta}', '"all"') where k = 'raid';
    update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') - 'ns' where k = 'voice';
    update public.game_config set v = '2'::jsonb where k = 'epoch';
`
{
    const { db, rpc, user, anon } = await boot()
    const call = async (uid, fn, args, cl = PROD) => { const r = await rpc(uid, fn, args, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
    const cl = async (h) => (await db.query(`select set_config('request.headers', $1, false), public._client() c`, [JSON.stringify(h ? { 'x-ol-client': h } : {})])).rows[0].c
    // 沒有 site 設定（內測服／Beta 開發服）：行為不變
    ok((await cl(BETA)).ch === 'beta' && (await cl(PROD)).ch === 'prod' && (await cl(null)).ch === 'prod' && (await cl('beta.233.7')).gen === 7, '沒有 site 設定的資料庫：beta 標頭照舊是 beta（內測服行為不變）')

    await db.exec(INIT)
    const C = Object.fromEntries((await db.query(`select k, v from public.game_config`)).rows.map((r) => [r.k, r.v]))
    ok(C.site === 'single', '標記為單一站台')
    ok(['tf', 'awk', 'bless', 'peek', 'friend', 'ng', 'stall', 'quest', 'raid'].every((k) => C[k].on.prod === 'all' && C[k].on.beta === 'off'), '功能開關：正式站 all、beta off', Object.fromEntries(Object.entries(C).filter(([, v]) => v && v.on).map(([k, v]) => [k, v.on])))
    ok(C.voice.on.prod === 'off' && C.awaken.on.prod === 'off' && C.awaken.gm.prod === 'on' && C.loot_strict === 'all' && C.assets.exec === 'all' && C.epoch === 1, '語音關閉、自然覺醒關閉、GM 傳奇事件開、嚴格模式 all、世代 1')
    ok(C.raid.cv.prod === 233 && C.raid.rec.on.prod === 'all' && C.raid.norw.on.prod === 'all' && JSON.stringify(C.stall.env) === '["prod"]', '團本最低版本 233、招募卡與無獎勵挑戰開放、攤位只有正式站')
    ok(/^2026-|^20\d\d-/.test(C.quest.since.prod) && !('beta' in C.quest.since) && Math.abs(Date.parse(C.quest.since.prod) - Date.now()) < 120000, '新手任務獎勵從初始化當下開始', C.quest.since)
    ok(!('loot_beta' in C) && !('obs_rel' in C), '沒有測試設定（loot_beta）與內測服的觀察紀錄')
    ok(C.env_name === 'OLDLAND 公開測試服', '營運通知標題帶環境名稱（和內測服共用 Telegram 時分得出來）', C.env_name)
    const cnt = async (t) => (await db.query(`select count(*)::int n from ${t}`)).rows[0].n
    ok(await cnt('public.profiles') === 0 && await cnt('public.saves') === 0 && await cnt('public.role_grants') === 0 && await cnt('public.mails') === 0, '沒有任何帳號、存檔、角色名單、信件')

    // 歷史核對（2026-12-16 建立公開測試服時）：和內測服正式站逐鍵比對。之後的改版新增與調整了很多設定，所以用當時的 schema.sql＋loot.sql
    {
    const was = (f) => execSync(`git show e8ea512:supabase/${f}`, { cwd: new URL('..', import.meta.url), encoding: 'utf8', maxBuffer: 64 << 20 }), { db } = await boot({ sql: [was('schema.sql'), was('loot.sql')] })
    await db.exec(INIT); const C = { quest: (await db.query(`select v from public.game_config where k = 'quest'`)).rows[0].v }
    const since = C.quest.since.prod
    await db.exec('begin;' + BACK)
    const rows = (await db.query(`select k, md5(v::text) m from public.game_config where k not in ('spec', 'site', 'env_name')`)).rows
    const bad = rows.filter((r) => REF[r.k] !== r.m).map((r) => r.k), miss = Object.keys(REF).filter((k) => !rows.some((r) => r.k === k))
    await db.exec('rollback')
    ok(!bad.length && !miss.length && rows.length === Object.keys(REF).length, `設定逐鍵等於內測服正式站（${rows.length} 鍵；刻意不同的欄位換回後 md5 相同）`, { bad, miss })
    ok((await db.query(`select v -> 'since' ->> 'prod' s from public.game_config where k = 'quest'`)).rows[0].s === since, '比對不留下任何修改')
    }

    // 單一站台：beta 標頭一律當正式站
    ok((await cl(BETA)).ch === 'prod' && (await cl(BETA)).v === 233 && (await cl('beta.240.5')).gen === 5 && (await cl(PROD)).ch === 'prod', '單一站台：beta 標頭 → 正式站（版本與世代照常）')

    // 語音房名前綴（2026-12-16）：公開測試服 pub-prod-tavern，和內測服的 prod-tavern 分開
    { const r = (await db.query(`select public._voice_lk('prod', 'tavern') a, public._voice_lk('beta', 'tavern') b, (select v ->> 'ns' from public.game_config where k = 'voice') ns`)).rows[0]
      ok(r.a === 'pub-prod-tavern' && r.b === 'pub-beta-tavern' && r.ns === 'pub', '語音房名有公開測試服前綴（pub-prod-tavern）', r) }
    // 開服閘門
    const g = (await db.query(`select public._maint_now('prod') m, (select count(*)::int from public.restarts) n`)).rows[0]
    ok(g.n === 1 && g.m && g.m.site === 'prod' && g.m.reason === '封閉測試準備中' && g.m.eta === Date.parse('2026-12-18T20:00:00+08:00'), '開服閘門：一筆進行中的停機維護，預計 12/18 20:00（台灣）', g)
    const P = await user('env-player@example.com'), A = await anon(), GM = await user('env-gm@example.com'), T = await user('env-tester@example.com')
    for (const u of [P, A, GM, T]) await call(u, 'account_bootstrap', {})
    await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM]); await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
    const st = await call(null, 'ops_state', {})
    ok(st.maint && st.maint.reason === '封閉測試準備中' && st.mode === 'emergency' && st.emg === false, '未登入查營運狀態：停機維護中（舊版用戶端也顯示維護）', st)
    for (const [who, u] of [['Google 玩家', P], ['訪客', A], ['測試帳號', T]]) {
        const r = await call(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
        ok(r.ok === false && !r.run, `開服前 ${who} 不能出征`, r)
        const ws = await call(u, 'wheel_spin', { p_rev: 0 }), sh = await call(u, 'shop_buy', { p_k: 'pot', p_n: 1, p_rev: 0 })
        ok(ws.ok !== true && sh.ok !== true, `開服前 ${who} 不能轉盤、不能買東西`, { ws, sh })
    }
    for (const h of [PROD, BETA]) { const r = await call(T, 'tester_supply', { p_rev: 0 }, h); ok(r.ok === false && r.reason === 'prod', `測試補給在這套資料庫一律拒絕（標頭 ${h.slice(0, 4)}）`, r) }
    { const r = await call(GM, 'tester_supply', { p_rev: 0 }, BETA); ok(r.ok === false && r.reason === 'prod', 'GM 帶 beta 標頭也領不到測試補給', r) }
    // 維護中不能建立角色（2026-12-16：管理員登入後，一般帳號即使完成 Google 登入也不能取名、不能建立第一份存檔）
    for (const [who, u] of [['Google 玩家', P], ['訪客', A]]) {
        const c = await call(u, 'claim_name', { p_name: who === '訪客' ? '先佔名訪客' : '先佔名玩家' })
        const sp = await call(u, 'save_put', { p_data: { gold: 0, ep: 1 }, p_rev: 0 })
        ok(c.ok === false && c.reason === 'ops' && sp._err && sp.ok !== true, `維護中 ${who} 不能取名、不能建立第一份存檔`, { c, sp })
    }
    ok(await cnt('public.saves') === 0 && (await db.query(`select count(*)::int n from public.profiles where name is not null`)).rows[0].n === 0, '維護中沒有任何角色或名稱被建立')
    { const c = await call(GM, 'claim_name', { p_name: '營運官' }); ok(c.ok === true, '維護中 GM 可以取名（驗證）', c) }
    { const sp = await call(GM, 'save_put', { p_data: { gold: 0, ep: 1, name: '營運官', cls: 'knight' }, p_rev: 0 }); ok(sp.ok === true, '維護中 GM 可以建立存檔（驗證）', sp) }
    { const r = await call(GM, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok === true && !!r.run, '停機維護中 GM 可以出征（驗證模式）', r) }

    // 重跑：不重複建立閘門、設定不變
    const before = (await db.query(`select md5(string_agg(k || v::text, '|' order by k)) m from public.game_config where k <> 'spec'`)).rows[0].m
    await db.exec(INIT)
    ok((await db.query(`select md5(string_agg(k || v::text, '|' order by k)) m from public.game_config where k <> 'spec'`)).rows[0].m === before && await cnt('public.restarts') === 1, '重複執行：設定不變、不重複建立閘門')

    // 經營者結束維護 → 玩家可以進
    const rid = (await db.query(`select id from public.restarts`)).rows[0].id
    { const r = await call(P, 'gm_maint_end', { p_id: rid, p_reason: '封測開放' }); ok(r._err, '一般玩家不能結束維護', r) }
    { const r = await call(GM, 'gm_maint_end', { p_id: rid, p_reason: '封測開放' }); ok(r.ok === true, 'GM 結束維護（開服）', r) }
    { const c = await call(P, 'claim_name', { p_name: '封測勇者' }, 'prod.233.' + rid); ok(c.ok === true, '開服後玩家可以取名', c) }
    { const sp = await call(P, 'save_put', { p_data: { gold: 0, ep: 1, name: '封測勇者', cls: 'knight' }, p_rev: 0 }, 'prod.233.' + rid); ok(sp.ok === true, '開服後玩家可以建立存檔', sp) }
    { const r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'prod.233.' + rid); ok(r.ok === true && !!r.run, '開服後玩家可以出征', r) }
    await db.exec(INIT)
    ok((await db.query(`select public._maint_now('prod') m`)).rows[0].m === null && await cnt('public.restarts') === 1, '開服後重跑初始化：不會再把伺服器關起來')
}
// 已經有玩家存檔的資料庫（內測服）：拒絕執行，什麼都不改
{
    const { db, rpc, user } = await boot()
    const U = await user('env-old@example.com'); await rpc(U, 'account_bootstrap', {}, PROD)
    await db.query(`insert into public.saves (user_id, data) values ($1, '{"name":"老玩家"}')`, [U])
    const before = (await db.query(`select md5(string_agg(k || v::text, '|' order by k)) m from public.game_config where k <> 'spec'`)).rows[0].m
    let err = null; try { await db.exec(INIT) } catch (e) { err = String(e.message || e) }
    try { await db.exec('rollback') } catch (_) { }
    const after = (await db.query(`select md5(string_agg(k || v::text, '|' order by k)) m, (select count(*)::int from public.restarts) n from public.game_config where k <> 'spec'`)).rows[0]
    ok(err && /不是全新/.test(err) && after.m === before && after.n === 0, '已有存檔的資料庫：拒絕執行，設定與重啟紀錄都沒動', { err, after })
}
console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
