// P1-04 單人 BOSS 移動速度與施招頻率的回歸測試（只連本機）。
//   node tools/test-p1-m-boss.mjs [--only goblin|crypt|castle|forge] [--df 0,1,2] [--tier 1,2] [--port <埠位移，平行跑時錯開>]
// 保證：移速＝現行 ×1／×1.2／×1.5；普通難度逐幀完全相同；困難、地獄施招變多；預警時間、血量、傷害不變；手動與自動狩獵逐幀相同；團本與世界 BOSS 不套用。
//   追身重擊（八位王各自的招式）：普通沒有；第一下站著會中但不會死、翻滾躲得掉、用走的來不及；第二段都走得掉；預警不低於 0.7 秒；間隔夠長；王倒下或暈眩就取消；手動與自動相同。
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, ONLY = opt('only', '')
let kill = () => {}, bad = 0; const ok = (v, t) => { console.log((v ? '  ✓ ' : '  ✗ ') + t); if (!v) bad++ }
try {
    const { c, until, kill: k0 } = await boot({ port: +opt('port', 0), limit: 240000 }); kill = k0
    await evaluate(c, `(() => { const g = window.__game
        const mul = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
        const act = (e) => e.act && typeof e.act === 'object' && e.lord ? e.act : e.cast || (e.fk && e.fk.act) || (e.fg && e.fg.act) || (e.mb && e.mb.act) || null
        const flat = (o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => k[0] !== '_' && (v === null || (typeof v !== 'object' && typeof v !== 'function'))))
        window.__p1 = (tier, on, sec, hunt = 0, seed = 7, chk = false) => { g.BK.chk.on = chk; const G = g.Gx, real = Math.random, sq = mul(seed); let rv = sq(); const last = new Set(), ws = new Map(), tg = new Set(), life = {}, tr = []; let n = 0
            if (!G._z0) G._z0 = [G, G.p].map(flat); [G, G.p].forEach((o, i) => { const z = G._z0[i]; for (const k of Object.keys(flat(o))) if (!(k in z)) delete o[k]; Object.assign(o, z) }) // 每一輪都從同一個起點開始（計時、無敵時間等數值不留到下一輪）
            G.enemies.length = 0; G.telegraphs.length = 0; G.pending.length = 0; G.eshots.length = 0; G.fx.length = 0; G.graves = []; G.weapons = {}; G.t = 100; G.boss = null; G.evIdx = 1e9; G.bodies = []; G.k3s = G.k3t = G.k3b = null
            G.p.x = 0; G.p.y = 0; G.p.dead = false; G.run = { ...(G.run || {}), hunt }; let kk = 0, r0 = -1; Math.random = () => { if (rv !== r0) { r0 = rv; kk = 0 } return ++kk < 60 ? rv : (rv + kk * 0.618034) % 1 } /* 同一幀固定，但重抽迴圈（精英詞綴）要抽得完 */; g.BK.on = on; if (G.c4) { if (!G._c40) G._c40 = JSON.stringify(G.c4); G.c4 = JSON.parse(G._c40) } // 第四章的場地狀態（冰柱、寒氣）每次從頭開始
            try { g.spawnBoss(tier); const e = G.boss; e.id = 1000; e.x = e.hx = 320; e.y = e.hy = 0
                for (let i = 0; i < sec * 60; i++) { G.p.hp = G.p.maxHp = 1e9; G.p.x = 260 * Math.cos(i / 160); G.p.y = 180 * Math.sin(i / 160); G.weapons = {}; G.lvlQueue = 0; rv = sq(); e.hp = e.maxHp
                    for (let k = G.enemies.length - 1; k >= 0; k--) if (G.enemies[k] !== e) G.enemies.splice(k, 1)
                    g.setState('play'); g.update(1 / 60); const a = act(e); if (a && !last.has(a)) { last.add(a); n++; ws.set(a, i) }
                    if (a && ws.has(a) && (a.st === 2 || a.st === 1 || a.done === true || (a.wind > 0 && a.t >= a.wind))) { const w = (i - ws.get(a)) / 60; ws.delete(a); (life[a.k] = life[a.k] || []).push(+w.toFixed(2)) } // 這一招從開始到出手實際花的時間＝玩家看得到的反應時間
                    for (const t of G.telegraphs) tg.add(t)
                    tr.push(Math.round(e.x * 10) + ',' + Math.round(e.y * 10) + ',' + (a ? a.k : '')) }
                return { spd: e.spd, hp: e.maxHp, dmg: e.dmg, bk: e.bk, n, life: Object.fromEntries(Object.entries(life).map(([k, v]) => [k, [Math.min(...v), Math.max(...v)]])), tr: tr.join('|'), chk: [...tg].filter((t) => t.chk).length }
            } finally { Math.random = real; g.BK.on = true; g.BK.chk.on = true } }
        // 兩次在頁面裡比較，不把整條軌跡傳出來
        window.__same = (a, b) => { const x = a.tr.split('|'), y = b.tr.split('|'); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return i; return -1 }
        return 1 })()`)
    const DFS = opt('df', '0,1,2').split(',').map(Number); const DG = await evaluate(c, `window.__game.DUNGEONS.slice(0, 4).map((d, i) => [i, d.id])`), NM = ['普通', '困難', '地獄'], X = [1, 1.2, 1.5]
    ok(await evaluate(c, `window.__game.BK.chk.on === true && Object.keys(window.__game.BKS).length === 8 && new Set(Object.values(window.__game.BKS).map((s) => s.n)).size === 8`), '追身重擊開啟，八位王各有自己的招式')
    // 單獨打一次追身重擊：mode stand 站著、roll 判定前 0.12 秒翻滾、kill 判定前王倒下、stun 判定前王被打暈；回傳扣血比例、預警、第二段每個預警的位置與「最近的出口要走幾秒」
    await evaluate(c, `(() => { const g = window.__game; window.__sg = (tier, mode, seed) => { const G = g.Gx, p = G.p; for (const k of ['enemies', 'telegraphs', 'pending', 'eshots', 'fx']) G[k].length = 0; G.graves = []; G.boss = null; G.bodies = []; G.evIdx = 1e9; G.spawnAcc = -1e9; G.t = 100; g.BK.chk.on = true
            g.spawnBoss(tier); const e = G.boss; p.x = p.y = 0; p.dead = false; p.inv = p.god = p.dashT = p.dashCd = 0; p.shield = false; p.hp = p.maxHp = 369; const an = seed * 1.7, D = 90 + seed * 37 % 200; e.x = e.hx = Math.cos(an) * D; e.y = e.hy = Math.sin(an) * D * 0.7; e.ckT = 0; e.stun = 0
            const seen = new Set(), T = []; let lost = 0, t = 0, moved = 0, x0 = e.x, y0 = e.y, first = null, hitAt = 0
            for (let i = 0; i < 260; i++) { g.setState('play'); G.weapons = {}; e.hp = e.hp > 0 ? e.maxHp : 0; for (let k = G.enemies.length - 1; k >= 0; k--) if (G.enemies[k] !== e) G.enemies.splice(k, 1); G.eshots.length = 0
                const h = p.hp; g.update(1 / 60); t += 1 / 60; if (p.hp < h && first && !first.end) { if (first.t.t >= first.t.life) lost += h - p.hp } if (first && first.t.t >= first.t.life) first.end = 1; /* 只算第一下判定的那一格（第四章的寒氣也會扣血） */ p.dead = false; p.hp = p.maxHp
                if (e.sg) { moved = Math.max(moved, Math.hypot(e.x - x0, e.y - y0)) }
                for (const q of G.telegraphs) if (!seen.has(q)) { seen.add(q); if (q.sg) { T.push(q); if (q.chk) first = { t: q, at: t } } }
                if (first && !hitAt) { const left = first.t.life - (t - first.at); if (left < 0.12) { hitAt = t; if (mode === 'roll') { p.fa = an + Math.PI; p.dashCd = 0; g.dash() } if (mode === 'kill') e.hp = 0; if (mode === 'stun') e.stun = 1.2 } }
                if (first && !e.sg && mode !== 'stand') break; if (first && t - first.at > 2.9) break }
            const exit = (q, x, y) => { let b = 9; for (let i = 0; i < 24; i++) for (let s = 0; s < 420; s += 8) if (!g.tgHitAt(q, x + Math.cos(i * Math.PI / 12) * s, y + Math.sin(i * Math.PI / 12) * s)) { b = Math.min(b, s / 190); break } return b }
            const sec = T.filter((q) => !q.chk).map((q) => { let w = 0; for (let x = -240; x <= 240; x += 40) for (let y = -170; y <= 170; y += 34) if (g.tgHitAt(q, x, y)) w = Math.max(w, exit(q, x, y)); return [q.life, +w.toFixed(2)] })
            G.enemies.length = 0; G.boss = null; G.telegraphs.length = G.pending.length = 0; g.setState('hold')
            return { bk: e.bk, n: T.filter((q) => q.chk).length, life: first && first.t.life, lost: lost / 369, walk: first && +exit(first.t, 0, 0).toFixed(2), sec, moved: Math.round(moved) } }; return 1 })()`)
    // 被投射物打中的瞬間投射物被清空（反傷打死王）：迴圈不能讀到空的位置
    const shotT = `(() => { const g = window.__game, G = g.Gx, p = G.p; const mk = (hit) => ({ type: 'orb', x: hit ? p.x : p.x + 900, y: hit ? p.y - 22 : p.y, vx: 0, vy: 0, dmg: 1, life: 5, r: 8 }); G.enemies.length = 0; G.boss = null; p.inv = p.god = p.dashT = 0; p.shield = false; p.hp = p.maxHp = 1e6; G.eshots.length = 0; const last = mk(true); let cleared = 0; Object.defineProperty(last, 'dmg', { get() { cleared = 1; G.eshots.length = 0; return 1 } }); G.eshots.push(mk(false), mk(false), last); try { g.setState('play'); g.update(1 / 60); return cleared ? 'ok' : '沒有打中' } catch (e) { return String(e.message) } finally { g.setState('hold') } })()`
    for (const [i, id] of DG) { if (ONLY && id !== ONLY) continue
        for (const df of DFS) {
            await evaluate(c, `(() => { const g = window.__game, s = g.save; g.setState('town'); s.dg = s.dg || {}; for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) { const k = j ? d.id + '@' + j : d.id; (s.dg[k] = s.dg[k] || { m: [0, 0, 0], best: 0, clear: 0 }).clear = 1; if (g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) } g.start(${i}, ${df}) })()`)
            await until(`window.__game.Gx && !window.__game.Gx.ghost && window.__game.Gx.dg.id === '${id}' && window.__game.Gx.dfi === ${df} && ['play', 'levelup'].includes(window.__game.gstate)`, 40000); await sleep(400); await evaluate(c, `window.__game.setState('hold')`).catch(() => {})
            { const r = await evaluate(c, shotT); ok(r === 'ok', `投射物在判定途中被清空也不出錯（${r}）`) }
            for (const tier of opt('tier', '1,2').split(',').map(Number)) {
                const r = await evaluate(c, `(() => { const g = window.__game; g.setState('play'); let n0 = 0, n1 = 0, same = [], LA = {}, LB = {}, A, B; const sec = ${df ? 45 : 30}
                    for (const s of [7, 21]) { A = __p1(${tier}, false, sec, 0, s); B = __p1(${tier}, true, sec, 0, s); n0 += A.n; n1 += B.n; same.push(__same(A, B)); for (const [X, Y] of [[A, LA], [B, LB]]) for (const k in X.life) Y[k] = Math.min(Y[k] ?? 99, X.life[k][0]) }
                    const cut = Object.keys(LB).filter((k) => k in LA && LB[k] < LA[k] - 0.05).map((k) => [k, LA[k], LB[k]]) // 同一招從開始到出手的最短時間
                    const H = __p1(${tier}, true, sec, 1, 21), hs = __same(B, H); const G = g.Gx; G.raid = G.raid || null; const r0 = G.run; G.run = { ...r0, raid: true }; let rb = 'x'; const E = G.enemies.slice(); g.spawnBoss(${tier}); rb = G.boss.bk; const rs = G.boss.spd; G.run = r0; G.boss = null; G.enemies.length = 0; g.setState('hold')
                    return { sx: B.spd / A.spd, hp: B.hp === A.hp, dmg: B.dmg / A.dmg, n0, n1, same, cut, hs, bk: B.bk, rb, rs: rs / A.spd, chk: B.chk } })()`), nm = `${id} ${NM[df]} ${r.bk}`
                const dK = df === 2 ? { goblin: 1.4, crypt: 1.9 }[id] || 1 : 1 // P1-04F 裁定值
                ok(r.bk && Math.abs(r.sx - X[df]) < 1e-6 && r.hp && Math.abs(r.dmg - dK) < 1e-6, `${nm}：移速 ×${r.sx.toFixed(2)}，傷害 ×${r.dmg.toFixed(2)}，血量不變`)
                if (!df) ok(r.same.every((v) => v < 0), `${nm}：逐幀與修改前相同`)
                else ok(r.n1 / r.n0 >= (df === 1 ? 1.08 : 1.15), `${nm}：同樣時間施招 ${r.n0} → ${r.n1}（×${(r.n1 / r.n0).toFixed(2)}）`)
                const cut = r.cut; ok(!cut.length, `${nm}：每一招從開始到出手的反應時間沒有變短${cut.length ? ' ' + JSON.stringify(cut) : ''}`)
                const K = await evaluate(c, `(() => { const g = window.__game, o = { n: 0, st: [], ro: [], ki: [], tu: [], sec: [], walk: 9, life: 9, mv: 0 }; for (let s = 1; s <= 4; s++) { const a = __sg(${tier}, 'stand', s); o.n += a.n; if (!a.n) continue; o.st.push(+a.lost.toFixed(2)); o.sec.push(...a.sec); o.walk = Math.min(o.walk, a.walk); o.life = Math.min(o.life, a.life); o.mv = Math.max(o.mv, a.moved); o.ro.push(__sg(${tier}, 'roll', s).lost); o.ki.push(__sg(${tier}, 'kill', s).lost); o.tu.push(__sg(${tier}, 'stun', s).lost) }
                    const P = __p1(${tier}, true, 60, 0, 21, true); o.freq = P.chk; o.same = -1; for (const [h, q] of [[1, 21], [0, 21], [1, 7]]) { const v = __same(q === 21 ? P : __p1(${tier}, true, 60, 0, q, true), __p1(${tier}, true, 60, h, q, true)); if (v >= 0) o.same = v } /* 每一組都要完全相同；手動連跑兩次也要相同，證明比較本身可靠 */ g.setState('hold'); return o })()`)
                if (!df) ok(!K.n && !K.freq, `${nm}：普通難度沒有追身重擊`)
                else { const lo = Math.min(...K.st), hi = Math.max(...K.st); ok(K.n === 4 && lo > 0 && hi < 0.75, `${nm}：第一下站著會中（扣 ${Math.round(lo * 100)}～${Math.round(hi * 100)}%，不是必死）`); ok([...K.ro, ...K.ki, ...K.tu].every((v) => v === 0), `${nm}：翻滾躲得掉；王倒下、暈眩就取消`)
                    ok(K.life >= 0.7 && K.walk > K.life - 0.25, `${nm}：預警 ${K.life} 秒，用走的要 ${K.walk} 秒（扣掉 0.25 秒反應就來不及）`); ok(K.sec.every(([l, w]) => l - w > 0.25), `${nm}：第二段都走得掉（預警減掉最遠的走路時間最少剩 ${K.sec.length ? Math.min(...K.sec.map(([l, w]) => l - w)).toFixed(2) : '—'} 秒）`); ok(K.mv < 3, `${nm}：出招時站定`)
                    ok(K.freq >= (df === 1 ? 3 : 4) && K.freq <= (df === 1 ? 6 : 11), `${nm}：60 秒 ${K.freq} 次`); ok(K.same < 0, `${nm}：含追身重擊，手動與自動仍逐幀相同（${K.same}）`) }
                ok(r.hs < 0, `${nm}：手動與自動狩獵逐幀相同（${r.hs}）`); ok(r.rb === '' && r.rs > 0.85 && r.rs < 1.19, `${nm}：團本不套用（${r.rb}／${r.rs}）`)
            }
        }
    }
    console.log(bad ? `失敗 ${bad} 項` : '全部通過')
} catch (e) { console.error(e); bad++ } finally { kill() }
process.exit(bad ? 1 : 0)
