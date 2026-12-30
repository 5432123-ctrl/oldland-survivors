// 裝備視窗的能力收合、寵物切換介面、稱號管理與「對外顯示」開關（2026-12-30）。
//   node tools/test-gear-panels.mjs [--db]（只跑伺服器）[--shots 資料夾]      埠 54630／5630／9630，只連本機
// 伺服器（PGlite＋schema.sql）：開關只影響自己、兩站分開、關閉後不發憑證也核對不過（稱號收藏與王者稱號）、查看角色、權限、重置範圍、操作權、舊頁面會呼叫的函式。
// 頁面（真正的遊戲頁＋同一份資料庫）：預設收合與記住、寵物出戰／收回／失敗／連點、稱號使用／取下／對外顯示、自己送出的封包、別人的稱號真的向伺服器核對；五種畫面大小不超出。
// 沒涵蓋：實體手機、兩台裝置經過真正的中繼站。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
const argv = process.argv.slice(2), SHOTS = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : ''
let bad = 0, n = 0; const ok = (v, t, x) => { n++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const PREP = [`insert into public.game_config (k, v) values ('spec', '{"key":"k-test"}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v`,
    `update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"all"}') where k = 'titles'`, `update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}') where k in ('pvp', 'xmas')`]

// ── 一、伺服器
{
    const { db, rpc, user } = await (await import('./pg-mock.mjs')).boot(), q1 = async (s, a) => (await db.query(s, a)).rows[0]
    for (const s of PREP) await db.query(s)
    await db.query(`insert into public.game_config (k, v) values ('peek', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = excluded.v`)
    const mk = async (name) => { const u = await user(name + '@example.test'), d = { sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') }; await rpc(u, 'account_bootstrap', {}, 'prod.382.1', d.sid, d.ctx); await db.query(`update public.profiles set name = $2 where id = $1`, [u, name]); await rpc(u, 'save_put', { p_data: { ep: 1, gold: 0, cls: 'knight', bag: Array(48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {} }, p_rev: 0 }, 'prod.382.1', d.sid, d.ctx); return { u, d, name } }
    const call = async (U, fn, a = {}, ch = 'prod.382.1', d = U.d) => { const r = await rpc(U.u, fn, a, ch, d.sid, d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
    const A = await mk('Ta'), B = await mk('Tb'), env = (await call(A, 'title_list')).on
    ok(env === true, '稱號開放'); for (const [c, d] of [['pvp1', 7], ['pvp5', 0]]) await db.query(`select public._title_grant($1, 'prod', $2, $3, '測試來源', 'r-' || $2)`, [A.u, c, d])
    await db.query(`insert into public.rank_board (b, user_id, gen, rk, ord, cls, st, lv, name) select 'all', $1, 7, 1, 1, 'knight', 1, 50, 'Ta'`, [A.u]); await db.query(`insert into public.rank_meta (id, at, tried, gen) values (1, now(), now(), 7) on conflict (id) do update set at = now(), tried = now(), gen = 7`)
    let r = await call(A, 'title_list'); ok(r.show === true && r.own.length === 2 && r.wear === null, '沒切換過：預設對外顯示', r)
    await call(A, 'title_wear', { p_code: 'pvp1' }); const tk = await call(A, 'title_tok'), kt = await call(A, 'rank_title_tok', { p_nid: 'abc' })
    const show = async (ch) => (await call(B, 'title_show_ok', { p_q: [['Ta', 'pvp1', tk.tok]] }, ch))[0], king = async () => (await call(B, 'rank_title_ok', { p_q: [['Ta', 'abc', kt.tok]] }))[0]
    ok(await show() === true && JSON.stringify(await king()) === '["all"]' && (await call(B, 'char_view', { p_name: 'Ta' })).th === false, '開啟：別人核對得到稱號與王者稱號')
    r = await call(A, 'title_show_set', { p_on: false }); ok(r.ok && r.show === false, '關閉對外顯示', r)
    ok(await show() === false && await king() === null, '關閉：手上還有舊憑證也核對不過（兩種稱號都是）')
    r = [await call(A, 'title_tok'), await call(A, 'rank_title_tok', { p_nid: 'abc' })]; ok(r[0].c === 'pvp1' && !r[0].tok && r[1].ok && r[1].bs[0] === 'all' && !r[1].tok, '關閉：不再發憑證，但知道自己用的是哪一個', r)
    r = await call(A, 'title_list'); ok(r.show === false && r.wear === 'pvp1' && r.own.length === 2, '關閉：使用中的稱號與收藏不變', r)
    r = await call(B, 'char_view', { p_name: 'Ta' }); ok(r.th === true && r.rk.all === 1, '查看角色：頭銜標記為不顯示，名次照常', { th: r.th, rk: r.rk })
    r = await call(A, 'title_wear', { p_code: 'pvp5' }); ok(r.ok && (await call(A, 'title_list')).show === false, '關閉時切換稱號：成功，開關不變')
    await call(A, 'title_wear', { p_code: 'pvp1' }); ok((await call(B, 'title_list')).show === true && (await q1(`select count(*)::int c from public.title_pref where user_id = $1`, [B.u])).c === 0, '別人的開關不受影響')
    ok((await q1(`select public._title_shown($1, 'beta') s`, [A.u])).s === true, '兩站各記各的')
    r = await call(A, 'title_list', {}, 'prod.382.1', { sid: crypto.randomUUID(), ctx: 'zz.zz.zz' }); ok(r.show === false, '換裝置登入：設定還在')
    await call(A, 'title_show_set', { p_on: true }); ok(await show() === true && JSON.stringify(await king()) === '["all"]', '再打開：恢復')
    r = await call(A, 'title_show_set', { p_on: null }); ok(r.reason === 'bad', '沒有給開或關：拒絕', r)
    ok((await rpc(null, 'title_show_set', { p_on: false })).status !== 200 && !(await q1(`select has_function_privilege('authenticated', 'public._title_shown(uuid, text)', 'execute') x`)).x && !(await q1(`select has_table_privilege('authenticated', 'public.title_pref', 'select') x`)).x, '沒登入不能用；內部函式與資料表不對外')
    await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = 'titles'`); await call(A, 'title_show_set', { p_on: false }); r = await call(A, 'title_list'); ok(r.on === false && r.show === false && await king() === null, '稱號收藏關閉時：王者稱號仍可以切換對外顯示', r); await call(A, 'title_show_set', { p_on: true })
    r = await q1(`select public._season_scope() s`); ok(JSON.stringify(r.s).includes('"title_pref"'), '重置範圍：已登記', r.s)
    for (const s of ['schema.sql']) await db.exec(fs.readFileSync(new URL('../supabase/' + s, import.meta.url), 'utf8')); ok((await call(A, 'title_list')).ok, 'schema.sql 可以重複套用')
    await db.query(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = excluded.v`)
    await call(A, 'seat_claim', {}); r = await call(A, 'title_show_set', { p_on: false }, 'prod.382.1', { sid: crypto.randomUUID(), ctx: 'other.tab.xx' }); ok(r.hint === 'moved' || /moved/.test(JSON.stringify(r)), '單一操作權：另一台裝置不能改', r)
    await db.close()
}
if (argv.includes('--db')) { console.log(`\n${n - bad}/${n} 通過`); process.exit(bad ? 1 : 0) }

// ── 二、頁面
const { evaluate } = await import('./cdp.mjs'), { boot, sleep } = await import('./page-boot.mjs')
let P
try {
    const db = 54630, SQL = async (q) => { const r = await fetch(`http://localhost:${db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }), j = await r.json(); if (!r.ok) throw new Error(j.message + '\n' + q.slice(0, 160)); return j }
    P = await boot({ ports: { db, web: 5630, cdp: 9630 }, limit: 280000, wait: 60000, touch: true, w: 1280, h: 720, name: '收藏家', before: async () => { for (const s of PREP) await SQL(s) } })
    const e = (x) => evaluate(P.c, x), { until } = P, vp = async (w, h) => { await P.c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 900 }); await sleep(600) }
    const shot = async (nm) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, nm + '.png'), Buffer.from((await P.c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')) }
    const out = (s) => `(() => { const a = document.querySelector('${s}'); if (!a) return '沒有這個元素'; const r = a.getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 ? '' : [r.left, r.top, r.right, r.bottom, innerWidth, innerHeight].map(Math.round).join() })()`
    const vis = (s) => `(() => { const a = document.querySelector('${s}'); return !!a && a.getClientRects().length > 0 })()`, txt = (s) => e(`(document.querySelector('${s}') || {}).innerText || ''`), click = (s) => e(`(document.querySelector('${s}').click(), 1)`)
    await e(`(() => { window.__err = []; addEventListener('error', (x) => __err.push(x.message)); addEventListener('unhandledrejection', (x) => __err.push(String(x.reason && x.reason.message || x.reason))); const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((x) => x.remove())
        window.__rpc = []; window.__cut = ''; const f = window.fetch; window.fetch = function (u) { const m = /rpc\\/(\\w+)/.exec(String(u && u.url || u)); if (m) { __rpc.push(m[1]); if (m[1] === __cut) return Promise.reject(new TypeError('Failed to fetch')) } return f.apply(this, arguments) }; return 1 })()`)
    const cnt = (f) => e(`window.__rpc.filter((x) => x === '${f}').length`)
    // 裝備視窗：預設收合、沒有寵物、沒有稱號
    await vp(1280, 720); await click('#btnEquip'); await sleep(500)
    let t = await txt('#equipWin'); ok(!await e(vis('#eqStats')) && /能力/.test(t) && /生命\d+/.test(t.replace(/\s/g, '')) && /攻擊/.test(t) && /防禦/.test(t) && !/拾取範圍/.test(t), '能力預設收合，留一行生命、攻擊、防禦', t)
    ok(await e(vis('#eqTitle')) && !await e(vis('#eqPet')), '有稱號入口（競技場關閉中）；沒有寵物時不顯示寵物按鈕'); await shot('pc-1-new')
    await click('#eqTitle'); await sleep(900); ok(/還沒有稱號/.test(await txt('#arena')) && !/競技場/.test(await txt('#arena')) && !await e(vis('#arena [data-show]')), '還沒有稱號：說明清楚，不出現開關'); await e('window.__game.PVP.close()')
    for (const [w, h] of [[1280, 720], [390, 844], [360, 740], [844, 390]]) { await vp(w, h); await sleep(250); const z = await e(`(() => { const b = document.querySelector('#eqStatBtn'), s = b.querySelector('span'), i = b.querySelector('i'), was = s.innerHTML, m = () => { const a = s.getBoundingClientRect(), c = i.getBoundingClientRect(); return s.scrollWidth <= s.clientWidth + 1 && (a.right <= c.left + 1 || a.top >= c.bottom - 3) }, r1 = m(); [...s.querySelectorAll('u')].forEach((u, k) => { u.textContent = ['1234', '456', '123'][k] }); const r2 = m(); s.innerHTML = was; return [r1, r2, s.textContent] })()`); ok(z[0] && z[1] && !/\./.test(z[2]), `收合的能力摘要 ${w}×${h}：和「展開」不重疊、數字取整數（大數值也放得下）`, z) } await vp(1280, 720); await sleep(250)
    await click('#eqStatBtn'); await sleep(200); ok(await e(vis('#eqStats')) && /拾取範圍/.test(await txt('#eqStats')) && await e(`localStorage.getItem('ol_eqst')`) === '1', '展開：看得到全部能力，並記在這台裝置'); await shot('pc-2-open')
    await click('#eqStatBtn'); ok(!await e(vis('#eqStats')) && await e(`localStorage.getItem('ol_eqst')`) === '0', '再按一次收合')
    // 給資料：兩隻寵物、三個稱號（一個到期）、勇者榜第一名、另一位玩家
    const me = (await SQL(`select id from public.profiles where name = '收藏家'`))[0].id
    await SQL(`insert into public.pets (user_id, env, k, src) values ('${me}', 'prod', 'xp_snow', 'xmas'), ('${me}', 'prod', 'xp_star', 'xmas')`); await SQL(`insert into public.xmas_acct (user_id, env, box) values ('${me}', 'prod', 1) on conflict (user_id, env) do update set box = 1`)
    for (const [c, d] of [['pvp1', 7], ['pvp5', 0], ['pvp3', 7]]) await SQL(`select public._title_grant('${me}', 'prod', '${c}', ${d}, '測試來源', 'r${c}')`); await SQL(`update public.title_owned set exp_at = now() - interval '1 day' where code = 'pvp3'`)
    const ot = (await SQL(`insert into auth.users (email) values ('ot@example.test') returning id`))[0].id
    await SQL(`insert into public.profiles (id, name) values ('${ot}', '路過的人') on conflict (id) do update set name = excluded.name`); await SQL(`select public._title_grant('${ot}', 'prod', 'pvp2', 0, '測試', 'o1')`); await SQL(`insert into public.title_worn (user_id, env, code) values ('${ot}', 'prod', 'pvp2')`)
    // 寵物
    await e(`(async () => { await window.__game.XMAS.poll(true); return 1 })()`); await until(vis('#eqPet')); t = await txt('#eqPet'); ok(/寵物/.test(t) && /未出戰/.test(t) && /1/.test(t), '寵物按鈕：寫出目前沒有出戰、有 1 個寵物箱', t)
    await click('#eqPet'); await until(vis('#xms .xpets')); await sleep(900)
    const cards = () => e(`[...document.querySelectorAll('#xms .xpet')].map((b) => [b.dataset.pet, b.classList.contains('no'), b.classList.contains('use'), b.disabled, b.querySelector('.st').innerText, (b.querySelector('.tg') || {}).innerText])`)
    let c = await cards(); ok(c.map((x) => x[0]).join() === 'xp_snow,xp_star,xp_ginger,xp_deer' && !c[0][1] && !c[1][1] && c[2][1] && c[3][1] && c[2][3] && c[2][4] === '尚未獲得' && !c[2][5] && /已擁有/.test(c[0][4]), '已擁有的排前面，沒有的淡化、不能按、寫尚未獲得', c)
    ok(/沒有寵物出戰/.test(await txt('#xms .xpnow')) && /已擁有 2／4/.test(await txt('#xms')) && /打開就能得到一隻寵物/.test(await txt('#xms')), '最上面寫目前沒有出戰、擁有數量，並保留取得說明')
    let k0 = await cnt('pet_set'); await e(`(() => { const b = document.querySelector('#xms [data-pet="xp_star"]'); b.click(); window.__mid = [...document.querySelectorAll('#xms .xpet .tg')].map((x) => x.innerText).join() + '|' + [...document.querySelectorAll('#xms .xpet')].every((x) => x.disabled); for (let i = 0; i < 5; i++) document.querySelector('#xms [data-pet="xp_snow"]').click(); window.__game.XMAS.X; return 1 })()`)
    await until(`/聖夜星靈出戰了/.test(document.querySelector('#xms .xmsg').innerText)`); ok(/切換中/.test(await e('window.__mid')) && /true$/.test(await e('window.__mid')) && await cnt('pet_set') === k0 + 1, '切換中有回饋、其他按鈕停用，連點只送一次', [await e('window.__mid'), await cnt('pet_set') - k0])
    c = await cards(); ok(c[1][2] && c[1][4] === '★ 出戰中' && c[1][5] === '收回' && c.filter((x) => x[2]).length === 1 && c[0][0] === 'xp_snow' && /聖夜星靈/.test(await txt('#xms .xpnow')) && /聖夜星靈/.test(await txt('#eqPet')), '出戰中的只有一隻、標記明顯，位置不跳動；裝備視窗也更新', c); await shot('pc-3-pets')
    ok((await SQL(`select k from public.pet_use`))[0].k === 'xp_star', '伺服器記住出戰的寵物')
    await e(`(window.__cut = 'pet_set', document.querySelector('#xms .xpet[data-pet="xp_snow"]').click(), 1)`); await until(`/沒有完成/.test(document.querySelector('#xms .xmsg').innerText)`); c = await cards(); ok(c[1][2] && !c[0][3], '斷線：說明沒有完成，維持原本的寵物，可以再按', c); await e(`window.__cut = ''`)
    await click('#xms .xpnow [data-pet]'); await until(`/已收回/.test(document.querySelector('#xms .xmsg').innerText)`); ok((await SQL(`select k from public.pet_use`))[0].k === null && /未出戰/.test(await txt('#eqPet')), '一鍵收回')
    await click('#xms .xpet[data-pet="xp_snow"]'); await until(`/雪糰出戰了/.test(document.querySelector('#xms .xmsg').innerText)`)
    await SQL(`update public.game_config set v = jsonb_set(v, '{pet,odup}', '"new"') where k = 'xmas'`) // 固定抽到還沒有的寵物：預設規則約三分之一會抽到重複的，揭曉畫面就沒有「讓牠出戰」
    await click('#xms [data-a="box"]'); await until(vis('#xms .xrev [data-a="revuse"]')); await shot('pc-4-box'); const got = (await SQL(`select k from public.pets where k not in ('xp_snow', 'xp_star')`))[0].k
    await click('#xms .xrev [data-a="revuse"]'); await until(`/出戰了/.test(document.querySelector('#xms .xmsg').innerText)`); ok((await SQL(`select k from public.pet_use`))[0].k === got && /已擁有 3／4/.test(await txt('#xms')), '剛得到的寵物：揭曉畫面可以直接讓牠出戰'); ok(/收回/.test(await txt('#xms .xpnow')), '出戰的是新的那一隻')
    for (const [w, h, nm] of [[1920, 1080, 'fhd'], [1280, 720, 'pc'], [390, 844, 'port'], [844, 390, 'land']]) {
        await vp(w, h); const o = await e(out('#xms .xw')), z = await e(`[...document.querySelectorAll('#xms .xpet:not([disabled]), #xms .xpnow .btn')].map((b) => { const r = b.getBoundingClientRect(); return Math.round(Math.min(r.width, r.height)) }).sort((a, b) => a - b)[0]`), ov = await e(`[...document.querySelectorAll('#xms .xpet, #xms .xpnow')].some((b) => b.scrollWidth > b.clientWidth + 1)`)
        ok(o === '' && z >= 40 && !ov, `寵物視窗 ${w}×${h}：沒有超出、按鈕夠大`, [o, z, ov]); await shot('pets-' + nm)
    }
    await e('window.__game.XMAS.close()'); await vp(1280, 720)
    // 稱號
    await SQL(`insert into public.rank_board (b, user_id, gen, rk, ord, cls, st, lv, name) values ('all', '${me}', 9, 1, 1, 'knight', 1, 50, '收藏家'), ('knight', '${me}', 9, 1, 1, 'knight', 1, 50, '收藏家')`); await SQL(`insert into public.rank_meta (id, at, tried, gen) values (1, now(), now(), 9) on conflict (id) do update set at = now(), tried = now(), gen = 9`)
    await e(`(async () => { const g = window.__game; g.RK.d = await window.OLAccount.rpc('rank_get', {}); g.RK.t = performance.now(); g.ttSync(); g.TT.tokT = -1e9; return 1 })()`); await until(`!!window.__game.TT.tok`, 15000)
    await click('#eqTitle'); await until(`/百戰勇者/.test((document.querySelector('#arena') || {}).innerText || '')`); t = await txt('#arena'); ok(/奧蘭德戰神/.test(t) && /榮耀鬥士/.test(t) && /已到期/.test(t) && /永久/.test(t) && /奧蘭德霸主/.test(t) && !/不敗戰將|競技精英/.test(t), '列出已取得的（含到期、王者稱號），沒有的不列', t)
    ok(await e(`[...document.querySelectorAll('#arena .artt')].pop().innerText.includes('已到期') && !document.querySelector('#arena .artt.dead [data-wear]')`), '到期的排最後、不能使用')
    k0 = await cnt('title_wear'); await e(`(() => { const b = document.querySelector('#arena [data-wear="pvp1"]'); b.click(); window.__mid = document.querySelector('#arena').innerText; for (let i = 0; i < 4; i++) document.querySelector('#arena [data-wear="pvp5"]').click(); return 1 })()`); await until(`/已使用/.test(document.querySelector('#arena .armsg').innerText)`)
    ok(/切換中/.test(await e('window.__mid')) && await cnt('title_wear') === k0 + 1 && (await SQL(`select code from public.title_worn where user_id = '${me}'`))[0].code === 'pvp1', '使用稱號：切換中有回饋、連點只送一次'); ok(/奧蘭德戰神/.test(await txt('#eqTitle')), '裝備視窗的入口寫出目前的稱號', await txt('#eqTitle'))
    // 自己送出的封包（a[25] 王者稱號憑證、a[30] 稱號）
    await e(`(() => { const g = window.__game; window.__out = []; try { g.NET.c && g.NET.c.close() } catch (_) { } g.NET.c = { online: true, conn: 7, pub: (s, m) => (__out.push(String(m)), true), close() { }, sub() { }, unsub() { }, wake() { } }; return 1 })()`)
    const last = `(() => { const l = (window.__out || []).filter((m) => /^[CN]\\d+\\[/.test(m)).pop(); return l ? JSON.parse(l.replace(/^[CN]\\d+/, '')) : null })()`
    await until(`(() => { const a = ${last}; return !!a && a[30] === 'pvp1' && /^[0-9a-f]{16}$/.test(a[31]) && /^[0-9a-f]{16}$/.test(a[25]) })()`, 15000); ok(true, '開啟時：送出稱號與王者稱號的憑證'); await shot('pc-5-titles')
    await click('#arena [data-show="0"]'); await until(`/不對外顯示/.test(document.querySelector('#arena .armsg').innerText)`); await until(`(() => { const a = ${last}; return !!a && !a[30] && !a[31] && !a[25] })()`, 15000); ok((await SQL(`select shown from public.title_pref`))[0].shown === false, '關閉：伺服器記住，封包立刻不再帶任何稱號')
    t = await txt('#arena'); ok(/已關閉：只有你自己看得到/.test(t) && /使用中/.test(t) && /隱藏中/.test(await txt('#eqTitle')), '關閉：自己仍在使用，看得出沒有對外顯示', t); await shot('pc-6-titles-hid')
    for (const [w, h, nm] of [[1920, 1080, 'fhd'], [1280, 720, 'pc'], [390, 844, 'port'], [844, 390, 'land']]) { await vp(w, h); const o = await e(out('#arena .aw')), z = await e(`[...document.querySelectorAll('#arena [data-wear], #arena [data-show]')].map((b) => Math.round(b.getBoundingClientRect().height)).sort((a, b) => a - b)[0]`), ov = await e(`[...document.querySelectorAll('#arena .artt, #arena .arsw')].some((b) => b.scrollWidth > b.clientWidth + 1)`); ok(o === '' && z >= 38 && !ov, `稱號視窗 ${w}×${h}：沒有超出、按鈕夠大`, [o, z, ov]); await shot('titles-' + nm) }
    await e('window.__game.PVP.close()')
    for (const [w, h, nm] of [[1920, 1080, 'fhd'], [1280, 720, 'pc'], [390, 844, 'port'], [844, 390, 'land']]) for (const op of [0, 1]) {
        await vp(w, h); if (await e(vis('#eqStats')) !== !!op) await click('#eqStatBtn'); await sleep(300); const o = await e(out('#equipWin')), z = await e(`['#eqTitle', '#eqPet', '#eqStatBtn'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().height))`), ov = await e(`document.querySelector('#eqStatBtn').scrollWidth > document.querySelector('#eqStatBtn').clientWidth + 1`)
        const x = await e(`(() => { const r = document.querySelector('#equipWin .wx').getBoundingClientRect(); return [[r.left + 3, r.top + r.height / 2], [r.left + r.width / 2, r.top + r.height / 2], [r.right - 3, r.top + r.height / 2]].every((p) => !!document.elementFromPoint(...p).closest('#equipWin .wx')) })()`); ok(o === '' && z[0] >= 36 && z[1] >= 36 && !ov && x, `裝備視窗 ${w}×${h}（${op ? '展開' : '收合'}）：沒有超出、入口按得到`, [o, z, ov, x]); await shot('equip-' + nm + (op ? '-open' : ''))
    }
    await vp(1280, 720); await click('#eqStatBtn'); await click('#btnEquip'); await sleep(600); await shot('town-hid')
    // 重新整理之後：開關從伺服器讀回來
    await e('window.__old = 1'); await P.c.send('Page.reload', {}); await until(`!window.__old && !!window.__game && window.__game.ACCT.ready && !!document.querySelector('#lgGo:not([disabled])')`); await e(`(window.__err = [], window.__game.lgEnter(), 1)`); await until(`window.__game.gstate === 'town'`); await until(`window.__game.PVP.hid()`, 20000); ok(true, '重新進遊戲：仍然是關閉')
    await e(`(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((x) => x.remove()); return 1 })()`); await e('window.__game.PVP.openTitles()'); await until(vis('#arena [data-show="1"]')); await click('#arena [data-show="1"]'); await until(`/其他勇者看得到你的稱號了/.test(document.querySelector('#arena .armsg').innerText)`); ok(!await e('window.__game.PVP.hid()') && await e('!!window.__game.PVP.T.tok'), '再打開：恢復並重新取得憑證')
    // 看別人：真的向伺服器核對；對方關閉後新的核對不過，再打開後會重問
    const tok = (await SQL(`select public._title_tok('prod', '路過的人', 'pvp2', (now() at time zone 'utc')::date) t`))[0].t, seen = `(async () => { const V = window.__game.PVP, o = { name: '路過的人', ttl: '' }, a = []; a[30] = 'pvp2'; a[31] = '${tok}'; V.seen(o, a); await V.seenTick(); await new Promise((r) => setTimeout(r, 400)); V.seen(o, a); return o.ttl })()`
    ok(await e(seen) === 'pvp2', '別人開啟時：核對通過，看得到'); await SQL(`insert into public.title_pref (user_id, env, shown) values ('${ot}', 'prod', false)`); await e(`(window.__game.PVP.T.seen.clear(), 1)`); ok(await e(seen) === '', '別人關閉後：同一張憑證核對不過，看不到')
    await SQL(`update public.title_pref set shown = true where user_id = '${ot}'`); await e(`(() => { const f = performance.now.bind(performance); performance.now = () => f() + 61000; return 1 })()`); await e(seen); ok(await e(seen) === 'pvp2', '別人再打開：過一分鐘會重問，恢復顯示')
    // 真正的順序：名片先到（還不知道名字）→ 名字後來才向伺服器查到。名片不會再送一次，稱號仍要出現
    await SQL(`insert into public.voice_ids (user_id, vid) values ('${ot}', 'v0123456789abcde') on conflict (user_id) do nothing`); await SQL(`insert into public.chat_keys (kid, user_id, env, nid, pub, exp) values ('kfedcba987654321', '${ot}', 'prod', 'zzpeer', '${'A'.repeat(87)}', now() + interval '1 hour')`)
    await e(`(() => { const a = [900, 780, 4, 0, 0, '', 0, 0, 0, 0, 0, 0, 0, 0, '', '', 1, 0, '', 0, 0, '', 0, '', 0, '', 'kfedcba987654321', 5, 0, '', 'pvp2', '${tok}']; window.__game.netMsg('p/zzpeer', new TextEncoder().encode('C1' + JSON.stringify(a))); return 1 })()`)
    ok(await e(`window.__game.NET.others.get('zzpeer').name === undefined && !window.__game.NET.others.get('zzpeer').ttl`), '名片剛到、還沒查到名字：先不顯示稱號'); await until(`(window.__game.NET.others.get('zzpeer') || {}).name === '路過的人'`, 20000); await until(`(window.__game.NET.others.get('zzpeer') || {}).ttl === 'pvp2'`, 10000); ok(true, '查到名字後：不必等下一張名片就看得到稱號')
    await e('window.__game.PVP.close()'); await sleep(1500); await shot('town-shown'); const er = await e('window.__err'); ok(!(er || []).length, '沒有程式錯誤', er)
} catch (x) { console.log('✗', x.stack); bad++; n++ } finally { if (P) { await Promise.race([P.c.send('Browser.close').catch(() => { }), sleep(3000)]); P.kill() } }
console.log(`\n${n - bad}/${n} 通過`); process.exit(bad ? 1 : 0)
