// 跨年活動（T-NYE）：伺服器的取消開關與 GM 預演（PGlite，只在記憶體）＋頁面模組的時程與節目表（Node 直接載入 src/nye.js，假的畫面物件）。
//   node tools/test-nye.mjs
// 驗證：一般玩家不能設預演；預演只在 beta 頻道（公開測試服沒有 beta 頻道）；取消開關；不動任何玩家資料；
//       正式時程是固定的那一刻（只會發生一次）；三則公告照順序各出現一次；天色只在 23:55～00:05 被固定；結束後這一頁完全停止；節目表每個人算出來都一樣、照五個段落編排。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
let bad = 0, n = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 600))) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

{ // ───────────────────────── 伺服器 ─────────────────────────
    const { db, rpc, user, anon } = await boot(), BETA = 'beta.389.2', PROD = 'prod.389.2'
    const call = async (u, fn, a = {}, ch = PROD) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
    const q1 = async (s, a) => (await db.query(s, a)).rows[0]
    const P = await user('p@x.tw'), GM = await user('gm@x.tw'), TS = await user('t@x.tw'), GU = await anon()
    for (const u of [P, GM, TS, GU]) await call(u, 'account_bootstrap')
    await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM]); await db.query(`update public.profiles set role = 'tester' where id = $1`, [TS])
    const snap = async () => (await q1(`select md5(coalesce(string_agg(s.user_id::text || s.rev || s.data::text, '|' order by s.user_id), '')) h from public.saves s`)).h, h0 = await snap()
    let r = await call(null, 'nye_info'); ok(!!r._err, '沒登入：不能問', r)
    r = await call(P, 'nye_info'); ok(r.ok && r.off === false && r.test === null && Math.abs(r.now - Date.now()) < 5000, '一般玩家：沒有取消、沒有預演、帶伺服器時間', r)
    r = await call(GU, 'nye_info', {}, BETA); ok(r.ok && r.test === null, '訪客也一樣問得到（同一套規則）', r)
    for (const [u, t] of [[P, '一般玩家'], [TS, '測試玩家'], [GU, '訪客']]) { r = await call(u, 'gm_nye_test', { p_sec: 60 }, BETA); ok(r._err === 403, t + '不能設預演', r) }
    r = await call(null, 'gm_nye_test', { p_sec: 60 }, BETA); ok(r._err, '沒登入不能設預演', r)
    r = await call(GM, 'gm_nye_test', { p_sec: 60 }, PROD); ok(r.ok === false && r.reason === 'beta_only', 'GM 在正式站的頻道：不能預演', r)
    ok((await call(P, 'nye_info', {}, BETA)).test === null, '被拒絕的設定沒有留下任何東西')
    const t0 = Date.now(); r = await call(GM, 'gm_nye_test', { p_sec: 75 }, BETA); ok(r.ok && Math.abs(r.test - t0 - 75000) < 5000, 'GM 在 Beta：預演的午夜＝75 秒後', r); const T = r.test
    r = await call(P, 'nye_info', {}, BETA); ok(r.test === T, 'Beta 的玩家讀到同一個預演時間', r); r = await call(GU, 'nye_info', {}, BETA); ok(r.test === T, 'Beta 的訪客也讀到')
    r = await call(P, 'nye_info', {}, PROD); ok(r.test === null, '正式站的頻道讀不到預演', r); r = await call(P, 'nye_info', {}); ok(r.test === null, '舊版頁面（沒有標頭）讀不到預演')
    r = await call(GM, 'gm_nye_test', { p_sec: 5 }, BETA); ok(Math.abs(r.test - Date.now() - 10000) < 5000, '太短：至少 10 秒', r); r = await call(GM, 'gm_nye_test', { p_sec: 99999 }, BETA); ok(Math.abs(r.test - Date.now() - 900000) < 5000, '太長：最多 15 分鐘', r)
    r = await call(GM, 'gm_nye_test', { p_sec: 0 }, BETA); ok(r.ok && r.test === null && (await call(P, 'nye_info', {}, BETA)).test === null, '取消預演', r)
    await call(GM, 'gm_nye_test', { p_sec: 30 }, BETA); await db.query(`update public.game_config set v = jsonb_set(v, '{test,beta}', to_jsonb($1::bigint)) where k = 'nye'`, [Date.now() - 331000])
    ok((await call(P, 'nye_info', {}, BETA)).test === null, '預演結束（午夜過了 5 分 30 秒）：不再帶出'); await db.query(`update public.game_config set v = jsonb_set(v, '{test,beta}', to_jsonb($1::bigint)) where k = 'nye'`, [Date.now() - 200000])
    ok((await call(P, 'nye_info', {}, BETA)).test > 0, '預演還在演（午夜過了 3 分鐘）：中途進來的人照樣讀得到')
    await db.query(`update public.game_config set v = v || '{"off": true}'::jsonb where k = 'nye'`); r = await call(P, 'nye_info'); ok(r.off === true, '取消開關：off', r)
    await db.query(`update public.game_config set v = v - 'off' where k = 'nye'`); ok((await call(P, 'nye_info')).off === false, '拿掉取消開關：恢復')
    // 公開測試服（site = single）：beta 標頭無效
    await db.query(`insert into public.game_config (k, v) values ('site', '"single"'::jsonb) on conflict (k) do update set v = excluded.v`)
    r = await call(GM, 'gm_nye_test', { p_sec: 60 }, BETA); ok(r.ok === false && r.reason === 'beta_only', '公開測試服：GM 帶 beta 標頭也不能預演', r)
    r = await call(P, 'nye_info', {}, BETA); ok(r.test === null, '公開測試服：讀不到預演（即使設定裡有殘留）', r)
    await db.query(`delete from public.game_config where k = 'site'`)
    ok(await snap() === h0, '所有存檔原封不動'); r = await q1(`select count(*)::int c from public.audit_log where action = 'gm_nye_test'`); ok(r.c >= 4, 'GM 的每次設定都有稽核紀錄', r)
    r = await q1(`select has_function_privilege('anon', 'public.nye_info()', 'execute') a, has_function_privilege('anon', 'public.gm_nye_test(integer)', 'execute') b, has_function_privilege('authenticated', 'public.nye_info()', 'execute') c`); ok(!r.a && !r.b && r.c, '權限：未登入不能呼叫', r)
    await db.close()
}

