// 奧蘭德・冒險的起點（封測收尾，T-FIN，2026-12-26 Beta）：村莊的冒險紀念碑、個人封測冒險紀錄（紀念卡）。
// 數字全部來自伺服器（supabase/schema.sql 的 @fin 段落，cbt_record）；這支只負責畫面：
//   一、活動狀態：fin_info（只在城鎮：進城、每 60 秒）。on:false → 紀念碑不出現，所有掛鉤都不動作。
//   二、紀念碑：地圖中間上方草地上的一座石碑（千里魔鏡與勇者榜的正後方；2026-12-30 從出生點南邊搬過來）（靜態場景物件：一張圖、y 排序、有碰撞、走近出現互動鈕），不進同步頻道。
//   三、紀念卡：一張 1080×1440 的畫布，視窗裡看到的就是下載的那一張（所見即所得，截圖或下載都一樣）。
//       只在打開視窗時畫一次；關閉就放掉畫布。伺服器同一個帳號每分鐘最多重算一次，這裡 60 秒內重開不再發請求。
//   五、未來預告（第二階段）：視窗的第二個分頁，六則正式開服的內容預告（插圖＋短文，一次看一則，可以左右滑）。只有畫面與文字，不連線、不承諾日期。
//   四、保存：轉成 PNG——手機優先用系統分享（可以直接存到相簿或傳到社群），不支援就下載；另外可以點卡片放大、長按儲存。
//   六、最終夜的倒數演出（第三階段）：伺服器的 'fin'.sch.<站別> = { photo, end }（營運在結算確認之後才設定；沒設定＝什麼都不發生）。
//       只在城鎮：集合合照的邀請（橫幅＋聊天一行）、畫面上方的倒數、煙火、最後 60 秒的大字倒數、結束時的感謝畫面。
//       全部是畫面演出，不發任何請求、不動任何資料；時程被延後或取消，下一次讀到（60 秒內）就跟著改。
// game.js 呼叫 OL_FIN(E) 把需要的東西交過來（和 OL_XMAS 相同的做法）。戰鬥中不發任何請求。
window.OL_FIN = (E) => {
    'use strict'
    const $ = (s) => document.querySelector(s), TAU = Math.PI * 2
    const fmt = (v) => Math.max(0, Math.floor(+v || 0)).toLocaleString('en-US')
    const STELE = { x: 980, y: 312, w: 98, h: 126, ax: 49, ay: 116, r: 30 } // 腳底（底座中心）在世界裡的位置（搬動時一起改：game.js 的 POI stele、schema.sql 擺攤位置規則的石碑保護範圍）；圖 112×144 以 0.875 倍畫
    const F = { pv: 0, pvPre: false, sx: null, info: null, at: 0, q: null, off: 0, im: null, ld: 0, obj: null, w: null, tab: 'rec', rec: null, recAt: 0, final: false, why: '', busy: false, cv: null, url: '', seen: false, msg: '' }
    F.obj = { k: 3, img: 'finStele', t: { w: STELE.w, h: STELE.h, ax: STELE.ax, ay: STELE.ay, r: STELE.r }, x: STELE.x, y: STELE.y }
    const srvNow = () => Date.now() + F.off
    const active = () => !!(F.info && F.info.on)
    const ready = () => active() && F.ld === 2

    function load() {
        if (F.ld) return
        F.ld = 1
        Promise.resolve(E.webpReady).then(() => E.fetchImg(E.aurl('props/fin-stele.png?v=1'))).then((im) => { F.im = im; E.IMG.finStele = im; F.ld = 2 }, () => { F.ld = 0 })
    }
    function apply(r) {
        F.info = r && r.ok ? r : { on: false }; F.at = Date.now()
        if (r && r.now) F.off = +r.now - Date.now()
        if (active()) load()
        else if (F.w) close()
    }
    function poll(force) {
        if (F.q) return F.q
        if (!E.acct()) return null
        if (!force && Date.now() - F.at < 60000) return null // 和聖誕活動相同：城鎮裡每 60 秒讀一次（最終夜的時程要在一分鐘內傳到每個人）
        F.q = E.rpc('fin_info', {}).then((r) => { F.q = null; apply(r) }, (e) => { F.q = null; F.at = Date.now() - 240000; if (E.noFn && E.noFn(e)) { F.at = Date.now() + 3600000; apply(null) } }) // 伺服器還沒有這個函式：一小時內不再問
        return F.q
    }
    const town = () => { poll(!F.info) }
    function townTick() { if (E.state === 'town' && !document.hidden) poll(false) }
    function townList(list, L, Tp, vw, vh) { const o = F.obj; if (ready() && !(o.x < L - 80 || o.x > L + vw + 80 || o.y < Tp - 20 || o.y > Tp + vh + 140)) list.push(o) }
    const collide = (p, push) => { if (ready()) push(p, STELE.x, STELE.y, STELE.r) }
    // 石碑上的金色銘文：柔和的呼吸光（常駐效果要耐看，不閃爍）；沒看過自己的紀錄之前，碑頂多一個提示
    function townFx(t) {
        if (!ready()) return
        E.scnGlow(STELE.x, STELE.y - 72, 20, '255,214,120', 0.2 + 0.1 * Math.sin(t * 1.3))
    }
    function townMark(sx, sy, at) { showDraw(); if (ready() && !F.seen && E.town.near !== POI && E.advMark) E.advMark(sx(STELE.x), sy(STELE.y - STELE.ay) - 8, at, '✦') }
    let POI = null

    // ───────────────────────── 最終夜：集合、倒數、煙火、感謝 ─────────────────────────
    const SH = { said: 0, key: '', called: false, ended: false, fw: [], next: 0, last: 0, tick: -1, demo: null }
    const tms = (v) => (typeof v === 'number' ? v : v ? Date.parse(v) : NaN)
    function sched() {
        const s = SH.demo || (F.info && F.info.on && F.info.sch); if (!s) return null
        const end = tms(s.end); if (!(end > 0)) return null
        const photo = tms(s.photo); return { end, photo: photo > 0 && photo < end ? photo : end - 300000 }
    }
    const THANKS = ['從第一隻史萊姆，到血月下的古龍——', '謝謝你陪奧蘭德走過最初的旅程。', '你留下的每一個腳印，都刻在冒險紀念碑上。']
    function boom(x, y, big) {
        const hue = (Math.random() * 360) | 0, n = big ? 56 : 34
        for (let i = 0; i < n && SH.fw.length < 220; i++) { const a = Math.random() * TAU, v = (big ? 150 : 110) * (0.35 + Math.random() * 0.75); SH.fw.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 20, t: 0, l: 0.9 + Math.random() * 0.6, h: hue + ((Math.random() * 40) | 0) - 20 }) }
        try { E.tone(180 + Math.random() * 60, 0.25, 'triangle', 0.03) } catch (_) { }
    }
    function showDraw() {
        const S = sched(), now = performance.now(), dt = Math.min(0.05, (now - (SH.last || now)) / 1000); SH.last = now
        if (!S) { if (SH.fw.length) SH.fw.length = 0; SH.key = ''; return }
        const key = S.end + ':' + S.photo; if (key !== SH.key) { SH.key = key; SH.called = SH.ended = false; SH.tick = -1; SH.said = 0 } // 時程改了（延後）：重新來過
        const t = srvNow(), rem = (S.end - t) / 1000, c = E.ctx, W = E.W, H = E.H
        if (t < S.photo || rem < -600) return
        if (!SH.called && rem > 0) { SH.called = true; const m = '📸 封測即將結束——冒險者們，到中央村的冒險紀念碑前集合，一起留下最後的合照吧！'; try { E.banner('到冒險紀念碑前集合合照！'); E.chatSys(m) } catch (_) { } }
        if (rem > 0 && rem <= 180 && SH.said < 1 && S.end - S.photo > 200000) { SH.said = 1; try { E.chatSys('⏳ 距離封測結束還有 3 分鐘。還沒到的冒險者，快到冒險紀念碑前集合！') } catch (_) { } }
        if (rem > 0 && rem <= 60 && SH.said < 2) { SH.said = 2; try { E.chatSys('✦ 最後一分鐘——和身邊的夥伴一起倒數吧！') } catch (_) { } }
        // 煙火：越接近結束越密；結束的那一刻連放
        if (now > SH.next && rem > -45) { SH.next = now + (rem <= 0 ? 240 : rem <= 60 ? 480 : 1000) * (0.6 + Math.random() * 0.8); boom(W * (0.1 + Math.random() * 0.8), H * (0.1 + Math.random() * 0.3), rem <= 0) }
        if (SH.fw.length) {
            c.save(); c.globalCompositeOperation = 'lighter'
            for (let i = SH.fw.length - 1; i >= 0; i--) { const q = SH.fw[i]; q.t += dt; if (q.t >= q.l) { SH.fw[i] = SH.fw[SH.fw.length - 1]; SH.fw.pop(); continue } q.vy += 90 * dt; q.vx *= 1 - 1.4 * dt; q.vy *= 1 - 1.4 * dt; q.x += q.vx * dt; q.y += q.vy * dt
                c.globalAlpha = 1 - q.t / q.l; c.fillStyle = `hsl(${q.h},95%,66%)`; c.fillRect(q.x - 2, q.y - 2, 4, 4) }
            c.restore()
        }
        c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round'
        if (rem > 60 && document.body.classList.contains('rsbar')) { // 伺服器的封測結束倒數條已經在畫面上（T-CLOSE）：不重複顯示
        } else if (rem > 60) { // 上方的倒數牌
            const m = Math.floor(rem / 60), s = Math.floor(rem % 60), txt = `封測結束倒數　${m}:${String(s).padStart(2, '0')}`, y = Math.min(150, H * 0.24)
            c.font = `bold 18px ${E.FONT}`; const w = c.measureText(txt).width + 36
            c.fillStyle = 'rgba(20,10,8,0.86)'; rr(c, W / 2 - w / 2, y - 19, w, 38, 8); c.fill(); c.strokeStyle = '#ffcf6a'; c.lineWidth = 2; c.stroke()
            c.fillStyle = '#ffe2a0'; c.fillText(txt, W / 2, y + 1)
        } else if (rem > 0) { // 最後 60 秒：大字；最後 10 秒每秒一聲
            const n = Math.ceil(rem), f = rem - Math.floor(rem), big = n <= 10, px = Math.min(H * (big ? 0.26 : 0.17), big ? 150 : 96) * (big ? 1 + 0.25 * f : 1), y = H * 0.27
            if (n !== SH.tick) { SH.tick = n; try { if (big) E.tone(n <= 3 ? 880 : 660, 0.14, 'square', 0.05); else if (n % 10 === 0) E.tone(520, 0.1, 'sine', 0.04) } catch (_) { } }
            c.font = `bold 18px ${E.FONT}`; c.lineWidth = 5; c.strokeStyle = 'rgba(0,0,0,0.8)'; c.strokeText('封測結束倒數', W / 2, y - px * 0.62 - 6); c.fillStyle = '#ffe2a0'; c.fillText('封測結束倒數', W / 2, y - px * 0.62 - 6)
            c.font = `bold ${px | 0}px ${E.FONT}`; c.lineWidth = Math.max(6, px * 0.09); c.strokeStyle = 'rgba(40,8,4,0.9)'; c.strokeText(String(n), W / 2, y); c.fillStyle = big ? '#ffcf6a' : '#fff3d0'; c.fillText(String(n), W / 2, y)
        } else if (!SH.ended) { SH.ended = true; showEnd() }
    }
    function showEnd() {
        if ($('#finEnd')) return
        css(); close()
        const el = document.createElement('div'); el.id = 'finEnd'
        const nm = E.name()
        el.innerHTML = `<div class="fe"><div class="fe1">O L D L A N D   S U R V I V O R S</div><div class="fe2">奧蘭德・冒險的起點</div><div class="fe3">—  刪檔封測　圓滿結束  —</div>`
            + `<div class="fe4">感謝你${nm ? '，' + E.esc(nm) : ''}。</div><div class="fe5">${THANKS.join('<br>')}</div><div class="fe6">我們，正式開服再見。</div>${window.OL_LAUNCH && OL_LAUNCH.on ? `<div class="fe7">預計正式開服　<b>${OL_LAUNCH.DAY}</b></div>` : ''}`
            + `<div class="febar"><button class="main" data-a="rec">我的冒險紀錄</button><button data-a="stay">留在村莊</button></div></div>`
        el.addEventListener('click', (e) => { const a = e.target.closest('[data-a]'); if (!a) return; el.remove(); if (a.dataset.a === 'rec') open() })
        document.body.appendChild(el); if (E.joyStop) E.joyStop()
        try { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => E.tone(f, 0.5, 'triangle', 0.06), i * 180)); E.chatSys('✦ 刪檔封測圓滿結束。感謝每一位最初的冒險者——我們正式開服再見！') } catch (_) { }
    }
    // 測試玩家在 Beta 預覽整段演出（只在自己的畫面：15 秒集合、60 秒倒數、感謝畫面；不連線、不影響別人）
    function demo() { close(); const t = srvNow(); SH.demo = { photo: t, end: t + 75000 }; setTimeout(() => { SH.demo = null }, 75000 + 50000) }

    // ───────────────────────── 未來預告（只有文字與插圖；內容與推出時間以正式公告為準） ─────────────────────────
    const PV = [
        { k: 'pv1', t: '血盟系統', s: '一個人的冒險，將成為一群人的故事', d: '與並肩作戰的夥伴締結血盟，擁有共同的名號與旗幟。從此，奧蘭德的每一場戰鬥都有人與你同行。' },
        { k: 'pv2', t: '血盟活動與攻城戰', s: '為了榮耀，向城池進軍', d: '血盟專屬的活動，以及血盟之間爭奪城池的大型戰役。集結盟友、擬定戰術——城牆上只會升起一面旗幟。' },
        { k: 'pv3', t: '主線劇情與章節 CG', s: '奧蘭德的故事，將被完整訴說', d: '這片土地為何被魔物吞沒？每一個章節都將擁有自己的主線故事，以及專屬的章節插畫。' },
        { k: 'pv4', t: '三轉職業', s: '覺醒之後，還有更高的境界', d: '二轉並不是終點。每一條道路都將迎來下一次蛻變——更強的力量，以及全新的戰鬥方式。' },
        { k: 'pv5', t: '跨職業融合技能', s: '當兩種力量交會', d: '不同職業的力量彼此交融，誕生前所未見的招式——屬於你的戰鬥方式，將有更多可能。' },
        { k: 'pv6', t: '第五章・全新冒險', s: '凜冬熔爐之後，旅程還沒結束', d: '新的土地、新的魔物、新的首領，正在地平線的另一端，等待最初的冒險者歸來。' }
    ]
    const pvSrc = (p) => E.aurl('fin/' + p.k + '.png?v=1')
    function pvHtml() {
        const p = PV[F.pv]
        return `<div class="fbody fpv"><div class="fpimg"><img alt="" draggable="false" src="${pvSrc(p)}"><span class="fptag">正式開服預告　${F.pv + 1} / ${PV.length}</span></div>`
            + `<div class="fside"><div class="fpt">${p.t}</div><div class="fps">${p.s}</div><div class="fpd">${p.d}</div>`
            + `<div class="fpnav"><button data-a="pv" data-d="-1" aria-label="上一則">‹</button><span class="fpdots">${PV.map((_, i) => `<i class="${i === F.pv ? 'on' : ''}" data-a="pvi" data-i="${i}"></i>`).join('')}</span><button data-a="pv" data-d="1" aria-label="下一則">›</button></div>`
            + `<div class="fnote">以上是開發中的內容預告，實際內容與推出時間以正式公告為準。</div></div></div>`
    }
    function pvGo(i) { F.pv = (i + PV.length) % PV.length; render(); try { E.tone(740, 0.06, 'sine', 0.035) } catch (_) { } }
    function tabGo(t) {
        if (F.tab === t) return
        F.tab = t; F.msg = ''
        if (t === 'pv' && !F.pvPre) { F.pvPre = true; for (const p of PV) { const im = new Image(); im.src = pvSrc(p) } } // 六張小圖一次載好（各約 20 KB），翻頁不閃
        render(); if (t === 'rec') recLoad(false)
    }

    // ───────────────────────── 紀錄 ─────────────────────────
    const WHY = { off: '冒險紀念碑還沒有開放。', none: '還沒有留下任何冒險紀錄——先去打一場吧。', banned: '這個帳號目前無法使用。', net: '連不上伺服器，請稍後再試。', old: '請先更新到最新版本。' }
    async function recLoad(force) {
        if (F.busy) return
        if (!force && F.rec && Date.now() - F.recAt < 60000) return
        F.busy = true; F.why = ''; render()
        let r = null
        try { r = await E.rpc('cbt_record', {}) } catch (e) { r = { ok: false, reason: E.noFn && E.noFn(e) ? 'old' : 'net' } }
        F.busy = false
        if (r && r.ok && r.rec) { F.rec = r.rec; F.recAt = Date.now(); F.final = !!r.final; F.stamp = +r.at || srvNow(); F.seen = true; try { localStorage.setItem('ol-fin-seen', '1') } catch (_) { } }
        else { F.why = WHY[(r && r.reason) || 'net'] || WHY.net; if (!F.rec) F.rec = null }
        cardFree(); render()
    }
    try { F.seen = localStorage.getItem('ol-fin-seen') === '1' } catch (_) { }

    // 這位冒險者的印記：只由上面的真實數字決定（給紀念卡一句屬於自己的話），不是遊戲裡的稱號
    function mark(R) {
        const sec = (R.play.secs | 0) + (R.hunt.secs | 0), red = (R.gear['4'] | 0) + (R.gear['5'] | 0)
        if ((R.wb.top | 0) > 0) return '血月下的先鋒'
        if (R.xb.rk && R.xb.rk <= 3) return '聖夜的討伐英雄'
        if (R.enh && R.enh[0] >= 13) return '神兵的鍛造者'
        if ((R.raid.wins | 0) >= 10) return '團隊的支柱'
        if (red >= 3) return '紅光眷顧之人'
        if ((R.souls || []).length >= 20) return '魂魄的收藏家'
        if ((R.play.kills | 0) >= 200000) return '萬魔的終結者'
        if ((R.hunt.secs | 0) >= 36000 && (R.hunt.secs | 0) > (R.play.secs | 0)) return '不眠的狩獵者'
        if (R.top && R.top[2] >= 2) return '覺醒的二轉勇者'
        if (sec >= 36000) return '踏遍奧蘭德的旅人'
        return '啟程的冒險者'
    }
    const hm = (s) => { s = Math.max(0, Math.floor(+s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${fmt(h)} 小時 ${m} 分` : `${m} 分鐘` }
    const big = (n) => { n = Math.max(0, +n || 0); return n >= 1e8 ? (n / 1e8).toFixed(n >= 1e9 ? 1 : 2).replace(/\.?0+$/, '') + ' 億' : n >= 1e4 ? (n / 1e4).toFixed(n >= 1e6 ? 0 : 1).replace(/\.0$/, '') + ' 萬' : fmt(n) }
    const clsName = (k) => (E.CLASSES[k] ? E.CLASSES[k].name : k)
    const dstr = (ms) => { const d = new Date(+ms + 8 * 3600000); const z = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}/${z(d.getUTCMonth() + 1)}/${z(d.getUTCDate())} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}` } // 台灣時間

    // 八格統計：[標題, 主要數字, 補充]。沒有的資料（0 場、沒強化過）照實顯示成「—」，不補數字
    function tiles(R) {
        const sec = (R.play.secs | 0) + (R.hunt.secs | 0), q = (k) => R.gear[k] | 0, wbN = (R.wb.n | 0) + (R.xb.n | 0), wbD = (+R.wb.dmg || 0) + (+R.xb.dmg || 0)
        const rare = q('3') + q('4') + q('5'), it = R.enh && E.ITEMS[R.enh[1]]
        return [
            ['冒險時間', sec ? hm(sec) : '—', sec ? `戰鬥 ${hm(R.play.secs)}・自動狩獵 ${hm(R.hunt.secs)}` : ''],
            ['出征場次', R.play.runs | 0 ? fmt(R.play.runs) + ' 場' : '—', R.play.runs | 0 ? `討伐成功 ${fmt(R.play.wins)} 場` : ''],
            ['擊殺怪物', R.play.kills | 0 ? fmt(R.play.kills) : '—', (R.hunt.runs | 0) ? `自動狩獵 ${fmt(R.hunt.runs)} 場` : ''],
            ['最高職業等級', R.top ? `Lv ${R.top[1]}` : '—', R.top ? clsName(R.top[0]) + (R.job[R.top[0]] && R.job[R.top[0]][1] ? '・滿級' : '') : ''],
            ['最高強化', R.enh ? `+${R.enh[0]}` : '—', it ? it.name : ''],
            ['稀有裝備', rare ? fmt(rare) + ' 件' : '—', rare ? [q('3') ? `紫 ${q('3')}` : '', q('4') ? `紅 ${q('4')}` : '', q('5') ? `金 ${q('5')}` : ''].filter(Boolean).join('・') : ''],
            ['團本通關', R.raid.wins | 0 ? fmt(R.raid.wins) + ' 次' : '—', R.raid.n | 0 ? `參戰 ${fmt(R.raid.n)} 場` : ''],
            ['世界 BOSS', wbN ? fmt(wbN) + ' 場' : '—', wbN ? `累計輸出 ${big(wbD)}` + (R.wb.top | 0 ? `・最高貢獻 ${R.wb.top} 次` : R.xb.rk ? `・聖誕榜第 ${R.xb.rk} 名` : '') : '']
        ]
    }

    // ───────────────────────── 紀念卡（畫布） ─────────────────────────
    const CW = 1080, CH = 1440
    const hs = (i, s) => { const v = Math.sin(i * 127.1 + s * 311.7) * 43758.5453; return v - Math.floor(v) }
    function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r); c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h); c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r); c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath() }
    const fit = (c, t, w, px, wt) => { let s = px; do { c.font = `${wt || 'bold'} ${s}px ${E.FONT}`; if (c.measureText(t).width <= w) break; s -= 2 } while (s > 16); return s }
    function cardFree() { if (F.cv) { F.cv.width = F.cv.height = 1; F.cv = null } if (F.url) { try { URL.revokeObjectURL(F.url) } catch (_) { } F.url = '' } }
    function cardDraw() {
        const R = F.rec; if (!R) return null
        const cv = F.cv || (F.cv = document.createElement('canvas')); cv.width = CW; cv.height = CH
        const c = cv.getContext('2d'); c.imageSmoothingEnabled = false
        // 夜空：深藍到暮紫，下緣是遠山與村莊的燈火（全部用程式畫，不載新圖）
        let g = c.createLinearGradient(0, 0, 0, CH); g.addColorStop(0, '#070b1c'); g.addColorStop(0.5, '#141433'); g.addColorStop(0.82, '#2a1a3a'); g.addColorStop(1, '#3a2030'); c.fillStyle = g; c.fillRect(0, 0, CW, CH)
        g = c.createRadialGradient(CW / 2, 330, 40, CW / 2, 330, 620); g.addColorStop(0, 'rgba(255,206,120,0.20)'); g.addColorStop(1, 'rgba(255,206,120,0)'); c.fillStyle = g; c.fillRect(0, 0, CW, 900)
        for (let i = 0; i < 150; i++) { const x = hs(i, 1) * CW, y = hs(i, 2) * 980, s = hs(i, 3) < 0.12 ? 4 : 2; c.fillStyle = `rgba(255,${230 + ((hs(i, 4) * 25) | 0)},${190 + ((hs(i, 5) * 60) | 0)},${0.18 + hs(i, 6) * 0.5})`; c.fillRect(x | 0, y | 0, s, s) }
        c.fillStyle = 'rgba(8,8,22,0.55)'; c.beginPath(); c.moveTo(0, CH); c.lineTo(0, 1290)
        for (let x = 0; x <= CW; x += 60) c.lineTo(x, 1290 - 40 * Math.abs(Math.sin(x * 0.011)) - 26 * hs(x, 7))
        c.lineTo(CW, CH); c.closePath(); c.fill()
        // 邊框：雙層金線＋四角
        c.strokeStyle = '#d9b45a'; c.lineWidth = 4; c.strokeRect(26, 26, CW - 52, CH - 52)
        c.strokeStyle = 'rgba(217,180,90,0.45)'; c.lineWidth = 2; c.strokeRect(40, 40, CW - 80, CH - 80)
        c.fillStyle = '#d9b45a'; for (const [x, y] of [[26, 26], [CW - 26, 26], [26, CH - 26], [CW - 26, CH - 26]]) { c.save(); c.translate(x, y); c.rotate(Math.PI / 4); c.fillRect(-11, -11, 22, 22); c.restore() }
        c.textAlign = 'center'; c.textBaseline = 'alphabetic'
        // 標題
        c.fillStyle = 'rgba(233,223,198,0.7)'; c.font = `bold 26px ${E.FONT}`; c.fillText('O L D L A N D   S U R V I V O R S', CW / 2, 104)
        g = c.createLinearGradient(0, 124, 0, 204); g.addColorStop(0, '#fff3c4'); g.addColorStop(0.55, '#ffcf6a'); g.addColorStop(1, '#c98a2e')
        c.font = `bold 78px ${E.FONT}`; c.lineJoin = 'round'; c.lineWidth = 10; c.strokeStyle = 'rgba(0,0,0,0.55)'; c.strokeText('奧蘭德・冒險的起點', CW / 2, 196); c.fillStyle = g; c.fillText('奧蘭德・冒險的起點', CW / 2, 196)
        c.fillStyle = '#e9dfc6'; c.font = `bold 34px ${E.FONT}`; c.fillText('—  刪檔封測 冒險紀錄  —', CW / 2, 254)
        // 角色：光圈＋站姿
        const hx = 214, hy = 470
        g = c.createRadialGradient(hx, hy - 60, 10, hx, hy - 60, 160); g.addColorStop(0, 'rgba(255,220,150,0.5)'); g.addColorStop(1, 'rgba(255,220,150,0)'); c.fillStyle = g; c.beginPath(); c.arc(hx, hy - 60, 160, 0, TAU); c.fill()
        c.fillStyle = 'rgba(0,0,0,0.4)'; c.beginPath(); c.ellipse(hx, hy + 4, 70, 20, 0, 0, TAU); c.fill()
        const heroOk = E.heroTo(c, F.final && !E.save ? R.cls : '', hx, hy, 2.6)
        // 名字、職業、印記
        const C = E.CLASSES[R.cls] || {}, nx = 392
        c.textAlign = 'left'
        fit(c, R.name || '無名的勇者', 620, 76); c.lineWidth = 8; c.strokeStyle = 'rgba(0,0,0,0.6)'; c.strokeText(R.name || '無名的勇者', nx, 372); c.fillStyle = '#ffffff'; c.fillText(R.name || '無名的勇者', nx, 372)
        c.font = `bold 40px ${E.FONT}`; c.fillStyle = C.c || '#9cd0ff'; const cn = clsName(R.cls) + (R.job[R.cls] ? `　JOB Lv ${R.job[R.cls][0]}` : ''); c.fillText(cn, nx, 432)
        const mk = '「' + mark(R) + '」'; c.font = `bold 38px ${E.FONT}`; c.fillStyle = '#ffd98a'; c.fillText(mk, nx - 14, 492)
        c.font = `bold 30px ${E.FONT}`; c.fillStyle = 'rgba(233,223,198,0.85)'; c.fillText(`第 ${String(R.no | 0).padStart(4, '0')} 位冒險者　・　踏上旅途 ${R.days | 0} 天`, nx, 540)
        // 八格統計
        const T = tiles(R), gx = 60, gy = 578, tw = 472, th = 130, gap = 14
        T.forEach((t, i) => {
            const x = gx + (i % 2) * (tw + gap), y = gy + ((i / 2) | 0) * (th + gap)
            rr(c, x, y, tw, th, 14); c.fillStyle = 'rgba(10,10,24,0.62)'; c.fill(); c.strokeStyle = 'rgba(217,180,90,0.5)'; c.lineWidth = 2; c.stroke()
            c.fillStyle = '#d9b45a'; c.fillRect(x, y + 20, 6, th - 40)
            c.textAlign = 'left'; c.font = `bold 32px ${E.FONT}`; c.fillStyle = '#cdbb8e'; c.fillText(t[0], x + 26, y + 40)
            fit(c, t[1], tw - 52, 54); c.fillStyle = t[1] === '—' ? 'rgba(233,223,198,0.4)' : '#fff3d0'; c.fillText(t[1], x + 26, y + 92)
            if (t[2]) { fit(c, t[2], tw - 52, 26); c.fillStyle = 'rgba(233,223,198,0.72)'; c.fillText(t[2], x + 26, y + 120) }
        })
        // 收藏：魂魄（依品質的小光點）、寵物、稱號
        const sy0 = gy + 4 * (th + gap), souls = R.souls || [], pets = (R.pets || []).filter((k) => !/^cp_/.test(k)) // 封測限定寵物不算聖誕寵物
        rr(c, gx, sy0, CW - gx * 2, 104, 14); c.fillStyle = 'rgba(10,10,24,0.62)'; c.fill(); c.strokeStyle = 'rgba(217,180,90,0.5)'; c.lineWidth = 2; c.stroke()
        const cell = (i, lab, val, sub) => { const x = gx + 26 + i * 322; c.textAlign = 'left'; c.font = `bold 30px ${E.FONT}`; c.fillStyle = '#cdbb8e'; c.fillText(lab, x, sy0 + 40); c.font = `bold 42px ${E.FONT}`; c.fillStyle = val === '—' ? 'rgba(233,223,198,0.4)' : '#fff3d0'; c.fillText(val, x, sy0 + 86); if (sub) { const w = c.measureText(val).width; sub(x + w + 16, sy0 + 72) } }
        cell(0, '魂魄收藏', souls.length ? souls.length + ' 種' : '—', (x, y) => { const n = [0, 0, 0, 0, 0]; for (const s of souls) n[Math.min(4, E.tfq(s))]++; let k = 0; for (let q = 4; q >= 0; q--) for (let j = 0; j < n[q] && k < 9; j++, k++) { c.fillStyle = E.RARITY[q][1]; c.beginPath(); c.arc(x + k * 16, y, 6, 0, TAU); c.fill() } })
        cell(1, '聖誕寵物', pets.length ? pets.length + ' 隻' : '—')
        cell(2, '稱號', R.titles | 0 ? (R.titles | 0) + ' 個' : '—')
        // 結語
        c.textAlign = 'center'; c.font = `bold 38px ${E.FONT}`; c.fillStyle = '#ffe2a0'; c.fillText('感謝你，成為奧蘭德最初的冒險者。', CW / 2, 1318)
        c.font = `bold 24px ${E.FONT}`; c.fillStyle = 'rgba(233,223,198,0.7)'; c.fillText(`${F.final ? '最終紀錄' : '紀錄時間'} ${dstr(F.stamp || srvNow())}　・　play.oldland.tw`, CW / 2, 1372)
        cv._hero = heroOk
        return cv
    }

    // ───────────────────────── 視窗 ─────────────────────────
    function css() {
        if ($('#finCss')) return
        const st = document.createElement('style'); st.id = 'finCss'
        st.textContent = `#fin{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:#04070ccc}
#fin .fw{display:flex;flex-direction:column;max-width:calc(100vw - 12px);max-height:calc(100vh - 12px);max-height:calc(100dvh - 12px);box-sizing:border-box}
#fin .fbody{display:flex;flex-direction:column;align-items:center;gap:8px;min-height:0;flex:1}
#fin .fcard{flex:none;border-radius:6px;line-height:0}
#fin .fcard canvas{display:block;height:min(640px,calc(100vh - 196px));height:min(640px,calc(100dvh - 196px));width:auto;aspect-ratio:3/4;image-rendering:auto;cursor:zoom-in;border-radius:6px}
#fin .fbar{display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;flex:none}
#fin .fbar button{min-width:132px;min-height:44px;padding:6px 16px;border:1px solid var(--gold2,#d9b45a);border-radius:5px;background:#2a1a0e;color:#ffe2a0;font:inherit;font-weight:bold;font-size:15px;cursor:pointer}
#fin .fbar button.main{background:linear-gradient(#8a2a1a,#5a160e);border-color:#ffcf6a;color:#fff3d0}
#fin .fbar button:disabled{opacity:.5;cursor:default}
#fin .fnote{font-size:12px;color:#cdbb8e;text-align:center;flex:none;max-width:480px}
#fin .fmsg{min-height:18px;font-size:13px;color:#ffb0a0;text-align:center;flex:none}#fin .fmsg.ok{color:#a8e6a0}
#fin .fwait{display:flex;align-items:center;justify-content:center;width:min(480px,86vw);height:min(420px,60vh);color:#cdbb8e;font-size:15px;text-align:center;padding:0 18px;box-sizing:border-box}
#fin .ftabs{display:inline-flex;gap:6px;vertical-align:middle}
#fin .ftabs button{min-width:104px;min-height:36px;padding:2px 12px;border:1px solid #6b5a36;border-radius:5px;background:#1a1510;color:#cdbb8e;font:inherit;font-weight:bold;font-size:15px;cursor:pointer}
#fin .ftabs button.on{background:#5a2412;border-color:#ffcf6a;color:#fff3d0}
#fin .fpv{width:min(480px,calc(100vw - 52px));touch-action:pan-y;user-select:none;-webkit-user-select:none}
#fin .fpimg{position:relative;width:100%;aspect-ratio:2/1;border:2px solid #d9b45a;border-radius:6px;overflow:hidden;background:#0a0a18;flex:none;line-height:0;box-sizing:border-box}
#fin .fpimg img{width:100%;height:100%;image-rendering:pixelated;display:block;pointer-events:none}
#fin .fptag{position:absolute;left:8px;top:8px;padding:3px 9px;border-radius:3px;background:#8a2a1ae6;color:#fff3d0;font-size:12px;font-weight:bold;line-height:1.4;letter-spacing:1px}
#fin .fpv .fside{width:100%}
#fin .fpt{font-size:24px;font-weight:bold;color:#ffcf6a;text-align:center}
#fin .fps{font-size:15px;color:#ffe2a0;text-align:center;margin-top:2px}
#fin .fpd{font-size:15px;line-height:1.7;color:#e9dfc6;margin:8px 4px 0;min-height:5.1em}
#fin .fpnav{display:flex;align-items:center;justify-content:center;gap:12px;margin:6px 0}
#fin .fpnav button{width:52px;height:44px;border:1px solid #d9b45a;border-radius:5px;background:#2a1a0e;color:#ffe2a0;font-size:24px;line-height:1;cursor:pointer}
#fin .fpdots{display:flex}#fin .fpdots i{width:10px;height:10px;border-radius:50%;background:#5a4a2c;background-clip:padding-box;border:7px solid transparent;box-sizing:content-box;cursor:pointer}
#fin .fpdots i.on{background-color:#ffcf6a}
#fin .fpv .fnote{max-width:none}
#finEnd{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;background:radial-gradient(ellipse at 50% 40%,#2a1420cc,#04070ce6 70%);animation:finIn 1.6s ease both;text-align:center}
@keyframes finIn{from{opacity:0}to{opacity:1}}
#finEnd .fe{max-width:min(620px,92vw);padding:12px;color:#e9dfc6}
#finEnd .fe1{font-size:12px;letter-spacing:2px;color:#cdbb8e}
#finEnd .fe2{font-size:clamp(28px,6.4vw,52px);font-weight:bold;color:#ffcf6a;text-shadow:0 3px 0 #3a1a08,0 0 24px #ffb04066;margin-top:6px}
#finEnd .fe3{font-size:clamp(15px,3vw,20px);margin-top:6px;color:#e9dfc6}
#finEnd .fe4{font-size:clamp(20px,4.4vw,30px);font-weight:bold;color:#fff3d0;margin-top:22px;animation:finIn 1.2s 1.2s ease both}
#finEnd .fe5{font-size:clamp(14px,2.9vw,17px);line-height:1.9;margin-top:10px;animation:finIn 1.2s 2.2s ease both}
#finEnd .fe6{font-size:clamp(17px,3.6vw,24px);font-weight:bold;color:#ffe2a0;margin-top:16px;animation:finIn 1.2s 3.4s ease both}
#finEnd .fe7{font-size:clamp(14px,3vw,18px);color:#e9dfc6;margin-top:8px;animation:finIn 1.2s 3.8s ease both}#finEnd .fe7 b{color:#ffe2a0;white-space:nowrap}
#finEnd .febar{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:22px;animation:finIn .8s 4.6s ease both}
#finEnd .febar button{min-width:140px;min-height:44px;padding:6px 16px;border:1px solid #d9b45a;border-radius:5px;background:#2a1a0e;color:#ffe2a0;font:inherit;font-weight:bold;font-size:15px;cursor:pointer}
#finEnd .febar button.main{background:linear-gradient(#8a2a1a,#5a160e);border-color:#ffcf6a;color:#fff3d0}
@media (max-height:420px){#finEnd .fe1{display:none}#finEnd .fe2{font-size:30px;margin-top:0}#finEnd .fe3{font-size:14px;margin-top:2px}#finEnd .fe4{font-size:20px;margin-top:8px}#finEnd .fe5{font-size:13px;line-height:1.5;margin-top:4px}#finEnd .fe6{font-size:17px;margin-top:6px}#finEnd .febar{margin-top:8px}#finEnd .febar button{min-height:40px}}
#finZoom{position:fixed;inset:0;z-index:70;background:#000e;overflow:auto;-webkit-overflow-scrolling:touch;text-align:center}
#finZoom img{display:block;margin:0 auto;width:min(100%,1080px);height:auto}
#finZoom .zx{position:fixed;right:10px;top:10px;width:44px;height:44px;border:1px solid #d9b45a;border-radius:6px;background:#14110d;color:#ffe2a0;font-size:18px;cursor:pointer}
#finZoom .zt{position:fixed;left:0;right:0;bottom:10px;color:#ffe2a0;font-size:13px;text-shadow:0 1px 3px #000;pointer-events:none}
@media (max-height:520px) and (orientation:landscape){#fin .fbody{flex-direction:row;align-items:stretch}#fin .fcard canvas{height:calc(100vh - 84px);height:calc(100dvh - 84px);width:auto}#fin .fside{display:flex;flex-direction:column;justify-content:center;gap:8px;max-width:260px}#fin .fbar{flex-direction:column}#fin .fbar button{width:100%}#fin .fpv{width:min(700px,calc(100vw - 60px));align-items:center}#fin .fpv .fpimg{width:44%}#fin .fpv .fside{flex:1;width:auto;max-width:none;justify-content:flex-start;gap:0}#fin .fpt{font-size:20px}#fin .fps{font-size:13px}#fin .fpd{font-size:13px;line-height:1.55;min-height:0;margin-top:4px}#fin .fpnav{margin:4px 0}#fin .fpnav button{height:40px}#fin .fpv .fnote{font-size:11px}}
@media (max-width:520px){#fin .fcard canvas{height:auto;width:min(calc(100vw - 52px),calc((100dvh - 200px) * .75))}#fin .fbar button{min-width:120px}}`
        document.head.appendChild(st)
    }
    async function open(tab) {
        if (!E.acct()) return E.gearToast('要登入帳號才能查看冒險紀錄。', true)
        if (!F.info || Date.now() - F.at > 60000) { const q = poll(true); if (q) await q }
        if (!active()) return E.gearToast(WHY.off, true)
        close(); css(); E.hideTip(); if (E.joyStop) E.joyStop()
        F.tab = 'rec'; F.msg = ''
        const w = document.createElement('div'); w.id = 'fin'; F.w = w
        w.innerHTML = '<div class="win fw"></div>'
        document.body.appendChild(w)
        w.addEventListener('click', onClick)
        w.addEventListener('pointerdown', (e) => { F.sx = F.tab === 'pv' && !e.target.closest('button') ? e.clientX : null })
        w.addEventListener('pointerup', (e) => { if (F.sx != null && F.tab === 'pv' && Math.abs(e.clientX - F.sx) > 44) pvGo(F.pv + (e.clientX < F.sx ? 1 : -1)); F.sx = null })
        render(); if (tab === 'pv') tabGo('pv'); else recLoad(false)
        try { E.tone(660, 0.12, 'sine', 0.05); setTimeout(() => E.tone(990, 0.2, 'sine', 0.04), 110) } catch (_) { }
    }
    function close() { zoomClose(); if (F.w) F.w.remove(); F.w = null; cardFree() }
    const isOpen = () => !!F.w
    const say = (t, ok) => { F.msg = t || ''; F.msgOk = !!ok; const m = F.w && F.w.querySelector('.fmsg'); if (m) { m.textContent = F.msg; m.classList.toggle('ok', !!ok) } }

    function render() {
        if (!F.w) return
        const box = F.w.querySelector('.fw')
        let h = `<div class="wtitle"><span class="ftabs"><button data-a="tab" data-t="rec" class="${F.tab === 'rec' ? 'on' : ''}">我的紀錄</button><button data-a="tab" data-t="pv" class="${F.tab === 'pv' ? 'on' : ''}">未來預告</button></span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div>`
        if (F.tab === 'pv') h += pvHtml()
        else if (F.rec) {
            h += `<div class="fbody"><div class="fcard" data-a="zoom" title="點一下放大"></div><div class="fside"><div class="fbar"><button class="main" data-a="save">保存紀念圖</button>${navigator.share ? '<button data-a="share">分享</button>' : ''}${F.info && F.info.demo ? '<button data-a="demo">預覽倒數演出（測試）</button>' : ''}</div>`
                + `<div class="fnote">${F.final ? '點卡片可以放大。這是封測結束時保存的最終紀錄。' : '點卡片可以放大。封測結束時（12/27 22:00）會保存最終紀錄，之後仍然看得到。'}</div><div class="fmsg${F.msgOk ? ' ok' : ''}">${E.esc(F.msg)}</div></div></div>`
        } else h += `<div class="fwait">${F.busy ? '正在翻閱你的冒險紀錄……' : E.esc(F.why || WHY.net)}</div>`
        box.innerHTML = h
        if (F.tab === 'rec' && F.rec) {
            const draw = () => { if (!F.w || F.tab !== 'rec') return; const cv = cardDraw(), host = F.w.querySelector('.fcard'); if (cv && host && cv.parentNode !== host) { host.textContent = ''; host.appendChild(cv) } return cv }
            const cv = draw()
            // 字型或角色圖還沒載好：載好之後重畫一次（只重畫，不重新向伺服器讀）
            if (document.fonts && document.fonts.load) document.fonts.load(`bold 40px ${E.FONT}`, '奧蘭德冒險').then(draw, () => { })
            if (cv && !cv._hero) { let n = 0; const t = setInterval(() => { if (!F.w || F.tab !== 'rec' || ++n > 20) return clearInterval(t); const v = draw(); if (v && v._hero) clearInterval(t) }, 400) }
        }
    }
    const blob = () => new Promise((res) => { const cv = F.cv || cardDraw(); if (!cv) return res(null); try { cv.toBlob((b) => res(b), 'image/png') } catch (_) { res(null) } })
    const fname = () => `oldland-cbt-${(F.rec && F.rec.name ? F.rec.name : 'record').replace(/[\\/:*?"<>|\s]/g, '')}.png`
    async function saveImg() {
        const b = await blob(); if (!b) return say('這個瀏覽器無法輸出圖片，請直接截圖。')
        // 手機：先試系統分享（可以直接存到相簿）；不行就下載；再不行就放大讓玩家長按儲存
        const touch = matchMedia('(pointer: coarse)').matches
        if (touch && navigator.canShare) { try { const f = new File([b], fname(), { type: 'image/png' }); if (navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: '奧蘭德・冒險的起點' }); return say('已開啟分享。', true) } } catch (e) { if (e && e.name === 'AbortError') return } }
        try {
            const url = URL.createObjectURL(b), a = document.createElement('a'); a.href = url; a.download = fname(); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000)
            say(touch ? '已送出下載；找不到檔案的話，點卡片放大後長按儲存。' : '紀念圖已下載。', true)
        } catch (_) { zoom() }
    }
    async function shareImg() {
        const b = await blob(); if (!b) return say('這個瀏覽器無法輸出圖片，請直接截圖。')
        try {
            const f = new File([b], fname(), { type: 'image/png' })
            if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: '奧蘭德・冒險的起點', text: '我在奧蘭德留下的封測冒險紀錄 #OLDLAND' })
            else await navigator.share({ title: '奧蘭德・冒險的起點', text: '我在奧蘭德留下的封測冒險紀錄 #OLDLAND', url: 'https://play.oldland.tw/' })
        } catch (e) { if (!e || e.name !== 'AbortError') zoom() }
    }
    async function zoom() {
        const b = await blob(); if (!b || !F.w) return
        zoomClose(); if (F.url) URL.revokeObjectURL(F.url); F.url = URL.createObjectURL(b)
        const z = document.createElement('div'); z.id = 'finZoom'; z.className = 'panel'
        z.innerHTML = `<img alt="封測冒險紀錄" src="${F.url}"><button class="zx" aria-label="關閉">✕</button><div class="zt">長按或按右鍵可以儲存圖片</div>`
        z.addEventListener('click', (e) => { if (e.target.tagName !== 'IMG') zoomClose() })
        document.body.appendChild(z)
    }
    function zoomClose() { const z = $('#finZoom'); if (z) z.remove() }
    function onClick(e) {
        if (e.target === F.w) return close()
        const a = e.target.closest('[data-a]'); if (!a) return
        const k = a.dataset.a
        if (k === 'x') close()
        else if (k === 'save') saveImg()
        else if (k === 'share') shareImg()
        else if (k === 'zoom') zoom()
        else if (k === 'demo') demo()
        else if (k === 'tab') tabGo(a.dataset.t)
        else if (k === 'pv') pvGo(F.pv + (+a.dataset.d))
        else if (k === 'pvi') pvGo(+a.dataset.i)
    }
    addEventListener('keydown', (e) => { if (F.w && F.tab === 'pv' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.stopPropagation(); e.preventDefault(); pvGo(F.pv + (e.key === 'ArrowRight' ? 1 : -1)) } else if (e.key === 'Escape' && F.w) { e.stopPropagation(); if ($('#finZoom')) zoomClose(); else close() } }, true)

    return {
        F, STELE, active, ready, poll, town, townTick, townList, townFx, townMark, collide, open, close, isOpen, apply, tiles, mark, cardDraw, SH, demo, showEnd,
        poi: (p) => { POI = p }, act: () => '✦ 冒險紀念碑：紀錄・預告' /* 手機直向放得下的長度 */
    }
}
