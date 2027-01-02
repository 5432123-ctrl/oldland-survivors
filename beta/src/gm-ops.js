// OLDLAND Survivors — 營運管理中心（2026-12-08，GM 營運管理優化）
// 只有 GM 打開「營運管理」時才由 game.js（或獨立管理入口 gm.html）動態載入：一般玩家不會下載這個檔案，也不會多發任何請求。
// 所有資料都來自伺服器的 gm_* 函式（伺服器逐一驗證 GM 身分）；這裡只負責顯示與送出操作。畫面關著時不查詢任何東西。
// window.OL_GMO.shell(body, X)：分區導覽＋內容。X：{ add, stop, rpc, note, st, items, rarity, roles, me, dungeons, go(t, top), mail(to, title, body)?, legacy: { 分頁: (body) => … }, host: 'game' | 'web' }
// 分頁的實作：本檔（總覽、營運事件、玩家檔案、營運狀態與緊急、紀錄）／gm-assets.js（資產、異常、市場、回收、經濟、BUG）／遊戲內（角色與停權、寄送郵件、發送紀錄、全服重啟）
(() => {
'use strict'
// 聊天檢舉證據的原文：私訊、隊伍的簽章文字前面有看不見的用途前綴（\x01d:<收件人代號>:／\x01p:），顯示成標籤
const chEvText = (t) => { t = String(t || ''); const d = /^\x01d:[a-z0-9]{1,16}:/.exec(t); return d ? '［私訊］' + t.slice(d[0].length) : t.startsWith('\x01p:') ? '［隊伍］' + t.slice(3) : t }
// 分區 → 分頁。舊分頁的代碼不變（GMS.tab 沿用），只是重新分組
const GROUPS = [
    ['home', '總覽', [['home', '營運總覽']]],
    ['events', '事件', [['events', '營運事件'], ['legend', '傳奇事件'], ['flags', '資產異常']]],
    ['players', '玩家', [['profile', '玩家檔案'], ['players', '角色與停權'], ['assets', '資產明細']]],
    ['service', '客服', [['bugs', 'BUG 回報'], ['mail', '寄送郵件'], ['log', '發送紀錄'], ['voice', '聊天・語音']]],
    ['econ', '經濟與市場', [['econ', '經濟'], ['res', '收支與鑽石'], ['stalls', '市場'], ['trades', '交易・贈送'], ['tf', '招魂'], ['bless', '祝福強化'], ['recall', '資產回收']]],
    ['server', '伺服器與緊急', [['ops', '營運狀態與緊急'], ['restart', '全服重啟']]],
    ['events2', '活動', [['act', '每週活躍'], ['vwheel', '村莊小瑪莉'], ['rebuild', '晨曦城重建'], ['nye', '跨年煙火']]],
    ['history', '紀錄', [['history', '操作與設定紀錄']]]
]
const MINE = { nye: 1, home: 1, events: 1, legend: 1, tf: 1, bless: 1, profile: 1, ops: 1, history: 1, voice: 1 }
const GMX = { assets: 1, flags: 1, recall: 1, econ: 1, res: 1, bugs: 1, stalls: 1, trades: 1 }
const groupOf = (t) => (GROUPS.find((g) => g[2].some((x) => x[0] === t)) || GROUPS[0])
let FN = {} // 功能名稱：伺服器的 _ops_feats()（P0-17：清單與名稱只有伺服器那一份；gm_ops_get／gm_overview 帶回來）
const FG = { run: '出征與戰鬥', asset: '資產與交易', town: '城鎮功能', social: '社群' }
const OC = { win: '通關', dead: '陣亡', retreat: '撤退', restart: '重啟中斷', end: '結束（舊版用戶端未回報方式）', claim: '斷線後補領', emg: '緊急維護前開始', stop: '功能緊急停止', lost: '逾期未回來（已封存）', void: '空場（沒有戰利品）', '（未記錄）': '（2026-12-08 之前，未記錄）' }
const EK = { emergency: '全服緊急維護', resume: '恢復營運', pause: '功能暫停', stop: '緊急停止', asset: '資產異常', capacity: '資料庫容量', maint: '停機維護', econ_control: '經濟調控', config: '監控門檻調整', incident: '重大事故', decision: '待經營者決策', note: '備註', backup: '資料庫備份', security: '安全異常' }
const NT = { none: '不通知', digest: '納入摘要', decide: '需要決策', urgent: '緊急' }, NS = { none: '—', pending: '等待送出（尚未串接通道）', sent: '已送達', failed: '送出失敗' }
const EST = { open: '待處理', watch: '觀察中', closed: '已結案', all: '全部' }
const SITE = { prod: '正式站', beta: 'Beta', all: '兩站' }
const fmt = (n) => (+n || 0).toLocaleString()
const day = (t) => (t ? new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')
const dur = (s) => { s = +s || 0; const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h} 小時 ${m} 分` : `${m} 分` }
const noFn = (e) => /PGRST202|could not find the function|404/i.test(String((e && (e.code || '')) + ' ' + (e && e.message)))
const errMsg = (e) => (noFn(e) ? '伺服器還沒有這項功能（資料庫尚未套用營運管理中心更新）' : '載入失敗：' + (e && e.message))

// 每週活躍與村莊小瑪莉的查詢（正式開服優化）：程式在 src/gm-act.js，點開才下載（和這支同一個目錄、同一個 ?v=）
const ACT_SRC = ((document.currentScript && document.currentScript.src) || 'src/gm-ops.js').replace(/gm-ops\.js/, 'gm-act.js')
function actShow(body, tab, X) { // 晨曦城重建（src/gm-rebuild.js）也用同一套：點開才下載
    const rb = tab === 'rebuild', key = rb ? 'OL_GMRB' : 'OL_GMACT'
    if (window[key]) return window[key].render(body, tab, X)
    const hold = X.add(body, 'div', 'hint', '載入中…'), sc = document.createElement('script'); sc.src = rb ? ACT_SRC.replace(/gm-act\.js/, 'gm-rebuild.js') : ACT_SRC
    sc.onload = () => { if (hold.isConnected) { hold.remove(); window[key].render(body, tab, X) } }; sc.onerror = () => { sc.remove(); hold.textContent = '載入失敗，請再點一次分頁。' }
    document.head.appendChild(sc)
}

function shell(body, X) {
    const { add } = X, S = X.st
    const tab = X.tab, g = groupOf(tab), frame = add(body, 'div', 'gmw'), side = add(frame, 'div', 'gmside'); body = add(frame, 'div', 'gmmain')
    // 選單最上方：GM 自己的狀態（隱身／顯示）。由 window.OL_GMSELF 畫進去；沒有這個函式時是空的，不佔空間
    const self = add(side, 'div'); self.id = 'gmSelfBox'
    if (typeof window.OL_GMSELF === 'function') try { window.OL_GMSELF(self) } catch (e) { console.error(e) }
    // 寬畫面：直的選單，目前這一區的分頁接在它下面（order）；窄畫面：兩排可以左右滑的按鈕
    const nav = add(side, 'div', 'gmnav')
    GROUPS.forEach(([gk, gt, subs], i) => { const b = add(nav, 'button', 'gmtab' + (g[0] === gk ? ' on' : ''), gt); b.style.order = i * 2; b.onclick = () => X.go(subs[0][0], true) })
    const sub = g[2].length > 1 ? add(side, 'div', 'gmsub') : null
    if (sub) { sub.style.order = GROUPS.indexOf(g) * 2 + 1; for (const [k, t] of g[2]) { const b = add(sub, 'button', 'gmtab' + (tab === k ? ' on' : ''), t); b.onclick = () => X.go(k, true) } }
    // 每次重畫都是新的選單：停在上次滑到的位置，而且看得到目前的分頁
    for (const [k, e] of [['side', side], ['nav', nav], ['sub:' + g[0], sub]]) {
        if (!e) continue
        const p = (S.navAt = S.navAt || {})[k] || [0, 0], on = [...e.querySelectorAll('.on')].pop(); e.scrollLeft = p[0]; e.scrollTop = p[1]
        if (on) { const a = on.getBoundingClientRect(), r = e.getBoundingClientRect(); if (a.left < r.left) e.scrollLeft -= r.left - a.left + 24; else if (a.right > r.right) e.scrollLeft += a.right - r.right + 24; if (a.top < r.top) e.scrollTop -= r.top - a.top + 8; else if (a.bottom > r.bottom) e.scrollTop += a.bottom - r.bottom + 8 }
        e.onscroll = () => { S.navAt[k] = [e.scrollLeft, e.scrollTop] }
    }
    if (MINE[tab]) return render(body, tab, X)
    if (tab === 'act' || tab === 'vwheel' || tab === 'rebuild') return actShow(body, tab, X)
    if (GMX[tab]) { if (window.OL_GMX) return window.OL_GMX.render(body, tab, X); return void add(body, 'div', 'hint', '載入中…') }
    if (X.legacy && X.legacy[tab]) return X.legacy[tab](body)
    add(body, 'div', 'gmnote warn', '這個分頁只在遊戲內的「營運管理」提供（需要遊戲畫面的郵件附件、版本與重啟狀態）。獨立管理入口可以查看玩家、事件、經濟、市場、BUG、緊急狀態與紀錄。')
    void S
}

function render(body, tab, X) {
    const { add, stop, rpc, note } = X, S = X.st
    const role = (r) => (X.roles && X.roles[r]) || r
    const iname = (k) => (X.items[k] ? X.items[k].name : k === 'gold' ? '金幣' : k === 'dia' ? '鑽石' : k)
    const dgName = (s) => { const [id, d] = String(s).split('@'), g = (X.dungeons || []).find((x) => x.id === id); return g ? g.name + (d != null ? '・' + (g.diffs[+d] || d) : '') : s }
    const table = (par, head, rows) => {
        const w = add(par, 'div', 'gmtw'), t = add(w, 'table', 'gmtbl'), hr = add(add(t, 'thead'), 'tr'); for (const h of head) add(hr, 'th', '', h)
        const tb = add(t, 'tbody'); for (const r of rows) { const tr = add(tb, 'tr'); for (const c of r) { const td = add(tr, 'td'); if (c instanceof Node) td.appendChild(c); else td.textContent = c == null ? '' : typeof c === 'number' ? fmt(c) : c } }
        return t
    }
    const kv = (par, k, v, cls) => { const r = add(par, 'div', 'gmkv' + (cls ? ' ' + cls : '')); add(r, 'span', '', k); const b = add(r, 'b', ''); if (v instanceof Node) b.appendChild(v); else b.textContent = v; return b }
    const card = (par, title, cls) => { const c = add(par, 'div', 'gmchk' + (cls ? ' ' + cls : '')); if (title) add(c, 'div', 'gmchk-t', title); return c }
    const link = (txt, fn) => { const b = document.createElement('button'); b.className = 'gmpk'; b.textContent = txt; b.onclick = fn; return b }
    const go = (t, patch) => { Object.assign(S, patch || {}); X.go(t, t !== tab) } // 同一分頁重畫（勾選、延長、選功能）保持捲動位置；換分頁才回到最上面（v1.18.2）
    const openUser = (id, name) => go('profile', { pu: { id, name: name || '（未命名）' } })
    const wrap = add(body, 'div', 'gmx')
    const fnm = (p) => (String(p).startsWith('dg:') ? '副本 ' + dgName(p.slice(3)) : FN[p] || p)
    const opsTxt = (o) => !o ? '—' : o.mode === 'emergency' ? `全服緊急維護（${day(o.since)} 起）` : [(o.stop || []).length ? '緊急停止：' + o.stop.map(fnm).join('、') : '', (o.pause || []).length ? '暫停：' + o.pause.map(fnm).join('、') : ''].filter(Boolean).join('；') || '正常營運'

    // ───────────────────────── 營運總覽：打開時只查一次（不寫任何資料、不刪任何紀錄）
    if (tab === 'home') {
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        const bar = add(wrap, 'div', 'gmbtns gmpad')
        const rf = add(bar, 'button', 'btn', '重新整理'); rf.onclick = () => go('home')
        const ck = add(bar, 'button', 'btn', '唯讀檢查異常'); ck.title = '只查，不記錄'; ck.onclick = () => go('flags', { fs: 'open' })
        const up = add(bar, 'button', 'btn', '例行整理'); up.title = '清掉逾期寄存信的附件、到期攤位收攤（玩家打開信箱／市場時也會順便做）'
        up.onclick = async () => { if (!confirm('執行例行整理？\n・逾期（超過 48 小時）的寄存信附件清除\n・到期的攤位收攤（未售出的寄回攤主）\n不會刪除任何履歷或異常紀錄。')) return; up.disabled = true; try { const r = await rpc('gm_upkeep', { p_prune: false }); note(`整理完成：逾期附件 ${r.expired || 0}、到期攤位 ${r.stalls || 0}`, 5000) } catch (e) { note(errMsg(e)) } up.disabled = false }
        const pr = add(bar, 'button', 'btn', '保留期限清理'); pr.title = '刪除超過保留期限的低價值履歷（白綠裝履歷、已確認正常的低風險異常、400 天前的每日遊玩摘要、一年前已結案的一般事件）'
        pr.onclick = async () => { if (prompt('保留期限清理會「刪除」超過保留期限的低價值紀錄（藍裝以上、回收與返還、重大事件永久保留）。\n確定請輸入：清理') !== '清理') return; pr.disabled = true; try { const r = await rpc('gm_upkeep', { p_prune: true }); note('清理完成：' + JSON.stringify(r.pruned || {}), 6000) } catch (e) { note(errMsg(e)) } pr.disabled = false }
        rpc('gm_overview', {}).then((O) => {
            if (!box.isConnected) return
            box.textContent = ''
            const ops = O.ops || {}, emg = ops.prod && ops.prod.mode === 'emergency'
            const st = card(box, '遊戲狀態', emg ? 'all' : '')
            FN = O.opsnm || FN
            const stv = [kv(st, '正式站', opsTxt(ops.prod), emg ? 'hot' : ''), kv(st, 'Beta', opsTxt(ops.beta))]
            ;['prod', 'beta'].forEach((c, i) => rpc('restart_state', { p_ch: c }).then((x) => { // 停機維護（v1.18.2）不在 game_config 的 ops 裡：打開總覽時各問一次（公開函式，不輪詢）
                const m = x && x.ops && x.ops.maint; if (!m || !stv[i].isConnected) return
                stv[i].textContent = `停機維護中（${m.reason || ''}・預計 ${new Date(m.eta).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })} 恢復）`; stv[i].parentNode.classList.add('hot')
            }, () => { }))
            if ((O.restart || []).length) kv(st, '排定的重啟', O.restart.map((r) => `${SITE[r.ch] || r.ch} ${day(r.at)}`).join('、'), 'hot')
            kv(st, '資料庫', `${fmt(O.db_mb)} MB`)
            const P = O.players || {}, R = O.runs || {}, SV = O.saves || {}
            const ac = card(box, '活躍（伺服器紀錄，非估計）')
            kv(ac, '帳號', `${fmt(P.total)}（一般玩家 ${fmt(P.player)}・訪客登入 ${fmt(P.guest)}・停權 ${fmt(P.banned)}）`)
            kv(ac, '登入過的帳號', `1 小時 ${fmt(P.login_1h)}・24 小時 ${fmt(P.login_24h)}・7 天 ${fmt(P.login_7d)}`)
            kv(ac, '新帳號', `24 小時 ${fmt(P.new_24h)}・7 天 ${fmt(P.new_7d)}`)
            kv(ac, '最近 15 分鐘有存檔', `${fmt(SV.save_15m)} 個帳號（24 小時 ${fmt(SV.save_24h)}）`)
            kv(ac, '出征', `進行中 ${fmt(R.live)}・1 小時開場 ${fmt(R.start_1h)}・24 小時開場 ${fmt(R.start_24h)}`)
            kv(ac, '未回來結算', `${fmt(R.stuck)} 場（開場超過 2 小時仍未結算：通常是關掉遊戲或斷線，戰利品保留在伺服器，下次登入補領）`)
            const oc = R.oc_24h || {}; kv(ac, '24 小時結束方式', Object.keys(oc).map((k) => `${OC[k] || k} ${fmt(oc[k])}`).join('・') || '—')
            add(ac, 'div', 'gmnote', '定義：「登入過」= 帳號最後一次向伺服器報到的時間（last_seen）；「有存檔」= 存檔在這段時間內被更新。兩者都不是即時在線人數——遊戲沒有即時連線，所以這裡不顯示「在線人數」。')
            const ec = card(box, '經濟（正式站、一般玩家、最近 3 天；口徑同經濟健康檢查）')
            if (!(O.econ || []).length) add(ec, 'div', 'hint', '沒有紀錄')
            else table(ec, ['日期', '場次', '產出', '回收', '淨增', '玩家間交易', 'GM 發放', 'GM 供應回收', '◆ 玩家間', '◆ 手續費'], O.econ.map((z) => [String(z.day).slice(5), z.runs, z.faucet, z.sink, (+z.faucet || 0) - (+z.sink || 0), z.trade, z.gm, z.gm_supply, z.dia_trade, z.dia_fee]))
            if (O.hold) add(ec, 'div', 'gmnote', `持有量快照 ${day(O.hold.at)}：一般玩家 ${fmt(O.hold.n)} 人，金幣合計 ◉ ${fmt(O.hold.gold)}（快照不會在打開頁面時更新；到「經濟」分頁按「更新持有量快照」）`)
            const M = O.market || {}, mo = M.open || {}
            const mk = card(box, '市場（正式站）')
            kv(mk, '營業中', `玩家攤位 ${fmt(mo['prod:player'])}・GM 供應攤 ${fmt(mo['prod:gm'])}・已轉供應的 GM 攤位 ${fmt(mo['prod:sink'])}（Beta：${fmt((mo['beta:player'] || 0) + (mo['beta:gm'] || 0) + (mo['beta:sink'] || 0))}）`)
            kv(mk, '24 小時成交', `玩家攤位 ${fmt(M.sold_24h && M.sold_24h.n)} 件・◆ ${fmt(M.sold_24h && M.sold_24h.dia)}（手續費 ◆ ${fmt(M.sold_24h && M.sold_24h.dfee)}）${M.sold_24h && +M.sold_24h.gold ? `・◉ ${fmt(M.sold_24h.gold)}` : ''}；GM 供應 ${fmt(M.gm_24h && M.gm_24h.n)} 件・回收 ◆ ${fmt(M.gm_24h && M.gm_24h.dia)}${M.gm_24h && +M.gm_24h.gold ? `・◉ ${fmt(M.gm_24h.gold)}` : ''}`)
            if (M.xfer_24h) kv(mk, '24 小時交易與贈送', `${fmt(M.xfer_24h.n)} 筆（贈送 ${fmt(M.xfer_24h.gift)}）・◆ ${fmt(M.xfer_24h.dia)}`)
            const todo = card(box, '待處理')
            const B = O.bugs || {}, F = O.flags || {}, E = O.events || {}, fo = F.open || {}
            kv(todo, 'BUG 回報', `${fmt(B.open)} 筆待處理`).appendChild(link(' 前往', () => go('bugs', { bs: 'open' })))
            for (const b of B.rows || []) add(todo, 'div', 'gmnote', `#${b.id} ${b.title}（${b.name || '?'}・${day(b.at)}）`)
            kv(todo, '資產異常', `待處理 高 ${fmt(fo[3])}・中 ${fmt(fo[2])}・低 ${fmt(fo[1])}；觀察中 ${fmt(F.watch)}`).appendChild(link(' 前往', () => go('flags', { fs: 'open' })))
            kv(todo, '營運事件', `未結案 ${fmt(E.open)}；通知未送出 ${fmt(E.unsent)}（外部通知通道尚未串接：未送出 ≠ 經營者已知道）`).appendChild(link(' 前往', () => go('events', { es: 'open' })))
            const dec = (E.rows || []).filter((e) => e.notify === 'decide' || e.notify === 'urgent')
            if (dec.length) { add(todo, 'div', 'gml', '需要經營者決策／緊急'); for (const e of dec) add(todo, 'div', 'gmnote warn', `[${EK[e.kind] || e.kind}] ${e.title}（${day(e.at)}）`) }
            kv(todo, '上次記錄異常', O.scan && O.scan.at ? `${day(O.scan.at)}（${fmt(O.scan.n)} 筆）` : '尚未執行'); kv(todo, '上次例行整理', O.upkeep ? day(O.upkeep) : '尚未執行')
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 營運事件：遊戲整體的營運（緊急維護、暫停、經濟調控、設定變更、事故、決策）。重複發生的同一件事只有一列（累計次數）
    if (tab === 'events') {
        S.es = S.es || 'open'; S.eo = S.eo || 0
        add(wrap, 'div', 'gmnote', '這裡是「整個遊戲」的營運事件；個別玩家的資產與行為在「資產異常」。結案前請寫處理備註；不要為了清空數字直接結案。')
        const seg = add(wrap, 'div', 'gmseg'); for (const k of ['open', 'watch', 'closed', 'all']) { const b = add(seg, 'button', 'gmtab' + (S.es === k ? ' on' : ''), EST[k]); b.onclick = () => go('events', { es: k, eo: 0 }) }
        const list = add(wrap, 'div', 'gmlog'); list.textContent = '載入中…'
        const pg = add(wrap, 'div', 'gmbtns gmpad')
        rpc('gm_events', { p_state: S.es, p_limit: 30, p_offset: S.eo }).then((rows) => {
            if (!list.isConnected) return
            list.textContent = ''; if (!rows.length) add(list, 'div', 'hint', '沒有事件')
            for (const e of rows) {
                const d = add(list, 'details', 'gmlg'), sm = add(d, 'summary', '')
                add(sm, 'span', 'st ' + (e.sev >= 3 ? 'canc' : e.sev === 2 ? 'wait' : 'done'), ['', '一般', '注意', '重大', '緊急'][e.sev] || e.sev)
                add(sm, 'b', '', `[${EK[e.kind] || e.kind}] ${e.title}${e.n > 1 ? ' ×' + e.n : ''}`); add(sm, 'span', 'to', `${SITE[e.site] || e.site}・${day(e.last_at)}`)
                add(d, 'div', 'gmst', `#${e.id}・首次 ${day(e.at)}・最近 ${day(e.last_at)}・${EST[e.state]}・建立：${e.by}（${e.actor_kind}）・通知 ${NT[e.notify] || e.notify}／${NS[e.nstate] || e.nstate}${e.ntries ? `（嘗試 ${e.ntries} 次${e.nerr ? '：' + e.nerr : ''}）` : ''}${e.hby ? `・處理：${e.hby} ${day(e.handled_at)}` : ''}`)
                const ev = add(d, 'div', 'gmbody'); ev.textContent = e.detail ? JSON.stringify(e.detail, null, 1) : '（沒有附加資料）'
                const nr = add(d, 'div', 'gmbar gmpad'), ni = stop(add(nr, 'input', 'field')); ni.placeholder = '處理備註（結案時必填）'; ni.maxLength = 500; ni.value = e.note || ''
                const br = add(d, 'div', 'gmbtns gmpad')
                for (const [st, t] of [['watch', '觀察'], ['closed', '結案'], ['open', '重新打開']]) {
                    if (st === e.state) continue
                    const b = add(br, 'button', 'btn', t); b.onclick = async () => {
                        if (st === 'closed' && ni.value.trim().length < 2) return note('結案前請寫處理備註')
                        try { const x = await rpc('gm_event_set', { p_id: e.id, p_state: st, p_note: ni.value }); if (!x.ok) return note('更新失敗'); go('events') } catch (er) { note(errMsg(er)) }
                    }
                }
            }
            if (S.eo > 0) { const b = add(pg, 'button', 'btn', '← 上一頁'); b.onclick = () => go('events', { eo: Math.max(0, S.eo - 30) }) }
            if (rows.length === 30) { const b = add(pg, 'button', 'btn', '下一頁 →'); b.onclick = () => go('events', { eo: S.eo + 30 }) }
        }).catch((e) => { if (list.isConnected) list.textContent = errMsg(e) })
        // 手動記一筆事件（經濟調控、事故、待決策、備註）
        const ad = add(wrap, 'details', 'gmlg'); add(ad, 'summary', '', '記錄一筆營運事件（經濟調控、事故、待決策、備註）')
        const F = S.ef = Object.assign({ kind: 'econ_control', sev: 1, title: '', detail: '', notify: 'none' }, S.ef || {})
        const fm = add(ad, 'div', 'gmmail')
        const ks = add(fm, 'select', 'field'); for (const k of ['econ_control', 'incident', 'decision', 'note']) { const o = add(ks, 'option', '', EK[k]); o.value = k } ks.value = F.kind; ks.onchange = () => { F.kind = ks.value }
        const ss = add(fm, 'select', 'field'); for (const [v, t] of [[1, '一般'], [2, '注意'], [3, '重大']]) { const o = add(ss, 'option', '', t); o.value = v } ss.value = F.sev; ss.onchange = () => { F.sev = +ss.value }
        const ns = add(fm, 'select', 'field'); for (const k of ['none', 'digest', 'decide', 'urgent']) { const o = add(ns, 'option', '', '通知：' + NT[k]); o.value = k } ns.value = F.notify; ns.onchange = () => { F.notify = ns.value }
        const ti = stop(add(fm, 'input', 'field')); ti.placeholder = '標題（2–120 字）'; ti.maxLength = 120; ti.value = F.title; ti.oninput = () => { F.title = ti.value }
        const de = stop(add(fm, 'textarea', 'field')); de.rows = 3; de.placeholder = '內容、授權來源、預期影響（選填）'; de.maxLength = 2000; de.value = F.detail; de.oninput = () => { F.detail = de.value }
        const sb = add(fm, 'button', 'btn', '記錄'); sb.onclick = async () => {
            if (F.title.trim().length < 2) return note('請填標題'); sb.disabled = true
            try { const x = await rpc('gm_event_add', { p_kind: F.kind, p_sev: F.sev, p_title: F.title.trim(), p_detail: F.detail.trim() ? { text: F.detail.trim() } : null, p_notify: F.notify, p_dkey: null }); if (!x.ok) { sb.disabled = false; return note('記錄失敗：' + x.reason) } S.ef = null; note(`已記錄事件 #${x.id}`, 3000); go('events') } catch (e) { sb.disabled = false; note(errMsg(e)) }
        }
        add(fm, 'div', 'gmnote', '通知等級只是標記：目前沒有串接任何外部通知通道，「等待送出」代表還沒有人被通知。')
        return
    }

    // ───────────────────────── 玩家檔案：一個玩家的帳號、近期場次、每日遊玩、交易、BUG、GM 信件、被操作紀錄
    if (tab === 'profile') {
        const pick = () => {
            add(wrap, 'div', 'gmnote', '搜尋玩家名稱或信箱（訪客登入的帳號沒有信箱）。')
            const row = add(wrap, 'div', 'gmbar'), q = stop(add(row, 'input', 'field')); q.placeholder = '名稱或信箱'; q.maxLength = 60; q.value = S.pq || ''
            const b = add(row, 'button', 'btn', '搜尋'), res = add(wrap, 'div', 'gmpick')
            const find = async () => {
                S.pq = q.value.trim(); res.textContent = '搜尋中…'
                let rows; try { rows = await rpc('gm_list_players', { p_search: S.pq, p_limit: 20, p_offset: 0 }) } catch (e) { res.textContent = errMsg(e); return }
                res.textContent = ''; if (!rows.length) add(res, 'div', 'hint', '找不到玩家')
                for (const r of rows) { const p = add(res, 'button', 'gmpk'); add(p, 'b', '', r.name || '（尚未建立角色）'); add(p, 'span', '', `${r.email || '訪客登入'}　${role(r.role)}${r.banned ? '・停權中' : ''}　最後上線 ${day(r.last_seen)}`); p.onclick = () => openUser(r.id, r.name) }
            }
            b.onclick = find; q.onkeydown = (e) => { e.stopPropagation(); if (e.code === 'Enter') find() }
            if (S.pq) find()
        }
        if (!S.pu) return pick()
        const head = add(wrap, 'div', 'gmto'); add(head, 'b', '', S.pu.name); const em = add(head, 'span', '', ''); const ch = add(head, 'button', 'btn', '換玩家'); ch.onclick = () => go('profile', { pu: null })
        const acts = add(wrap, 'div', 'gmbtns gmpad')
        add(acts, 'button', 'btn', '資產明細').onclick = () => go('assets', { user: S.pu })
        add(acts, 'button', 'btn', '收支與鑽石').onclick = () => go('res', { ru: S.pu })
        add(acts, 'button', 'btn', '市場紀錄').onclick = () => go('stalls', { suser: S.pu })
        if (X.mail) add(acts, 'button', 'btn', '寄信').onclick = () => X.mail({ id: S.pu.id, name: S.pu.name, email: '' }, '', '')
        if (X.legacy && X.legacy.players) add(acts, 'button', 'btn', '角色／改名／停權').onclick = () => go('players', { plq: S.pu.name })
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        rpc('gm_player', { p_user: S.pu.id }).then((P) => {
            if (!box.isConnected) return
            box.textContent = ''; em.textContent = P.email || '訪客登入（未綁定 Google）'
            add(box, 'div', 'gml', '每日遊玩摘要（2026-12-08 起記錄；之前的日子沒有資料，不回填）')
            if (!P.days.length) add(box, 'div', 'hint', '沒有紀錄')
            else table(box, ['日期', '站', '場次', '通關', '遊玩時間', '金幣', '擊殺', '結束方式', '職業', '副本'], P.days.map((d) => [String(d.day).slice(5), d.env, d.runs, d.wins, dur(d.play_s), d.gold, d.kills,
                Object.keys(d.oc || {}).map((k) => (OC[k] || k) + ' ' + d.oc[k]).join('、'), Object.keys(d.cls || {}).map((k) => k + ' ' + d.cls[k]).join('、'), Object.keys(d.dg || {}).map((k) => dgName(k) + ' ' + d.dg[k][0]).join('、')]))
            add(box, 'div', 'gml', '最近 20 場')
            if (!P.runs.length) add(box, 'div', 'hint', '沒有紀錄')
            else table(box, ['開始', '副本', '職業', '結算', '結束方式', '遊玩', '精英／王', '未領戰利品'], P.runs.map((r) => [day(r.at), dgName(r.dg + '@' + r.diff) + (r.hunt ? '（自動）' : ''), r.cls || '—', r.settled_at ? day(r.settled_at) : (Date.now() - new Date(r.at) > 72e5 ? '未回來結算' : '進行中'), OC[r.outcome] || r.outcome || '—', r.play_s != null ? dur(r.play_s) : '—', `${r.elites}／${r.lords}`, r.settled_at ? '—' : r.loot]))
            add(box, 'div', 'gml', `市場交易（最近 ${P.trades.length} 筆）`)
            if (!P.trades.length) add(box, 'div', 'hint', '沒有紀錄')
            else table(box, ['時間', '方向', '狀態', '站', '商品', '價格', '實得', '對方'], P.trades.map((t) => [day(t.at), ({ sell: '賣出', buy: '買入', buy_gm: '向 GM 供應購買' })[t.side] || t.side, t.state, t.env, iname(t.k) + (t.e ? ' +' + t.e : '') + (+t.n > 1 ? ' ×' + fmt(t.n) : '') + (t.u == null ? '' : ' #' + t.u), (t.cur === 'dia' ? '◆ ' : '◉ ') + fmt(t.price), t.net == null ? '—' : (t.cur === 'dia' ? '◆ ' : '◉ ') + fmt(t.net), t.other || '—']))
            if (P.xfers) {
                add(box, 'div', 'gml', `即時交易與贈送（最近 ${P.xfers.length} 筆）`)
                const sd = (o) => [...((o && o.items) || []).map((x) => iname(x.k) + (x.e ? ' +' + x.e : '')), ...Object.keys((o && o.stk) || {}).filter((k) => o.stk[k] > 0).map((k) => iname(k) + ' ×' + fmt(o.stk[k])), ...(o && +o.dia > 0 ? ['◆ ' + fmt(o.dia)] : [])].join('、') || '—'
                if (!P.xfers.length) add(box, 'div', 'hint', '沒有紀錄')
                else table(box, ['時間', '站', '類型', '對方', '給出', '得到', ''], P.xfers.map((t) => { const me = t.a === S.pu.id, r = t.res || {}; return [day(t.at), t.env, t.gift ? '贈送' : t.way ? '單向' : '交易', (me ? t.bn : t.an) || '?', sd(me ? r.a : r.b), sd(me ? r.b : r.a), t.flag ? '留意' : ''] }))
                add(box, 'button', 'btn', '交易・贈送紀錄').onclick = () => go('trades', { tuser: S.pu, twith: null })
            }
            add(box, 'div', 'gml', `BUG 回報（${P.bugs.length}）`)
            for (const b of P.bugs) add(box, 'div', 'gmnote', `#${b.id} ${b.title}（${b.state}・${day(b.at)}）${b.reply ? '　已回覆' : ''}`)
            add(box, 'div', 'gml', `GM 寄給這位玩家的信（${P.gm_mails.length}）`)
            for (const m of P.gm_mails) add(box, 'div', 'gmnote', `${day(m.at)}「${m.title}」${(m.items || []).map((x) => iname(x.k) + ' ×' + fmt(x.n)).join('、') || '（沒有附件）'}　${m.claimed ? '已領' : '未領'}`)
            add(box, 'div', 'gml', `營運對這個帳號的操作（${P.audit.length}）`)
            if (P.audit.length) table(box, ['時間', '動作', '操作者', '內容'], P.audit.map((a) => [day(a.at), a.action, a.actor, JSON.stringify(a.detail || {}).slice(0, 160)]))
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 祝福強化（v1.9.0）：破碎精華的產出（一般強化失敗爆裝）、祝福強化石的合成與消耗、強化石供需、市場與 Beta 測試工坊（gm_bless_stats）。打開或按「重新整理」時才查一次。
    //   正式站統計只算玩家自己的資產（src = save）；Beta 測試工坊的測試材料與測試裝備另列，不算進正式經濟
    if (tab === 'bless') {
        const F = S.bless = S.bless || { days: 7 }, QN = (q) => (X.rarity && X.rarity[q] ? X.rarity[q][0] : 'Q' + q), MODE = { off: '關閉', tester: '只開放測試玩家與 GM', all: '所有玩家' }, MD = { n: '一般', b: '祝福' }
        add(wrap, 'div', 'gmnote', '破碎精華只在「一般強化失敗、裝備真的碎掉」時產生（數量 = 品質基數 × 碎掉前等級係數，不是全額補償）；販售、丟棄、祝福強化失敗都不產生。祝福強化石在鐵匠用強化石＋破碎精華＋金幣合成（100% 成功）；用它強化的成功率、每次石數與金幣都和一般強化相同，失敗不碎、不掉級，但材料照扣、不退還。兩種道具都能疊加、放倉庫、擺攤、GM 寄信，NPC 不收購、怪物不掉落。')
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        rpc('gm_bless_stats', { p_days: F.days }).then((R) => {
            if (!box.isConnected) return; box.textContent = ''
            const hd = add(box, 'div', 'rschips'); for (const d of [1, 7, 30]) { const b = add(hd, 'button', 'gmtab' + (F.days === d ? ' on' : ''), d === 1 ? '近 1 天' : `近 ${d} 天`); b.onclick = () => { F.days = d; go('bless') } }
            const rf = add(hd, 'button', 'gmtab', '重新整理'); rf.onclick = () => go('bless')
            const sw = card(box, '功能開關（伺服器強制）。正式站 = 玩家自己的存檔資產（兩站共用存檔，兩站都看這個開關）；Beta = Beta 測試工坊（只用測試材料與測試裝備）')
            if (!R.pub) add(sw, 'div', 'gmnote warn', '正式設定（loot）還沒有祝福強化的內容：即使把正式站打開，正式站玩家也不能使用。要公開必須先套用含祝福強化的正式設定（上線步驟）。')
            for (const site of ['prod', 'beta']) {
                const cur = (R.on && R.on[site]) || 'off', row = add(sw, 'div', 'rschips'); add(row, 'span', '', SITE[site] + '：')
                for (const m of ['off', 'tester', 'all']) { const b = add(row, 'button', 'gmtab' + (cur === m ? ' on' : ''), MODE[m]); b.onclick = () => { if (cur === m) return; if (!confirm(`把${SITE[site]}的祝福強化改成「${MODE[m]}」？` + (site === 'prod' && m !== 'off' ? '\n\n這會影響正式站玩家的真實資產，請確認已經通過驗收。' : ''))) return; rpc('gm_bless_set', { p_site: site, p_mode: m }).then((x) => { note(x && x.ok ? '已更新' : '更新失敗', 3000); go('bless') }).catch((e) => note(errMsg(e), 5000)) } }
            }
            const cf = R.cfg || {}
            if (cf.sh) kv(sw, '破碎精華公式', `品質基數 ${cf.sh.base.map((n, q) => QN(q) + ' ' + n).join('、')}；等級係數（碎掉前 +1…+15）${cf.sh.lv.join('／')}`)
            if (cf.craft) kv(sw, '合成配方', `強化石 ×${cf.craft.st} ＋ 破碎精華 ×${cf.craft.sh} ＋ ◉ ${fmt(cf.craft.g)} → 祝福強化石 ×1（一次最多 ${cf.craft.max} 個）`)
            // 爆裝與精華產出
            const br = card(box, `近 ${R.days} 天的一般強化爆裝與破碎精華產出（玩家資產）`)
            if (!R.broke.length) add(br, 'div', 'hint', '這段期間沒有爆裝')
            else table(br, ['站別', '身分', '品質', '爆裝件數', '產生精華'], R.broke.map((x) => [SITE[x.env] || x.env, role(x.role), QN(x.q), +x.c, fmt(+x.sh)]))
            // 強化（一般／祝福）
            const en = card(box, `近 ${R.days} 天的強化（v1.9.0 新流程紀錄；一般 = 會碎、祝福 = 不碎不掉級）`)
            if (!R.enh.length) add(en, 'div', 'hint', '這段期間沒有紀錄')
            else table(en, ['站別', '身分', '模式', '品質', '成功', '失敗', '強化石', '祝福強化石', '金幣'], R.enh.map((x) => [SITE[x.env] || x.env, role(x.role), MD[x.mode] || x.mode, QN(x.q), +x.ok, +x.fail, fmt(+x.st || 0), fmt(+x.bs || 0), '◉ ' + fmt(+x.gold || 0)]))
            // 合成
            const cr = card(box, `近 ${R.days} 天的祝福強化石合成`)
            if (!R.craft.length) add(cr, 'div', 'hint', '這段期間沒有合成')
            else table(cr, ['站別', '身分', '合成次數', '產出祝福強化石', '消耗精華', '消耗強化石', '金幣回收'], R.craft.map((x) => [SITE[x.env] || x.env, role(x.role), +x.ops, fmt(+x.n), fmt(+x.sh), fmt(+x.st), '◉ ' + fmt(+x.gold)]))
            // 每日供需（一般玩家）
            const dy = card(box, '每日供需（一般玩家；強化石產出 vs 強化與合成消耗、精華與祝福強化石的進出）')
            if (!R.daily.length) add(dy, 'div', 'hint', '沒有資料')
            else {
                const M = ['stone_in', 'stone_out:enhance', 'stone_out:craft', 'shard_in', 'shard_out:craft', 'bstone_in:craft', 'bstone_out:enhance', 'enh_fail', 'benh_ok', 'benh_fail'], g = {}
                for (const x of R.daily) { const k = x.day + '|' + x.env, o = g[k] = g[k] || { day: x.day, env: x.env }; o[x.m] = (o[x.m] || 0) + +x.v }
                table(dy, ['日期', '站別', '強化石產出', '強化消耗', '合成消耗', '精華產出', '精華消耗', '祝福石產出', '祝福石消耗', '一般失敗', '祝福成功', '祝福失敗'], Object.values(g).map((o) => [o.day, SITE[o.env] || o.env].concat(M.map((m) => fmt(o[m] || 0)))))
            }
            // 存量
            const hl = card(box, '全服存量（一般玩家；背包＋裝備＋倉庫；另列未領信件與攤位上架中）')
            const H = R.held || {}
            kv(hl, '強化石', fmt(+H.stone || 0))
            kv(hl, '破碎精華', `${fmt(+H.shard || 0)}（${fmt(+H.users_shard || 0)} 人持有）　信件 ${fmt(+(R.held_mail.shard || 0))}　攤位 ${fmt(+(R.held_stall.shard || 0))}`)
            kv(hl, '祝福強化石', `${fmt(+H.bstone || 0)}（${fmt(+H.users_bstone || 0)} 人持有）　信件 ${fmt(+(R.held_mail.bstone || 0))}　攤位 ${fmt(+(R.held_stall.bstone || 0))}`)
            kv(hl, '+8 以上的裝備', Object.keys(R.hi).sort((a, b) => a - b).map((e) => `+${e}：${R.hi[e]}`).join('　') || '—')
            if (R.top.length) table(hl, ['持有最多的玩家', '破碎精華', '祝福強化石'], R.top.map((x) => [link(x.name, () => openUser(x.user, x.name)), fmt(+x.shard), fmt(+x.bstone)]))
            // 市場
            const mk = card(box, `近 ${R.days} 天的擺攤成交（破碎精華、祝福強化石；單價 = 總價 ÷ 數量）`)
            if (!R.market.length) add(mk, 'div', 'hint', '這段期間沒有成交')
            else table(mk, ['站別', '道具', '成交筆數', '數量', '總金額', '平均單價', '賣家', '買家', '最大賣家佔比'], R.market.map((x) => [SITE[x.env] || x.env, iname(x.k), +x.c, fmt(+x.n), (x.cur === 'dia' ? '◆ ' : '◉ ') + fmt(+x.gold), (x.cur === 'dia' ? '◆ ' : '◉ ') + fmt(+x.unit), +x.sellers, +x.buyers, (+x.top_seller || 0) + '%']))
            // Beta 測試工坊
            const ts = card(box, `近 ${R.days} 天的 Beta 測試工坊（測試材料與測試裝備，只存在測試錢包，不進存檔與市場）`)
            if (!R.test.length) add(ts, 'div', 'hint', '這段期間沒有測試紀錄')
            else table(ts, ['事件', '模式', '次數', '成功', '爆裝', '精華', '祝福強化石', '測試帳號'], R.test.map((x) => [({ enh: '強化', craft: '合成', kit: '測試補給' })[x.ev] || x.ev, MD[x.mode] || x.mode || '—', +x.c, +x.ok, +x.broke, fmt(+x.sh || 0), fmt(+x.bs || 0), +x.users]))
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 招魂：魂魄的產出（招魂、融合、GM 營運發放）、收服、魂魄庫、招魂幡回收、金幣回收與鑽石消耗（gm_tf_stats）。打開或按「重新整理」時才查一次，不輪詢。
    //   魂魄不是道具：不能寄信、不能擺攤；怪物與副本都不產出魂魄。魂魄資產依站別分開（Beta 取得的在正式站不存在）：收藏、庫存、持有排行只算 GM 目前所在的這一站。
    //   營運活動發放魂魄用玩家追蹤裡的「發放魂魄」（gm_soul_give，發到目前這一站）；招魂幡的補償沿用「寄送郵件」
    if (tab === 'tf') {
        const F = S.tf = S.tf || { days: 7 }, QN = (q) => (X.rarity && X.rarity[q] ? X.rarity[q][0] : 'Q' + q), SN = (f) => iname('tc_' + f).replace('魂魄：', '')
        const EV = { drop: '副本掉落（舊版，已移除）', bank: '副本結算入庫（舊版，已移除）', gm: 'GM 營運發放', sum: '招魂', fuse: '融合', buy: '購買招魂幡', run: '出征消耗招魂幡', kit: 'Beta 測試補給', mig: '變身卡轉換', use: '使用（舊版）' }
        const KIND = { n: '普通招魂', h: '高級招魂', f: '融合' }, MODE = { off: '關閉', tester: '只開放測試玩家與 GM', all: '所有玩家' }
        add(wrap, 'div', 'gmnote', '招魂系統（魂魄・融合・收藏）的營運數據。所有魂魄都由伺服器產生：招魂祭壇（普通招魂用金幣、高級招魂用鑽石）、融合結果、GM 營運活動發放與 Beta 測試補給；怪物、BOSS 與副本獎勵都不產出魂魄。魂魄第一次取得就永久收服，重複的進魂魄庫當融合材料；魂魄不是道具，不能交易、寄信或擺攤。魂魄資產依站別分開：在 Beta 取得的魂魄與收藏在正式站不存在，反過來也一樣。招魂幡的補償請用「客服 → 寄送郵件」。')
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        rpc('gm_tf_stats', { p_days: F.days }).then((R) => {
            if (!box.isConnected) return; box.textContent = ''
            const hd = add(box, 'div', 'rschips'); for (const d of [1, 7, 30]) { const b = add(hd, 'button', 'gmtab' + (F.days === d ? ' on' : ''), d === 1 ? '近 1 天' : `近 ${d} 天`); b.onclick = () => { F.days = d; go('tf') } }
            const rf = add(hd, 'button', 'gmtab', '重新整理'); rf.onclick = () => go('tf')
            // 開關
            const sw = card(box, '功能開關（伺服器強制；關閉時不能招魂、融合、購買招魂幡或讓魂魄入體出征，已收服的魂魄與魂魄庫都保留）')
            if (!R.pub) add(sw, 'div', 'gmnote warn', '正式設定（loot）還沒有招魂系統的內容：即使把正式站打開，正式站也不能招魂。要公開必須先套用含招魂系統的正式設定（上線步驟）。')
            for (const site of ['prod', 'beta']) {
                const cur = (R.on && R.on[site]) || 'off', row = add(sw, 'div', 'rschips'); add(row, 'span', '', SITE[site] + '：')
                for (const m of ['off', 'tester', 'all']) { const b = add(row, 'button', 'gmtab' + (cur === m ? ' on' : ''), MODE[m]); b.onclick = () => { if (cur === m) return; if (!confirm(`把${SITE[site]}的招魂系統改成「${MODE[m]}」？` + (site === 'prod' && m !== 'off' ? '\n\n這會影響正式站玩家，請確認已經通過驗收。' : ''))) return; rpc('gm_tf_set', { p_site: site, p_mode: m }).then((x) => { note(x && x.ok ? '已更新' : '更新失敗', 3000); go('tf') }).catch((e) => note(errMsg(e), 5000)) } }
            }
            // 招魂與融合：次數、金幣回收、鑽石消耗
            const cf = R.cfg || {}, SP = R.spend || [], SM = R.sum || []
            const sp = card(box, `近 ${R.days} 天的招魂與融合（依站別、帳號身分）`)
            if (!SP.length) add(sp, 'div', 'hint', '這段期間沒有人招魂或融合')
            else table(sp, ['站別', '身分', '種類', '操作次數', '招魂次數／投入魂魄', '金幣回收', '鑽石消耗'], SP.map((x) => [SITE[x.env] || x.env, role(x.role), KIND[x.kind] || x.kind, +x.ops, +x.pulls, (+x.gold ? '◉ ' + fmt(+x.gold) : '') + (+x.tgold ? '　測試 ◉ ' + fmt(+x.tgold) : ''), (+x.dia ? '◆ ' + fmt(+x.dia) : '') + (+x.tdia ? '　測試 ◆ ' + fmt(+x.tdia) : '')]))
            const tot = (f) => SP.filter(f).reduce((a, x) => ({ gold: a.gold + (+x.gold || 0), dia: a.dia + (+x.dia || 0), tdia: a.tdia + (+x.tdia || 0), tgold: a.tgold + (+x.tgold || 0), pulls: a.pulls + (x.kind === 'f' ? 0 : +x.pulls || 0) }), { gold: 0, dia: 0, tdia: 0, tgold: 0, pulls: 0 })
            const pp = tot((x) => x.role === 'player' && x.env === 'prod'), tt = tot((x) => !(x.role === 'player' && x.env === 'prod'))
            kv(sp, '正式站一般玩家', `招魂 ${fmt(pp.pulls)} 次；金幣回收 ◉ ${fmt(pp.gold)}；鑽石消耗 ◆ ${fmt(pp.dia)}`)
            kv(sp, 'Beta／測試玩家與 GM（測試資產，不算進正式經濟）', `招魂 ${fmt(tt.pulls)} 次；金幣 ◉ ${fmt(tt.gold)}；鑽石 ◆ ${fmt(tt.dia)}；測試金幣 ◉ ${fmt(tt.tgold)}、測試鑽石 ◆ ${fmt(tt.tdia)}（Beta 測試錢包，不在存檔裡）`)
            if (cf.sum) kv(sp, '目前設定', `普通招魂 ◉ ${fmt(cf.sum.n.cost)}／次（${cf.sum.n.p.map((p, q) => QN(q) + ' ' + p + '%').join('、')}）；高級招魂 ◆ ${cf.sum.h.cost}／次、◆ ${cf.sum.h.n10}／十次（${cf.sum.h.p.map((p, q) => QN(q) + ' ' + p + '%').join('、')}）`)
            if (cf.fuse) kv(sp, '融合設定', `${cf.fuse.n} 個同品質魂魄融合成 1 個；升階機率 ${cf.fuse.up.map((p, q) => QN(q) + '→' + QN(q + 1) + ' ' + +(p * 100).toFixed(2) + '%').join('、')}；手續費 ◉ ${cf.fuse.fee.join('／')}；招魂幡 ◉ ${cf.price}／張`)
            // 招魂產出：各品質
            const so = card(box, '招魂產出（各品質的魂魄數；新收服 = 那個帳號第一次得到）')
            if (!SM.length) add(so, 'div', 'hint', '這段期間沒有招魂')
            else {
                const g = {}; for (const x of SM) { const k = x.env + '|' + x.role + '|' + x.kind, o = g[k] = g[k] || { env: x.env, role: x.role, kind: x.kind, q: [0, 0, 0, 0, 0], nw: 0, c: 0 }; o.q[x.q] = (o.q[x.q] || 0) + +x.c; o.nw += +x.nw; o.c += +x.c }
                table(so, ['站別', '身分', '種類', '魂魄數'].concat([0, 1, 2, 3, 4].map(QN), ['新收服']), Object.keys(g).map((k) => { const o = g[k]; return [SITE[o.env] || o.env, role(o.role), KIND[o.kind] || o.kind, o.c].concat(o.q.map((n) => (n ? `${n}（${(100 * n / Math.max(1, o.c)).toFixed(2)}%）` : '')), [o.nw]) }))
            }
            // 所有來源的流水
            const lg = card(box, `近 ${R.days} 天的魂魄與招魂幡流水（依站別、帳號身分）`)
            if (!R.log.length) add(lg, 'div', 'hint', '這段期間沒有紀錄')
            else table(lg, ['站別', '事件', '品質', '身分', '次數', '數量', '新收服', '金幣回收', '升階次數'], R.log.map((x) => [SITE[x.env] || x.env, EV[x.ev] || x.ev, x.q == null ? '—' : QN(x.q), role(x.role), +x.c, +x.n, +x.nw || '', +x.gold || '', x.ev === 'fuse' ? `${x.up}（${(100 * x.up / Math.max(1, x.c)).toFixed(1)}%）` : '']))
            const sink = R.log.filter((x) => x.role === 'player').reduce((a, x) => a + (+x.gold || 0), 0)
            kv(lg, '一般玩家的金幣回收（招魂幡＋融合手續費；普通招魂的金幣在上面的表）', '◉ ' + fmt(sink))
            // 融合結果分布
            const fz = card(box, '融合結果分布（投入的品質 → 得到的魂魄）')
            if (!R.fuse.length) add(fz, 'div', 'hint', '這段期間沒有融合')
            else table(fz, ['站別', '投入品質', '得到', '次數'], R.fuse.map((x) => [SITE[x.env] || x.env, QN(x.q), iname(x.res), +x.c]))
            // 收藏
            const ow = card(box, `${SITE[R.env] || R.env}的收藏（收服過至少一個魂魄的帳號：${fmt(R.users)}；另一站的魂魄資產要到那一站的 GM 後台看）`)
            kv(ow, '各品質至少收服一個的帳號數', [0, 1, 2, 3, 4].map((q) => `${QN(q)} ${fmt(R.tier[q] || 0)}`).join('　'))
            kv(ow, '完成的收藏組合數 → 帳號數', Object.keys(R.sets).sort((a, b) => a - b).map((n) => `${n} 組：${fmt(R.sets[n])}`).join('　') || '—')
            const forms = X.tf && X.tf.forms ? Object.keys(X.tf.forms) : Object.keys(R.own)
            table(ow, ['魂魄', '品質', '已收服帳號', '這一站的魂魄庫存量', '近期入體出征次數'], forms.map((f) => [SN(f), X.tf && X.tf.forms[f] ? QN(X.tf.forms[f].q) : '', +(R.own[f] || 0), +(R.held['tc_' + f] || 0), +(R.forms[f] || 0)]))
            if (X.tf && X.tf.sets) table(ow, ['收藏組合', '永久能力', '完成的帳號'], Object.keys(X.tf.sets).map((id) => [X.tf.sets[id].name, JSON.stringify(X.tf.sets[id].b).replace(/[{}"]/g, ''), +(R.setn[id] || 0)]))
            kv(ow, '全服持有的招魂幡', fmt(R.held[(R.cfg && R.cfg.scroll) || 'tfscroll'] || 0) + ' 張')
            // 使用率
            const us = card(box, '魂魄入體使用率（近 3 天內開始的場次）')
            if (!R.runs.length) add(us, 'div', 'hint', '沒有場次'); else table(us, ['站別', '全部場次', '魂魄入體出征', '使用率'], R.runs.map((x) => [SITE[x.env] || x.env, +x.all, +x.tf, (100 * x.tf / Math.max(1, x.all)).toFixed(1) + '%']))
            // 持有最多、異常
            const tp = card(box, `${SITE[R.env] || R.env}持有最多的帳號（已收服＋魂魄庫）`)
            if (!R.top.length) add(tp, 'div', 'hint', '還沒有人取得魂魄'); else table(tp, ['玩家', '身分', '已收服', '魂魄庫'], R.top.map((x) => [link(x.name, () => { F.user = { id: x.uid, name: x.name }; go('tf') }), role(x.role), +x.un, +x.cards]))
            const wn = card(box, '異常取得（單日融合 200 次以上，或單日招魂 1,000 次以上）', R.warn.length ? 'bad' : '')
            if (!R.warn.length) add(wn, 'div', 'hint', '沒有異常'); else table(wn, ['玩家', '身分', '日期', '事件', '數量'], R.warn.map((x) => [link(x.name, () => { F.user = { id: x.uid, name: x.name }; go('tf') }), role(x.role), x.day, EV[x.ev] || x.ev, +x.n]))
            // 單一玩家追蹤
            if (F.user) {
                const uc = card(box, `玩家追蹤：${F.user.name}`); const ub = add(uc, 'div', 'gmx'); ub.textContent = '載入中…'
                const bt = add(uc, 'div', 'gmbtns'); const b1 = add(bt, 'button', 'btn', '開啟玩家檔案'); b1.onclick = () => openUser(F.user.id, F.user.name); const b2 = add(bt, 'button', 'btn', '關閉'); b2.onclick = () => { F.user = null; go('tf') }
                rpc('gm_tf_user', { p_user: F.user.id }).then((U) => {
                    if (!ub.isConnected) return; ub.textContent = ''
                    kv(ub, '已收服', U.un.map((u) => SN(u.form) + `（${day(u.at)}・${SITE[u.env] || u.env}）`).join('、') || '—')
                    for (const site of ['prod', 'beta']) { const bk = (U.bank && U.bank[site]) || {}; kv(ub, `魂魄庫（${SITE[site]}）`, Object.keys(bk).map((f) => `${SN(f)} ×${bk[f]}`).join('、') || '—') }
                    kv(ub, '持有的招魂幡', Object.keys(U.held).map((k) => `${iname(k)} ×${U.held[k]}`).join('、') || '—')
                    if ((U.ops || []).length) table(ub, ['時間', '站別', '種類', '次數', '花費', '結果'], U.ops.map((o) => [day(o.at), SITE[o.env] || o.env, KIND[o.kind] || o.kind, +o.n, (o.cur === 'dia' ? '◆ ' : '◉ ') + fmt(+o.cost || 0),
                        o.kind === 'f' ? SN(o.res.got) + (o.res.up ? '（升階）' : '') + (o.res.new ? '（新收服）' : '') : (Array.isArray(o.res) ? o.res : []).map((x) => SN(x.f) + (x.new ? '★' : '')).join('、')]))
                    if (U.log.length) table(ub, ['時間', '站別', '事件', '魂魄／道具', '數量', '結果', '金幣', '來源'], U.log.map((l) => [day(l.at), SITE[l.env] || l.env, EV[l.ev] || l.ev, l.k ? (X.items && X.items[l.k] ? iname(l.k) : SN(l.k)) + (l.new ? '（新收服）' : '') : l.q != null ? QN(l.q) : '', +l.n, l.res ? iname(l.res) + (l.up ? '（升階）' : '') : '', +l.gold || '', l.ref ? JSON.stringify(l.ref).replace(/[{}"]/g, '').slice(0, 80) : '']))
                }).catch((e) => { if (ub.isConnected) ub.textContent = errMsg(e) })
                // 營運活動發放魂魄：發到 GM 目前所在的這一站（第一個永久收服，其餘進魂魄庫）。伺服器檢查權限、數量（1～20）與原因，寫操作履歷
                const gf = add(uc, 'div', 'rschips'), gforms = X.tf && X.tf.forms ? Object.keys(X.tf.forms) : Object.keys(R.own)
                add(gf, 'span', '', `發放魂魄（${SITE[R.env] || R.env}）：`)
                const gs = add(gf, 'select', ''); for (const f of gforms) { const o = add(gs, 'option', '', SN(f) + (X.tf && X.tf.forms[f] ? `（${QN(X.tf.forms[f].q)}）` : '')); o.value = f }
                const gn = add(gf, 'input', ''); gn.type = 'number'; gn.min = 1; gn.max = 20; gn.value = 1; gn.style.width = '4em'
                const gr = add(gf, 'input', ''); gr.type = 'text'; gr.maxLength = 200; gr.placeholder = '原因（必填，會寫進操作履歷）'; gr.style.minWidth = '16em'
                const gb = add(gf, 'button', 'btn', '發放'); gb.onclick = () => {
                    const f = gs.value, n = Math.floor(+gn.value), why = gr.value.trim()
                    if (!f || !(n >= 1 && n <= 20)) return note('數量要在 1～20 之間', 4000)
                    if (why.length < 2) return note('請填寫發放原因', 4000)
                    if (!confirm(`在${SITE[R.env] || R.env}發放「${SN(f)}」×${n} 給 ${F.user.name}？

原因：${why}

魂魄會直接入庫（第一個永久收服，其餘進魂魄庫），發出後不能收回。`)) return
                    gb.disabled = true
                    rpc('gm_soul_give', { p_user: F.user.id, p_form: f, p_n: n, p_reason: why }).then((x) => { note(x && x.ok ? `已發放 ${SN(f)} ×${n}` + (x.new ? '（新收服）' : '') : '發放失敗：' + ((x && x.reason) === 'nouser' ? '這個帳號還沒有存檔' : '資料不正確'), 5000); go('tf') }).catch((e) => { gb.disabled = false; note(errMsg(e), 5000) })
                }
            }
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 營運狀態與緊急處置：正常／局部暫停／（全服重啟在旁邊的分頁）／全服緊急維護。由伺服器強制執行
    // ───────────────────────── 傳奇事件：GM 指定正在副本裡的玩家獲得傳奇變身（營運活動；玩家的場次與收益完全照常）。打開或按「重新整理」時才查一次，不輪詢
    if (tab === 'legend') {
        const F = S.lg = S.lg || { form: 'dk', secs: 90, mode: 'now', bc: true }
        const forms = X.forms || [['dk', '死亡騎士']], cname = (k) => (X.classes && X.classes[k]) || { knight: '騎士', mage: '法師', archer: '弓手', swordsman: '武士' }[k] || k
        const LR = { off: '這一站尚未開放 GM 傳奇事件', norun: '這一場已經結束，或不是這一站的場次', old: '這位玩家的遊戲還沒更新到支援傳奇事件的版本（重新載入遊戲後開始的場次才能指定）', dup: '這一場已經有一個傳奇事件（一場最多一次）', used: '這位玩家這一場已經自然覺醒過（一場最多一次）', banned: '這個帳號停權中', form: '沒有這個變身角色', mode: '觸發方式不正確', none: '這個事件已經觸發、取消或不存在' }
        const MD = { now: '立即觸發', fate: '下次絕境時觸發' }, ST = { pending: '等待觸發', fired: '已觸發', cancelled: '已取消', expired: '已失效（場次結束前沒有觸發）' }
        const ping = (run) => { if (X.lgPing) X.lgPing(run) }
        add(wrap, 'div', 'gmnote', '營運活動工具：指定一位正在副本裡的玩家（任何帳號，不必是測試帳號）突然獲得傳奇變身。玩家不需要確認或重新整理。這一場照常結算：掉落、金幣、強化石、JOB 經驗、寶箱、通關與紀錄都不受影響，也不會變成測試場次。一場最多一次，不能疊加或延長；每次指定與取消都留在操作紀錄，並和自然覺醒分開統計。')
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        rpc('gm_legend_list', {}).then((L) => {
            if (!box.isConnected) return
            box.textContent = ''
            const on = !!L.on
            if (!on) add(box, 'div', 'gmnote warn', `${SITE[L.env] || L.env}目前沒有開放 GM 傳奇事件：可以查看，但不能指定。正式站在經營者驗收並確認營運規則前保持關閉。`)
            // 設定
            const fm = card(box, '事件設定')
            const fr = add(fm, 'div', 'rschips'); add(fr, 'span', 'gmnote', '變身角色：')
            for (const [k, t] of forms) { const b = add(fr, 'button', 'gmtab' + (F.form === k ? ' on' : ''), t); b.onclick = () => { F.form = k; go('legend') } }
            const mr = add(fm, 'div', 'rschips'); add(mr, 'span', 'gmnote', '觸發方式：')
            for (const k of ['now', 'fate']) { const b = add(mr, 'button', 'gmtab' + (F.mode === k ? ' on' : ''), MD[k]); b.onclick = () => { F.mode = k; go('legend') } }
            add(fm, 'div', 'gmnote', F.mode === 'now' ? '立即觸發：玩家收到後馬上變身（正在選升級或暫停時，回到戰鬥的那一刻變身）。' : '下次絕境時觸發：這一場裡，玩家下一次真的要倒下的那一擊改成變身。只在這一場有效，場次結束就失效；觸發前可以取消。')
            const sr = add(fm, 'div', 'rschips'); add(sr, 'span', 'gmnote', '持續秒數：')
            const si = stop(add(sr, 'input', 'field')); si.type = 'number'; si.min = 30; si.max = 180; si.step = 10; si.value = F.secs; si.style.width = '90px'
            si.onchange = () => { F.secs = Math.min(180, Math.max(30, Math.round(+si.value) || 90)); si.value = F.secs }
            add(sr, 'span', 'gmnote', '30～180 秒（預設 90）')
            const br = add(fm, 'div', 'rschips'); add(br, 'span', 'gmnote', '全服廣播：')
            for (const v of [true, false]) { const b = add(br, 'button', 'gmtab' + (F.bc === v ? ' on' : ''), v ? '發送' : '不發送'); b.onclick = () => { F.bc = v; go('legend') } }
            if (L.env === 'prod') add(fm, 'div', 'gmnote', '正式站的全服廣播只有一般玩家會上榜（GM 與測試帳號不上）。')
            // 正在出征的玩家
            const rc = card(box, `正在出征的玩家（${(L.runs || []).length}）`)
            const set = (r) => {
                if (!confirm(`對「${r.name}」${MD[F.mode]}：${(forms.find((f) => f[0] === F.form) || [0, F.form])[1]} ${F.secs} 秒，${F.bc ? '發送' : '不發送'}全服廣播。\n這一場的掉落與結算照常。確定嗎？`)) return
                rpc('gm_legend_set', { p_run: r.run, p_form: F.form, p_secs: F.secs, p_mode: F.mode, p_bc: F.bc }).then((x) => {
                    if (x && x.ok) { ping(r.run); note(`已指定「${r.name}」：${MD[F.mode]}`, 5000) } else note('沒有指定：' + (LR[x && x.reason] || (x && x.reason) || '伺服器沒有回應'), 7000)
                    go('legend')
                }).catch((e) => note(errMsg(e), 7000))
            }
            if (!(L.runs || []).length) add(rc, 'div', 'hint', '這一站目前沒有玩家在副本裡（只列 40 分鐘內開始、還沒結算的場次）')
            else table(rc, ['玩家', '傳奇事件', '職業', 'JOB', '副本', '已進行'], L.runs.map((r) => {
                const [st, md] = String(r.ev || '').split(':')
                const act = r.ev ? document.createTextNode(ST[st] + (st === 'pending' ? '・' + MD[md] : '')) : r.old ? document.createTextNode('遊戲尚未更新') : on ? link('⚡ 指定', () => set(r)) : document.createTextNode('—')
                return [link(r.name + (r.role !== 'player' ? `（${role(r.role)}）` : ''), () => openUser(r.uid, r.name)), act, cname(r.cls), 'Lv ' + r.jl, dgName(r.dg + '@' + r.df), dur(r.s) + ' ' + (r.s % 60) + ' 秒']
            }))
            const rb = add(rc, 'div', 'gmbtns'); const rf = add(rb, 'button', 'btn', '重新整理'); rf.onclick = () => go('legend')
            add(rc, 'div', 'gmnote', '「已進行」是場次開始到現在的真實時間（含暫停與選升級）。名單不會自動更新，指定前請按「重新整理」。「遊戲尚未更新」：這位玩家還在用不支援傳奇事件的舊版畫面，等他重新載入遊戲後開始的場次才能指定。')
            // 事件狀態
            const ec = card(box, '最近的事件（30 筆）')
            if (!(L.events || []).length) add(ec, 'div', 'hint', '還沒有事件')
            else table(ec, ['時間', '玩家', '副本', '方式', '秒數', '廣播', '狀態', '操作者', ''], L.events.map((e) => {
                const cancel = e.st === 'pending' ? link('取消', () => { if (!confirm(`取消「${e.name}」還沒觸發的傳奇事件？`)) return; rpc('gm_legend_cancel', { p_id: e.id }).then((x) => { if (x && x.ok) { ping(e.run); note('已取消', 4000) } else note('沒有取消：' + (LR[x && x.reason] || '伺服器沒有回應'), 6000); go('legend') }).catch((er) => note(errMsg(er), 7000)) }) : ''
                return [day(e.at), e.name, e.dg ? dgName(e.dg + '@' + e.df) : '—', MD[e.mode] || e.mode, e.secs + ' 秒', e.bc ? '發送' : '不發送', (ST[e.st] || e.st) + (e.st === 'fired' ? `（${day(e.fired)}・戰鬥第 ${e.t | 0} 秒）` : ''), e.by, cancel]
            }))
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 聊天・語音：語音開放設定、房內名單（踢出／禁言）、文字與語音的檢舉處理、兩種禁言名單。打開分頁才查詢
    //   2026-12-14（社群安全）：文字聊天的檢舉也在這裡（附對方的簽章訊息，這一頁在瀏覽器裡用伺服器登記的公鑰驗章）；文字禁言和語音禁言分開設定
    if (tab === 'voice') {
        const MODE = { off: '關閉', tester: '只開放測試玩家與 GM', all: '所有玩家' }, WHY = { abuse: '辱罵', harass: '騷擾', spam: '洗頻', noise: '噪音', other: '其他' }, RS = { open: '待處理', done: '已處理', dismissed: '不成立' }
        add(wrap, 'div', 'gmnote', '遊戲內即時語音（自架 LiveKit：voice.oldland.tw）。語音不錄音、不保存；這裡只看得到誰在房間、誰開著麥克風，以及玩家送出的檢舉。踢出＝立刻斷線，但可以馬上再進來（掛機、誤開麥）；禁言＝期限內拿不到語音通行證，也會立刻斷線。正式站與 Beta 是不同的房間。')
        add(wrap, 'div', 'gmnote', '文字聊天：伺服器不保存聊天內容；檢舉時玩家附上對方最近的訊息，每則都有對方的簽章，✔ 表示確實是被檢舉人送出的原文（檢舉人改不了）。文字禁言＝期限內他的訊息別人都看不到（仍可遊玩、仍在城鎮裡），最晚 5 分鐘生效、送出提示後通常立刻生效。證據在處理完 30 天後自動清除。')
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        const ask = (q, d) => { const r = prompt(q, d || ''); return r == null ? null : r.trim() || null }
        const FAIL = { nokey: '語音伺服器沒有回應：資料庫還沒有語音金鑰或 pg_net', bad: '輸入不正確', gone: '找不到這筆資料' }
        const act = async (fn, args, ok) => { try { const r = await rpc(fn, args); note(r && r.ok === false ? FAIL[r.reason] || '失敗：' + (r.reason || '') : ok, 4000); if (fn === 'gm_chat_ban' && r && r.ok && X.hint) X.hint('b', 'X') } catch (e) { note(errMsg(e)) } go('voice') } // 文字禁言：請大家立刻重查聊天金鑰
        const banAsk = (uid, name, chat) => {
            const k = chat ? '文字禁言' : '語音禁言'
            const h = ask(`${k}「${name}」幾小時？（1–8784；永久請輸入 -1）`, '24'); if (h == null) return
            const n = Math.trunc(+h); if (!(n === -1 || (n >= 1 && n <= 8784))) return note('時數要在 1–8784 之間，或 -1（永久）')
            const why = ask(`${k}原因（必填，玩家看不到，記在操作紀錄）`); if (!why) return
            act(chat ? 'gm_chat_ban' : 'gm_voice_ban', { p_uid: uid, p_hours: n, p_reason: why }, `已${k}「${name}」` + (n === -1 ? '（永久）' : `（${n} 小時）`))
        }
        // 文字檢舉的證據：逐則驗章（伺服器記下的公鑰；簽章內容含站別、金鑰代號、大廳代號、時間與原文）
        const evCell = (x) => {
            const ev = x.ev, d = document.createElement('details'), sm = add(d, 'summary', '', '…'), S = window.OL_SOC
            if (!ev || !Array.isArray(ev.msgs)) { d.textContent = x.state === 'open' ? '（沒有證據）' : '（證據已清除）'; return d }
            const box = add(d, 'div', 'gmev')
            Promise.all(ev.msgs.map((m) => (S && S.ready() && S.shape(m) && m.k === ev.kid && m.i === ev.nid ? S.verify(ev.pub, ev.env, m) : Promise.resolve(false)))).then((oks) => {
                const n = oks.filter(Boolean).length; sm.textContent = `${n}／${ev.msgs.length} 則 ${n === ev.msgs.length ? '✔' : '⚠'}`
                ev.msgs.forEach((m, i) => { const r = add(box, 'div', oks[i] ? '' : 'hot'); add(r, 'span', '', `${oks[i] ? '✔' : '✘ 簽章不符'}　${day(m.t)}　`); add(r, 'b', '', chEvText(m.m)) })
                if (!S) add(box, 'div', 'hint', '（這一頁沒有載入驗章工具，請重新整理）')
            })
            return d
        }
        rpc('gm_voice_list', {}).then((R) => {
            if (!box.isConnected) return
            box.textContent = ''
            const hd = add(box, 'div', 'rschips'), rf = add(hd, 'button', 'gmtab', '重新整理'); rf.onclick = () => go('voice')
            // 開放設定
            const sw = card(box, '開放設定（伺服器強制；關閉後新的人進不來，已在房裡的人要用下方「清空房間」才會斷線）')
            if (!R.key) add(sw, 'div', 'gmnote warn', 'Supabase Vault 還沒有語音金鑰（livekit_keys）：所有玩家都拿不到語音通行證，也查不到房間人數。')
            if (!R.net) add(sw, 'div', 'gmnote warn', '資料庫沒有 pg_net：查不到房間人數，也不能踢人、禁言時斷線或清空房間（通行證仍然可以發）。')
            for (const site of ['prod', 'beta']) {
                const cur = (R.on && R.on[site]) || 'off', row = add(sw, 'div', 'rschips'); add(row, 'span', '', SITE[site] + '：')
                for (const m of ['off', 'tester', 'all']) {
                    const b = add(row, 'button', 'gmtab' + (cur === m ? ' on' : ''), MODE[m])
                    b.onclick = () => { if (cur === m) return; const why = ask(`把${SITE[site]}的語音改成「${MODE[m]}」？\n請輸入原因（記在設定紀錄）`); if (why) act('gm_voice_set', { p_site: site, p_mode: m, p_reason: why }, '開放設定已更新') }
                }
            }
            // 房間
            for (const r of R.rooms || []) {
                const c = card(box, `${SITE[r.env] || r.env}・${r.name || r.k}　${r.n}／${r.max}`, r.err ? 'all' : '')
                kv(c, '名單更新', (r.at ? day(r.at) : '—') + (r.rq ? '（正在向語音伺服器查詢，稍後重新整理）' : '') + (r.err ? `　⚠ ${r.err}` : ''), r.err ? 'hot' : '')
                if (!r.ps.length) add(c, 'div', 'hint', '房間裡沒有人')
                else table(c, ['名字', '麥克風', '操作'], r.ps.map((p) => {
                    const ops = document.createElement('span')
                    if (p.uid) {
                        ops.appendChild(link('檔案', () => openUser(p.uid, p.name)))
                        ops.appendChild(link('踢出', () => { if (confirm(`把「${p.name}」踢出${SITE[r.env]}語音？（對方可以馬上再進來）`)) act('gm_voice_kick', { p_uid: p.uid, p_reason: null }, `已踢出「${p.name}」`) }))
                        ops.appendChild(link('禁言', () => banAsk(p.uid, p.name)))
                    } else ops.textContent = '（對不到帳號）'
                    return [p.name + (p.gm ? '（GM）' : ''), p.mic ? '🎙 開' : '—', ops]
                }))
                const cl = add(add(c, 'div', 'gmbtns'), 'button', 'btn', '清空房間')
                cl.title = '請語音伺服器關閉這個房間，所有人立刻斷線（之後仍可重新加入；要擋人請改開放設定）'
                cl.onclick = () => { const why = ask(`清空「${SITE[r.env]}・${r.name}」？所有人會立刻斷線。\n請輸入原因`); if (why) act('gm_voice_close', { p_env: r.env, p_room: r.k, p_reason: why }, '已請語音伺服器清空房間') }
            }
            if ((R.rooms || []).some((r) => r.rq) && !S.vrq) { S.vrq = 1; setTimeout(() => { if (box.isConnected) go('voice') }, 2000) } else S.vrq = 0
            // 檢舉
            const rp = card(box, '檢舉（文字與語音；待處理，以及近 3 天的紀錄）')
            if (!(R.reports || []).length) add(rp, 'div', 'hint', '沒有檢舉')
            else table(rp, ['時間', '站別', '來源', '檢舉人', '被檢舉', '原因', '說明／證據', '7 天內被檢舉', '狀態', '操作'], R.reports.map((x) => {
                const chat = x.src === 'chat'
                const ops = document.createElement('span')
                if (x.state === 'open') {
                    ops.appendChild(link('已處理', () => { const n = ask('處理說明（選填，GM 自己看）'); act('gm_voice_report_set', { p_id: x.id, p_state: 'done', p_note: n }, '已標記為已處理') }))
                    ops.appendChild(link('不成立', () => act('gm_voice_report_set', { p_id: x.id, p_state: 'dismissed', p_note: null }, '已標記為不成立')))
                } else ops.appendChild(link('重新打開', () => act('gm_voice_report_set', { p_id: x.id, p_state: 'open', p_note: x.gm_note }, '已重新打開')))
                const b = chat ? x.cban : x.ban
                if (!b) ops.appendChild(link(chat ? '文字禁言' : '語音禁言', () => banAsk(x.target, x.t_name, chat)))
                ops.appendChild(link('檔案', () => openUser(x.target, x.t_name)))
                return [day(x.at), SITE[x.env] || x.env, chat ? '💬 文字' : '🎙 語音', x.r_name, x.t_name, WHY[x.reason] || x.reason, chat ? evCell(x) : x.note || '', +x.n7, (RS[x.state] || x.state) + (b ? (b === 'forever' ? '・永久禁言中' : `・禁言到 ${day(b)}`) : '') + (x.gm_note ? `（${x.gm_note}）` : ''), ops]
            }))
            // 禁言名單
            const cb = card(box, '文字禁言中')
            if (!(R.cbans || []).length) add(cb, 'div', 'hint', '目前沒有人被文字禁言')
            else table(cb, ['名字', '到期', '原因', '開始', '操作'], R.cbans.map((b) => [b.name || '（未命名）', b.until ? day(b.until) : '永久', b.reason || '', day(b.at),
                link('解除', () => { const why = ask(`解除「${b.name}」的文字禁言？請輸入原因`); if (why) act('gm_chat_ban', { p_uid: b.uid, p_hours: 0, p_reason: why }, '已解除文字禁言') })]))
            const bn = card(box, '語音禁言中')
            if (!(R.bans || []).length) add(bn, 'div', 'hint', '目前沒有人被語音禁言')
            else table(bn, ['名字', '到期', '原因', '開始', '操作'], R.bans.map((b) => [b.name || '（未命名）', b.until ? day(b.until) : '永久', b.reason || '', day(b.at),
                link('解除', () => { const why = ask(`解除「${b.name}」的語音禁言？請輸入原因`); if (why) act('gm_voice_ban', { p_uid: b.uid, p_hours: 0, p_reason: why }, '已解除禁言') })]))
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }
    // ── 停機維護（v1.18.2）：排定（倒數、停止入場、預計時長）→ 維護中（延長、改說明、結束）。伺服器：gm_restart_set（p_maint）、gm_maint_set、gm_maint_end、gm_restart_cancel
    //   操作後透過大廳通知所有人立刻重新查詢（X.hint('rs')），遊戲內再請自己這一頁重查（X.rsPoll）。正式站與兩站要打出站名確認（和緊急維護一樣）。
    function maintCard(box, G) {
        const MT = G.maint || {}, skew = G.now ? new Date(G.now).getTime() - Date.now() : 0, now = () => Date.now() + skew
        const clock = (t) => new Date(t - skew).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })
        const cdf = (s) => { s = Math.max(0, Math.ceil(s)); const h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0; return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') }
        const ping = () => { if (X.hint) X.hint('rs', '1'); if (X.rsPoll) X.rsPoll() }
        const typed = (sites) => { const w = SITE[sites.length > 1 ? 'all' : sites[0]]; return sites.every((s) => s === 'beta') || prompt(`這會影響「${sites.map((s) => SITE[s]).join('、')}」的所有玩家。確定請輸入：${w}`) === w }
        const mc = card(box, '🛠 停機維護', Object.values(MT).some((m) => m && m.st === 'maint') ? 'all' : '')
        const ticks = []
        const ME = S.me && [MT.prod, MT.beta].some((m) => m && m.id === S.me.id && m.st === 'maint') ? S.me : (S.me = null)
        for (const m of [MT.prod, MT.beta].filter(Boolean)) {
            const c = add(mc, 'div', 'rsnow'), hd = add(c, 'div', 'hd'); add(hd, 'span', '', `${SITE[m.ch]}・${m.st === 'maint' ? '維護中' : '等待開始'}`); add(hd, 'b', '', m.reason)
            const cd = add(c, 'div', 'cd')
            ticks.push(() => {
                const toEta = (m.eta - now()) / 1000, toAt = (m.at - now()) / 1000
                if (m.st === 'wait' && toAt <= 0) return true
                cd.innerHTML = m.st === 'maint' ? `${toEta > 0 ? cdf(toEta) : '已超過預計時間'}<small>${clock(m.at)} 開始・預計 ${clock(m.eta)} 恢復（${toEta > 0 ? '剩餘時間' : '請延長或結束'}）・已維護 ${cdf((now() - m.at) / 1000)}</small>`
                    : `${cdf(toAt)}<small>預定 ${clock(m.at)} 開始・${toAt <= m.lock ? '已停止入場' : `開始前 ${Math.round(m.lock / 60)} 分鐘停止入場`}・預計維護 ${Math.round((m.eta - m.at) / 60000)} 分鐘（到 ${clock(m.eta)}）</small>`
            })
            if (m.msg) add(c, 'div', 'gmbody', m.msg)
            add(c, 'div', 'gmnote', `由 ${m.by} 在 ${day(m.set)} 排定${m.min_v ? '・要求版本 ' + m.min_v : ''}`)
            const bt = add(c, 'div', 'gmbtns wrap')
            const setEta = async (mins, msg) => {
                try { const r = await rpc('gm_maint_set', { p_id: m.id, p_eta: mins, p_msg: msg == null ? null : msg }); note(r.ok ? `已更新：預計 ${clock(r.eta)} 恢復` : ({ bad: '時間不對（1～2880 分鐘，而且要晚於開始時間）', gone: '這次維護已經結束或取消' })[r.reason] || r.reason, 5000) } catch (e) { note(errMsg(e)) }
                ping(); go('ops')
            }
            const left = () => Math.max(1, Math.ceil((m.eta - now()) / 60000))
            if (m.st === 'maint') {
                for (const k of [15, 30, 60]) add(bt, 'button', 'btn', `延長 +${k} 分`).onclick = () => setEta(left() + k)
                add(bt, 'button', 'btn', '改預計時間').onclick = () => { const v = prompt('從現在起幾分鐘後恢復？（1～2880，可以縮短；只是給玩家的預告，不會自動結束）', String(left())); if (v != null && +v >= 1) setEta(Math.floor(+v)) }
                add(bt, 'button', 'btn', '改說明').onclick = () => { const v = prompt('給玩家看的說明（500 字內，維護畫面上顯示）', m.msg || ''); if (v != null) setEta(left(), v.trim()) }
                if (!ME || ME.id !== m.id) add(bt, 'button', 'btn', '結束維護…').onclick = () => { S.me = { id: m.id, ch: m.ch, why: '驗證完成，恢復營運', v: false, ver: 0 }; go('ops') }
            } else {
                add(bt, 'button', 'btn', '取消這次維護').onclick = async () => {
                    if (!confirm(`取消「${SITE[m.ch]}」${clock(m.at)} 的停機維護？\n所有玩家會收到「已取消」的通知。`)) return
                    try { const r = await rpc('gm_restart_cancel', { p_id: m.id }); note(r.ok ? '已取消' : '這次維護已經開始或已被取消', 5000) } catch (e) { note(errMsg(e)) }
                    ping(); go('ops')
                }
            }
            if (ME && ME.id === m.id) { // 結束維護的確認
                const f = add(c, 'div', 'gmchk')
                add(f, 'div', 'gmchk-t', '結束維護、恢復營運')
                const ri = stop(add(f, 'input', 'field')); ri.maxLength = 200; ri.value = ME.why; ri.placeholder = '說明（必填，留在紀錄）'; ri.oninput = () => { ME.why = ri.value }; ri.style.width = '100%'
                const l = add(f, 'label', 'gmck'), cb = add(l, 'input', ''); cb.type = 'checkbox'; cb.checked = ME.v; add(l, 'span', '', '要求玩家使用線上最新版本（維護期間有部署新版時勾選；舊版要更新後才能遊戲）')
                add(f, 'div', 'gmnote', ME.v ? (ME.ver ? `線上版本 ${ME.ver}：結束後低於這個版本的用戶端不能出征、交易與強化，會自動更新。` : '正在讀取線上版本…') : '不再提高版本要求（維持維護前已生效的最低版本；玩家照常繼續；線上有新版時，遊戲會在維護結束後自動存檔並更新）。')
                cb.onchange = async () => { ME.v = cb.checked; ME.ver = 0; go('ops'); if (ME.v && X.deployed) { ME.ver = await X.deployed(m.ch); go('ops') } }
                add(f, 'div', 'gmnote warn', '結束後一般玩家立即可以遊戲；維護期間被擋住的時間會補回戰利品寄存信的領取期限與攤位營業時間。')
                const b2 = add(f, 'div', 'gmbtns'); add(b2, 'button', 'btn', '返回').onclick = () => { S.me = null; go('ops') }
                const ok = add(b2, 'button', 'btn big', '結束維護')
                ok.onclick = async () => {
                    if (ME.why.trim().length < 2) return note('請填說明')
                    if (ME.v && !ME.ver) return note('讀不到線上版本，請稍後再試或取消勾選')
                    if (!typed([m.ch])) return
                    ok.disabled = true
                    try { const r = await rpc('gm_maint_end', { p_id: m.id, p_reason: ME.why.trim(), p_min_v: ME.v ? ME.ver : 0 }); note(r.ok ? `已結束維護${r.shift && (r.shift.mail || r.shift.market) ? `（補回期限：寄存信 ${r.shift.mail} 封、攤位 ${r.shift.market} 個）` : ''}` : ({ wait: '維護還沒開始（請用取消）', gone: '這次維護已經結束或取消', bad: '說明要 2～200 字' })[r.reason] || r.reason, 6000); if (r.ok) S.me = null } catch (e) { note(errMsg(e)) }
                    ping(); go('ops')
                }
            }
        }
        // 排定新的停機維護
        const F = S.mf = S.mf || { site: 'beta', min: 15, lock: 5, dur: 60, reason: '', msg: '', ok: false }
        const sites = F.site === 'all' ? ['prod', 'beta'] : [F.site]
        if (F.ok) { // 預覽確認
            const p = add(mc, 'div', 'gmchk all'); add(p, 'div', 'gmchk-t', '請確認停機維護內容')
            kv(p, '範圍', sites.map((s) => SITE[s]).join('＋') + '的所有玩家', 'hot')
            kv(p, '開始', F.min ? `${F.min} 分鐘後（約 ${clock(now() + F.min * 60000)}）` : '立即（不倒數）', F.min ? '' : 'hot')
            kv(p, '停止入場', F.min ? (F.lock >= F.min ? '立即' : F.lock ? `開始前 ${F.lock} 分鐘` : '不提前停止') : '立即')
            kv(p, '預計維護', `${F.dur} 分鐘（約 ${clock(now() + (F.min + F.dur) * 60000)} 恢復；只是預告，由 GM 按「結束維護」）`)
            kv(p, '原因', F.reason.trim()); add(p, 'div', 'gmbody', F.msg.trim() || '（沒有給玩家的說明，維護畫面會顯示原因）')
            add(p, 'div', 'gmnote warn', '到點時所有玩家停止操作：戰鬥中的場次照撤退結算（保留戰利品與經驗）、自動存檔、重新載入，然後顯示維護畫面。維護期間一般玩家的所有遊戲操作由伺服器拒絕；GM 可以按「進入驗證模式」進遊戲驗證。')
            const b = add(p, 'div', 'gmbtns'); add(b, 'button', 'btn', '返回修改').onclick = () => { F.ok = false; go('ops') }
            const send = add(b, 'button', 'btn big', '確認排定')
            send.onclick = async () => {
                if (!typed(sites)) return
                send.disabled = true; let done = 0
                for (const s of sites) {
                    try {
                        const r = await rpc('gm_restart_set', { p_ch: s, p_minutes: F.min, p_reason: F.reason.trim(), p_msg: F.msg.trim(), p_min_v: 0, p_lock: Math.min(F.lock, F.min), p_maint: F.dur })
                        if (r.ok) done++; else note(`${SITE[s]}：` + (({ bad: '內容不符合規則（開始 0～1440 分鐘、停止入場不超過倒數、時長 5～2880 分鐘、原因 80 字內、說明 500 字內）', prod_off: '正式站的重啟尚未開放', busy: '這一站已經在維護中（請延長或結束目前的維護）' })[r.reason] || r.reason), 8000)
                    } catch (e) { note(errMsg(e), 8000) }
                }
                if (done) { note(`已排定停機維護（${sites.map((s) => SITE[s]).join('、')}）`, 6000); S.mf = null }
                ping(); go('ops')
            }
        } else {
            const f2 = add(mc, 'div', 'gm2c'); let fc = add(f2, 'div', 'gmcol') // 寬畫面兩欄：左邊範圍與時間、右邊原因與說明
            add(fc, 'div', 'gml', '排定停機維護')
            const sr = add(fc, 'div', 'rschips'); add(sr, 'span', 'gmnote', '範圍：')
            for (const k of ['beta', 'prod', 'all']) { const b = add(sr, 'button', 'gmtab' + (F.site === k ? ' on' : ''), SITE[k]); b.disabled = k !== 'beta' && !G.rs_prod; b.onclick = () => { F.site = k; go('ops') } }
            if (sites.some((s) => MT[s] && MT[s].st === 'maint')) add(fc, 'div', 'gmnote warn', '這一站已經在維護中：請用上面的延長或結束。')
            else if (sites.some((s) => MT[s])) add(fc, 'div', 'gmnote warn', '這一站已經有等待中的停機維護：送出後會取代原本的排程。')
            if (F.site !== 'beta') add(fc, 'div', 'gmnote warn', '正式站的停機維護會擋住所有玩家（兩站共用資料庫：正式站的維護也擋 Beta 的請求）。測試請選 Beta。')
            const num = (lab, k, chips, min, max, hint) => {
                add(fc, 'div', 'gml', lab).insertAdjacentHTML('beforeend', hint ? `<small>${hint}</small>` : '')
                const r = add(fc, 'div', 'rschips'), i = stop(add(r, 'input', 'field')); i.type = 'number'; i.min = min; i.max = max; i.inputMode = 'numeric'; i.value = F[k]; i.style.width = '6em'; add(r, 'span', '', '分鐘')
                i.oninput = () => { F[k] = Math.floor(+i.value) || 0; for (const b of r.querySelectorAll('.gmtab')) b.classList.toggle('on', +b.dataset.v === F[k]) }
                for (const v of chips) { const b = add(r, 'button', 'gmtab' + (F[k] === v ? ' on' : ''), v === 0 && k === 'min' ? '立即' : String(v)); b.dataset.v = v; b.onclick = () => { F[k] = v; i.value = v; i.oninput() } }
            }
            num('幾分鐘後開始', 'min', [0, 5, 10, 15, 30, 60], 0, 1440, '0 = 立即停機（不倒數，緊急修正用）')
            num('開始前幾分鐘停止副本入場', 'lock', [0, 5, 10, 15], 0, 1440, '一場正常討伐約 12 分鐘')
            num('預計維護多久', 'dur', [15, 30, 60, 120], 5, 2880, '給玩家的預告；實際由 GM 按「結束維護」')
            fc = add(f2, 'div', 'gmcol')
            add(fc, 'div', 'gml', '原因').insertAdjacentHTML('beforeend', '<small>玩家看得到・80 字內</small>')
            const rs = stop(add(fc, 'input', 'field')); rs.maxLength = 80; rs.placeholder = '例如：v1.18.2 版本更新'; rs.value = F.reason; rs.oninput = () => { F.reason = rs.value }; rs.style.width = '100%'
            const pr = add(fc, 'div', 'rschips'); for (const t of ['版本更新', '例行維護', '資料庫維護', '緊急修正']) add(pr, 'button', 'gmtab', t).onclick = () => { F.reason = t; rs.value = t }
            add(fc, 'div', 'gml', '給玩家的說明').insertAdjacentHTML('beforeend', '<small>選填・500 字內・公告與維護畫面都會顯示</small>')
            const ms = stop(add(fc, 'textarea', 'field')); ms.maxLength = 500; ms.rows = 3; ms.placeholder = '例如：更新伺服器與修正問題，預計一小時完成。'; ms.value = F.msg; ms.oninput = () => { F.msg = ms.value }; ms.style.width = '100%'
            const b = add(fc, 'div', 'gmbtns gmpad'); add(b, 'button', 'btn big', '預覽並確認').onclick = () => {
                if (!(F.min >= 0 && F.min <= 1440)) return note('開始時間請輸入 0～1440 分鐘')
                if (!(F.dur >= 5 && F.dur <= 2880)) return note('維護時間請輸入 5～2880 分鐘')
                if (!(F.lock >= 0)) return note('停止入場請輸入 0 以上')
                if (!F.reason.trim()) return note('請填原因')
                F.ok = true; go('ops')
            }
        }
        const tk = () => { if (!mc.isConnected) return clearInterval(S.mtT); if (ticks.some((f) => f())) { clearInterval(S.mtT); setTimeout(() => { if (mc.isConnected) go('ops') }, 1500) } }
        clearInterval(S.mtT); tk(); if (ticks.length) S.mtT = setInterval(tk, 1000)
    }
    if (tab === 'ops') {
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        rpc('gm_ops_get', {}).then((G) => {
            if (!box.isConnected) return
            box.textContent = ''
            const O = G.ops || {}, FL = G.feat || (G.feats || []).map((k) => ({ k, n: k, g: 'asset' })); FN = Object.fromEntries(FL.map((f) => [f.k, f.n]))
            const cur = card(box, '目前狀態')
            for (const s of ['prod', 'beta']) { // 停機維護也算進目前狀態（伺服器對舊版用戶端回報 emergency，這裡分開寫）
                const o = O[s] || {}, mt = (G.maint || {})[s], inM = !!mt && mt.st === 'maint', emg = o.mode === 'emergency' && !inM
                const hm = (t) => new Date(t).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })
                const base = emg || (o.pause || []).length || (o.stop || []).length ? opsTxt(emg ? o : { pause: o.pause, stop: o.stop }) + (o.at ? `（${day(o.at)}・${o.reason || ''}）` : '') : ''
                kv(cur, SITE[s], inM ? `停機維護中（${mt.reason}・預計 ${hm(mt.eta)} 恢復）` + (base ? '；' + base : '') : (base || '正常營運') + (mt ? `・已排定 ${hm(mt.at)} 停機維護` : ''), emg || inM || (o.stop || []).length ? 'hot' : '')
            }
            { // 每一項的處置紀錄：等級、開始時間、操作者、原因
                const rows = []; for (const s of ['prod', 'beta']) { const o = O[s] || {}; for (const [lv, a] of [['緊急停止', o.stop], ['暫停', o.pause]]) for (const k of a || []) { const x = (o.fi || {})[k] || {}, t0 = (lv === '暫停' ? o.pause_at : o.stop_at) || {}; rows.push([SITE[s], fnm(k), lv, day(t0[k] || x.at), (G.names || {})[x.by] || '—', x.why || o.reason || '—']) } }
                if (rows.length) table(cur, ['站', '功能', '處置', '開始', '操作者', '原因'], rows)
            }
            kv(cur, '未結算場次', `${fmt(G.runs && G.runs.live)} 場進行中（2 小時內開始）・共 ${fmt(G.runs && G.runs.open)} 場未結算`)
            add(cur, 'div', 'gmnote', '狀態：① 正常營運 ② 暫停（一般暫停或指定功能：只擋新的操作，進行中的照常打完、結算）③ 緊急停止（單一功能：立刻停止所有會改動資產的操作，進行中的場次也停，停止前的收穫保留、恢復後補發）④ 停機維護（預約倒數、停止入場、到點自動結算並存檔；維護期間一般玩家不能遊戲、GM 可以進去驗證；可延長、取消、提前結束）⑤ 全服緊急維護（沒有預告，立即擋下所有遊戲操作，連 GM 也一樣；舊版用戶端、快取與直接呼叫 API 都擋得住）。一般的全服重啟在「全服重啟」分頁。已經送到伺服器、正在處理的單一操作會先完成，不會做到一半。')
            maintCard(box, G)
            // 設定表單
            const F = S.of = S.of || { site: 'beta', pause: null, stop: null, br: 'pause', msg: '', reason: '' }
            const site = F.site, so = O[site === 'all' ? 'prod' : site] || {}
            if (F.pause == null || F._site !== site) { F.pause = [...(so.pause || [])]; F.stop = [...(so.stop || [])]; F.br = F.br || 'pause'; F.msg = so.msg || ''; F._site = site }
            const fm = card(box, '設定')
            const sr = add(fm, 'div', 'rschips'); add(sr, 'span', 'gmnote', '套用到：')
            for (const k of ['beta', 'prod', 'all']) { const b = add(sr, 'button', 'gmtab' + (site === k ? ' on' : ''), SITE[k]); b.onclick = () => { F.site = k; F.pause = null; go('ops') } }
            if (site !== 'beta') add(fm, 'div', 'gmnote warn', '正式站的設定會套用到所有玩家（正式站與 Beta 共用資料庫；正式站的暫停與緊急也會擋 Beta 的請求）。測試請選 Beta。')
            // 三級處置（P0-17）：先選處置，再點功能。清單、名稱、分類都來自伺服器
            add(fm, 'div', 'gml', '① 選擇處置')
            const BR = [['pause', '暫停', '只擋新的操作；已在副本裡的玩家照常打完、結算。'], ['stop', '緊急停止', '立刻停止這項功能所有會改動資產的操作，包含進行中的場次（自動狩獵也會停）。停止前的戰利品與金幣保留，恢復後自動補發。'], ['ok', '恢復', '點選目前停用的功能，把它恢復正常。']]
            const bb = add(fm, 'div', 'gmseg opsbr'); for (const [k, t] of BR) { const b = add(bb, 'button', 'gmtab lv-' + k + (F.br === k ? ' on' : ''), t); b.onclick = () => { F.br = k; go('ops') } }
            add(fm, 'div', 'gmnote', BR.find((x) => x[0] === F.br)[2])
            const lvOf = (k) => (F.stop.includes(k) ? 'stop' : F.pause.includes(k) ? 'pause' : 'ok')
            const setLv = (k, lv) => { F.pause = F.pause.filter((x) => x !== k); F.stop = F.stop.filter((x) => x !== k); if (lv !== 'ok') F[lv].push(k) }
            add(fm, 'div', 'gml', '② 點選功能')
            const qk = add(fm, 'div', 'rschips'), all = add(qk, 'button', 'gmtab', '一般暫停：所有新的出征'); all.title = '副本出征、自動狩獵、團本、世界 BOSS、競技場都暫停新的場次；進行中的照常結算'
            all.onclick = () => { for (const f of FL) if (f.g === 'run' && lvOf(f.k) !== 'stop') setLv(f.k, 'pause'); go('ops') }
            if (F.pause.length + F.stop.length) add(qk, 'button', 'gmtab', '全部恢復').onclick = () => { F.pause = []; F.stop = []; go('ops') }
            const chip = (par, k, t, ds) => { const lv = lvOf(k), b = add(par, 'button', 'gmtab' + (lv === 'ok' ? '' : ' on lv-' + lv), t + (lv === 'stop' ? '・停止' : lv === 'pause' ? '・暫停' : '')); if (ds) b.title = ds; b.dataset.k = k; b.onclick = () => { setLv(k, lv === F.br ? 'ok' : F.br); go('ops') } }
            for (const g of Object.keys(FG)) { const L = FL.filter((f) => f.g === g); if (!L.length) continue; const r = add(fm, 'div', 'rschips opsg'); add(r, 'span', 'gmnote', FG[g]); for (const f of L) chip(r, f.k, f.n, f.d) }
            const dgs = F.pause.concat(F.stop).filter((p) => p.startsWith('dg:')).length
            const dd = add(fm, 'details', 'gmlg'); add(dd, 'summary', '', '指定副本' + (dgs ? '（已選 ' + dgs + '）' : '')); if (dgs || F.dd) dd.open = true; dd.ontoggle = () => { F.dd = dd.open }
            const dc = add(dd, 'div', 'rschips'); for (const g of G.dgs || []) chip(dc, 'dg:' + g, dgName(g))
            { // 這次會改變什麼
                const was = (k) => ((so.stop || []).includes(k) ? 'stop' : (so.pause || []).includes(k) ? 'pause' : 'ok'), ks = [...new Set([...(so.stop || []), ...(so.pause || []), ...F.stop, ...F.pause])], ch = ks.filter((k) => was(k) !== lvOf(k)), T = { stop: '緊急停止', pause: '暫停', ok: '恢復' }
                add(fm, 'div', 'gml', '③ 確認內容'); add(fm, 'div', 'gmnote' + (ch.length ? ' warn' : ''), ch.length ? ['stop', 'pause', 'ok'].map((lv) => { const a = ch.filter((k) => lvOf(k) === lv); return a.length ? T[lv] + '：' + a.map(fnm).join('、') : '' }).filter(Boolean).join('　｜　') : '和目前的設定相同')
            }
            const mi = stop(add(fm, 'input', 'field')); mi.placeholder = '給玩家看的說明（選填，300 字內；例如「市場維修中，預計 30 分鐘」）'; mi.maxLength = 300; mi.value = F.msg; mi.oninput = () => { F.msg = mi.value }
            const ri = stop(add(fm, 'input', 'field')); ri.placeholder = '原因（必填，只有營運看得到；留在事件與設定變更紀錄）'; ri.maxLength = 200; ri.value = F.reason; ri.oninput = () => { F.reason = ri.value }
            mi.style.width = ri.style.width = '100%'
            const br = add(fm, 'div', 'gmbtns gmpad')
            const apply = async (mode, check) => {
                if (F.reason.trim().length < 2) return note('請填原因')
                try {
                    const r = await rpc('gm_ops_set', { p_site: site, p_mode: mode, p_pause: F.pause, p_msg: F.msg, p_reason: F.reason.trim(), p_check: check || null, p_stop: F.stop })
                    if (!r.ok) return note(({ check: '解除緊急維護前，四項確認都要勾選。', reason: '原因要 2–200 字。', pause: '這個功能不能單獨開關：' + fnm(r.k || ''), bad: '欄位不對。' })[r.reason] || r.reason, 6000)
                    if (X.hint) { X.hint('rs', '1'); X.hint('b', 'X') } // 請大家立刻重查營運狀態與聊天名單（v1.18.2：聊天暫停／恢復要馬上生效）
                    if (X.rsPoll) X.rsPoll()
                    note(`已套用（事件 #${r.event}）${r.runs ? `；停下 ${r.runs} 場進行中的場次（收穫已保留）` : ''}${r.safety ? `；目前仍有 ${r.safety} 筆高風險系統安全項目，請到「資產異常」確認` : ''}`, 6000); S.of = { site, pause: null, stop: null, br: 'pause', msg: '', reason: '' }; go('ops')
                } catch (e) { note(errMsg(e)) }
            }
            const inEmg = (site === 'all' ? ['prod', 'beta'] : [site]).some((s) => O[s] && O[s].mode === 'emergency')
            if (!inEmg) {
                const ap = add(br, 'button', 'btn', F.stop.length ? `套用（緊急停止 ${F.stop.length} 項${F.pause.length ? `、暫停 ${F.pause.length} 項` : ''}）` : F.pause.length ? `套用暫停（${F.pause.length} 項）` : '恢復全部功能（正常營運）')
                ap.onclick = () => { if (F.reason.trim().length < 2) return note('請填原因')
                    const ns = F.stop.filter((k) => !(so.stop || []).includes(k)); if (ns.length) { const w = (site === 'beta' ? '' : SITE[site]) + '緊急停止'; if (prompt(`緊急停止（${SITE[site]}）：${ns.map(fnm).join('、')}\n・這些功能所有會改動資產的操作立刻停止\n・進行中的相關場次會結束，停止前的收穫保留，恢復後自動補發\n確定請輸入：${w}`) !== w) return; return apply('normal') }
                    if (site !== 'beta' && prompt(`這會套用到「${SITE[site]}」的所有玩家。確定請輸入：${SITE[site]}`) !== SITE[site]) return; apply('normal') }
                const em = add(br, 'button', 'btn big', '全服緊急維護')
                em.onclick = () => {
                    const word = site === 'beta' ? '緊急維護' : SITE[site] + '緊急維護' // 正式站／兩站要打出站名（T-A12：避免在 Beta 測試時誤切正式站）
                    if (prompt(`全服緊急維護（${SITE[site]}）：\n・所有玩家的存檔、出征、掉落、結算、強化、信件、商店、倉庫、市場都會被伺服器拒絕\n・舊版用戶端與直接呼叫 API 一樣擋得住\n・玩家畫面會顯示你填的說明\n・解除需要勾選四項確認，解除由經營者決定\n確定請輸入：${word}`) !== word) return
                    apply('emergency')
                }
            } else {
                add(fm, 'div', 'gml', '解除全服緊急維護前的確認（解除由經營者決定）')
                const C = S.oc = S.oc || { cause: false, consistency: false, versions: false, settle: false }
                for (const [k, t] of [['cause', '問題原因已排除，或受影響的功能保持暫停'], ['consistency', '已完成資產一致性檢查（資產異常的唯讀檢查、受影響玩家的資產）'], ['versions', '受影響的用戶端版本已處理（需要的話排定全服重啟）'], ['settle', '待處理的結算有安全的處理方式（緊急維護前開始的場次只承認伺服器紀錄）']]) {
                    const l = add(fm, 'label', 'gmck'), cb = add(l, 'input', ''); cb.type = 'checkbox'; cb.checked = !!C[k]; cb.onchange = () => { C[k] = cb.checked }; add(l, 'span', '', t)
                }
                fm.appendChild(br) // 按鈕放在確認清單之後
                const rs = add(br, 'button', 'btn big', '解除緊急維護')
                rs.onclick = () => { if (!Object.values(C).every(Boolean)) return note('四項確認都要勾選'); if (prompt(`解除「${SITE[site]}」的全服緊急維護？${F.pause.length + F.stop.length ? `\n解除後仍停用：${F.stop.concat(F.pause).map(fnm).join('、')}` : ''}\n確定請輸入：解除`) !== '解除') return; S.oc = null; if (!F.pause.length && !F.stop.length) F.msg = ''; apply('normal', C) }
            }
            add(box, 'div', 'gml', '最近的切換與維護紀錄')
            if (!(G.events || []).length) add(box, 'div', 'hint', '沒有紀錄')
            else table(box, ['時間', '站', '事件', '內容', '操作者'], G.events.map((e) => [day(e.at), SITE[e.site] || e.site, EK[e.kind] || e.kind, e.title, e.by]))
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 紀錄：GM 操作紀錄、設定變更（修改前後）、可調整的監控門檻
    // ───────────────────────── 跨年煙火（T-NYE，一次性活動）：正式時程寫死在頁面裡，這裡只有 Beta 開發服的預演（只是畫面演出，不動任何玩家資料）
    if (tab === 'nye') {
        const beta = /\/beta\/(index\.html)?$/.test(location.pathname), c = card(wrap, '跨年活動「奧蘭德・新年的第一道光」')
        add(c, 'div', 'gmnote', '正式時程（台灣時間，以伺服器時間為準，自動進行，不需要任何操作）：12/31 23:50 第一次公告 → 23:55 中央村入夜 → 23:58 第二次公告 → 23:59 六十秒倒數 → 00:00 煙火 120 秒 → 00:05 天色恢復。只有一次，之後不會再出現。')
        add(c, 'div', 'gmnote', '倒數與公告在村莊、戰鬥、觀戰都看得到；煙火只在中央村。沒有獎勵、不影響戰鬥。')
        const t = card(wrap, 'GM 預演（只在 Beta 開發服）')
        if (!beta || X.host !== 'game') { add(t, 'div', 'gmnote', beta ? '預演要在遊戲裡看：請從遊戲內的「營運」打開這一頁。' : '這一站不能預演。請到 Beta 開發服（/beta/）的遊戲內「營運 → 活動 → 跨年煙火」操作；Beta 開發服村莊裡的所有人會在 15 秒內一起看到。'); return }
        add(t, 'div', 'gmnote', '按下之後，Beta 開發服村莊裡的所有人會在 15 秒內一起進入預演（之後才進村的人直接接上目前的進度）。預演中再按一次＝從頭來過。')
        const st = add(t, 'div', 'gmnote', ''), bar = add(t, 'div', 'gmbtns gmpad')
        const run = async (sec, msg) => { try { const r = await rpc('gm_nye_test', { p_sec: sec }); if (!r.ok) return note(r.reason === 'beta_only' ? '只能在 Beta 開發服預演' : r.reason, 5000); st.textContent = sec ? `已設定：預演的午夜在 ${day(r.test)}（約 ${Math.round((r.test - r.now) / 1000)} 秒後）。回到中央村水池旁觀看。` : '已取消預演。'; note(msg, 4000); if (window.__game && window.__game.NYE) window.__game.NYE.poke() } catch (e) { note(errMsg(e), 5000) } }
        for (const [tx, sec, tip] of [['完整流程（10 分鐘）', 615, '從 23:50 的第一次公告開始：公告 → 入夜 → 第二次公告 → 倒數 → 煙火'], ['從入夜開始（5 分鐘）', 315, '從 23:55 中央村入夜開始'], ['從 60 秒倒數開始', 75, '15 秒後開始六十秒倒數'], ['最後 10 秒＋煙火', 25, '15 秒後開始最後十秒的大字倒數']]) { const b = add(bar, 'button', 'btn', tx); b.title = tip; b.onclick = () => run(sec, '預演開始：' + tx) }
        const x = add(bar, 'button', 'btn', '取消預演'); x.onclick = () => run(0, '已取消預演')
        return
    }
    if (tab === 'history') {
        S.hv = S.hv || 'audit'; S.ho = S.ho || 0
        const seg = add(wrap, 'div', 'gmseg'); for (const [k, t] of [['audit', '操作紀錄'], ['cfg', '設定變更'], ['rules', '監控門檻'], ['retain', '保存與容量']]) { const b = add(seg, 'button', 'gmtab' + (S.hv === k ? ' on' : ''), t); b.onclick = () => go('history', { hv: k, ho: 0 }) }
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        const pager = (n, lim) => { const pg = add(wrap, 'div', 'gmbtns gmpad'); if (S.ho > 0) add(pg, 'button', 'btn', '← 上一頁').onclick = () => go('history', { ho: Math.max(0, S.ho - lim) }); if (n === lim) add(pg, 'button', 'btn', '下一頁 →').onclick = () => go('history', { ho: S.ho + lim }) }
        if (S.hv === 'audit') {
            rpc('gm_audit', { p_action: S.ha || null, p_user: null, p_limit: 50, p_offset: S.ho }).then((A) => {
                if (!box.isConnected) return
                box.textContent = ''
                const sel = add(box, 'select', 'field'); add(sel, 'option', '', '所有動作').value = ''
                for (const k of Object.keys(A.actions || {}).sort()) { const o = add(sel, 'option', '', `${k}（${A.actions[k]}）`); o.value = k }
                sel.value = S.ha || ''; sel.onchange = () => go('history', { ha: sel.value, ho: 0 })
                table(box, ['時間', '動作', '操作者', '對象', '內容'], A.rows.map((a) => [day(a.at), a.action, (a.actor_name || '?') + (a.actor_role ? '（' + role(a.actor_role) + '）' : ''), a.target ? link(a.target_name || '（未命名）', () => openUser(a.target, a.target_name)) : '—', JSON.stringify(a.detail || {}).slice(0, 200)]))
                pager(A.rows.length, 50)
            }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        } else if (S.hv === 'retain') {
            rpc('gm_retain', {}).then((R) => {
                if (!box.isConnected) return
                box.textContent = ''; const C = R.cfg || {}, dl = R.days || []
                const c = card(box, '資料庫容量'); kv(c, '目前大小', `${fmt(R.mb)} MB`); kv(c, '警示門檻', (C.db_mb || []).map((x) => fmt(x) + ' MB').join('、') || '—')
                const a = dl[0], z = dl[Math.min(dl.length - 1, 14)]; if (a && z && a.day !== z.day) { const n = (new Date(a.day) - new Date(z.day)) / 864e5, g = (a.mb - z.mb) / n; kv(c, '成長速度', `平均每天 ${g.toFixed(1)} MB（最近 ${n} 天）`) }
                kv(c, '上次整理', R.last ? day(R.last) : '尚未執行')
                add(c, 'div', 'gmnote', '每小時自動執行：把結算完的舊場次搬到封存、清理超過保留期的明細、合併收支統計、檢查容量與資產異常。達到容量門檻會進營運事件。')
                const t = card(box, '各類紀錄'); const NM = { runs: '近期場次（結算完 ' + (C.hot_days || 3) + ' 天後移到封存）', run_arc: '封存場次', run_obs: '逐場摘要', hunt_runs: '自動狩獵場次', raid_rooms: '團隊副本', pvp_battles: '競技場戰鬥', wb_joins: '世界 BOSS 參與', asset_log: '裝備履歷', dia_log: '鑽石逐筆', play_day: '每日玩家統計', econ_daily: '每日經濟統計', res_day: '逐人每日收支' }
                table(t, ['資料', '最舊的一筆', '約略筆數', '大小 MB', '保留'], (R.tables || []).map((x) => [NM[x.t] || x.t, x.old ? new Date(x.old).toLocaleDateString('zh-TW') : '—', Math.max(0, +x.n || 0), String(x.mb), x.t === 'runs' ? '未結算不清除' : x.keep ? x.keep + ' 天' : '長期']))
                if (dl.length) { const d = card(box, '最近 30 天'); table(d, ['日期', '大小 MB', '封存場次', '合併收支'], dl.map((x) => [String(x.day), String(x.mb), (x.done || {}).arc || 0, (x.done || {}).roll || 0])) }
            }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        } else if (S.hv === 'cfg') {
            rpc('gm_cfg_log', { p_k: S.hk || null, p_limit: 30, p_offset: S.ho }).then((rows) => {
                if (!box.isConnected) return
                box.textContent = ''
                add(box, 'div', 'gmnote', '2026-12-08 起，所有遊戲設定（掉寶、商店、市場、監控門檻、營運狀態…）的修改都會自動記錄修改前後、時間、操作者與原因；直接用 SQL 修改的會標成「tool」。之前的修改沒有紀錄。')
                const sel = add(box, 'select', 'field'); for (const [v, t] of [['', '所有設定'], ['loot', '掉寶與經濟（loot）'], ['stall', '市場'], ['trade', '交易・贈送'], ['assets', '資產監控'], ['ops', '營運狀態'], ['jobreset', '回溯沙漏']]) { const o = add(sel, 'option', '', t); o.value = v }
                sel.value = S.hk || ''; sel.onchange = () => go('history', { hk: sel.value, ho: 0 })
                if (!rows.length) add(box, 'div', 'hint', '沒有紀錄')
                for (const l of rows) {
                    const d = add(box, 'details', 'gmlg'), sm = add(d, 'summary', ''); add(sm, 'span', 'dt', day(l.at)); add(sm, 'b', '', l.k); add(sm, 'span', 'to', `${l.by}${l.site ? '・' + l.site : ''}${l.reason ? '・' + l.reason : ''}`)
                    const df = l.diff || {}; const t = add(d, 'div', 'gmbody')
                    t.textContent = Object.keys(df).length ? Object.keys(df).map((k) => `${k}：${JSON.stringify(df[k].old)} → ${JSON.stringify(df[k].new)}`).join('\n') : JSON.stringify(l.raw || {}).slice(0, 600)
                }
                pager(rows.length, 30)
            }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        } else {
            rpc('gm_ops_get', {}).then((G) => {
                if (!box.isConnected) return
                box.textContent = ''
                const R = G.rules || {}
                add(box, 'div', 'gmnote', '監控門檻決定「什麼情況需要人看一眼」，不會自動處分任何人。每次調整都會記錄修改前後、版本、原因與操作者，可以在「設定變更」查到並用同一個表單改回來。不能透過這裡修改掉寶、價格、手續費等經濟數值，也不能放寬系統安全規則（重複識別碼、重複結算、超賣、負資產、越權）——那些由伺服器固定執行。樣本太少時請先觀察，不要急著調整。')
                const RD = { assets: [['lucky', '24 小時內取得紫裝以上的件數（掉寶運氣偏高）'], ['q3_hi', '持有紫裝件數偏多'], ['q4_hi', '持有紅裝件數偏多'], ['gold_hi', '持有金幣偏高'], ['push_h', '高嚴重度資產異常每小時推播則數上限']], stall: [['hi_min', '擺攤高價成交的最低金額（鑽石）'], ['lo3', '紫裝低於多少鑽石算低價轉讓'], ['lo7', '+7 以上裝備低於多少鑽石算低價'], ['lo4', '紅裝低於多少鑽石算低價轉讓'], ['lo10', '+10 以上裝備低於多少鑽石算低價']],
                    trade: [['hi_dia', '單筆交易或贈送多少鑽石以上要標記'], ['ow_n', '同一對帳號單向轉移幾次要標記'], ['ow_h', '單向轉移的統計時數'], ['fn_n', '幾個帳號集中轉給同一人要標記'], ['fn_h', '集中轉移的統計時數']] }
                for (const k of ['assets', 'stall', 'trade']) {
                    const c = card(box, k === 'assets' ? `資產監控（第 ${(R.assets && R.assets.rule_ver) || 1} 版）` : k === 'trade' ? '交易・贈送監控' : '市場監控'), V = R[k] || {}, P = (S.rp = S.rp || {})[k] = (S.rp[k] || {})
                    for (const [f, t] of RD[k]) { const r = add(c, 'label', 'gmkv'); add(r, 'span', '', t); const b = add(r, 'b', ''); add(b, 'span', '', `目前 ${V[f] == null ? '—' : fmt(V[f])}　→　`); const e = stop(add(b, 'input', 'field')); e.type = 'number'; e.style.width = '120px'; e.value = P[f] == null ? '' : P[f]; e.oninput = () => { if (e.value === '') delete P[f]; else P[f] = +e.value } }
                    const ri = stop(add(c, 'input', 'field')); ri.placeholder = '調整原因（5–500 字：依據、樣本數、預期效果）'; ri.maxLength = 500; ri.style.width = '100%'
                    const sb = add(c, 'button', 'btn', '套用調整'); sb.onclick = async () => {
                        if (!Object.keys(P).length) return note('沒有要調整的欄位'); if (ri.value.trim().length < 5) return note('原因至少 5 個字')
                        try { const x = await rpc('gm_rule_set', { p_k: k, p_patch: P, p_reason: ri.value.trim() }); if (!x.ok) return note(({ field: '這個欄位不能調整或數值不合理：' + (x.k || ''), reason: '原因要 5–500 字', bad: '欄位不對' })[x.reason] || x.reason, 5000); S.rp[k] = {}; note('已調整，修改前後已記錄', 4000); go('history') } catch (e) { note(errMsg(e)) }
                    }
                }
            }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        }
        return
    }
    void iname
}
window.OL_GMO = { shell, render, GROUPS, MINE, GMX }
})()
