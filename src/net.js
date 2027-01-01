// OLDLAND Survivors — 大廳連線層
// 遊戲是純靜態網站（沒有自己的伺服器），所以大廳用公開的 MQTT broker 當訊息中繼：
// 每個玩家把自己的位置 / 聊天發佈到同一組 topic，所有人訂閱它。
// 這裡是一個最小的 MQTT 3.1.1 over WebSocket 用戶端（只做 QoS 0），沒有相依套件。
// 之後若改用自己的伺服器，只要換掉這個檔案、維持 create() 的介面即可。
// 2026-12-16 自架 broker（mqtt.oldland.tw）：opts.url 指定時只連這一台（不退回公共 broker：各環境的頻道與身分驗證都在自架的那台），
//   連線時把登入憑證（Supabase access token）放在網址上，由 VPS 的 Caddy 先驗證（tools/mqtt/）；拿不到憑證就稍後重試。
// 2026-12-19 暫離寬限（背景切換）：「連線斷了」和「人離開了」分開。
//   · 每一次撥號有自己的連線序號（整個頁面只增不減，換新的 create() 也接著數）；遺囑＝「A<序號>」（暫離），不再是空字串（離開）。
//   · 只有主動關閉（登出、回標題、關掉頁面）才送空字串＝真的離開；close(true)（頁面進入瀏覽器快取）送暫離。
//   · 收到暫離或太久沒消息的人，畫面上保留最多 AWAY_MS（從最後一次真的收到位置算起），之後才清掉——不會因為舊連線的遺囑晚到而蓋掉新連線（序號比較舊的不採用）。
// 2026-12-26 在線名冊（T-ONLINE）：「在不在線上」和「村莊裡的位置與畫面」分開判定。
//   · 前景的人照舊用位置封包證明在線；分頁在背景時瀏覽器不給畫面節拍、送不出位置，背景自動狩獵改送「H<序號>,<聊天金鑰代號>」（約 28 位元組，最多每 50 秒一則，跟著既有的背景喚醒送）。
//   · 在線人數只看名冊：位置有效 AWAY_MS、背景訊號有效 PRES_MS；網頁凍結、斷線、停止狩獵就不再有訊號，時間到自動移除。同一個帳號只算一次。
//   · 舊版用戶端不認得 H，直接略過。keepalive 30 → 60 秒：背景計時器每分鐘才醒一次，30 秒會讓 broker 一直切斷背景的連線。
//   · wake()：回到前景、網路恢復、頁面從快取恢復時立刻重連（不等退避的計時器），連線看起來還在但可能已經死掉時先測一次。
// 2026-12-28 城鎮同步改版（T-F04，正式開服優化）：流量不再是「每個人每 0.12～2.5 秒把完整資料送給所有人」。
//   · 名片 p/<代號> ＝ 外觀與狀態的完整資料，只在內容改變、剛上線時送；平常每 15 秒一則約 20 位元組的心跳（L）。
//   · 移動 m ＝ 位置＋速度，只有在村莊、畫面在前景的人訂閱。收到的人照速度推算，送的人只在「別人推算的位置」偏離太多、停下、衝刺時才補一則。
//   · 剛進村的人送 N（名片＋請大家報到），大家只回給他一個人（w/<他的代號>），不再對所有人廣播；同時很多人進村時才改成合併廣播。
//   · 漏掉的東西會自己補：心跳帶著名片版本，對不上就問本人要（?）。人越多，移動的間隔與容許誤差越大。
(() => {
'use strict'
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt']
const enc = new TextEncoder(), dec = new TextDecoder()
let CONN = 0 // 這個頁面撥過幾次號（所有連線共用，只增不減）

// ── 大廳在線狀態的規則（game.js 的城鎮、戰友、觀戰共用；tools/test-net-away.mjs 直接測這一段）
const AWAY_MS = 60000, QUIET_MS = 36000 // 心跳每 15 秒：連續漏兩則才顯示暫離（切到背景、斷線的人自己或中繼會明說，不用等這個時間）
const HB_MS = 15000 // 站著不動、出征中的心跳
const EXT_MS = 2600 // 收到移動後最多照速度推算多久；超過就當作停在那裡（一直走的人最久 2.1 秒會補一則）
const SEE_MAX = 400 // 最多記住幾位玩家（畫面上另外只畫最近的，見 game.js 的 TOWN_DRAW）
const RATE = [[40, 120, 6, 1000], [100, 160, 10, 1300], [200, 220, 14, 1700], [Infinity, 300, 20, 2100]] // [村莊裡幾人以內, 兩則移動的最短間隔 ms, 容許誤差 px, 一直走時最久多久補一則 ms]
const rateOf = (n) => RATE.find((r) => n <= r[0])
const MOVE_RE = /^([\w-]{1,16}),([1-9]\d{0,8}),(\d{1,4}),(\d{1,4}),([0-7]),([012]),(-?\d{1,3}),(-?\d{1,3})$/
const HERE_RE = /^([LQ])([1-9]\d{0,8}),(\d{1,6}),(\d{1,4}),(\d{1,4}),([012])(?:,(\d{1,6}),(\d{1,2}))?$/
const PRES_MS = 150000, BEAT_MS = 50000, PRES_MAX = 500 // 背景訊號的有效時間（電腦忙碌時瀏覽器曾隔 118～146 秒才喚醒）、最短間隔、名冊上限
const lobby = {
    AWAY_MS, QUIET_MS, PRES_MS, BEAT_MS, HB_MS, EXT_MS, SEE_MAX, rateOf,
    // 位置頻道的非 JSON 內容：'' ＝離開；'A<序號>'＝暫離（那條連線的遺囑，或自己進背景時送的）
    mark(txt) { if (!txt) return { k: 'leave' }; if (txt[0] === 'A' && txt.length <= 12) { const c = +txt.slice(1); return Number.isInteger(c) && c >= 0 ? { k: 'away', c } : null } const h = /^H(\d{1,9}),(k[0-9a-f]{15})$/.exec(txt); if (h) return { k: 'beat', c: +h[1], kid: h[2] }; const l = HERE_RE.exec(txt); return l ? { k: 'here', q: l[1] === 'Q', c: +l[2], v: +l[3], x: +l[4], y: +l[5], f: +l[6], t: +l[7] || 0, vw: +l[8] || 0 } : null },
    // 心跳：L＝我還在（連線序號、名片版本、位置、0 站著／1 移動／2 衝刺；出征中再加經過秒數與觀戰人數）；Q＝同樣內容，另外請剛才移動過的人把位置回給我（回到村莊時用）
    here: (c, v, x, y, f, t, vw, q) => (q ? 'Q' : 'L') + [c, v, Math.round(x), Math.round(y), f].join(',') + (t || vw ? ',' + (t | 0) + ',' + Math.min(99, vw | 0) : ''),
    // 名片版本＝內容算出來的數字：收到的人自己重算，和本人心跳帶的版本不同就向本人要，所以名片漏了或內容不是本人的，最多一次心跳就會更正
    hash(t) { let h = 2166136261; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619); return (h >>> 0) % 999999 + 1 },
    // 名片：C<版本>[…]＝更新；N<版本>[…]＝剛上線，請大家報到。陣列的欄位在 game.js 的 netCard
    card(txt) { const m = /^([CN])(\d{1,6})(?=\[)/.exec(txt); if (!m) return null; let a; try { a = JSON.parse(txt.slice(m[0].length)) } catch (_) { return null } return Array.isArray(a) ? { n: m[1] === 'N', v: +m[2], a } : null },
    // 移動 m：代號, 連線序號, x, y, 方向, 0 站著／1 移動／2 衝刺, 速度 x, 速度 y（px／秒）
    move(txt) { const m = MOVE_RE.exec(txt); return m ? { id: m[1], c: +m[2], x: +m[3], y: +m[4], d: +m[5], f: +m[6], vx: +m[7], vy: +m[8] } : null },
    moveMsg: (id, c, s, d) => [id, c, s.x, s.y, d, s.f, s.vx, s.vy].join(','),
    // 送的一方 s：{ 上次送出的 x y f vx vy t，和量到的速度 mx my }。每幀呼叫 track 量速度（撞牆滑行也是實際走的速度；閃現那一幀的跳動不算）
    track(s, x, y, f, dt) {
        if (s.px !== undefined && dt > 0) {
            const ix = (x - s.px) / dt, iy = (y - s.py) / dt
            if (!f) s.mx = s.my = 0
            else if (ix * ix + iy * iy < 360000) { const k = f !== s.pf ? 1 : 1 - Math.exp(-dt / 0.06); s.mx += (ix - s.mx) * k; s.my += (iy - s.my) * k }
        }
        s.px = x; s.py = y; s.pf = f
    },
    // 現在要不要送一則移動（n＝村莊裡看得到的人數）；要送就更新 s 並回傳 true
    due(s, x, y, f, now, n) {
        const R = rateOf(n), age = now - s.t
        let go = f !== s.f
        if (age < (go || f === 2 ? RATE[0][1] : R[1])) return false // 起步、停下、衝刺：人再多也只等 0.12 秒
        if (!go) { const a = Math.min(age, EXT_MS) / 1000, ex = s.x + s.vx * a - x, ey = s.y + s.vy * a - y, e = f ? R[2] : 1.5; go = ex * ex + ey * ey > e * e || (f > 0 && age >= R[3]) }
        if (go) { s.x = Math.round(x); s.y = Math.round(y); s.f = f; s.vx = f ? Math.round(s.mx) || 0 : 0; s.vy = f ? Math.round(s.my) || 0 : 0; s.t = now }
        return go
    },
    sender: () => ({ x: -99, y: -99, f: 0, vx: 0, vy: 0, t: -1e9, mx: 0, my: 0, px: undefined, py: 0, pf: 0 }),
    // 收的一方：記下一則移動；at() 回傳現在應該在哪裡（照速度推算，最多 EXT_MS）
    put(o, x, y, f, vx, vy, now) { o.tx = x; o.ty = y; o.vx = f ? vx : 0; o.vy = f ? vy : 0; o.mt = now; o.moving = f > 0 },
    at(o, now) { const a = Math.max(0, Math.min(now - (o.mt || 0), EXT_MS)) / 1000; if (o.moving && now - (o.mt || 0) > EXT_MS) o.moving = false; return [o.tx + (o.vx || 0) * a, o.ty + (o.vy || 0) * a] },
    // 正在照一則還有效的移動走：心跳與名片裡的位置不必採用（移動那邊比較準）
    going: (o, now) => !!o.moving && !!(o.vx || o.vy) && now - (o.mt || 0) < EXT_MS,
    // 指定收件人的小訊息（w/ 頻道）的額度：每秒 3 則、最多累積 8 則，比中繼的上限（每秒 5、累積 15）低，留給私訊與觀戰。用完就改成合併廣播
    take(b, now) { b.n = Math.min(8, b.n + (now - b.t) * 0.003); b.t = now; if (b.n < 1) return false; b.n--; return true },

    // ── 在線名冊 map：id → { c 連線序號, kid 聊天金鑰代號, exp 有效到什麼時候 }
    // 收到在線證明：ms＝有效多久。回傳 1＝新來的（或換了連線、過期後回來）、0＝本來就在、-1＝舊連線晚到的，不採用
    on(map, id, c, kid, now, ms) {
        let r = map.get(id)
        if (r && c && r.c && c < r.c) return -1
        const fresh = !r || r.exp <= now || (c && c !== r.c)
        if (!r) { if (map.size >= PRES_MAX) { for (const [k, v] of map) if (v.exp <= now) map.delete(k); if (map.size >= PRES_MAX) return -1 } r = { c: 0, kid: '', exp: 0 }; map.set(id, r) }
        if (c) r.c = c; r.kid = kid || ''; r.exp = now + ms
        return fresh ? 1 : 0
    },
    // 暫離（切到背景、停止背景狩獵、斷線的遺囑）：最多再留 AWAY_MS；期間有新的證明就恢復
    cut(map, id, c, now) { const r = map.get(id); if (r && !(r.c && c < r.c)) r.exp = Math.min(r.exp, now + AWAY_MS) },
    // 有幾個帳號在線（不含自己 me）：vidOf 查伺服器登記的帳號代號，查不到的不算；過期的順便清掉
    count(map, now, vidOf, me) {
        const s = new Set()
        for (const [id, r] of map) { if (r.exp <= now) { map.delete(id); continue } const v = vidOf(r, id); if (v && v !== me) s.add(v) }
        return s.size
    },
    // 對某位玩家套用一則暫離／位置：舊連線的消息（序號比目前小）不採用，回傳 false
    away(o, c, now) { if (!o || (o.conn && c < o.conn)) return false; if (!o.away) { o.away = true; o.awAt = now } o.moving = false; return true },
    live(o, c, now) { if (o.conn && c && c < o.conn) return false; if (c) o.conn = c; o.away = false; o.seen = now; return true },
    // 每幀：更新暫離顯示（明確暫離，或安靜超過 QUIET_MS）、清掉過了寬限期的人；同一個帳號（vid）重新整理後只留最新的那位
    prune(map, now, vidOf) {
        let vids = null
        for (const [id, o] of map) {
            if (now - o.seen > AWAY_MS) { map.delete(id); continue }
            const q = o.away || now - o.seen > QUIET_MS
            if (q !== !!o.afk) { o.afk = q; if (q && !o.awAt) o.awAt = now; if (!q) o.awAt = 0 }
            const v = vidOf ? vidOf(o) : ''
            if (v) { vids = vids || new Map(); const p = vids.get(v); if (!p) vids.set(v, [id, o]); else { const keepNew = o.seen >= p[1].seen; map.delete(keepNew ? p[0] : id); if (keepNew) vids.set(v, [id, o]) } }
        }
    },
}

function str(s) { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b] }
function packet(head, body) {
    const len = []; let n = body.length
    do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; len.push(d) } while (n)
    return new Uint8Array([head, ...len, ...body])
}

