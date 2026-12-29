// 線上交易與擺攤實測（Beta，用真實存檔）：甲乙一手交裝備一手交鑽石 → 甲擺攤兩件、乙買一件、甲收攤，逐項對帳。node tools/qa/trade-smoke.mjs [甲編號] [乙編號]
import { open, ok, sleep, fails } from './lib.mjs'
const [ai, bi] = [+(process.argv[2] || 13), +(process.argv[3] || 14)]; let A, B
const has = (s, k, e) => s.bag.filter((x) => x[1] === k && x[2] === e).length
const S = async (P) => JSON.parse(await P.ev(`JSON.stringify({ d: __game.save.dia | 0, g: __game.save.gold, n: __game.ACCT.name, bag: __game.save.bag.filter(Boolean).filter((o) => o.q !== undefined || o.e !== undefined || !o.n).map((o) => [o.u, o.k, o.e | 0]) })`))
const click = async (P, s, ms = 9000) => { if (!(await P.until(`(() => { const e = document.querySelector('${s}'); if (!e || e.disabled) return false; e.click(); return true })()`, ms))) throw new Error('按不到 ' + s + ' ' + await P.ev(`JSON.stringify([__game.TRADE.T.t && __game.TRADE.T.t.st, __game.TRADE.T.warn])`)) }
const rpc = async (P, fn, a) => { for (let i = 0; ; i++) try { return JSON.parse(await P.ev(`OLAccount.rpc('${fn}', ${a}).then((r) => JSON.stringify(r))`)) } catch (e) { if (i > 7 || !/deferred/.test(String(e))) throw e; await sleep(1500) } } // 遊戲會合併或延後太密的查詢：等一下再問
try {
    [A, B] = await Promise.all([open('beta', ai), open('beta', bi)]); await Promise.all([A, B].map((P) => P.until('__game.TRADE.T.on === true', 15000)))
    if (process.argv[4] !== 'stall') { const a0 = await S(A), b0 = await S(B); ok(await A.ev('__game.TRADE.T.on') && await B.ev('__game.TRADE.T.on'), '兩邊交易都開放', [a0.d, b0.d])
    const it = await A.ev(`(() => { const i = __game.save.bag.findIndex((o) => o && !o.n && !o.lk && !o.nb && /^[cgw]_/.test(o.k)); const o = __game.save.bag[i]; return JSON.stringify([i, o.u, o.k, o.e | 0]) })()`).then(JSON.parse)
    for (let i = 0; i < 6 && !(await B.until(`__game.TRADE.T.t && __game.TRADE.T.t.st === 'ask'`, 3000)); i++) await A.ev(`(__game.TRADE.invite(${JSON.stringify(b0.n)}), 1)`)
    await click(B, '#trAsk [data-tr="yes"]'); ok(await A.until(`__game.TRADE.T.t && __game.TRADE.T.t.st === 'open'`, 12000), '邀請、接受、視窗打開')
    await click(A, `#tradeBody [data-tb="b${it[0]}"]`); await B.ev(`(() => { const e = document.querySelector('#trDia'); e.value = '500'; e.dispatchEvent(new Event('input', { bubbles: true })); return 1 })()`)
    ok(await A.until('+__game.TRADE.T.t.your.dia === 500', 15000) && await B.until('__game.TRADE.T.t.your.items.length === 1', 15000), '雙方都看到對方放的東西')
    await sleep(1500); await click(A, '[data-tr="lock"]'); await click(B, '[data-tr="lock"]', 15000); await sleep(1600); await click(A, '[data-tr="final"]', 15000); await click(B, '[data-tr="final"]', 15000)
    ok(await A.until(`__game.TRADE.T.t && __game.TRADE.T.t.st === 'done'`, 15000) && await B.until(`__game.TRADE.T.t && __game.TRADE.T.t.st === 'done'`, 15000), '雙方最終確認，成交'); await sleep(1500)
    const a1 = await S(A), b1 = await S(B); ok(a1.d - a0.d === 475 && b1.d - b0.d === -500, '鑽石：乙付 500、甲實收 475（手續費 5%）', [a0.d, a1.d, b0.d, b1.d]); ok(has(a1, it[2], it[3]) === has(a0, it[2], it[3]) - 1 && has(b1, it[2], it[3]) === has(b0, it[2], it[3]) + 1 && a1.g === a0.g && b1.g === b0.g, '裝備換手一件，沒有多也沒有少；金幣不變', it.slice(2)) }
    // 擺攤
    await A.go(); const a1 = await S(A); const mineId = async () => ((await rpc(A, 'stall_list', '{ p_cfg: false }')).rows.find((o) => o[5] === 1) || [])[0]; let sid = await mineId(); let two = await A.ev(`JSON.stringify(__game.save.bag.filter((o) => o && !o.n && !o.lk && !o.nb && /^[cgw]_/.test(o.k)).slice(0, 2).map((o) => [o.u, o.k, o.e | 0]))`).then(JSON.parse); let r = { ok: !!sid }
    if (!sid) for (const [x, y] of [[-420, 260], [420, 260], [-520, 420], [520, 420], [-300, 520], [300, 520], [0, 620], [-700, 300], [700, 300], [-600, 0], [600, 0]]) { r = await rpc(A, 'stall_open', `{ p_name: '驗收攤位', p_x: ${x}, p_y: ${y}, p_tint: 0, p_cur: 'dia', p_items: ${JSON.stringify(two.map((t, i) => ({ u: t[0], price: 100 + i * 20 })))}, p_rev: __game.ACCT.rev }`); if (r.ok || r.reason !== 'spot') break }; if (sid) console.log('（攤位已經開著，接著驗）'); else { await A.go(); sid = await mineId() }
    ok(r.ok, '甲擺攤兩件（100、120 鑽）', r.ok ? sid : r); if (!r.ok) throw new Error('擺不了攤')
    const v = await rpc(B, 'stall_view', `{ p_id: ${sid} }`), its = (v.items || (v.v && v.v.items) || []); ok(its.length === 2, '乙打開攤位看到兩件', v.items ? its : v)
    const t = its.find((x) => +x.price === 100); two[0] = [t.u, t.k, t.e | 0]; const b2 = await S(B), buy = await rpc(B, 'stall_buy', `{ p_item: ${t.id}, p_price: 100, p_rev: __game.ACCT.rev, p_cur: 'dia' }`); ok(buy.ok, '乙買下 100 鑽的那一件', buy.ok ? undefined : buy)
    const cl = await rpc(A, 'stall_close', '{}'); ok(cl.ok && cl.n === 1, '甲收攤，沒賣掉的 1 件寄回信箱', cl); await Promise.all([A.go(), B.go()]); const a3 = await S(A), b3 = await S(B)
    ok(b3.d - b2.d === -100 && has(b3, two[0][1], two[0][2]) === has(b2, two[0][1], two[0][2]) + 1, '乙：扣 100 鑽、多一件裝備', [b2.d, b3.d])
    const ml = await rpc(A, 'mail_list', '{}').catch((e) => String(e)); console.log('甲的信件', JSON.stringify(ml).slice(0, 900)); console.log('甲', JSON.stringify([a1.g, a3.g, a1.d, a3.d]))
    ok(!A.errs.length && !B.errs.length, '兩邊沒有程式錯誤', [...A.errs, ...B.errs])
} catch (e) { ok(false, '中斷 ' + e.message) }
await Promise.all([A, B].filter(Boolean).map((P) => P.close())); process.exit(fails() ? 1 : 0)