{ // ───────────────────────── 頁面模組：時程與節目表（假的畫面；真的畫面由瀏覽器測試） ─────────────────────────
    const src = fs.readFileSync(new URL('../src/nye.js', import.meta.url), 'utf8'), REAL = Date.parse('2027-01-01T00:00:00+08:00')
    ok(/const REAL = Date\.parse\('2027-01-01T00:00:00\+08:00'\)/.test(src) && !/getFullYear|setFullYear|getMonth\(|getDate\(/.test(src), '正式時程是固定的一個時間點（不是每年、每天重複的規則），也不讀玩家裝置的日期')
    const mkEl = () => { const e = { classList: { toggle() { }, add() { }, remove() { } }, style: {}, setAttribute() { }, remove() { e.gone = true }, textContent: '', appendChild() { } }; let h = ''
        Object.defineProperty(e, 'innerHTML', { get: () => h, set(v) { h = v; e.firstChild = Object.assign(mkEl0(), { lastChild: mkEl0() }) } }); return e }
    const mkEl0 = () => ({ classList: { toggle() { }, add() { }, remove() { } }, textContent: '', innerHTML: '' })
    const mk = (host, opt = {}) => {
        const says = [], ss = {}, made = []
        const g = { window: {}, location: { hostname: host, search: opt.search || '' }, document: { hidden: false, head: { appendChild() { } }, body: { appendChild() { } }, createElement: () => { const e = mkEl(); made.push(e); return e } },
            sessionStorage: { getItem: (k) => ss[k] || null, setItem: (k, v) => { ss[k] = v } }, performance, console: { warn() { } }, setTimeout, clearTimeout, URLSearchParams, Date, Math }
        const E = { ctx: {}, FONT: 'serif', beta: !!opt.beta, state: opt.state || 'town', battle: () => false, say: (t) => says.push(t), audio: () => ({ ac: null, master: null }), vol: () => 0, quiet: () => false, lvl: () => 0, lite: () => false, touch: () => false, scnGlow() { },
            acct: () => !!opt.acct, rpc: (fn) => { E.calls = (E.calls | 0) + 1; return opt.rpc ? opt.rpc(fn) : Promise.reject(new Error('404')) }, noFn: () => true }
        new Function(...Object.keys(g), src)(...Object.values(g))
        return { M: g.window.OL_NYE(E), says, E, made }
    }
    const at = (X, d) => X.M.sync(REAL + d * 1000 - Date.now()) // 把「伺服器時間」調到午夜前後 d 秒
    const DN = () => ({ n: 0, mul: [255, 255, 255], day: 1 })
    {
        const X = mk('play.oldland.tw'), M = X.M
        ok(M.REAL === REAL && !M.TESTABLE, '正式站：午夜＝2027/01/01 00:00（台灣），不能預演')
        at(X, -700); await wait(1150); ok(X.says.length === 0 && !X.made.length, '23:48：什麼都還沒發生', X.says)
        let d = DN(); M.dn(d); ok(d.n === 0 && d.day === 1 && !M.clear(), '23:48：天色照原本的日夜')
        at(X, -598); await wait(1150); ok(X.says.length === 1 && X.says[0].startsWith('【跨年活動】冒險者們，2026 年即將結束'), '23:50：第一次公告', X.says)
        await wait(1100); ok(X.says.length === 1, '同一則不會重複')
        at(X, -299); d = DN(); M.dn(d); ok(d.n > 0 && d.n < 0.1, '23:55 剛過：開始慢慢入夜（不是突然變黑）', d)
        at(X, -200); d = DN(); M.dn(d); ok(d.n === 1 && d.mul.join() === '64,78,138' && d.day === 0 && M.clear(), '23:56：固定在晴朗的深夜（雲影、飄雪停下）', d)
        d = { n: 0.4, mul: [236, 170, 140], day: 0.1 }; M.dn(d); ok(d.n === 1 && d.mul.join() === '64,78,138', '不管原本輪到什麼時段，結果都一樣（日夜循環暫停）', d)
        at(X, -118); await wait(1150); ok(X.says.length === 2 && X.says[1].includes('只剩下 2 分鐘'), '23:58：第二次公告', X.says)
        at(X, -30); await wait(1150); ok(X.made.length >= 1, '23:59：倒數介面出現'); ok(X.says.length === 2, '倒數期間沒有多餘的公告')
        at(X, 1); await wait(1150); ok(X.says.length === 3 && X.says[2].startsWith('【新年快樂】'), '00:00：新年公告', X.says)
        at(X, 200); d = DN(); M.dn(d); ok(d.n === 1, '00:03：還是夜晚'); at(X, 312); d = DN(); M.dn(d); ok(d.n > 0 && d.n < 1, '00:05 剛過：天色慢慢還回去', d)
        at(X, 326); d = DN(); M.dn(d); ok(d.n === 0 && d.day === 1 && !M.clear(), '00:05:26：完全恢復原本的日夜')
        at(X, -30); ok(M.lit() === 1, '23:59:30：村裡的燈還亮著'); at(X, -8); ok(M.lit() > 0.4 && M.lit() < 0.6, '最後 10 秒：燈漸漸暗下'); at(X, -5); ok(M.lit() === 0, '倒數 5 秒：全村熄燈'); at(X, 60); ok(M.lit() === 0, '煙火期間：保持熄燈（減少光害）'); at(X, 125); ok(M.lit() > 0.4 && M.lit() < 0.6, '煙火結束：燈漸漸亮回來'); at(X, 131); ok(M.lit() === 1, '00:02:11：燈全亮')
        at(X, 331); await wait(1150); ok(M.N.dead && !M.N.timer && M.F.x === null && X.made.every((e) => e.gone), '00:05:30：計時器、粒子、畫面元素全部清除，這一頁不再動作')
        at(X, -30); await wait(1200); d = DN(); M.dn(d); ok(X.says.length === 3 && d.n === 0, '清除之後即使時間被調回去也不會再演一次（一次性）')
    }
    {
        const X = mk('play.oldland.tw'); at(X, -100); await wait(1150); ok(X.says.length === 1 && X.says[0].includes('只剩下 2 分鐘'), '23:58 之後才登入：只看到當下那一則公告，直接接上進度', X.says)
        const Y = mk('play.oldland.tw'); at(Y, 60); await wait(1150); ok(Y.says.length === 1 && Y.says[0].startsWith('【新年快樂】'), '煙火中途登入：看到新年公告'); ok(Y.M.N.phase === '', '倒數大字不補放')
        const Z = mk('play.oldland.tw'); at(Z, 150); await wait(1150); ok(Z.says.length === 0, '煙火結束後才登入：不再公告')
        const B = mk('play.oldland.tw', { state: 'menu' }); at(B, -30); await wait(1150); ok(B.says.length === 0 && !B.made.length, '登入畫面：不顯示倒數與公告')
    }
    {
        const X = mk('play.oldland.tw', { acct: true, rpc: () => Promise.resolve({ ok: true, off: true, now: Date.now() }) }); at(X, -598); await wait(1300); await wait(1100)
        ok(X.M.N.dead && X.E.calls === 1, '取消開關打開：問一次，之後這一頁完全不演出', { dead: X.M.N.dead, calls: X.E.calls }); at(X, -30); await wait(1100); ok(!X.made.length, '取消後沒有倒數')
        const Y = mk('play.oldland.tw', { acct: true }); at(Y, -598); await wait(1300); ok(Y.says.length === 1 && Y.M.N.asked === 3, '伺服器沒有這個函式（沒套更新檔）：照常演出，不再問', Y.M.N.asked)
        const Z = mk('play.oldland.tw', { acct: true, rpc: () => Promise.resolve({ ok: true, off: false, test: Date.now() + 5000, now: Date.now() }) }); at(Z, -700); await wait(1300)
        ok(Z.M.rel() < -600, '正式站：伺服器就算帶了預演時間也不採用', Z.M.rel())
    }
    {
        const save = Date.now; let X
        try { Date.now = () => REAL + 86400000 * 2; X = mk('play.oldland.tw') } finally { Date.now = save }
        ok(X.M.dead === true, '活動過了一天以上才開頁：模組不啟動（沒有計時器）')
        const L = mk('localhost', { search: '?nye=40' }); await wait(50); ok(L.M.TESTABLE && Math.abs(L.M.rel() + 40) < 2, '本機：?nye=40＝40 秒後是午夜', L.M.rel())
        const Bt = mk('5432123-ctrl.github.io', { beta: true, acct: true, rpc: () => Promise.resolve({ ok: true, off: false, test: Date.now() + 20000, now: Date.now() }) }); await wait(1200)
        ok(Bt.M.TESTABLE && Math.abs(Bt.M.rel() + 20) < 3, 'Beta 開發服：採用伺服器給的預演時間', Bt.M.rel())
    }
    { // 節目表
        const a = mk('play.oldland.tw').M.shells, b = mk('play.oldland.tw').M.shells
        ok(a.length === b.length && a.every((s, i) => s.t === b[i].t && s.x === b[i].x && s.ty === b[i].ty && s.c === b[i].c && s.z === b[i].z), `節目表每個人算出來都一樣（${a.length} 發）`)
        const seg = (x, y) => a.filter((s) => s.t >= x && s.t < y), G = 0, W = 4
        ok(a.every((s) => s.t >= 0 && s.t <= 120) && Math.max(...a.map((s) => s.t)) > 118, '全長 120 秒：第一發在午夜那一刻爆開，最後一發在 119 秒', [Math.min(...a.map((s) => s.t)), Math.max(...a.map((s) => s.t))])
        ok(seg(0, 15).length >= 10 && seg(0, 15).every((s) => s.c === G), '0～15 秒：全部金色', seg(0, 15).length)
        const mid = new Set(seg(15, 45).map((s) => s.c)); ok(mid.size === 5 && seg(15, 45).length >= 30, '15～45 秒：金、紅、藍、紫、白都有', [...mid])
        const big = seg(45, 75); ok(big.filter((s) => s.ty === 'double' || s.ty === 'triple').length >= 12 && big.filter((s) => s.z >= 0.95).length >= 12, '45～75 秒：大型、多層爆炸', big.length)
        const r1 = seg(75, 85).filter((s) => s.ty !== 'comet').length, r2 = seg(90, 100).filter((s) => s.ty !== 'comet').length; ok(r2 > r1 * 1.8, '75～100 秒：越來越快', [r1, r2])
        const fin = seg(100, 121); ok(fin.length >= 80 && fin.every((s) => s.c === G || s.c === W) && fin.length / 20 > seg(15, 45).length / 30 * 3, '100～120 秒：大量金色與白色齊射', fin.length)
        ok(new Set(a.map((s) => s.ty)).size >= 10 && new Set(a.map((s) => Math.round(s.z * 10))).size >= 8, '形狀與大小都有變化', [...new Set(a.map((s) => s.ty))])
        const gaps = []; for (let i = 1; i < a.length; i++) gaps.push(+(a[i].t - a[i - 1].t).toFixed(2)); ok(new Set(gaps).size > 60, '施放間隔不是固定的')
    }
}
console.log(bad ? `\n${bad} 項失敗（共 ${n} 項）` : `\n全部通過（${n} 項）`)
process.exit(bad ? 1 : 0)