// opts: { base, id, subs: [子 topic…], onMsg(sub, bytes: Uint8Array), onStatus('connecting' | 'online' | 'offline'), quiet() }
//   quiet()（選填）：回傳 true ＝這個人不對外公開自己在不在線（隱身中的 GM）：撥號時不留遺囑、關閉時不送離開
// 只訂閱需要的 topic（預設全部）；觀戰串流這類大流量 topic 用 sub() / unsub() 動態訂閱，沒在看的人不會收到。
function create(opts) {
    const base = opts.base + '/', subs = new Set(opts.subs || ['#'])
    const subPacket = (head, topics) => { const body = [0, 1]; for (const t of topics) { body.push(...str(base + t)); if (head === 0x82) body.push(0) } return packet(head, body) }
    let ws = null, ready = false, closed = false, buf = new Uint8Array(0), pingT = null, retryT = null, fails = 0, broker = 0, lastRx = 0, pingAt = 0, opening = 0, conn = 0, probeT = null, waiting = false
    const status = (s) => { api.status = s; try { opts.onStatus && opts.onStatus(s) } catch (_) { } }

    function open() {
        if (closed) return
        clearTimeout(retryT); retryT = null
        status('connecting'); ready = false; buf = new Uint8Array(0); waiting = true
        if (opts.url) { // 自架：先拿登入憑證（可能要先換新），拿到後再連
            const at = ++opening
            Promise.resolve().then(() => opts.token && opts.token()).then((t) => { if (at === opening && !closed) dial(opts.url + (t ? '?t=' + encodeURIComponent(t) : '')) }, () => { if (at === opening && !closed) { waiting = false; retry() } })
            return
        }
        dial(BROKERS[broker % BROKERS.length])
    }
    function dial(url) {
        let sock
        waiting = false
        try { sock = new WebSocket(url, 'mqtt') } catch (_) { return retry() }
        ws = sock; sock.binaryType = 'arraybuffer'
        const my = ++CONN
        const guard = setTimeout(() => { if (!ready && ws === sock) cut() }, 8000)
        sock.onopen = () => {
            // CONNECT：clean session + 遺囑（斷線時 broker 代發「A<這條連線的序號>」＝暫離；寬限期過了別人自己清掉）
            const cid = 'ols-' + opts.id + '-' + Math.random().toString(36).slice(2, 6)
            const q = !!(opts.quiet && opts.quiet())
            sock.send(packet(0x10, [...str('MQTT'), 4, q ? 0x02 : 0x06, 0, 60, ...str(cid), ...(q ? [] : [...str(base + 'p/' + opts.id), ...str('A' + my)])]))
        }
        sock.onmessage = (ev) => {
            if (ws !== sock) return
            lastRx = Date.now()
            const inc = new Uint8Array(ev.data), m = new Uint8Array(buf.length + inc.length); m.set(buf); m.set(inc, buf.length); buf = m
            for (;;) {
                if (buf.length < 2) return
                let mul = 1, len = 0, i = 1, d
                do { if (i >= buf.length) return; d = buf[i++]; len += (d & 127) * mul; mul *= 128 } while (d & 128 && i < 5)
                if (buf.length < i + len) return
                const type = buf[0] >> 4, flags = buf[0] & 15, body = buf.subarray(i, i + len)
                buf = buf.slice(i + len)
                if (type === 2) { // CONNACK
                    if (body[1] !== 0) { sock.close(); return }
                    clearTimeout(guard); ready = true; fails = 0; conn = my; pingAt = 0
                    if (subs.size) sock.send(subPacket(0x82, [...subs])) // 空的 SUBSCRIBE 違反協定（自架的 mosquitto 會斷線）
                    clearInterval(pingT); pingT = setInterval(() => {
                        if (ws !== sock) return
                        const t = Date.now()
                        if (pingAt && lastRx >= pingAt) pingAt = 0 // 上一次心跳有回應
                        if (pingAt && t - pingAt > 40000) return cut() // 半開連線：心跳一直沒有回應（不能只看多久沒收到東西：背景計時器一分鐘才醒一次）
                        if (!pingAt) pingAt = t
                        try { sock.send(new Uint8Array([0xC0, 0])) } catch (_) { }
                    }, 15000)
                    status('online')
                } else if (type === 3) { // PUBLISH
                    const tl = (body[0] << 8) | body[1]; let off = 2 + tl
                    const topic = dec.decode(body.subarray(2, off)); if ((flags >> 1) & 3) off += 2
                    if (topic.startsWith(base)) { try { opts.onMsg(topic.slice(base.length), body.subarray(off)) } catch (e) { console.warn('net msg', e) } }
                }
            }
        }
        sock.onclose = () => { clearTimeout(guard); if (ws !== sock) return; clearInterval(pingT); clearTimeout(probeT); ws = null; ready = false; if (!closed) retry() }
        sock.onerror = () => { }
    }
    let quick = false
    function retry() {
        const q = quick; quick = false
        if (!q) { fails++; if (fails % 2 === 0) broker++ } // 連兩次失敗才換備援 broker，避免玩家被分散到不同中繼
        status('offline')
        clearTimeout(retryT); retryT = setTimeout(open, q ? 300 : Math.min(15000, 1000 * 2 ** Math.min(fails, 4)))
    }
    // 放掉目前這條已經死掉的連線，馬上換新的。不能等瀏覽器的 onclose：對方沒有回應時，關閉要等好幾秒（各家不同）才會通知。舊連線晚到的訊息與通知都不採用（ws !== sock）
    function cut() {
        const s = ws; if (!s) return
        clearInterval(pingT); clearTimeout(probeT); ws = null; ready = false
        try { s.close() } catch (_) { }
        retry()
    }
    // 回到前景／網路恢復：斷著就馬上重連（退避重來）；連著但很久沒收到東西（手機在背景時被系統切斷、連線變成半開）就送一次心跳，3 秒內沒回應就重連
    // idle、wait：多久沒收到東西才測、等回應多久（毫秒）。團本與世界 BOSS 收不到戰況時用比較短的時間（2027-01-01 T-RAIDNET：戰鬥中等 45～60 秒的半開偵測等於整場斷線）
    function wake(idle = 5000, wait = 3000) {
        if (closed) return
        if (!ws) { if (waiting) return; fails = 0; open(); return } // 正在拿憑證的就等它
        if (!ready) return // 正在撥號（8 秒內會有結果）
        if (Date.now() - lastRx < idle) return
        const s = ws, t0 = lastRx
        try { s.send(new Uint8Array([0xC0, 0])) } catch (_) { }
        clearTimeout(probeT); probeT = setTimeout(() => { if (ws === s && lastRx === t0) { fails = 0; quick = true; cut() } }, wait)
    }
    const api = {
        status: 'offline',
        get online() { return ready },
        get conn() { return conn }, // 目前這條連線的序號（位置封包帶著它，別人才分得出新舊連線）
        wake,
        // 還在瀏覽器裡排隊、沒送出去的位元組（網路塞住時會變大）：觀戰快照用它判斷要不要丟掉過期的畫面
        get buffered() { return ws ? ws.bufferedAmount : 0 },
        // data：字串或 Uint8Array（二進位）
        pub(sub, data) {
            if (!ready || !ws || ws.readyState !== 1) return false
            try {
                const tb = enc.encode(base + sub), pl = typeof data === 'string' ? enc.encode(data) : data
                const len = []; let n = 2 + tb.length + pl.length
                do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; len.push(d) } while (n)
                const out = new Uint8Array(1 + len.length + 2 + tb.length + pl.length); let o = 0
                out[o++] = 0x30; for (const d of len) out[o++] = d
                out[o++] = tb.length >> 8; out[o++] = tb.length & 255; out.set(tb, o); o += tb.length; out.set(pl, o)
                ws.send(out); return true
            } catch (_) { return false }
        },
        sub(t) { if (subs.has(t)) return; subs.add(t); if (ready && ws) try { ws.send(subPacket(0x82, [t])) } catch (_) { } },
        unsub(t) { if (!subs.delete(t)) return; if (ready && ws) try { ws.send(subPacket(0xA2, [t])) } catch (_) { } },
        // soft：頁面只是被收進瀏覽器快取（可能還會回來）＝送暫離；平常（登出、回標題、關掉頁面）＝送空的狀態，大家馬上移除
        close(soft) {
            closed = true; opening++; clearTimeout(retryT); clearInterval(pingT); clearTimeout(probeT)
            const s = ws; ws = null
            if (s) { try { if (ready) { if (!(opts.quiet && opts.quiet())) s.send(packet(0x30, [...str(base + 'p/' + opts.id), ...(soft ? [...enc.encode('A' + conn)] : [])])); s.send(new Uint8Array([0xE0, 0])) } s.close() } catch (_) { } }
            ready = false; status('offline')
        }
    }
    open()
    return api
}
window.OLNet = { create, lobby }
})()
