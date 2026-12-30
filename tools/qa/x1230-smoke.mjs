// 12/30 追加項目線上實測：用兩個驗收帳號開真的網頁。node tools/qa/x1230-smoke.mjs <截圖資料夾> [買家編號] [旁觀者編號]
//   會真的花 1,000 鑽石買一次背包擴充、領走買家的寵物禮包。先確認沒有人正在用這兩個帳號。
import fs from 'node:fs'
import { open, ok, fails } from './lib.mjs'
const [out, A = 14, B = 13] = process.argv.slice(2), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const J = JSON.stringify, inv = `JSON.stringify((() => { const s = __game.save, m = {}; for (const o of [...s.bag, ...(s.box || []), ...(s.wh || [])]) if (o) m[o.k + (o.e ? '+' + o.e : '')] = (m[o.k + (o.e ? '+' + o.e : '')] || 0) + (o.n || 1); return { g: s.gold, d: s.dia | 0, x: s.bagx | 0, cap: s.bag.length, m } })())`
const P = {}
try {
    P.a = await open('int', +A); const { c, ev, until } = P.a
    const click = (s) => ev(`(() => { const e = document.querySelector(${J(s)}); if (!e || e.disabled) return false; e.click(); return true })()`), txt = (s) => ev(`(document.querySelector(${J(s)}) || {}).innerText || ''`)
    const shot = async (n) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${out}/${n}.png`, Buffer.from(r.data, 'base64')) }, size = (w, h) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 1000 })
    const idle = async () => { await until('!__game.ACCT.dirty && !__game.ACCT.busy', 20000); await sleep(400) }, hide = () => ev(`(() => { for (const id of ['#ann', '#info', '#equip', '#bag']) { const e = document.querySelector(id); if (e) e.classList.add('hidden') } return 1 })()`)
    await size(1280, 720); const v = await ev(`document.querySelector('script[src*="game.js"]').src.split('=').pop()`); ok(v === '383', '頁面版本 383', v)
    // 背包擴充
    await idle(); const s0 = JSON.parse(await ev(inv)); await ev('(__game.openStore(), 1)'); await sleep(500); const g1 = await txt('#infoBody'); await shot('1-store-gold'); await click('#infoBody .gtab:nth-child(2)'); await sleep(400); const g2 = await txt('#infoBody'); await shot('2-store-dia')
    ok(/藥水/.test(g1) && !/背包擴充/.test(g1) && /背包擴充/.test(g2) && !/紅色藥水/.test(g2), '商店：金幣與鑽石商品分開')
    if (s0.x === 0) {
        await click('.bagx .btn'); await sleep(600); ok(await txt('.bagx .btn') === '確認購買', '先確認再扣款'); await click('.bagx .btn'); await until(`(__game.save.bagx | 0) === 1`, 20000); await idle(); const s1 = JSON.parse(await ev(inv))
        ok(s1.x === 1 && s0.d - s1.d === 1000 && s1.g === s0.g && J(s1.m) === J(s0.m), '買一次：扣 1,000 鑽、金幣與物品不變', { 前: [s0.d, s0.cap], 後: [s1.d, s1.cap] })
    } else ok(true, '已經擴充過，不再購買', s0.x)
    // 寵物禮包
    await hide(); await ev(`(() => { const e = document.querySelector('#cbtrw'); if (e) { const b = e.querySelector('[data-a="x"]'); if (b) b.click() } __game.CBTRW.openPack(); return 1 })()`)
    if (await until(`!!document.querySelector('#cbtpk .c[data-k="cp_cat"]')`, 8000)) {
        await sleep(800); await shot('3-pack'); await click('#cbtpk .c[data-k="cp_cat"]'); await click('#cbtpk [data-a="ask"]'); await sleep(300); await shot('4-confirm'); await click('#cbtpk [data-a="sure"]'); ok(await until(`__game.CBTRW.P.st === 'done'`, 15000), '領取黑喵成功'); await sleep(1200); await shot('5-done')
        await click('#cbtpk [data-a="use"]'); ok(await until(`__game.XMAS.X.pets.use === 'cp_cat'`, 12000), '黑喵出戰'); await sleep(800)
        const r = await ev(`(async () => { try { return await OLAccount.rpc('cbtpet_pick', { p_k: 'cp_dog' }) } catch (x) { return { status: x.status, m: String(x.message) } } })()`); ok(!(r && r.ok && r.k === 'cp_dog'), '再選旺財：伺服器拒絕', r)
    } else if (await ev(`!!__game.XMAS.X.pets.own.cp_cat`)) { const r = await ev(`(async () => { try { return await OLAccount.rpc('cbtpet_pick', { p_k: 'cp_dog' }) } catch (x) { return { status: x.status, m: String(x.message) } } })()`); ok(!(r && r.ok && r.k === 'cp_dog'), '已經領過：不再打開禮包；直接呼叫伺服器再選旺財也被拒絕', r)
    } else ok(false, '禮包沒有打開', await txt('#gtoast'))
    // 重新登入
    await idle(); const s2 = JSON.parse(await ev(inv)); await P.a.go(); await sleep(3500); const s3 = JSON.parse(await ev(inv)); ok(J(s2) === J(s3), '重新登入：背包容量、鑽石、物品不變', [s3.x, s3.cap, s3.d]); ok(await ev(`!!__game.XMAS.X.pets.own.cp_cat && !__game.XMAS.X.pets.own.cp_dog && __game.XMAS.X.pets.use === 'cp_cat'`), '重新登入：只有黑喵，而且還在出戰')
    await hide(); await sleep(500); await shot('6-town'); await click('#btnEquip'); await sleep(700); await shot('7-equip'); await click('#eqPet'); await sleep(900); await shot('8-pets'); const pt = await txt('#xms'); ok(/黑喵/.test(pt) && !/打開禮包/.test(pt), '寵物視窗：有黑喵，沒有第二次禮包')
    await size(390, 844); await sleep(700); await shot('9-pets-phone'); await ev(`(() => { const e = document.querySelector('#xms [data-a="x"]') || document.querySelector('#xms .x'); if (e) e.click(); return 1 })()`); await size(1280, 720); await hide()
    // 旁觀者
    P.b = await open('int', +B); await sleep(3000); const nm = '驗收交易乙'; ok(true, '村莊裡的人', await P.b.ev('[...__game.NET.others.values()].map((o) => o.name || o.n || Object.keys(o).join())')); ok(await until(`[...__game.NET.others.values()].some((o) => o.name === ${J(nm)} || o.n === ${J(nm)})`, 60000), '旁觀者看得到買家（一般玩家照常顯示；連續重新登入時名字偶爾要等 20 秒以上，新舊版相同）', nm)
    { const r = await P.b.c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${out}/10-other.png`, Buffer.from(r.data, 'base64')) }
    ok(!P.a.errs.length && !P.b.errs.length, '沒有程式錯誤', [...P.a.errs, ...P.b.errs].slice(0, 3))
} catch (e) { ok(false, '中斷', e.stack.slice(0, 400)) } finally { for (const k in P) await P[k].close() }
process.exit(fails() ? 1 : 0)
