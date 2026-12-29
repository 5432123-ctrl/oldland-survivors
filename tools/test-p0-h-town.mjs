// 城鎮同步改版（T-F04）端對端：PGlite＋server.mjs＋三個真正的瀏覽器（桌機、桌機、手機寬度）＋本機中繼（照正式流量外掛的規則檢查）。只連 localhost。
//   node tools/test-p0-h-town.mjs [--shots 資料夾] [--only sync|crowd]
// 驗證：進村多久看到所有人、只回給新人、走動的則數與畫面位置、出征與背景不下載移動、回村補位置、漏掉名片會自己補、切背景與斷線的暫離與恢復、
//       聊天與私訊照常、中繼規則 0 違規、300 人同村時的處理與繪製時間。沒有涵蓋：真的 mosquitto＋Caddy、實體手機。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
import { broker } from './mqtt-local.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, SHOTS = opt('shots', ''), ONLY = opt('only', ''), want = (k) => !ONLY || ONLY === k
let bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v && !(typeof x === 'string') ? '' : x === undefined ? '' : '　' + (typeof x === 'string' ? x : JSON.stringify(x)))); if (!v) bad++ }
const DB = 54470, WEB = 54471, MQ = 54473, kills = []
const page = async (cdp, name, cls, o = {}) => {
    const { c, until, kill } = await boot({ ports: { db: DB, web: WEB, cdp }, mq: MQ, name, cls, limit: 900000, ...o }); kills.push(kill)
    const ev = (x) => evaluate(c, x), X = { c, ev, until, name, cdp, errs: [] }
    c.on('Runtime.exceptionThrown', (e) => X.errs.push(String(e.exceptionDetails.exception && e.exceptionDetails.exception.description || e.exceptionDetails.text).slice(0, 300))); await c.send('Runtime.enable')
    await ev(`(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); window.K = (code, up) => window.dispatchEvent(new KeyboardEvent(up ? 'keyup' : 'keydown', { code, key: code, bubbles: true, cancelable: true })); window.O = (n) => { window.__game.WHO.back = 0; const o = [...g.NET.others.values()].find((o) => o.name === n); return o ? { x: Math.round(o.x), y: Math.round(o.y), tx: o.tx, ty: o.ty, st: o.st, afk: !!o.afk, mv: !!o.moving, ver: o.ver, id: o.id } : null }; return 1 })()`)
    X.id = await ev('window.__game.NET.id'); X.pos = () => ev('({ x: Math.round(window.__game.T.p.x), y: Math.round(window.__game.T.p.y) })')
    X.key = (code, up) => ev(`(K('${code}', ${!!up}), 1)`); X.o = (n) => ev(`O('${n}')`)
    X.wait = async (expr, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr).catch(() => false)) return Date.now() - t; await sleep(50) } return -1 }
    X.shot = async (f) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); fs.writeFileSync(path.join(SHOTS, f), Buffer.from(r.data, 'base64')) }
    return X
}
const B = await broker(MQ, { rules: true }), sent = (X, t0 = 0) => B.log.filter((l) => l.id.includes(X.id) && l.t >= t0), hasM = (X) => [...B.conns].filter((s) => s.cid.includes(X.id)).some((s) => [...s.subs].some((t) => t.endsWith('/m')))
try {
    const a = await page(54474, '巡路人甲', 'knight'), b = await page(54475, '巡路人乙', 'archer', { share: 0 })
    if (want('sync')) {
    console.log('進村')
    const dbg = (X) => X.ev(`(() => { const g = window.__game, W = g.WHO; return { oth: [...g.NET.others.values()].map((o) => [o.id, o.name, o.kid, o.ver]), m: [...W.m.entries()].map(([k, v]) => [k, v.rec && v.rec.i, v.rec && v.rec.n]), q: [...W.q], busy: W.busy, back: Math.round(W.back - performance.now()), kid: g.SK.kid, hello: g.NET.hello } })()`)
    { const w = [await a.wait(`!!O('巡路人乙')`, 60000), await b.wait(`!!O('巡路人甲')`, 60000)]; ok(w[0] >= 0 && w[1] >= 0, '兩個人互相看得到', w[0] >= 0 && w[1] >= 0 ? w.join('／') + ' ms' : [w, await dbg(a), await dbg(b)]) }
    const t0 = Date.now(), c = await page(54476, '巡路人丙', 'mage', { share: 0, w: 390, h: 780 })
    const N3 = B.log.find((l) => l.topic === 'p/' + c.id && l.txt[0] === 'N'), rep = B.log.filter((l) => l.topic === 'w/' + c.id && l.t >= t0)
    ok(N3 && rep.length === 2 && rep.every((l) => l.txt[0] === '@') && Math.max(...rep.map((l) => l.t)) - N3.t < 1600, '第三個人進村：前兩位各只回他一則', N3 && `${rep.map((l) => l.t - N3.t).join('、')} ms，每則 ${rep.map((l) => l.n).join('、')} 位元組`)
    ok(!B.log.some((l) => l.t >= N3.t && l.t < N3.t + 2500 && [a, b].some((X) => l.topic === 'p/' + X.id && /^[CN]/.test(l.txt))), '沒有對所有人重送完整名片')
    { const w = [await c.wait(`!!O('巡路人甲') && !!O('巡路人乙')`, 60000), await a.wait(`!!O('巡路人丙')`, 60000)]; ok(w[0] >= 0 && w[1] >= 0, '三個人都互相看得到、名字是伺服器登記的', w.concat(await c.ev(`[...window.__game.NET.others.values()].map((o) => [o.id, o.name, o.kid, o.x])`))) }
    ok(/在線 3 人/.test(await a.ev(`(window.__game.townHud(), document.querySelector('#townNet').textContent)`)), '在線 3 人')

    console.log('走動')
    await a.ev(`(() => { const p = window.__game.T.p; p.x = 700; p.y = 1040; return 1 })()`); await sleep(1200); let t1 = Date.now()
    await b.ev(`(() => { const g = window.__game; window.TR = []; const o = [...g.NET.others.values()].find((o) => o.name === '巡路人甲'), f = () => { TR.push([performance.now(), o.x, o.walk]); if (TR.length < 400) requestAnimationFrame(f) }; f(); return 1 })()`)
    await a.key('KeyD'); await sleep(3000); await a.key('KeyD', 1); await sleep(1200)
    const mv = sent(a, t1).filter((l) => l.topic === 'm'), pa = await a.pos(), ob = await b.o('巡路人甲')
    ok(mv.length <= 7 && mv.every((l) => l.n < 45), '直走 3 秒', `${mv.length} 則、每則最多 ${Math.max(...mv.map((l) => l.n))} 位元組（以前約 24 則、每則 125～240）`)
    ok(Math.abs(ob.x - pa.x) <= 2 && Math.abs(ob.y - pa.y) <= 2 && !ob.mv, '停下後位置一致、停止走路動作', { pa, ob })
    const sp = await b.ev(`(() => { const v = []; for (let i = 8; i < TR.length; i++) { const d = TR[i][0] - TR[i - 8][0]; if (d > 0) v.push((TR[i][1] - TR[i - 8][1]) / d * 1000) } const m = Math.max(...v), w = v.filter((x) => x > 60); w.sort((a, b) => a - b); return { max: Math.round(m), p10: Math.round(w[(w.length * 0.1) | 0]), p50: Math.round(w[w.length >> 1]), back: Math.round(Math.min(...v)) } })()`)
    ok(sp.p50 > 165 && sp.p50 < 192 && sp.max < 330 && sp.back > -40, '別人畫面上的走路速度平順（真正的速度 178）', JSON.stringify(sp))
    await a.shot('a.jpg'); await b.shot('b.jpg'); await c.shot('c-phone.jpg')
    t1 = Date.now(); await a.key('KeyA'); await sleep(400); await a.ev(`(window.__game.townDash(), 1)`); await sleep(900); await a.key('KeyA', 1); await sleep(600)
    ok(sent(a, t1).some((l) => l.topic === 'm' && l.txt.split(',')[5] === '2') && await b.ev(`(() => { const o = [...window.__game.NET.others.values()].find((o) => o.name === '巡路人甲'); return performance.now() - (o.dshAt || 0) < 2500 })()`), '衝刺：馬上送出，別人看得到動作')
    { const x = await a.pos(), y = await b.o('巡路人甲'); ok(Math.abs(x.x - y.x) <= 2, '衝刺後位置一致', { x, y }) }

    console.log('出征與回村')
    ok(hasM(a) && hasM(b) && hasM(c), '在村莊：訂閱移動')
    await b.ev(`(window.__game.start(0, 0), 1)`); await b.until(`window.__game.gstate === 'play'`)
    ok(await a.wait(`(O('巡路人乙') || {}).st === 1`, 3000) >= 0, '出征：村莊裡的身影馬上消失')
    await sleep(500); ok(!hasM(b), '出征中：不下載別人的移動')
    await sleep(4000); const inFight = await a.ev(`window.__game.mirList().map((x) => [x.o.name, Math.round(x.t), Math.round(performance.now())])`); await sleep(3000); const in2 = await a.ev(`window.__game.mirList().map((x) => [x.o.name, Math.round(x.t)])`)
    ok(inFight.length === 1 && in2[0][1] - inFight[0][1] >= 2, '千里魔鏡：看得到出征的人，經過時間持續增加', { inFight, in2 })
    t1 = Date.now(); await a.ev(`(() => { const p = window.__game.T.p; p.x = 500; p.y = 900; return 1 })()`); await a.key('KeyD'); await sleep(1500); await a.key('KeyD', 1); await sleep(500)
    const near = B.log.length; await b.ev(`(() => { const g = window.__game; g.enterTown(true); return 1 })()`); await b.until(`window.__game.gstate === 'town'`)
    const target = await a.pos(), dtB = await b.wait(`(() => { const o = O('巡路人甲'); return o && Math.abs(o.x - ${target.x}) <= 3 && Math.abs(o.y - ${target.y}) <= 3 })()`, 6000)
    ok(dtB >= 0 && dtB < 2500, '回村：別人剛才走到哪裡，很快補上正確位置', dtB + ' ms')
    ok(B.log.slice(near).some((l) => l.topic === 'p/' + b.id && l.txt[0] === 'Q') && B.log.slice(near).some((l) => l.topic === 'w/' + b.id && /^@[^|]+\|L/.test(l.txt)), '只問剛才動過的人，只回給他')
    ok(await a.wait(`(O('巡路人乙') || {}).st === 0`, 8000) >= 0 && hasM(b), '別人看到他回來了')

    console.log('漏掉的東西自己補')
    const vid = b.id; t1 = Date.now(); await a.ev(`(() => { window.__game.NET.others.get('${vid}').ver = 999; window.__game.NET.helloT = -1e9; return 1 })()`)
    ok(await a.wait(`window.__game.NET.others.get('${vid}').ver !== 999`, 22000) >= 0 && B.log.some((l) => l.t >= t1 && l.topic === 'w/' + vid && l.txt === '?' + a.id), '名片版本對不上：向本人要一次就補齊')
    t1 = Date.now(); await a.ev(`(() => { window.__game.NET.others.delete('${vid}'); return 1 })()`); ok(await a.wait(`!!O('巡路人乙')`, 22000) >= 0, '整個人漏掉：下一次心跳就補回來')
    await a.ev(`(() => { const g = window.__game, W = g.WHO, A = window.OLAccount, r = A.rpc, o = g.NET.others.get('${vid}'); window.__back = 0; W.back = 0
        A.rpc = function (f) { if (f !== 'chat_who') return r.apply(this, arguments); A.rpc = r; setTimeout(() => { window.__back = W.back - performance.now() }, 0); return Promise.reject(Object.assign(new Error('flow: deferred'), { flow: true })) }
        W.m.delete(o.kid); o.name = undefined; return 1 })()`)
    { const q = await a.wait('window.__back !== 0', 25000), k = await a.ev('Math.round(window.__back)'), w = await a.wait(`!!O('巡路人乙')`, 30000); ok(q >= 0 && k > 5000 && k <= 10000 && w >= 0, '名字查詢被流量管理延後：6～10 秒後再問，人會出現', `${k} ms 後再問，${w} ms 出現`) }
    await a.ev(`(() => { const p = window.__game.T.p; p.x = 420; p.y = 1000; return 1 })()`); await sleep(3000) // 站到散步的文老爸走不到的地方：他經過會把人輕推幾個像素，那是正常的移動
    t1 = Date.now(); await sleep(31000); const idle = [a, b, c].map((X) => sent(X, t1)); ok(idle.every((l) => l.length >= 1 && l.length <= 4 && l.every((x) => /^L/.test(x.txt) && x.n < 30)), '站著 31 秒：每人只有心跳', idle.map((l) => `${l.length} 則 ${l.reduce((s, x) => s + x.n, 0)} B` + (l.length > 4 || l.some((x) => !/^L/.test(x.txt) || x.n >= 30) ? ' ' + l.map((x) => `${((x.t - t1) / 1000).toFixed(1)}s ${x.topic.slice(0, 6)} ${x.txt.slice(0, 40)}`).join(' | ') : '')).join('、'))
    ok(!(await a.o('巡路人乙')).afk && !(await b.o('巡路人甲')).afk, '站著不動不會被當成暫離', [await a.ev(`[...window.__game.NET.others.values()].map((o) => [o.name, Math.round(performance.now() - o.seen), o.away, o.conn])`), B.log.filter((l) => /^p.*/.test(l.topic)).slice(-12).map((l) => [l.t - t1, l.topic, l.txt.slice(0, 20)])])

    console.log('背景、斷線')
    const tab = await (await fetch(`http://127.0.0.1:${c.cdp}/json/new?about:blank`, { method: 'PUT' })).json(); await sleep(400)
    if (await c.ev('document.hidden')) {
        ok(await a.wait(`O('巡路人丙').afk`, 3000) >= 0, '切到背景：馬上顯示暫離'); ok(!hasM(c), '背景分頁：不下載別人的移動')
        await fetch(`http://127.0.0.1:${c.cdp}/json/close/${tab.id}`); await c.c.send('Page.bringToFront'); ok(await a.wait(`!O('巡路人丙').afk`, 4000) >= 0, '回到前景：馬上恢復'); await sleep(300); ok(hasM(c), '回到前景：重新訂閱移動')
    } else console.log('  －　無頭瀏覽器沒有真的進背景，這一項由 tools/test-online.mjs 涵蓋')
    B.cut(b.id); ok(await a.wait(`(O('巡路人乙') || {}).afk`, 3000) >= 0, '斷線：中繼代發暫離'); ok(await a.wait(`(() => { const o = O('巡路人乙'); return o && !o.afk })()`, 12000) >= 0 && await b.wait(`!!O('巡路人甲') && !O('巡路人甲').afk`, 5000) >= 0, '重新連上：雙方恢復')

    console.log('安全規則與聊天')
    const sec = await a.ev(`(() => { const g = window.__game, e = new TextEncoder(), id = '${vid}', o = g.NET.others.get(id), n = g.NET.others.size; const F = (s, t) => g.netMsg(s, e.encode(t))
        F('w/' + g.NET.id, '@' + id + '|'); F('w/' + g.NET.id, '@' + id + '|A99'); if (!g.NET.others.has(id) || o.away) return 'leave'
        F('m', id + ',0,5,5,0,1,0,0'); const c0 = o.conn; if (c0 > 1) F('m', id + ',' + (c0 - 1) + ',5,5,0,1,0,0'); if (o.tx === 5) return 'old'
        F('p/fake0001', 'C1' + JSON.stringify([900, 760, 0, 0, 0, '冒充的名字', 0, 0, 0, 0, 0, 0, 0, 0, '', '', 99, 0, '', 0, 0, '', 0, '', 0, '', o.kid, 1])); if (g.NET.others.get('fake0001').name !== undefined) return 'name'; g.NET.others.delete('fake0001')
        for (const t of ['', 'x', 'C', 'C1', 'C1[', '[[[', 'L', '@', '@|', '?', 'N1{}']) { F('p/bad00001', t); F('m', t); F('w/' + g.NET.id, t) } g.NET.others.delete('bad00001'); return 'ok' })()`); ok(sec === 'ok', '只回給我的訊息不能讓別人離開或暫離；拿別人的金鑰代號不會顯示名字；壞掉的內容不出錯', sec)
    await a.ev(`(() => { const i = document.querySelector('#chatIn'); i.value = '城鎮同步測試一二三'; return window.__game.sendChat(i) })()`); ok(await b.wait(`document.querySelector('#chatLog, #chat').textContent.includes('城鎮同步測試一二三')`, 20000) >= 0, '世界聊天（簽章）照常送達')
    await a.wait(`!!O('巡路人乙')`, 20000); await sleep(3000) /* 發言間隔的限制 */; await a.ev(`(() => { const i = document.querySelector('#chatIn'); i.value = '/w 巡路人乙 私訊測試四五六'; return window.__game.sendChat(i) })()`); { const w = await b.wait(`document.body.textContent.includes('私訊測試四五六')`, 40000); ok(w >= 0, '私訊（同一個 w/ 頻道，含金鑰交換）照常送達', w >= 0 ? w + ' ms' : [await dbg(a), await dbg(b), await a.ev(`document.querySelector('#chatLog').textContent.slice(-300)`), B.log.filter((l) => l.topic.startsWith('w/') && l.txt[0] === '{').map((l) => [l.topic, l.t - t0, l.txt.slice(0, 60)])]) }
    for (const X of [c, a, b]) if (X.errs.length) ok(false, X.name + ' 沒有例外', X.errs)
    ok(!B.bad.length, '中繼的主題、大小、額度規則：0 次違規', B.bad.slice(0, 5)); ok(!a.errs.length && !b.errs.length && !c.errs.length, '三個畫面都沒有例外')
    kills.pop()()
    }
    if (want('crowd')) {
    console.log('300 人同村（假的玩家，畫面與處理時間）')
    const r = await a.ev(`(async () => { const g = window.__game, e = new TextEncoder(), N = 300, now = () => performance.now(); g.T.p.x = 950; g.T.p.y = 800; g.NET.askQ.clear()
        const mk = (n) => { g.NET.others.clear(); for (let i = 0; i < n; i++) { const k = 'k' + i.toString(16).padStart(15, '0'), id = 'crw' + i; g.WHO.m.set(k, { rec: { k, i: id, n: '路人' + i, g: 0, v: 'v' + i.toString(16).padStart(15, '0') }, t: now() }); g.netMsg('p/' + id, e.encode('C1' + JSON.stringify([700 + (i % 25) * 20, 640 + ((i / 25) | 0) * 26, i % 8, 1, 0, '', 0, 0, 0, i % 4, 0, 0, 0, 0, '', '', 1, 0, '', 0, 0, '', 0, '', 0, '', k, 1]))) } }
        const med = (a) => { a.sort((x, y) => x - y); return [a[a.length >> 1], a[(a.length * 0.95) | 0]].map((x) => +x.toFixed(2)) }, cx = document.querySelector('#game').getContext('2d')
        const draw = async () => { const T = []; for (let i = 0; i < 240; i++) { const t = now(); g.updateTown(1 / 60); g.renderTown(); cx.getImageData(0, 0, 1, 1); T.push(now() - t); if (i % 15 === 14) await new Promise((r) => setTimeout(r, 0)) } return med(T.slice(40)) }
        mk(80); await draw(); const d80 = await draw(); mk(N); const d300 = await draw(), al = (g.updateTown(1 / 60), g.renderTown(), [...g.NET.others.values()]), size = al.filter((o) => o.id.startsWith('crw')).length, far = al.filter((o) => o.far).length, drawn = al.filter((o) => o.id.startsWith("crw") && !o.far && !o.st).length // 真的玩家的心跳也可能剛好進來，名單會多一兩位
        const M = []; for (let i = 0; i < 5000; i++) M.push(e.encode('crw' + (i % N) + ',1,' + (800 + i % 300) + ',800,2,1,178,0')); let t = now(); for (const m of M) g.netMsg('m', m); const mMs = (now() - t) / 5
        const P = []; for (let i = 0; i < 2000; i++) { const id = i % N; P.push(['p/crw' + id, e.encode(JSON.stringify([800 + i % 300, 800, 2, 1, 0, '路人', 0, 0, 0, 1, 0, 0, 0, 0, '', '', 1, 0, '', 0, 0, '', 0, '', 0, '', 'k' + id.toString(16).padStart(15, '0'), 1]))]) } t = now(); for (const [s, m] of P) g.netMsg(s, m); const pMs = (now() - t) / 2
        mk(N); return { size, far, drawn, d80, d300, usPerMove: +mMs.toFixed(1), usPerOld: +pMs.toFixed(1) } })()`)
    ok(r.size === 300 && r.drawn <= 80, '300 人都在名單裡，同一個畫面只畫最近的 80 位', JSON.stringify({ size: r.size, drawn: r.drawn, notDrawn: r.far }))
    ok(r.d300[0] < r.d80[0] * 1.35 + 0.5, '每次更新＋繪製（中位／p95 ms）', `80 人 ${r.d80.join('／')} → 300 人 ${r.d300.join('／')}`)
    ok(r.usPerMove < r.usPerOld, '每則處理時間', `移動 ${r.usPerMove} µs、以前的完整位置 ${r.usPerOld} µs`); await a.shot('crowd300.jpg')
    }
} catch (e) { console.log('  ✗ ' + e.message); bad++ } finally { for (const k of kills) k(); B.close() }
console.log(bad ? `${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0)
