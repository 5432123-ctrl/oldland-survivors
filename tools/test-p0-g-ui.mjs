// 封測獎勵領取畫面、寵物獨立入口、活動下架後的村莊（P0-18、P0-20）的真流程畫面測試：真正的遊戲頁＋PGlite（正式的 SQL）＋cfg-g.sql，只連 localhost。
//   node tools/test-p0-g-ui.mjs [--shots 資料夾] [--only pc|m]      埠 54460～54465
// 第一輪桌機：封測玩家用 Google 登入 → 建立角色 → 自動發放與領取畫面 → 寵物視窗 → 開箱。第二輪手機：訪客先建立角色、之後才綁定 → 進城補發。
// 沒涵蓋：真的手機、真的 Google 登入（用本機後台模擬）。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep, ROOT } from './page-boot.mjs'
const argv = process.argv.slice(2), SHOTS = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : ''
const ONLY = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : '' // pc｜m：只跑一輪
let bad = 0, n = 0; const ok = (v, t, x) => { n++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const cfgG = fs.readFileSync(path.join(ROOT, 'supabase/launch/cfg-g.sql'), 'utf8').replace(/\r\n/g, '\n')
// 公開測試服重置之後的樣子：世代 2、名單在、cfg-g 套用、稱號開放、有人放過世界 BOSS 場次
const prep = (roster) => async (port) => {
    const SQL = async (q) => { const r = await fetch(`http://localhost:${port}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }), j = await r.json(); if (!r.ok) throw new Error(j.message + '\n' + q.slice(0, 200)); return j }
    await SQL(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`)
    await SQL(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k in ('xmas', 'wb', 'pvp', 'stall', 'titles')`)
    await SQL(`update public.game_config set v = '2' where k = 'epoch'`); await SQL(roster)
    await SQL('do $w$ begin execute $q$' + cfgG.replace(/^(begin|commit);$/gm, '').replace(/^select (set_config|public\._arena_close)/gm, (m) => m) + '$q$; end $w$').catch(async () => { for (const s of split(cfgG)) await SQL(s) })
    globalThis.SQL = SQL
}
// 一段一段送（本機後台一次只能執行一個語句）
const split = (t) => { const out = []; let cur = '', d = false; for (const l of t.split('\n')) { if (!d && /^\s*--/.test(l)) continue; if ((l.match(/\$\$/g) || []).length % 2) d = !d; cur += l + '\n'; if (!d && /;\s*(--.*)?$/.test(l)) { const s = cur.trim().replace(/;\s*(--.*)?$/, ''); if (s && !/^(begin|commit)$/.test(s)) out.push(s); cur = '' } } return out }
const vis = (s) => `(() => { const e = document.querySelector('${s}'); return !!e && e.getClientRects().length > 0 })()`
const inside = (s) => `(() => { const r = document.querySelector('${s}').getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 ? '' : [r.left, r.top, r.right, r.bottom, innerWidth, innerHeight].map(Math.round).join() })()`
async function round(o, fn) {
    let P
    try {
        P = await boot({ wait: 90000, ...o }); const e = (x) => evaluate(P.c, x)
        const vp = async (w, h) => { await P.c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 900 }); await sleep(700) }
        const shot = async (nm) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, nm + '.png'), Buffer.from((await P.c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')) }
        await e(`(() => { window.__err = []; addEventListener('error', (x) => __err.push(x.message)); addEventListener('unhandledrejection', (x) => __err.push(String(x.reason && x.reason.message || x.reason))); return 1 })()`)
        await fn({ ...P, e, vp, shot }); const er = await e('window.__err'); ok(!(er || []).length, '沒有程式錯誤', er)
    } catch (x) { console.log('✗', x.stack); bad++ } finally { if (P) { await Promise.race([P.c.send('Browser.close').catch(() => { }), sleep(3000)]); P.kill() } await sleep(1200) }
}
const quietDown = `(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove()); return 1 })()`
// 下架的入口都不見
async function townGone({ e, shot }, tag) {
    const g = await e(`(() => { const g = window.__game; return { arena: !!(g.PVP && g.PVP.show()), npc: g.NPCS.filter((x) => (x.id === 'arena' || x.id === 'santa') && x.on()).map((x) => x.id), wb: !!(g.WBOSS && g.WBOSS.W.info && g.WBOSS.W.info.on), chip: ${vis('#wbChip')}, card: ${vis('#wbCard')}, txt: document.body.innerText.match(/血月|世界 ?BOSS|競技場|黑化聖誕/g) } })()`)
    ok(!g.arena && !g.npc.length, `${tag}：村莊沒有競技場管理員和聖誕老人`, g); ok(!g.wb && !g.chip && !g.card && !g.txt, `${tag}：沒有世界 BOSS 徽章與預告卡、畫面上沒有相關文字`, g)
    await e(`(() => { const g = window.__game; const h = g.H || g.hero || null; if (h) { h.x = 1440; h.y = 900 } return !!h })()`); await sleep(1200); await shot(tag + '-town-plaza')
}

const port1 = { db: 54460, web: 54461, cdp: 54462 }, port2 = { db: 54463, web: 54464, cdp: 54465 }
if (ONLY !== 'm') await round({ ports: port1, limit: 600000, name: '封測老兵', signIn: `(window.OLAccount.signIn(), 1)`,
    before: async (p) => { await prep(`insert into public.cbt_roster (user_id, email, google, role, days, pets, boxes) values (gen_random_uuid(), 'vet@example.com', true, 'player', 4, '{xp_deer,xp_ginger}', 2)`)(p); await fetch(`http://localhost:${p}/__email?email=vet@example.com`) } }, async (P) => {
    const { e, vp, shot, until } = P; await vp(1280, 720); const own = (await SQL(`select (select string_agg(k, ',' order by k) from public.pets) p, (select box from public.xmas_acct) b, (select xmas_at is not null from public.cbt_roster) m`))[0]
    ok(own.p === 'xp_deer,xp_ginger' && own.b === 2 && own.m, '桌機：建立角色後伺服器已經自動發放', own)
    ok(!await e(vis('#cbtrw')) || await e(`!window.__game.Q.dlg`), '新手引導的對話中不跳出'); await e(quietDown); await until(vis('#cbtrw'))
    const t = await e(`document.querySelector('#cbtrw').innerText`); ok(await e(`window.__game.CBTRW.R.art.need >= 2 && window.__game.CBTRW.R.art.n >= window.__game.CBTRW.R.art.need`), '圖都載好了才跳出'); ok(/封測獎勵/.test(t) && /聖誕寵物箱/.test(t) && /×2/.test(t) && /封測限定寵物禮包/.test(t) && /打開禮包/.test(t) && !/準備中/.test(t) && (t.match(/聖誕寵物\n|聖誕寵物$/gm) || []).length >= 2, '領取畫面：兩隻聖誕寵物、寵物箱 ×2、限定寵物禮包', t)
    ok(await e(inside('#cbtrw .cw')) === '', '桌機：畫面沒有超出', await e(inside('#cbtrw .cw'))); await sleep(500); await shot('pc-1-reward')
    await e(`document.querySelector('#cbtrw .bt [data-a="x"]').click()`); await e(`(window.__game.XMAS.openPets(), 1)`); await until(`!!document.querySelector('#xms .xpets')`); await sleep(700); const w = await e(`document.querySelector('#xms').innerText`)
    ok(/^寵物/.test(w.trim()) && !/聖誕老人|兌換|捐/.test(w) && /聖誕寵物箱 ×2/.test(w), '寵物視窗：獨立打開（沒有聖誕活動的分頁）', w.slice(0, 200)); await shot('pc-2-pets')
    await until(`(async () => +(await (await fetch('http://localhost:54460/__sql', { method: 'POST', body: JSON.stringify({ q: 'select count(*)::int c from public.cbt_rw where seen_at is not null' }) })).json())[0].c === 1)()`); ok(true, '已看過：送到伺服器')
    await e(`document.querySelector('#xms [data-a="box"]').click()`); await sleep(1500); await shot('pc-3-box-opening'); await until(`(async () => +(await (await fetch('http://localhost:54460/__sql', { method: 'POST', body: JSON.stringify({ q: 'select box from public.xmas_acct' }) })).json())[0].box === 1)()`)
    await sleep(3500); await shot('pc-4-box-open'); ok(true, '活動關閉後開箱：成功，剩 1 個'); await e(`(() => { for (let i = 0; i < 4 && document.querySelector('#xms'); i++) { const b = document.querySelector('#xms .xrev button, #xmsRev button, #xms [data-a="revx"]'); if (b) b.click(); else break } return 1 })()`); await sleep(600)
    await e(`window.__game.XMAS.close()`); await e(`document.querySelector('#btnEquip').click()`); await sleep(700); ok(await e(vis('#eqPet')) && /寵物/.test(await e(`document.querySelector('#eqPet').innerText`)) && /禮包/.test(await e(`document.querySelector('#eqPet').innerText`)), '裝備視窗：角色下方有「寵物」按鈕與未開的禮包標記', await e(`(document.querySelector('#eqPet') || {}).innerText`)); await shot('pc-5-equip')
    await e(`document.querySelector('#eqPet').click()`); await until(`!!document.querySelector('#xms .xpets')`); ok(await e(`(() => { const r = document.querySelector('#xms .xpets').getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + 10); return !!t && !!t.closest('#xms') })()`), '寵物視窗疊在裝備視窗上面、點得到'); await shot('pc-6-pets-over-equip'); await e(`window.__game.XMAS.close()`); await e(`document.querySelector('#btnEquip').click()`); await sleep(300)
    await e(`window.__game.PVP.openTitles()`); await sleep(1500); const tt = await e(`document.body.innerText`); ok(/稱號收藏/.test(tt) && /還沒有稱號/.test(tt) && !/競技場/.test(tt), '稱號收藏：獨立視窗可以打開、沒有提到競技場'); await shot('pc-7-titles'); await e(`window.__game.PVP.close()`); await sleep(300)
    await townGone(P, 'pc')
    // 重新整理：不再出現
    await e('window.__old = 1'); await P.c.send('Page.reload', {}); await until(`!window.__old && !!window.__game && window.__game.ACCT.ready && !!document.querySelector('#lgGo:not([disabled])')`)
    await e(`(window.__err = [], window.__game.lgEnter(), 1)`); await until(`window.__game.gstate === 'town'`); await e(quietDown); await sleep(6000)
    ok(await e(`window.__game.gstate`) === 'town' && !await e(vis('#cbtrw')), '重新整理再進城：已經看過，不再跳出', await e(`window.__game.gstate`))
})
if (ONLY !== 'pc') await round({ ports: port2, limit: 600000, name: '晚綁定的人', cls: 'mage', touch: true, before: prep(`insert into public.cbt_roster (user_id, email, google, role, days, pets, boxes) values (gen_random_uuid(), 'late@example.com', true, 'player', 2, '{xp_star}', 1)`) }, async (P) => {
    const { e, vp, shot, until } = P; await vp(375, 812); await e(quietDown); await sleep(5000)
    ok(!await e(vis('#cbtrw')), '手機：訪客沒有任何封測獎勵畫面'); await e(`document.querySelector('#btnEquip').click()`); await sleep(500); ok(!await e(vis('#eqPet')), '沒有寵物的人：裝備視窗沒有「寵物」按鈕'); await e(`document.querySelector('#btnEquip').click()`)
    await SQL(`update auth.users set email = 'late@example.com', is_anonymous = false, email_confirmed_at = now()`); await e(`(() => { const R = window.__game.CBTRW.R; R.done = false; window.__game.CBTRW.town(); return 1 })()`); await until(vis('#cbtrw')); await sleep(600)
    ok(await e(inside('#cbtrw .cw')) === '', '手機直向：綁定後補發，畫面沒有超出'); await shot('m-1-reward'); await vp(740, 360); ok(await e(inside('#cbtrw .cw')) === '' && await e(`(() => { const r = document.querySelector('#cbtrw .bt').getBoundingClientRect(); return r.bottom <= innerHeight + 1 })()`), '手機橫向：按鈕看得到'); await shot('m-2-reward-land')
    await e(`[...document.querySelectorAll('#cbtrw .bt [data-a="x"]')][0].click()`); ok(!await e(vis('#cbtrw')), '「知道了」關閉'); await e(`(() => { window.__game.XMAS.poll(true); return 1 })()`); await sleep(1200)
    await e(`document.querySelector('#btnEquip').click()`); await sleep(700); ok(await e(vis('#eqPet')) && await e(inside('#equipWin')) === '', '手機橫向：裝備視窗有「寵物」按鈕、沒有超出', await e(inside('#equipWin'))); await shot('m-3-equip-land'); await vp(375, 812); await sleep(400); ok(await e(inside('#eqPet')) === '', '手機直向：「寵物」按鈕在畫面內'); await shot('m-4-equip')
    await e(`document.querySelector('#eqPet').click()`); await until(`!!document.querySelector('#xms .xpets')`); await sleep(500); await shot('m-5-pets'); await e(`document.querySelector('#xms [data-a="box"]').click()`); await sleep(5500); await shot('m-6-box'); const b = (await SQL('select box from public.xmas_acct'))[0].box; ok(b === 0, '手機：開箱成功', b); const btn = `(() => { const r = document.querySelector('#xms .xrev .btn').getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.bottom - 4); return !!t && !!t.closest('.xrev .btn') })()`; ok(await e(btn), '手機直向：開箱結果的「收下」按鈕完整可按')
    await vp(740, 360); await sleep(300); ok(await e(btn), '手機橫向：開箱結果的「收下」按鈕完整可按'); await shot('m-7-box-land'); await e(`window.__game.XMAS.close()`); await e(`window.__game.PVP.openTitles()`); await sleep(1200); await shot('m-8-titles-land'); await vp(375, 812); await shot('m-9-titles'); await e(`window.__game.PVP.close()`); await e(`document.querySelector('#btnEquip').click()`); await sleep(300)
    await townGone(P, 'm')
})
console.log(`\n${n - bad}/${n} 通過`); process.exit(bad ? 1 : 0)
