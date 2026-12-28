// OLDLAND 任務系統（新手冒險引導「冒險者的第一步」）。在 game.js 之後載入，把 game.js 的掛點物件 Q 換成真正的實作。
// （index.html 裡排在 game.js 前面載入。）這支沒載到、或任務系統沒開放時，Q 的每個方法都是空函式，遊戲照常運作。
//
// 架構（之後的 NPC 劇情任務、二轉任務、地圖解鎖、活動任務都沿用）：
//   QUESTS  任務資料：一條任務線由數個任務組成，每個任務有依序完成的目標（goal）。目標靠「事件」推進：
//           game.js 在少數時機呼叫 Q.emit('事件名')（開背包、穿裝備、出征、結算、強化…），或玩家和指定 NPC 對話（Q.talk）。
//           ok() 是「已經做過就直接算完成」的檢查（例如早就穿好武器），玩家不必照順序重做。
//   TALKS   NPC 對白與對白結束後要做的事（領獎勵、打開功能視窗）。
//   TIPS    一次性的進階提示：第一次遇到某個情境才出現一次，之後不再出現。
//   BATTLE  戰鬥中的情境提示（第一次出征才有）：不暫停、不擋操作；升級／寶箱／結算的說明放在原本就會暫停的畫面裡。
// 進度記在存檔 save.q（跟著帳號走：換裝置、訪客綁定 Google、切換職業都還在），隨一般的存檔上傳，不另外送請求；戰鬥中不存檔也不連線。
//   save.q = { v 版本, s 目前的任務, g { 目標: 1 }, t { 里程碑: 時間（秒） }, tip { 提示: 1 }, done 完成或結束（永久：沒有重新體驗）, skip 跳過, sk 伺服器已記下跳過, old 更新前就在玩的玩家, fold 收合 }
// 一次性獎勵由伺服器發（quest_claim，每個帳號每個任務只發一次）；這裡只負責流程與畫面。
// game.js 是一個封閉的函式，這裡用到的東西由它在最後呼叫 window.OL_QUEST(X) 時交進來（X.state／X.G／X.W／X.H 是會變的值，每次現讀）。
window.OL_QUEST = (X) => {
    const { Q, $, BETA, forgeAcct, save, persist, nbp, NPCS, hasTouch, clsOf, ITEMS, canWear, giftCheck, openExpedition, openForge, MAIL, bagFree, chatLine, townRpc, rawRpc, gearToast, tone, refreshMenu, renderGear, GW, IMG, keys, joyStop, T, show, hideTip, closeSet, npcTop, ctx, FONT, townBusy, tagText } = X
    const QV = 1
    const QUEST_PUBLIC = true // v1.6.0 正式公開：正式站所有新帳號（伺服器 game_config 'quest' 的 on.prod = all、since.prod = 開放時間）；Beta 站仍只有測試玩家領得到獎勵
    const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)
    const qOn = () => (QUEST_PUBLIC || BETA || LOCAL) && forgeAcct()
    const now = () => Math.floor(Date.now() / 1000)
    const hasItem = (k) => save.bag.some((o) => o && o.k === k)
    const bagCnt = (k) => save.bag.reduce((n, o) => n + (o && o.k === k ? o.n || 1 : 0), 0)
    const anyEnh = () => save.bag.concat(Object.values(save.eq || {})).some((o) => o && o.e > 0)
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    const npcOf = (id) => NPCS.find((n) => n.id === id)
    const WHERE = { hunt: '中央廣場東側', guild: '村子西北・職業公會', smith: '村子東北・鐵匠鋪' }
    const LINE = '冒險者的第一步'
    const NB = () => !!(nbp && nbp.on()) // T-I09 新手階段禮包開放：武器、藥水、強化石改由禮包發；任務只發金幣與勇者手記

    // ── 任務資料 ──
    // goal：k 代號　txt 追蹤面板上的文字　ev 完成它的事件　ok() 已經做過的檢查　npc 目標 NPC（頭上標記＋方向指引）　mark 標記（! 新對話／? 回報）
    //       talk 和 npc 對話完成（對白在 TALKS）　hl 要提示的按鈕　slot() 要提示的背包格（道具代號）
    const QUESTS = {
        nb1: { name: '初入奧蘭德', rw: () => (NB() ? '◉ 200・新手禮包（自選武器）' : '新手武器・初心者補給箱'), next: 'nb2',
            goals: [{ k: 'talk', txt: '和討伐官巴洛克談談', npc: 'hunt', mark: '!', talk: 1 }] },
        nb2: { name: '出征前準備', next: 'nb3',
            goals: [
                { k: 'bag', txt: () => `打開背包（${hasTouch ? '右側「背包」' : '右側「背包」或按 I'}）`, ev: 'open:bag', hl: '#btnBag' },
                { k: 'box', txt: () => (NB() ? '向巴洛克領取新手禮包（自選一把武器）' : '點兩下打開【初心者補給箱】'), ok: () => (NB() ? nbp.got(1) : !!save.gift.novice && !hasItem('nb_box')), // T-I09：新手階段禮包開放時，改成向巴洛克領禮包（伺服器狀態在登入後才知道，所以每次現算）
                    get ev() { return NB() ? 'nbpack' : 'use:box' }, get npc() { return NB() ? 'hunt' : undefined }, get mark() { return NB() ? '!' : undefined }, get slot() { return NB() ? undefined : () => 'nb_box' }, get hl() { return NB() ? undefined : '#btnBag' } },
                { k: 'eq', txt: '點兩下穿上你的武器', ev: 'equip', ok: () => !!(save.eq && save.eq.weapon) || (!wpKey() && (!NB() || nbp.got(1))), slot: () => wpKey(), hl: '#btnBag' }] },
        nb3: { name: '第一次出征', rw: () => (NB() ? '◉ 300' : '◉ 300・強化石 ×3'), next: 'nb4', claim: 'nb3',
            goals: [
                { k: 'go', txt: '找巴洛克接下「哥布林之夜」出征', npc: 'hunt', mark: '!', ev: 'run:start' },
                { k: 'run', txt: '打完一場副本（勝敗都算）', ev: 'run:done', npc: 'hunt', mark: '' },
                { k: 'back', txt: '回城向巴洛克回報', npc: 'hunt', mark: '?', talk: 1 }] },
        nb4: { name: '冒險歸來', rw: '勇者手記 ×1', next: 'nb5',
            goals: [
                { k: 'talk', txt: '到職業公會找會長雷恩', npc: 'guild', mark: '!', talk: 1 },
                { k: 'job', txt: () => `打開技能樹看看（${hasTouch ? '右側「技能」' : '右側「技能」或按 K'}）`, ev: 'open:job', hl: '#btnSkill' }] },
        nb5: { name: '打造更強的自己', rw: () => (NB() ? '◉ 500' : '◉ 500・強化石 ×2'), next: null, claim: 'nb5',
            goals: [
                { k: 'talk', txt: '找強化鐵匠葛倫', npc: 'smith', mark: '!', talk: 1 },
                { k: 'enh', txt: '把一件裝備強化到 +1', ev: 'enh', ok: anyEnh, npc: 'smith', mark: '' },
                { k: 'back', txt: '向葛倫回報', npc: 'smith', mark: '?', talk: 1 }] }
    }
    const ORDER = ['nb1', 'nb2', 'nb3', 'nb4', 'nb5'], PRE = { nb3: 'nb1', nb4: 'nb3', nb5: 'nb4' }
    const wpKey = () => { const c = clsOf(save.cls); return save.bag.map((o) => o && o.k).find((k) => k && ITEMS[k].slot === 'weapon' && canWear(ITEMS[k], c)) || '' }
    const wpName = () => ({ knight: '木劍', mage: '木杖', archer: '木弓', swordsman: '木刀' }[clsOf(save.cls)] || '武器')

    // ── NPC 對白 ──（lines：一句一頁；after：對白結束後做的事，回傳 false 表示這個目標還沒完成）
    const TALKS = {
        'nb1.talk': () => ({ npc: 'hunt',
            lines: ['新面孔？我是巴洛克，奧蘭德的副本討伐官。',
                '哥布林王的大軍越過邊境了。想幫忙，就從我這裡接委託出征。',
                NB() ? '空手可不行——這份新手禮包拿去，挑一把順手的武器。打開背包穿好裝備，再回來找我。' : `空手可不行——這把${wpName()}和補給箱拿去。打開背包穿好裝備，再回來找我。`],
            after: async () => { const r = await claim('nb1'); if (r) { if (NB()) { if (!nbp.got(1)) setTimeout(() => nbp.open(1), 250) } else giftCheck() } return !!r } }),
        'nb3.go': () => ({ npc: 'hunt', once: 1,
            lines: ['準備好了？第一份委託是「哥布林之夜」，難度選【普通】就好。',
                '武器會自己攻擊，你只管走位。撐不住就撤退——活著回來，打到的戰利品照樣算你的。'],
            after: () => { openExpedition(); return false } }),
        'nb3.back': (q) => ({ npc: 'hunt',
            lines: [q.w ? '漂亮。哥布林王倒下的消息已經傳回村裡了。' : '回來了？第一次出征能活著回來，就不算輸。',
                '記住：戰場上升的等級、選的技能，打完就歸零。帶得回來的是金幣、戰利品和職業經驗。',
                '這是你的酬勞。接下來去職業公會找雷恩——他會教你把經驗變成真本事。'],
            after: () => claim('nb3') }),
        'nb4.talk': () => ({ npc: 'guild',
            lines: ['巴洛克提過你。我是雷恩，職業公會的會長。',
                '每次出征都會累積 JOB 經驗。JOB 等級提升會得到技能點，到技能樹配點——那是永久留在你身上的力量。',
                '這本勇者手記送你，在背包點兩下就能獲得 JOB 經驗。哪天想走另一條路，再來找我。'],
            after: () => claim('nb4') }),
        'nb5.talk': () => ({ npc: 'smith',
            lines: ['喔！新來的勇者。我是葛倫，這村子的裝備都挨過我的鐵鎚。',
                '強化要金幣和強化石。武器到 +6、防具到 +5 之前絕對不會失敗；再往上敲，失敗了裝備會碎掉，想清楚再來。',
                '先拿你的武器練手，強化到 +1 給我看看。'],
            after: () => { openForge(); return true } }),
        'nb5.back': () => ({ npc: 'smith',
            lines: ['看到了吧？數字不大，但每一下都是實打實的。',
                '難度越高的副本，掉的裝備越好。裝備商人班洛、倉庫的酷酷虎、村裡的攤位，還有千里魔鏡——有空都去逛逛。',
                '去吧，冒險者。奧蘭德就拜託你們了。'],
            after: () => claim('nb5') })
    }

    // ── 進階提示（一次性）──　ev 觸發的事件　when() 條件　主線進行中不出現（避免同時塞太多），更新前就在玩的玩家不出現
    const TIPS = [
        { id: 'mail', ev: 'town', when: () => MAIL.cnt && MAIL.cnt.unclaimed > 0, txt: '信箱有東西可以領（右側「郵件」）。背包放不下的戰利品會寄到信箱，只保留 48 小時，記得領。' },
        { id: 'full', ev: 'town', when: () => bagFree() === 0, txt: '背包滿了：用不到的裝備可以賣給裝備商人班洛、寄放在酷酷虎的倉庫，或是擺攤賣給其他玩家。' },
        { id: 'green', ev: 'town', when: () => save.bag.some((o) => o && ITEMS[o.k].slot && ITEMS[o.k].q >= 1), txt: `拿到更好的裝備了！在背包點兩下穿上；${hasTouch ? '點一下' : '滑鼠移上去'}可以看數值，和身上的比一比。` },
        { id: 'hard', ev: 'town', when: () => !!(save.dg && save.dg.goblin && save.dg.goblin.clear > 0), txt: '你通關了普通難度！討伐委託可以選更高的難度：怪物更強，戰利品也更好——裝備跟上了再去挑戰。' },
        { id: 'depot', ev: 'open:depot', txt: '倉庫：把暫時用不到的裝備與道具寄放在這裡，騰出背包空間。' },
        { id: 'mirror', ev: 'open:mirror', txt: '千里魔鏡：名單上是正在出征的勇者，點一下就能觀看他的戰鬥，學學別人怎麼打。' },
        { id: 'potlow', ev: 'town', when: () => !!((save.gift && save.gift.novice) || (nbp && nbp.got(1))) && ['pot_r', 'pot_o', 'pot_w'].reduce((n, k) => n + bagCnt(k), 0) < 60, txt: '治癒藥水剩不多了：道具商人莉娜有賣。紅色最便宜、適合平常補血；橙色、白色回得多，留給危急的時候。' },
        { id: 'stall', ev: 'open:stall', txt: '攤位是其他玩家開的，看中的東西用鑽石直接買。你也可以按右側的「擺攤」賣自己的裝備與強化石。' }
    ]

    // ── 進度 ──
    let busy = false // 正在向伺服器領獎勵
    const B = { on: false, pot: false, tg: false, lv: false, chest: false, t0: 0, timers: [] } // 這一場戰鬥還沒出現過的情境提示
    function init() {
        if (!qOn()) return null
        let q = save.q
        if (!q || typeof q !== 'object' || q.v !== QV) {
            // 更新前就在玩的玩家（領過初心者禮包＝進過城）：不打擾，直接視為完成（新手教學是一次性的，不補發任務獎勵）
            const old = !!(save.gift && save.gift.novice) || save.best > 0 || save.wins > 0
            q = save.q = old ? { v: QV, old: 1, done: 1 } : { v: QV, s: 'nb1', g: {}, t: { s: now() }, tip: {} }
            persist()
        }
        if (q.re) { delete q.re; if (!q.done) { q.done = 1; persist() } } // 第一版 Beta 的「重新體驗」已移除：進行到一半的重看直接結束
        if (q.skip && !q.sk) skipSync(q)
        return q
    }
    const act = () => { const q = qOn() ? save.q : null; return q && q.v === QV && !q.done && QUESTS[q.s] ? q : null }
    const isDone = (q, g) => !!(q.g && q.g[g.k]) || !!(g.ok && g.ok())
    function cur(q) { const d = QUESTS[q.s]; return [d, d.goals.find((g) => !isDone(q, g)) || null] }
    const stamp = (q, k) => { if (!q.t) q.t = {}; if (!q.t[k]) q.t[k] = now() }
    function goalDone(q, g) { if (!q.g) q.g = {}; q.g[g.k] = 1; advance(q) }
    // 目前任務的目標全部完成 → 進到下一個任務（有 claim 的任務在回報對白裡領過獎勵才會走到這裡）
    function advance(q) {
        for (let i = 0; i < 6; i++) {
            const [d, g] = cur(q); if (g) break
            stamp(q, q.s); const fin = q.s
            if (d.next) { q.s = d.next; q.g = {} } else { q.done = 1; stamp(q, 'done') }
            flash(d.next ? `任務完成：${d.name}` : `「${LINE}」完成！`, !d.next)
            if (!d.next) { setTimeout(() => chatLine('sys', '', `📜 「${LINE}」完成！接下來自由冒險：挑戰更高的難度、收集更好的裝備、把 JOB 等級練上去。`), 600); break }
            if (fin === 'nb2') setTimeout(() => chatLine('sys', '', '📜 治癒藥水放在背包裡帶出征就會自動使用（「設定 → 自動喝水」可以調整時機）。準備好了就找巴洛克出征。'), 400)
        }
        if (X.state !== 'play' && X.state !== 'levelup' && X.state !== 'chest') persist() // 戰鬥中不存檔（不連線），回城或結算時一起存
        refresh()
    }

    // ── 伺服器：一次性獎勵 ──　回傳 1 領到／2 沒有獎勵可領但流程照走（領過了、任務系統沒開放）／0 失敗（目標不算完成）
    const WHY = { full: '背包放不下任務獎勵：先清出幾格空位，再談一次。', pre: '前一個任務的獎勵還沒領到，請稍後再試。', stale: '進度同步中，請再談一次。', banned: '這個帳號目前無法領取獎勵。', ops: '伺服器維護中，獎勵稍後再領。', locked: '伺服器即將重啟，獎勵稍後再領。' }
    async function claim(id, deep) {
        if (busy && !deep) return 0
        busy = true; refresh()
        let r
        try { r = await townRpc('quest_claim', { p_q: id }) } catch (_) { r = null }
        const why = r && r.reason
        if (r && r.ok) {
            busy = false
            const got = (r.got || []).filter((x) => ITEMS[x[0]]).map((x) => `【${ITEMS[x[0]].name}】${x[1] > 1 ? ' ×' + x[1] : ''}`)
            if (r.gold) got.unshift(`◉ ${r.gold} 金幣`)
            if (got.length) { gearToast('🎁 任務獎勵：' + got.join('、')); tone(523, 0.12, 'triangle', 0.09); tone(784, 0.14, 'triangle', 0.09, 0, 0.1); tone(1047, 0.28, 'triangle', 0.09, 0, 0.2) }
            refreshMenu(); renderGear(); return 1
        }
        if (why === 'pre' && !deep && PRE[id]) { const a = await claim(PRE[id], 1); if (a) { const b = await claim(id, 1); busy = false; refresh(); return b } }
        busy = false; refresh()
        if (why === 'done' || why === 'off' || why === 'old' || why === 'noquest') return 2
        gearToast(why === 'need' ? (id === 'nb5' ? '需要一件強化到 +1 以上的裝備。' : '這場討伐的紀錄還沒送達，稍等一下再回報。') : WHY[why] || '連線不穩，獎勵暫時領不到。請稍後再談一次。', true)
        return 0
    }

    // ── 畫面：追蹤面板、對白框、提示卡 ──
    const mk = (tag, id, html, parent) => { const e = document.createElement(tag); if (id) e.id = id; if (html) e.innerHTML = html; (parent || document.body).appendChild(e); return e }
    const town = $('#town')
    const track = mk('div', 'qtrack', '', town); track.className = 'hidden'
    const dlg = mk('div', 'qdlg', '<div class="qd-box"><canvas class="qd-face" width="72" height="72"></canvas><div class="qd-main"><div class="qd-name"><b></b><small></small></div><div class="qd-text"></div></div><div class="qd-btns"><button type="button" class="qd-next"></button><button type="button" class="qd-skip">略過對話</button></div></div>', town); dlg.className = 'hidden'
    const hint = mk('div', 'qhint', '<span></span>'); hint.className = 'hidden'
    const flashEl = mk('div', 'qflash', '', town)
    let trackR = null, skipArm = false, hintT = 0, flashT = 0, target = null, markCh = '', lastHl = ''

    function refresh() {
        const q = act()
        for (const e of document.querySelectorAll('.qpulse')) e.classList.remove('qpulse')
        target = null; markCh = ''
        if (X.state === 'town' && T.near && T.near.act) $('#btnAct').textContent = Q.act(T.near) || T.near.act // 互動按鈕的文字跟著任務狀態
        if (!q || X.state !== 'town') { track.classList.add('hidden'); trackR = null; return }
        const [d, g] = cur(q), n = ORDER.indexOf(q.s) + 1
        if (g && g.npc) { target = npcOf(g.npc) || null; markCh = g.mark || '' }
        const fold = !!q.fold
        let h = `<button type="button" class="qt-hd" title="${fold ? '展開' : '收合'}任務追蹤"><i>📜</i><b>${LINE}</b><span>${n}/${ORDER.length}</span><em>${fold ? '▸' : '▾'}</em></button>`
        if (!fold) {
            h += `<div class="qt-bd"><div class="qt-name">${esc(d.name)}</div><ul>`
            for (const x of d.goals) { const dn = isDone(q, x), c = x === g; h += `<li class="${dn ? 'dn' : c ? 'cur' : ''}"><i>${dn ? '✓' : c ? '▸' : '・'}</i><span>${esc(typeof x.txt === 'function' ? x.txt() : x.txt)}</span></li>` }
            h += '</ul>'
            if (busy) h += '<div class="qt-go">領取獎勵中…</div>'
            else if (target) h += `<div class="qt-go">➜ ${esc(target.name)}・${WHERE[target.id] || ''}</div>`
            if (d.rw) h += `<div class="qt-rw">獎勵：${esc(typeof d.rw === 'function' ? d.rw() : d.rw)}</div>`
            h += skipArm ? '<div class="qt-ask">跳過新手指引？跳過後不能再開啟，也領不到剩下的任務獎勵。<span><button type="button" data-skip="1">跳過</button><button type="button" data-skip="0">繼續指引</button></span></div>' : '<button type="button" class="qt-skip" data-skip="ask">跳過指引</button>'
            h += '</div>'
        }
        track.innerHTML = h; track.classList.toggle('fold', fold); track.classList.remove('hidden'); trackR = track.getBoundingClientRect()
        const hl = g && g.hl && !(g.slot && GW.bag) ? document.querySelector(g.hl) : null
        if (hl && !hl.classList.contains('hidden')) hl.classList.add('qpulse')
        if (g && g.slot && GW.bag) { const k = g.slot(), i = k ? save.bag.findIndex((o) => o && o.k === k) : -1, el = i >= 0 ? document.querySelector(`#bagGrid .slot[data-k="b${i}"]`) : null; if (el) el.classList.add('qpulse') }
    }
    track.addEventListener('click', (e) => {
        const q = act(); if (!q) return
        const s = e.target.closest('[data-skip]')
        if (s) { const v = s.dataset.skip; if (v === 'ask') skipArm = true; else if (v === '1') return skip(); else skipArm = false; return refresh() }
        if (e.target.closest('.qt-hd')) { q.fold = q.fold ? 0 : 1; skipArm = false; persist(); refresh() }
    })
    function flash(txt, big) {
        flashEl.textContent = txt; flashEl.className = ''; void flashEl.offsetWidth; flashEl.className = big ? 'show big' : 'show'; clearTimeout(flashT); flashT = setTimeout(() => { flashEl.className = '' }, 2700) // 播完就收掉：城鎮畫面重新顯示時不會再播一次
        tone(659, 0.1, 'triangle', 0.07); tone(988, 0.2, 'triangle', 0.07, 0, 0.09)
    }
    function skip() {
        const q = save.q; if (!q) return
        q.skip = 1; q.done = 1; stamp(q, 'skip'); skipArm = false; closeDlg()
        giftCheck(); persist(); refresh()
        skipSync(q)
        gearToast('已跳過新手指引。')
    }
    // 跳過是永久的：伺服器留下紀錄（之後不能再領新手任務獎勵）；沒送到的話下次進城再送
    let skTried = false
    function skipSync(q) { if (!rawRpc || skTried || X.state !== 'town') return; skTried = true; Promise.resolve(rawRpc('quest_skip', {})).then((r) => { if (r && r.ok && save.q === q) { q.sk = 1; persist() } }).catch(() => {}) }

    // 對白框
    const D = { on: false, npc: null, lines: [], i: 0, after: null, g: null }
    function face(n) {
        const c = dlg.querySelector('.qd-face'), x = c.getContext('2d'), im = IMG[n.img]
        x.clearRect(0, 0, 72, 72); x.imageSmoothingEnabled = false; if (!im) return
        if (n.fw) { const s = Math.min(72 / n.fw, 72 / n.fh) * 1.25; x.drawImage(im, 0, 0, n.fw, n.fh, 36 - n.fw * s / 2, 2, n.fw * s, n.fh * s) } // 放大取上半身
        else x.drawImage(im, 0, 0, 64, 64, -18, -6, 108, 108)
    }
    function openDlg(t, g) {
        const n = npcOf(t.npc); if (!n) return false
        Object.assign(D, { on: true, npc: n, lines: t.lines, i: 0, after: t.after, g })
        Q.dlg = true; for (const k in keys) keys[k] = false; joyStop(); T.p.moving = false
        dlg.querySelector('.qd-name b').textContent = n.name; dlg.querySelector('.qd-name small').textContent = n.title
        face(n); page(); dlg.classList.remove('hidden'); show('#btnAct', false); hideTip()
        return true
    }
    function page() {
        const last = D.i >= D.lines.length - 1
        dlg.querySelector('.qd-text').textContent = D.lines[D.i]
        dlg.querySelector('.qd-next').textContent = (last ? '好的' : '繼續') + (hasTouch ? ' ▸' : '（E）▸')
        dlg.querySelector('.qd-skip').classList.toggle('hidden', last)
        const tx = dlg.querySelector('.qd-text'); tx.classList.remove('in'); void tx.offsetWidth; tx.classList.add('in')
    }
    function closeDlg() { if (!D.on) return; D.on = false; Q.dlg = false; dlg.classList.add('hidden'); T.near = null }
    let dlgLock = 0
    async function nextDlg(all) {
        if (!D.on || performance.now() < dlgLock) return
        dlgLock = performance.now() + 180; tone(700, 0.05, 'triangle', 0.04)
        if (!all && D.i < D.lines.length - 1) { D.i++; return page() }
        const { after, g } = D, qs = save.q && save.q.s
        closeDlg()
        if (!g) { if (after) after(); T.near = null; return } // 任務以外的對白（Q.say）：只做對白結束後的事
        const ok = after ? await after() : true
        const q = act(); if (!q || q.s !== qs) { T.near = null; return refresh() }
        if (g.once) { if (!q.g) q.g = {}; q.g[g.k + '1'] = 1; persist() }
        if (ok && g.talk) goalDone(q, g); else refresh()
        T.near = null // 讓互動按鈕的文字依新的任務狀態重新判斷
    }
    dlg.addEventListener('click', (e) => { e.stopPropagation(); nextDlg(!!e.target.closest('.qd-skip')) })

    // 提示卡（戰鬥與城鎮共用；不擋操作，過幾秒自己消失）
    function tipCard(txt, secs = 6, cls = '') {
        hint.firstChild.textContent = txt; hint.className = cls; void hint.offsetWidth; hint.classList.add('show')
        clearTimeout(hintT); hintT = setTimeout(() => { hint.className = 'hidden' }, secs * 1000)
    }
    const tipHide = () => { clearTimeout(hintT); hint.className = 'hidden' }
    // 原本就會暫停的畫面（升級、寶箱、結算）裡的一行說明
    function strip(sel, txt) { const box = document.querySelector(sel + ' .box'); if (!box) return; unstrip(sel); const e = document.createElement('div'); e.className = 'qstrip'; e.textContent = txt; box.insertBefore(e, box.children[1] || null) }
    function unstrip(sel) { for (const e of document.querySelectorAll(sel + ' .qstrip')) e.remove() }

    // ── 事件 ──
    function emit(ev, arg) {
        // 戰鬥中最常呼叫的兩個事件先處理：沒有待顯示的提示時只做一次布林判斷
        if (ev === 'hurt') { if (B.pot) battleHurt(); return }
        if (ev === 'telegraph') { if (B.tg) battleTg(arg); return }
        if (!qOn()) return
        if (ev === 'town') { closeDlg(); tipHide(); B.on = false; for (const t of B.timers) clearTimeout(t); B.timers.length = 0; unstrip('#over'); unstrip('#levelup'); unstrip('#chest') }
        const q0 = ev === 'town' ? init() : save.q
        if (!q0 || q0.v !== QV) return
        if (ev === 'run:start') battleStart(q0)
        else if (ev === 'run:end') battleEnd(q0, arg)
        else if (ev === 'levelup') { if (B.lv) { B.lv = false; seen(q0, 'b_lv'); strip('#levelup', '升級了！選一項技能或強化——只在這場戰鬥有效，打完就歸零。') } else unstrip('#levelup') }
        else if (ev === 'chest') { if (B.chest) { B.chest = false; seen(q0, 'b_chest'); strip('#chest', '戰地寶箱：精英怪會掉落。選一項祝福（BUFF），一樣只在這場戰鬥有效。') } else unstrip('#chest') }
        const q = act()
        if (q) {
            const [, g] = cur(q)
            if (ev === 'equip') stamp(q, 'eq'); if (ev === 'enh') stamp(q, 'enh')
            if (g && g.ev === ev) goalDone(q, g)
            else if (ev === 'open:bag' || ev === 'open:eq' || ev === 'use:box' || ev === 'nbpack' || ev === 'equip' || ev === 'unequip' || ev === 'enh' || ev === 'close:forge' || ev === 'town' || ev === 'settled') { advance(q) }
            if (ev === 'open:bag') { const [, g2] = cur(q); if (g2 && g2.slot) setTimeout(refresh, 0) }
        }
        if (ev === 'town') refresh()
        // v1.18.1：第一次進城還沒和巴洛克說過話——城鎮裡沒有任何地方教怎麼移動與說話（戰鬥的移動提示要出征才看得到）
        if (ev === 'town' && q && q.s === 'nb1' && !(q.tip && q.tip.mv)) { seen(q, 'mv'); setTimeout(() => { if (X.state === 'town' && act() && save.q.s === 'nb1') tipCard(hasTouch ? '拖曳畫面移動。走到巴洛克身邊，點畫面上的互動按鈕和他說話。' : '用 WASD 或方向鍵移動。走到巴洛克身邊，按 E（或空白鍵）和他說話。', 10, 'town') }, 1500) }
        if (!q && !q0.old && X.state === 'town') tips(q0, ev)
    }
    const seen = (q, id) => { if (!q.tip) q.tip = {}; q.tip[id] = 1 }
    function tips(q, ev) {
        if (!q.done || Q.dlg) return
        for (const t of TIPS) {
            if (t.ev !== ev || (q.tip && q.tip[t.id])) continue
            let ok = true; try { ok = !t.when || t.when() } catch (_) { ok = false }
            if (!ok) continue
            seen(q, t.id); persist()
            const show1 = () => { if (X.state !== 'town') return; tipCard('💡 ' + t.txt, 8, ev === 'town' ? 'town' : 'top'); chatLine('sys', '', '💡 ' + t.txt) }
            if (ev === 'town') setTimeout(show1, 1800); else show1()
            return // 一次只出現一則
        }
    }

    // ── 戰鬥情境提示（只有第一次出征；全部不暫停遊戲）──
    function battleStart(q) {
        if (!X.G || X.G.ghost || X.G.demo) return
        const tp = q.tip || {}, first = !q.old && !tp.b_move
        Object.assign(B, { on: true, t0: now(), pot: !q.old && !tp.b_pot, tg: !q.old && !tp.b_tg, lv: !q.old && !tp.b_lv, chest: !q.old && !tp.b_chest })
        for (const t of B.timers) clearTimeout(t); B.timers.length = 0
        if (!first) return
        seen(q, 'b_move')
        B.timers.push(setTimeout(() => { if (X.state === 'play') tipCard(hasTouch ? '拖曳畫面任何位置移動。武器會自動攻擊附近的敵人，你只要專心走位。' : '用 WASD 或方向鍵移動。武器會自動攻擊附近的敵人，你只要專心走位。', 7) }, 2800))
        B.timers.push(setTimeout(() => { if (X.state === 'play') tipCard(hasTouch ? `被包圍時按右下角的「${X.G.C.dash}」，或按著搖桿往想去的方向快速一甩，就能脫身。打倒怪物掉的經驗寶石，走過去就會撿起來。` : `被包圍時按空白鍵「${X.G.C.dash}」脫身。打倒怪物掉的經驗寶石，走過去就會撿起來。`, 7) }, 13000))
    }
    function battleHurt() {
        const p = X.G && X.G.p; if (!B.on || !p || X.state !== 'play' || p.hp > p.maxHp * 0.7) return
        B.pot = false; if (save.q) seen(save.q, 'b_pot')
        const P = X.G.pot, has = P && Object.keys(P.have || {}).some((k) => P.have[k] - (P.used[k] || 0) > 0)
        tipCard(has ? '受傷了！生命低於門檻會自動喝治癒藥水：傷得越重喝得越強（紅 → 橙 → 白），門檻可以在設定裡調。拉開距離，別硬撐。' : '受傷了！拉開距離重整。治癒藥水可以在道具商人莉娜那裡買，帶在背包裡會自動使用。', 7)
    }
    function battleTg(tg) {
        if (!B.on || X.state !== 'play' || !tg || tg.R < 50 || tg.life < 0.4) return
        B.tg = false; if (save.q) seen(save.q, 'b_tg')
        const p = X.G.p; if (p && p.god < 2.2) p.god = 2.2 // 第一次看到預警：給一小段保護，讀提示不會被打（每個帳號只有這一次）
        tipCard('地上的範圍是強力攻擊的預警——在它爆發之前離開！（這一次有守護，下次要自己躲）', 6, 'warn')
    }
    function battleEnd(q, won) {
        tipHide(); for (const t of B.timers) clearTimeout(t); B.timers.length = 0
        if (!B.on || !X.G || X.G.ghost || X.G.demo) { B.on = false; return }
        B.on = false; B.pot = B.tg = false
        const secs = Math.floor(X.G.t || 0), a = act()
        if (!q.t) q.t = {}
        if (!q.t.run) q.t.run = B.t0 || now()
        stamp(q, 'end')
        if (a && a.s === 'nb3') {
            if (secs >= 20) { a.w = won ? 1 : 0; if (!a.g) a.g = {}; a.g.go = 1; a.g.run = 1
                strip('#over', `${won ? '第一場勝利！' : '第一次出征辛苦了。'}戰場上的等級與技能只在這一場有效；帶回城鎮的金幣、戰利品與 JOB 經驗才是永久的成長。回城向巴洛克回報吧。`) }
            else strip('#over', '這場太快結束了，不算完成一次出征——再試一次，至少撐過 20 秒。')
        } else unstrip('#over')
        persist()
    }

    // ── 掛到 game.js ──
    Q.emit = (ev, arg) => { try { emit(ev, arg) } catch (x) { console.warn('quest', ev, x) } }
    Q.busy = () => { try { return !!act() } catch (_) { return false } } // 新手引導（主線）進行中：大型改版專題等主動跳出的視窗先不打擾
    Q.hold = () => { try { const q = init(); return !!q && !q.done && !(save.gift && save.gift.novice) } catch (_) { return false } }
    Q.talk = (n) => {
        try {
            const q = act(); if (!q || !n || n.k !== 5 || busy) return false
            const [, g] = cur(q); if (!g || g.npc !== n.id) return false
            const mkT = TALKS[q.s + '.' + g.k]; if (!mkT) return false
            const t = mkT(q); if (t.once && q.g && q.g[g.k + '1']) return false
            return openDlg(t, Object.assign({}, g, { once: t.once }))
        } catch (x) { console.warn('quest talk', x); return false }
    }
    // 任務以外的 NPC 對白（例：二轉時雷恩的話）：沿用同一個對白框；按到最後一頁或「略過對話」都會執行 after。
    Q.say = (id, lines, after) => { try { return X.state === 'town' && !D.on && !!lines.length && openDlg({ npc: id, lines, after }, null) } catch (x) { console.warn('quest say', x); return false } }
    Q.act = (n) => {
        try {
            const q = act(); if (!q || !n || n.k !== 5) return ''
            const [, g] = cur(q); if (!g || g.npc !== n.id) return ''
            const mkT = TALKS[q.s + '.' + g.k]; if (!mkT || (mkT(q).once && q.g && q.g[g.k + '1'])) return ''
            return `${g.mark === '?' ? '❓' : '❗'} ${n.name}：${g.mark === '?' ? '回報任務' : '對話（任務）'}`
        } catch (_) { return '' }
    }
    Q.key = (e) => {
        if (e.repeat) return
        if (e.code === 'KeyE' || e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); nextDlg(false) }
        else if (e.code === 'Escape') nextDlg(true)
    }
    // 場景指引：目標 NPC 頭上的金色標記；不在畫面裡時，畫面邊緣出現指向他的箭頭（不自動尋路）
    Q.draw = (sx, sy) => {
        const n = target; if (!n || Q.dlg || X.state !== 'town') return
        const W = X.W, H = X.H
        const t = performance.now() / 1000, x = sx(n.x), y0 = sy(n.y - npcTop(n)) - 6
        const tr = trackR, under = !!tr && x < tr.right + 14 && y0 - 64 < tr.bottom
        const inView = x > 24 && x < W - 24 && y0 > 96 && y0 < H + 40 && !under
        if (inView) {
            if (!markCh || T.near === n) return
            const y = y0 - 52 + Math.sin(t * 4) * 3
            ctx.save(); ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.fillStyle = markCh === '?' ? '#3a2a6a' : '#7a2414'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#ffd766'; ctx.stroke()
            ctx.font = `bold 17px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#ffe9a8'; ctx.fillText(markCh, x, y + 1); ctx.restore()
            return
        }
        if (townBusy()) return
        const px = sx(T.p.x), py = sy(T.p.y - 40), a = Math.atan2(sy(n.y - 40) - py, x - px)
        const L = 44, R = W - 78, Tp = 104, Bm = H - 120 // 避開左上的追蹤面板標題、右側按鈕與下方聊天／互動鈕
        let ax = px + Math.cos(a) * 1e4, ay = py + Math.sin(a) * 1e4
        const k = Math.min(Math.abs(((ax > px ? R : L) - px) / (ax - px || 1e-6)), Math.abs(((ay > py ? Bm : Tp) - py) / (ay - py || 1e-6)))
        ax = px + (ax - px) * k; ay = py + (ay - py) * k
        if (tr && ax < tr.right + 26 && ay < tr.bottom + 20) { if (py > tr.bottom + 60) ay = tr.bottom + 24; else ax = tr.right + 30 }
        const bob = Math.sin(t * 5) * 4; ax += Math.cos(a) * bob; ay += Math.sin(a) * bob
        ctx.save(); ctx.translate(ax, ay); ctx.rotate(a)
        ctx.beginPath(); ctx.moveTo(15, 0); ctx.lineTo(-9, -11); ctx.lineTo(-4, 0); ctx.lineTo(-9, 11); ctx.closePath()
        ctx.fillStyle = '#ffd766'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = '#14110d'; ctx.stroke(); ctx.restore()
        tagText(n.name, ax - Math.cos(a) * 30, ay - Math.sin(a) * 30 + 5, '#ffe9a8', 13)
    }
    // 設定視窗：進行中才有「跳過指引」；完成或跳過後永久結束，不顯示任何項目
    Q.setHtml = () => {
        if (!qOn() || X.state !== 'town' || !save.q) return ''
        if (!act()) return ''
        return `<div class="setrow setbind setquest"><span class="sl">📜 新手指引</span><span class="sethint">進行中：「${LINE}」。跳過後不能再開啟，也領不到剩下的任務獎勵。</span><button type="button" class="btn" data-quest="skip">跳過指引</button></div>`
    }
    Q.setBind = (body) => { const b = body.querySelector('[data-quest]'); if (b) b.onclick = () => { closeSet(); skip() } }
    Q._ = { QUESTS, TIPS, act, cur, refresh, skip, B } // 測試用
    if (X.state === 'town') emit('town')
}
