// OLDLAND Survivors — GM 面板的「資產／異常／回收／經濟」分頁（v1.0.5）。
// 只有 GM 點開這幾個分頁時才由 game.js 動態載入：一般玩家不會下載這個檔案，也不會多發任何請求。
// 所有資料都來自伺服器的 gm_* 函式（伺服器逐一驗證 GM 身分）；這裡只負責顯示與送出操作。
// window.OL_GMX.render(body, tab, ctx)　ctx：{ add, stop, rpc, note, rebuild, top, st, items, rarity, roles, dungeons, me }
(() => {
'use strict'
const RAIDN = { gobking: '王座討伐戰・哥布林王' } // 團本掉落的來源（asset_log 的 ref.raid／boss）：團本借用副本的掉落池，但來源不是那個副本
const SRC = { drop: '怪物掉落', wheel: '小瑪莉', spin: '付費轉盤（已取消）', mail: '系統郵件', buy: '商店購買', stall_buy: '擺攤購入', trade_in: '即時交易取得', supply: '測試補給', legacy: '舊版資產（來源未記錄）', return: '回收返還', migrate: '舊版訪客資料移植', pending: '尚未入帳' }
const EV = { ...SRC, legacy: '舊版資產', enh_ok: '強化成功', enh_fail: '強化失敗（裝備消失）', sell: '賣給商人', autosell: '背包滿自動販售', gone: '從存檔消失', recall: '營運回收', return: '回收返還', stall_on: '擺攤上架（交市集保管）', stall_sold: '擺攤售出', stall_back: '擺攤未售出返還（寄信）', want_sold: '賣給攤位收購單', trade_out: '即時交易給出', codex: '登錄到典藏錄（永久消耗）' }
const LOC = { eq: '穿戴中', bag: '背包', box: '暫存箱', wh: '倉庫', mail: '未領郵件', run: '未結算場次' }
const KIND = { dup_uid: '裝備識別碼重複', uid_ahead: '識別碼超過帳號計數', unknown_item: '不明道具', locked_q: '持有尚未開放的品質', enh_bad: '強化等級不合理', stack_bad: '堆疊數量不合理', no_origin: '裝備沒有取得紀錄',
    gear_count: '高品質裝備偏多', wh_over: '倉庫超過容量', gold_high: '金幣持有偏高', dia_mismatch: '鑽石與取得紀錄不符', dia_src: '存檔帶入鑽石', fast_clear: '通關時間過短', job_fast: 'JOB 經驗成長過快', lucky: '掉寶運氣偏高',
    gold_cap: '結算金幣超過上限（已裁切）', kills_cap: '結算擊殺數超過上限（已裁切）', drop_reject: '掉落判定被伺服器拒絕', dup_settle: '重複結算（已擋下）', save_fix: '存檔的金幣或道具和伺服器不一致（已改回伺服器的）', gold_hi: '撿取金幣接近上限（只記錄）', pot_short: '喝掉的藥水超過帳號持有（只記錄）',
    stall_price: '擺攤高價成交', stall_cheap: '擺攤低價轉讓高價值裝備', stall_pair: '同一對買賣家當日多次成交',
    stall_stuck: '攤位保管的商品過期未寄回', stall_dup: '攤位保管中的裝備同時在玩家身上', moved_dup: '已轉手的裝備仍在原主身上', trade_big: '大額鑽石交易或贈送', trade_cheap: '交易低價轉讓高價值裝備', trade_oneway: '同一對帳號反覆單向轉移', trade_funnel: '短時間多個帳號集中轉給同一人' }
const CU = (c) => (c === 'dia' ? '◆ ' : '◉ ') // 幣別（2026-12-28 起擺攤以鑽石計價；更早的紀錄是金幣）
const SEV = ['', '低', '中', '高'], FST = { open: '待處理', watch: '觀察中', ok: '確認正常', all: '全部' }
const CST = { draft: '草稿', frozen: '已凍結', done: '已回收', void: '已作廢' }, IST = { listed: '列入', frozen: '凍結中', recalled: '已回收', missing: '執行時已不在', returned: '已返還', void: '已作廢' }
const WHY = { bad: '欄位沒有填完整。', none: '沒有符合條件的裝備。', overlap: '其中有裝備已經在另一個進行中的案件裡。', gate: '目前只開放對測試帳號執行；一般玩家的案件要等營運確認補償標準後才會開放。', state: '案件目前的狀態不能做這個操作。',
    confirm: '確認文字不正確。', gone: '找不到這個案件。' }
const fmt = (n) => (+n || 0).toLocaleString()
const day = (t) => (t ? new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')
const noFn = (e) => /PGRST202|could not find the function|404/i.test(String((e && (e.code || '')) + ' ' + (e && e.message)))
const errMsg = (e) => (noFn(e) ? '伺服器還沒有這項功能（資料庫尚未更新到 v1.0.5）' : '載入失敗：' + (e && e.message))

function render(body, tab, X) {
    const { add, stop, rpc, note } = X, S = X.st
    const iname = (k) => (X.items[k] ? X.items[k].name : k === 'gold' ? '金幣' : k === 'dia' ? '鑽石' : k === 'bagx' ? '背包擴充' : k)
    const icol = (k, q) => { const qq = q == null ? X.items[k] && X.items[k].q : q; return (X.rarity[qq || 0] || X.rarity[0])[1] }
    const dgName = (s) => { const [id, d] = String(s).split('@'), g = X.dungeons.find((x) => x.id === id); return g ? g.name + '・' + (g.diffs[+d] || d) : s }
    const role = (r) => X.roles[r] || r
    const gear = (par, it) => { const b = add(par, 'b', '', iname(it.k) + (+it.e ? ' +' + it.e : '') + (+it.n > 1 ? ' ×' + it.n : '')); b.style.color = icol(it.k, it.q); return b }
    const comp = (c) => (c ? [c.dia ? '鑽石 ' + fmt(c.dia) : '', c.gold ? '◉ ' + fmt(c.gold) : '', c.stone ? '強化石 ' + fmt(c.stone) : ''].filter(Boolean).join('、') || '無' : '無')
    const table = (par, head, rows, cls) => {
        const w = add(par, 'div', 'gmtw'), t = add(w, 'table', 'gmtbl' + (cls ? ' ' + cls : '')), hr = add(add(t, 'thead'), 'tr'); for (const h of head) add(hr, 'th', '', h)
        const tb = add(t, 'tbody'); for (const r of rows) { const tr = add(tb, 'tr'); for (const c of r) { const td = add(tr, 'td'); if (c instanceof Node) td.appendChild(c); else td.textContent = c == null ? '' : typeof c === 'number' ? fmt(c) : c } }
        return t
    }
    const kv = (par, k, v, cls) => { const r = add(par, 'div', 'gmkv' + (cls ? ' ' + cls : '')); add(r, 'span', '', k); const b = add(r, 'b', ''); if (v instanceof Node) b.appendChild(v); else b.textContent = v; return b }
    const wrap = add(body, 'div', 'gmx')
    const go = (t, patch) => { Object.assign(S, patch || {}); X.go(t, !!patch && ("view" in patch || "user" in patch || "cid" in patch || "fs" in patch)) }
    // 搜尋玩家（共用）
    const picker = (par, onPick, ph) => {
        const row = add(par, 'div', 'gmbar'), q = stop(add(row, 'input', 'field')); q.placeholder = ph || '搜尋玩家（名稱或信箱）'; q.maxLength = 60
        const b = add(row, 'button', 'btn', '搜尋'), res = add(par, 'div', 'gmpick')
        const find = async () => {
            res.textContent = '搜尋中…'
            let rows; try { rows = await rpc('gm_list_players', { p_search: q.value.trim(), p_limit: 12, p_offset: 0 }) } catch (e) { res.textContent = errMsg(e); return }
            res.textContent = ''; if (!rows.length) add(res, 'div', 'hint', '找不到玩家')
            for (const r of rows) { const p = add(res, 'button', 'gmpk'); add(p, 'b', '', r.name || '（尚未建立角色）'); add(p, 'span', '', (r.email || '') + '　' + role(r.role)); p.onclick = () => onPick({ id: r.id, name: r.name || '（尚未建立角色）' }) }
        }
        b.onclick = find; q.onkeydown = (e) => { e.stopPropagation(); if (e.code === 'Enter') find() }
    }

    // ───────────────────────── 收支與鑽石（P0-19）：每日依來源的收支（全服或單一玩家）、鑽石逐筆紀錄（玩家、來源、日期）
    if (tab === 'res') {
        S.rv = S.rv || 'day'; S.rd = S.rd || 7; S.rr = S.rr || 'gold'
        const RN = { gold: '金幣', stone: '強化石', dia: '鑽石' }, src = (N, k) => (N && N[k]) || k
        const hd = add(wrap, 'div', 'gmto'); add(hd, 'b', '', S.ru ? S.ru.name : '全服'); add(hd, 'span', '', S.ru ? '單一玩家' : '所有玩家合計')
        const cb = add(hd, 'button', 'btn', S.ru ? '改看全服' : '指定玩家'); cb.onclick = () => { if (S.ru) go('res', { ru: null }); else { S.rpk = !S.rpk; go('res', {}) } }
        if (!S.ru && S.rpk) picker(wrap, (u) => { S.rpk = false; go('res', { ru: u }) })
        const seg = add(wrap, 'div', 'gmseg'); for (const [k, t] of [['day', '每日收支'], ['dia', '鑽石逐筆']]) { const b = add(seg, 'button', 'gmtab' + (S.rv === k ? ' on' : ''), t); b.onclick = () => go('res', { rv: k }) }
        const flt = add(wrap, 'div', 'rschips'), box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        if (S.rv === 'day') {
            for (const d of [1, 7, 30, 90]) { const b = add(flt, 'button', 'gmtab' + (S.rd === d ? ' on' : ''), d === 1 ? '今天' : d + ' 天'); b.onclick = () => go('res', { rd: d }) }
            add(flt, 'span', 'gmnote', '｜'); for (const k of Object.keys(RN)) { const b = add(flt, 'button', 'gmtab' + (S.rr === k ? ' on' : ''), RN[k]); b.onclick = () => go('res', { rr: k }) }
            rpc('gm_res', { p_user: S.ru ? S.ru.id : null, p_days: S.rd, p_r: S.rr }).then((E) => {
                if (!box.isConnected) return
                box.textContent = ''; const rows = E.rows || []
                if (!rows.length) { add(box, 'div', 'hint', '這個範圍沒有紀錄'); return }
                const agg = (f) => { const m = new Map(); for (const r of rows) { const k = f(r), a = m.get(k) || [k, 0, 0, 0]; a[1] += +r[5]; a[2] += +r[6]; a[3] += +r[7]; m.set(k, a) } return [...m.values()] }
                add(box, 'div', 'gml', RN[S.rr] + '・依來源'); table(box, ['來源', '收入', '支出', '筆數'], agg((r) => r[4]).sort((a, b) => b[1] + b[2] - a[1] - a[2]).map((a) => [src(E.names, a[0]), a[1], a[2], a[3]]))
                add(box, 'div', 'gml', '每日'); table(box, ['日期', '收入', '支出', '淨增'], agg((r) => String(r[0])).sort((a, b) => (a[0] < b[0] ? 1 : -1)).map((a) => [a[0].slice(5), a[1], a[2], a[1] - a[2]]))
                if (!S.ru) add(box, 'div', 'gmnote', '包含測試玩家與 GM，也包含玩家間交易（買方支出、賣方由信件領取）。要看產出與回收的口徑請到「經濟」。')
            }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        } else {
            const td = (n) => { const x = new Date(Date.now() - n * 864e5); return new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 10) }
            S.df = S.df || td(6); S.dt = S.dt || td(0)
            const di = (k) => { const e = stop(add(flt, 'input', 'field gmdate')); e.type = 'date'; e.value = S[k]; e.onchange = () => { S[k] = e.value; go('res', {}) } }
            di('df'); add(flt, 'span', 'gmnote', '到'); di('dt'); const sel = add(flt, 'select', 'field')
            const load = (before) => rpc('gm_dia_log', { p_user: S.ru ? S.ru.id : null, p_src: S.ds || null, p_from: S.df, p_to: S.dt, p_limit: 50, p_before: before || null })
            load().then((E) => {
                if (!box.isConnected) return
                box.textContent = ''; const N = E.names || {}
                for (const [v, t] of [['', '所有來源'], ...[...new Set([...(E.srcs || []), ...(E.sum || []).map((x) => x.src), ...(S.ds ? [S.ds] : [])])].map((k) => [k, src(N, k)])]) { const o = add(sel, 'option', '', t); o.value = v } sel.value = S.ds || ''; sel.onchange = () => go('res', { ds: sel.value })
                if (!E.rows.length) { add(box, 'div', 'hint', '這個範圍沒有紀錄'); return }
                add(box, 'div', 'gml', '依來源合計'); table(box, ['來源', '增加', '減少', '筆數'], E.sum.map((x) => [src(N, x.src), +x.vin, +x.vout, +x.n]))
                add(box, 'div', 'gml', '逐筆'); const row = (x) => [day(x.at), x.name || '（未命名）', src(N, x.src), (x.d > 0 ? '+' : '') + fmt(x.d), `${fmt(x.b)} → ${fmt(x.a)}`, x.ref ? JSON.stringify(x.ref).slice(0, 120) : ''], HD = ['時間', '玩家', '來源', '增減', '餘額', '附註']
                const list = add(box, 'div'), more = add(box, 'button', 'btn', '載入更多'); let last = 0
                const put = (rs) => { table(list, HD, rs.map(row)); last = rs[rs.length - 1].id; more.classList.toggle('hidden', rs.length < 50) }
                put(E.rows); more.onclick = async () => { more.disabled = true; try { const r = await load(last); if (r.rows.length) put(r.rows); else more.classList.add('hidden') } catch (e) { note(errMsg(e)) } more.disabled = false }
            }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        }
        return
    }
    // ───────────────────────── 資產：單一玩家的完整資產與履歷
    if (tab === 'assets') {
        if (!S.user) { add(wrap, 'div', 'gmnote', '選一位玩家，查看金幣、鑽石、裝備（穿戴、背包、暫存箱、倉庫）、未領郵件、未結算戰利品與每件裝備的履歷。'); picker(wrap, (u) => go('assets', { user: u })); return }
        const head = add(wrap, 'div', 'gmto'); add(head, 'b', '', S.user.name); add(head, 'span', '', ''); const ch = add(head, 'button', 'btn', '更換玩家'); ch.onclick = () => go('assets', { user: null })
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        rpc('gm_assets', { p_user: S.user.id }).then((a) => {
            if (!box.isConnected) return
            box.textContent = ''; head.children[1].textContent = role(a.role) + (a.banned ? '・停權中' : '') + '　最後存檔 ' + day(a.upd)
            const cnt = (k) => a.items.filter((x) => x.k === k).reduce((s, x) => s + (+x.n || 1), 0)
            const sum = add(box, 'div', 'gmchk')
            kv(sum, '金幣', '◉ ' + fmt(a.gold)); kv(sum, '鑽石', fmt(a.dia)); kv(sum, '強化石', fmt(cnt('stone'))); kv(sum, '勇者手記', fmt(cnt('jobbook')))
            kv(sum, 'JOB', Object.keys(a.job || {}).map((k) => `${k} Lv.${a.job[k].lv}（累計 ${fmt(a.job[k].xp)}）`).join('、') || '—')
            kv(sum, '討伐', `×${fmt(a.wins)}　首通 ${a.firsts.length} 關`)
            kv(sum, '回溯沙漏', `持有 ${fmt(cnt('jobreset'))}` + ((a.resets || []).length ? '　使用紀錄：' + a.resets.map((x) => `${day(x.at)} 累計 ${fmt(x.d.total)} 經驗 → 手記 ×${fmt(x.d.books)}（${Object.keys(x.d.before || {}).map((k) => k + ' Lv.' + x.d.before[k].lv).join('、')}）#${String(x.d.tx).slice(0, 8)}`).join('；') : '　尚未使用'))
            const gears = a.items.filter((x) => x.gear), others = a.items.filter((x) => !x.gear)
            add(box, 'div', 'gml', `裝備（${gears.length} 件）`)
            const list = add(box, 'div', 'gmlog')
            if (!gears.length) add(list, 'div', 'hint', '沒有裝備')
            for (const it of gears.sort((p, q) => (q.q || 0) - (p.q || 0) || (q.e || 0) - (p.e || 0))) {
                const d = add(list, 'details', 'gmlg'), sm = add(d, 'summary', '')
                add(sm, 'span', 'dt', LOC[it.loc] || it.loc); gear(sm, it)
                if (it.frozen) add(sm, 'span', 'st wait', '凍結中')
                add(sm, 'span', 'to' + (it.src === 'legacy' || !it.src ? ' all' : ''), it.src ? (it.src === 'legacy' ? '舊版資產' : SRC[it.src] || it.src) : '無紀錄')
                const st = add(d, 'div', 'gmst')
                st.textContent = `識別碼 #${it.u}・` + (it.src === 'legacy' ? '在 v1.0.5 之前取得，當時沒有記錄來源與時間' + (it.ref && it.ref.from_run ? `（佐證：${day(it.ref.at)} 在「${dgName(it.ref.dg + '@' + it.ref.diff)}」的結算裡出現過同一種裝備，僅供參考）` : '')
                    : it.src ? `${SRC[it.src] || it.src}・${day(it.at)}` + (it.ref && it.ref.dg ? `・${dgName(it.ref.dg + '@' + it.ref.diff)}` : it.ref && it.ref.raid ? `・多人團本（${RAIDN[it.ref.boss] || it.ref.boss || '?'}）` : '') : '沒有取得紀錄')
                const hist = add(d, 'div', 'gmbody'); hist.textContent = '展開後載入流通紀錄…'
                d.ontoggle = async () => {
                    if (!d.open || d._ld) return; d._ld = 1
                    try { const h = await rpc('gm_asset_log', { p_user: S.user.id, p_u: it.u }); hist.textContent = h.map((x) => `${x.hop ? '〔' + (x.hop < 0 ? '後 ' + -x.hop : '前 ' + x.hop) + ' 手：' + (x.wn || '?') + '〕' : ''}${day(x.at)}　${EV[x.ev] || x.ev}${x.e ? ' +' + x.e : ''}${x.ref && x.ref.gold ? '　◉ ' + fmt(x.ref.gold) : ''}${x.ref && x.ref.price ? '　' + CU(x.ref.cur) + fmt(x.ref.price) : ''}${x.ref && x.ref.trade ? '　交易 #' + x.ref.trade : ''}${x.ref && x.ref.gift ? '（贈送）' : ''}${x.ref && x.ref.stall ? '　攤位 #' + x.ref.stall : ''}${x.ref && x.ref.case ? '　案件 #' + x.ref.case : ''}${x.env ? '　' + x.env : ''}`).join('\n') || '沒有紀錄' }
                    catch (e) { hist.textContent = errMsg(e) }
                }
            }
            if ((a.stall || []).length) {
                add(box, 'div', 'gml', `擺攤保管中（${a.stall.length} 項，不在背包也不在倉庫；資產檢查與回收都包含這裡）`)
                table(box, ['裝備', '識別碼', '售價', '攤位', '站', '上架'], a.stall.map((x) => [gear(document.createElement('span'), x), (x.u == null ? '—' : '#' + x.u) + (x.frozen ? '（凍結中）' : ''), CU(x.cur) + fmt(x.price), '#' + x.stall, x.env, day(x.at)]))
                const sb = add(box, 'button', 'btn', '看這位玩家的擺攤紀錄'); sb.onclick = () => go('stalls', { suser: S.user })
            }
            { const tb = add(box, 'button', 'btn', '看這位玩家的交易與贈送紀錄'); tb.onclick = () => go('trades', { tuser: S.user, twith: null }) }
            if (others.length) { add(box, 'div', 'gml', '道具'); add(box, 'div', 'gmnote', others.map((x) => `${iname(x.k)} ×${fmt(x.n)}（${LOC[x.loc] || x.loc}）`).join('、')) }
            if (a.mails.length) { add(box, 'div', 'gml', `未領郵件（${a.mails.length} 封）`); for (const m of a.mails) add(box, 'div', 'gmnote', `${day(m.at)}「${m.title}」：${m.items.map((x) => iname(x.k) + ' ×' + fmt(x.n)).join('、')}`) }
            if (a.runs.length) { add(box, 'div', 'gml', `未結算戰利品（${a.runs.length} 場）`); for (const r of a.runs) add(box, 'div', 'gmnote', `${day(r.at)} ${dgName(r.dg + '@' + r.diff)}：${r.loot.map((x) => iname(x[0]) + ' ×' + x[1]).join('、') || '—'}${r.stones ? '、強化石 ×' + r.stones : ''}`) }
            if (a.flags.length) { add(box, 'div', 'gml', `異常紀錄（${a.flags.length}）`); for (const f of a.flags) add(box, 'div', 'gmnote' + (f.sev >= 3 && f.state === 'open' ? ' warn' : ''), `${day(f.last_at)}　[${SEV[f.sev]}] ${KIND[f.kind] || f.kind} ×${f.n}（${FST[f.state]}）`) }
            if (a.recalls.length) { add(box, 'div', 'gml', `回收紀錄（${a.recalls.length}）`); for (const r of a.recalls) add(box, 'div', 'gmnote', `案件 #${r.case}「${r.title}」：${iname(r.k)}${r.e ? ' +' + r.e : ''}　${IST[r.state] || r.state}　補償 ${comp(r.comp)}`) }
            { // 典藏錄（收藏圖鑑，T-CODEX）：這位玩家登錄過的每一格（＝被消耗的每一件裝備）與晉升過的階級；伺服器還沒有這組函式就不顯示
                const cxBox = add(box, 'div', ''), CXD = window.OL_CODEX, sn = (id) => (CXD && CXD.sets[id] ? CXD.sets[id].name : id), rn = (id) => { const r = CXD && CXD.ranks.find((x) => x.id === id); return r ? r.name : id }
                Promise.all([rpc('gm_codex_user', { p_user: S.user.id }), rpc('gm_codex_stats', {})]).then(([c, st]) => {
                    if (!cxBox.isConnected || !c || !c.ok) return
                    add(cxBox, 'div', 'gml', `典藏錄（登錄 ${c.slots.length} 格；典藏點數 正式 ${fmt(c.pts.prod)}／Beta ${fmt(c.pts.beta)}）`)
                    if (st && st.ok) add(cxBox, 'div', 'gmnote', ['prod', 'beta'].map((e) => { const x = (st.env || {})[e] || {}; return `${e === 'prod' ? '正式站' : 'Beta'}（${(st.on || {})[e] || 'off'}）：${fmt(x.users || 0)} 人、${fmt(x.slots || 0)} 格、近 7 天 ${fmt(x.d7 || 0)} 格、強化過的 ${fmt(x.enh || 0)} 件` }).join('　｜　'))
                    if (c.marks.length) add(cxBox, 'div', 'gmnote', '階級：' + c.marks.map((m) => `${day(m.at)} ${m.env === 'beta' ? '[Beta] ' : ''}${rn(m.mk)}（${fmt(m.pts)} 點${m.mail ? '，獎勵信 #' + m.mail : '，沒有寄信'}）`).join('、'))
                    if (c.slots.length) table(cxBox, ['時間', '站別', '藏品組', '格', '裝備', '來源'], c.slots.slice(0, 300).map((x) => [day(x.at), x.env === 'beta' ? 'Beta' : '正式', sn(x.sid), x.i + 1, iname(x.k) + (x.e ? ' +' + x.e : '') + (x.need ? `（需要 +${x.need}）` : '') + ' #' + x.u, x.src === 'test' ? '測試裝備' : '背包']))
                }).catch(() => { })
            }
            add(box, 'div', 'gml', '最近的資產履歷')
            if (!a.log.length) add(box, 'div', 'hint', '沒有紀錄')
            else table(box, ['時間', '事件', '裝備', '環境'], a.log.map((x) => [day(x.at), EV[x.ev] || x.ev, iname(x.k) + (x.e ? ' +' + x.e : '') + ' #' + x.u, x.env || '—']))
            const rb = add(box, 'button', 'btn', '以這位玩家建立回收篩選'); rb.onclick = () => go('recall', { view: 'new', f: { ...S.f, user: S.user }, pv: null })
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 異常：記錄與人工判讀。不會自動回收或停權
    // ───────────────────────── BUG 回報（v1.1.1）：查看玩家回報與截圖、標記狀態、回覆；獎勵用「寄送郵件」分頁照一般流程寄（不自動發放）
    if (tab === 'bugs') {
        const BST = { open: '待處理', ack: '已確認', fixed: '已修正', dup: '重複回報', invalid: '無效回報', all: '全部' }
        const STC = { open: 'wait', ack: 'wait', fixed: 'done', dup: 'canc', invalid: 'canc' }
        add(wrap, 'div', 'gmnote', '玩家從信箱的「BUG 回報」送來的問題。回覆會顯示在玩家的回報裡（玩家信箱會出現紅點）。獎勵請按「寄信／發獎勵」，用一般的 GM 郵件附上道具寄出——系統不會自動發放。每個帳號 24 小時最多 3 筆、7 天內同標題擋下；「7 天內回報數」偏多的帳號請留意洗獎勵。')
        const seg = add(wrap, 'div', 'gmseg'); S.bs = S.bs || 'open'
        const cnt = add(wrap, 'div', 'gmnote', '')
        for (const k of ['open', 'ack', 'fixed', 'dup', 'invalid', 'all']) { const b = add(seg, 'button', 'gmtab' + (S.bs === k ? ' on' : ''), BST[k]); b.onclick = () => go('bugs', { bs: k }) }
        const list = add(wrap, 'div', 'gmlog'); list.textContent = '載入中…'
        const shot = async (box, id, i) => {
            const ph = add(box, 'span', 'gmshot', '載入中…')
            try { const r = await rpc('bug_shot', { p_id: id, p_idx: i }); ph.textContent = ''; if (!r) { ph.textContent = '（沒有這張圖）'; return }
                const u = `data:${r.mime};base64,${r.data}`, a2 = add(ph, 'button', ''); a2.type = 'button'; a2.title = '點一下看大圖'; const im = add(a2, 'img', ''); im.src = u; im.alt = '截圖 ' + (i + 1)
                a2.onclick = () => { if (window.OL_imgView) window.OL_imgView(u, `#${id} 截圖 ${i + 1}`) } // 遊戲內預覽（data: 網址不能在新分頁開）
            } catch (e) { ph.textContent = errMsg(e) }
        }
        const load = async () => {
            let r; try { r = await rpc('gm_bug_list', { p_state: S.bs, p_limit: 100, p_offset: 0 }) } catch (e) { list.textContent = errMsg(e); return }
            if (!list.isConnected) return
            const c = r.counts || {}; cnt.textContent = ['open', 'ack', 'fixed', 'dup', 'invalid'].map((k) => `${BST[k]} ${c[k] || 0}`).join('・')
            list.textContent = ''; if (!r.rows.length) add(list, 'div', 'hint', '沒有回報')
            for (const f of r.rows) {
                const d = add(list, 'details', 'gmlg'), sm = add(d, 'summary', '')
                add(sm, 'span', 'dt', day(f.at)); add(sm, 'span', 'st ' + (STC[f.state] || 'wait'), BST[f.state] || f.state); add(sm, 'b', '', `#${f.id} ${f.title}`)
                add(sm, 'span', 'to', (f.name || '（未命名）') + (f.shots ? `・📷${f.shots}` : ''))
                const inf = f.info || {}
                add(d, 'div', 'gmst', `${role(f.role)}・7 天內回報 ${f.n7} 筆・${[inf.v, inf.cls, inf.scene, inf.dev].filter(Boolean).join('・')}`)
                const bd = add(d, 'div', 'gmbody'); bd.textContent = f.body
                if (f.shots) { const sb = add(d, 'div', 'gmshots gmpad'); let loaded = false; d.addEventListener('toggle', () => { if (d.open && !loaded) { loaded = true; for (let i = 0; i < f.shots; i++) shot(sb, f.id, i) } }) }
                const rrow = add(d, 'div', 'gmpad'), rp = stop(add(rrow, 'textarea', 'field')); rp.rows = 3; rp.maxLength = 1000; rp.placeholder = '回覆玩家（選填，玩家會在自己的回報裡看到）'; rp.value = f.reply || ''; rp.style.width = '100%'
                if (f.replied_at) add(rrow, 'small', 'gmnote', '上次回覆：' + day(f.replied_at))
                const brow = add(d, 'div', 'gmbtns gmpad'), sel = add(brow, 'select', 'field')
                for (const k of ['open', 'ack', 'fixed', 'dup', 'invalid']) { const o = add(sel, 'option', '', BST[k]); o.value = k }
                sel.value = f.state
                const sv = add(brow, 'button', 'btn', '儲存狀態與回覆')
                sv.onclick = async () => { sv.disabled = true; try { const x = await rpc('gm_bug_set', { p_id: f.id, p_state: sel.value, p_reply: rp.value }); if (!x.ok) { note('更新失敗'); sv.disabled = false; return } note(`#${f.id} 已更新`, 3000); load() } catch (e) { note(errMsg(e)); sv.disabled = false } }
                const mb = add(brow, 'button', 'btn', '寄信／發獎勵')
                mb.onclick = () => !X.mail ? note('寄信／發獎勵請到遊戲內的「營運管理 → 客服 → 寄送郵件」', 5000) : X.mail({ id: f.user, name: f.name || '（未命名）', email: '' }, `BUG 回報 #${f.id} 感謝獎勵`, `感謝你回報「${f.title}」。\n${rp.value ? rp.value + '\n' : ''}這是給你的感謝獎勵，請在附件領取。`)
                const ab = add(brow, 'button', 'btn', '看資產'); ab.onclick = () => go('assets', { user: { id: f.user, name: f.name } })
            }
        }
        load(); return
    }
    if (tab === 'flags') {
        add(wrap, 'div', 'gmnote', '這裡只記錄「需要人看一眼」的狀況。統計上的異常不代表作弊——運氣好也會出現在這裡；系統不會因此自動回收資產或停權。')
        const seg = add(wrap, 'div', 'gmseg'); S.fs = S.fs || 'open'
        for (const k of ['open', 'watch', 'ok', 'all']) { const b = add(seg, 'button', 'gmtab' + (S.fs === k ? ' on' : ''), FST[k]); b.onclick = () => go('flags', { fs: k }) }
        const bar = add(wrap, 'div', 'gmbar'), info = add(bar, 'div', 'gmnote', ''), chkb = add(bar, 'button', 'btn', '唯讀檢查'), scan = add(bar, 'button', 'btn', '記錄到清單'); info.style.flex = '1'
        chkb.title = '只查目前符合條件的項目，不寫任何資料'; scan.title = '把目前符合條件的項目記錄成異常（不刪任何履歷，也不處分任何人）'
        const cres = add(wrap, 'div', 'gmx')
        const list = add(wrap, 'div', 'gmlog'); list.textContent = '載入中…'
        const load = async () => {
            let r; try { r = await rpc('gm_flags', { p_state: S.fs, p_limit: 100, p_offset: 0 }) } catch (e) { list.textContent = errMsg(e); return }
            if (!list.isConnected) return
            const c = r.counts || {}; info.textContent = `待處理　高 ${c['open:3'] || 0}・中 ${c['open:2'] || 0}・低 ${c['open:1'] || 0}　上次掃描 ${r.scan_at ? day(r.scan_at) : '尚未掃描'}`
            list.textContent = ''; if (!r.rows.length) add(list, 'div', 'hint', '沒有紀錄')
            for (const f of r.rows) {
                const d = add(list, 'details', 'gmlg'), sm = add(d, 'summary', '')
                add(sm, 'span', 'st ' + (f.sev >= 3 ? 'canc' : f.sev === 2 ? 'wait' : 'done'), SEV[f.sev]); add(sm, 'b', '', (KIND[f.kind] || f.kind) + (f.n > 1 ? ' ×' + f.n : ''))
                add(sm, 'span', 'to', f.name)
                add(d, 'div', 'gmst', `${role(f.role)}・首次 ${day(f.at)}・最近 ${day(f.last)}・${FST[f.state]}${f.by ? '（' + f.by + ' ' + day(f.hat) + '）' : ''}`)
                const ev = add(d, 'div', 'gmbody'); ev.textContent = '證據：\n' + JSON.stringify(f.detail, null, 1).replace(/^[{}]\s*$/gm, '').trim()
                const nrow = add(d, 'div', 'gmbar gmpad'), ni = stop(add(nrow, 'input', 'field')); ni.placeholder = '處理備註（選填）'; ni.maxLength = 300; ni.value = f.note || ''
                const brow = add(d, 'div', 'gmbtns gmpad')
                for (const [st, t] of [['watch', '觀察'], ['ok', '確認正常'], ['open', '重新打開']]) {
                    if (st === f.state) continue
                    const b = add(brow, 'button', 'btn', t); b.onclick = async () => { try { const x = await rpc('gm_flag_set', { p_id: f.id, p_state: st, p_note: ni.value }); if (!x.ok) return note('更新失敗'); load() } catch (e) { note(errMsg(e)) } }
                }
                const ab = add(brow, 'button', 'btn', '看資產'); ab.onclick = () => go('assets', { user: { id: f.user, name: f.name } })
            }
        }
        chkb.onclick = async () => { chkb.disabled = true; cres.textContent = '檢查中…'
            try { const r = await rpc('gm_check', {}); cres.textContent = ''; const ks = Object.keys(r.kinds || {})
                add(cres, 'div', 'gmnote', ks.length ? `目前符合條件（未記錄）：${ks.map((k) => `${KIND[k] || k} ${r.kinds[k].n}${r.kinds[k].new ? `（新 ${r.kinds[k].new}）` : ''}`).join('、')}` : '目前沒有符合條件的項目')
                if ((r.rows || []).length) table(cres, ['程度', '類型', '玩家', '狀態'], r.rows.slice(0, 50).map((x) => [SEV[x.sev], KIND[x.kind] || x.kind, x.name || '—', x.new ? '尚未記錄' : FST[x.state] || x.state]))
            } catch (e) { cres.textContent = errMsg(e) } chkb.disabled = false }
        scan.onclick = async () => { scan.disabled = true; scan.textContent = '記錄中…'; try { const r = await rpc('gm_scan', {}); note(`已記錄：${r.found} 筆需要留意（沒有刪除任何資料）`, 4000) } catch (e) { note(errMsg(e)) } scan.disabled = false; scan.textContent = '記錄到清單'; load() }
        load(); return
    }

    // ───────────────────────── 擺攤：營業中的攤位、每一筆上架／成交／返還（買賣雙方、商品、價格、時間、所得信件）
    if (tab === 'stalls') {
        const STT = { on: '販售中', sold: '已成交', back: '已返還' }, CW = { owner: '攤主收攤', expire: '到期', sold: '售完', gm: '營運收攤' }
        add(wrap, 'div', 'gmnote', '擺攤的商品由伺服器保管，成交時扣款、給裝備、寄所得都在同一筆交易裡完成。這裡列出每一筆上架與成交；單價偏高或低價轉讓高價值裝備會標「留意」（同時出現在「異常」分頁），不會自動封鎖。')
        const bar = add(wrap, 'div', 'gmbar')
        for (const [k, t] of [['all', '全部'], ['beta', '測試站'], ['prod', '正式站']]) { const b = add(bar, 'button', 'btn' + ((S.senv || 'all') === k ? ' on' : ''), t); b.onclick = () => go('stalls', { senv: k }) }
        if (S.suser) { add(bar, 'span', 'to', '只看：' + S.suser.name); const c = add(bar, 'button', 'btn', '看全部玩家'); c.onclick = () => go('stalls', { suser: null }) }
        else { const pk = add(wrap, 'details', 'gmlg'); add(pk, 'summary', '', '只看某位玩家（賣家或買家）'); picker(pk, (u) => go('stalls', { suser: u })) }
        // GM 供應攤（第二版）：用管理權限建立販售庫存，成交金幣 100% 由系統回收。販售什麼、多少、價格由營運決定，這裡不預設任何商品
        const GW = { off: '擺攤沒有在這個站開放。', name: '店名長度不對或有不能用的符號。', name_bad: '店名或攤主名稱含保留字。', owner: '攤主名稱不能和任何玩家的角色名稱相同（2–12 字）。', hours: '營業時數不對。',
            bad: '商品欄位不對（數量、庫存或強化等級）。', item: '這個道具不能販售：', price: '價格超出範圍。', spot: '這個位置不能擺攤：', near: '離別的攤位太近了。', cur: '這一站的擺攤幣別設定不是鑽石，沒有建立。' }
        const gs = add(wrap, 'details', 'gmlg'); if (S.gfo) gs.open = true; gs.ontoggle = () => { S.gfo = gs.open }
        add(gs, 'summary', '', '建立 GM 供應攤（成交鑽石全額回收）')
        add(gs, 'div', 'gmnote', '供應攤的庫存由伺服器直接建立（不經過你的背包）；外觀、位置規則、購買介面都和玩家攤位相同，玩家看不到 GM 身分。成交的鑽石 100% 由系統回收：不進任何人的資產、不寄所得信、沒有租金與手續費。沒賣完的庫存在收攤或到期時作廢。在開放擺攤的站建立（正式站與 Beta 各自依開放設定）。GM 的寶物供應屬於經營者授權的經濟調控：建立前請確認已取得授權，原因會留在營運紀錄。')
        const F = S.gf = Object.assign({ name: '', owner: '旅行商人', hours: 24, x: '', y: '', tint: 0, rows: [{ k: '', e: 0, n: 1, price: '', qty: 1 }] }, S.gf || {})
        const fi = (par, label, key, ph, type, w) => { const r = add(par, 'label', 'gmkv'); add(r, 'span', '', label); const e = stop(add(r, 'input', 'field')); e.type = type || 'text'; e.placeholder = ph || ''; e.value = F[key]; if (w) e.style.width = w; e.oninput = () => { F[key] = e.value; chk() }; return e }
        const fg = add(gs, 'div', 'gmchk')
        fi(fg, '店名', 'name', '2–12 個字'); fi(fg, '攤主顯示名稱', 'owner', '不能和玩家同名'); fi(fg, '營業時數', 'hours', '0.1–720', 'number')
        const pr = add(fg, 'div', 'gmkv'); add(pr, 'span', '', '位置（攤位腳底）'); const pb = add(pr, 'b', '')
        const ix = stop(add(pb, 'input', 'field')); ix.type = 'number'; ix.style.width = '80px'; ix.value = F.x; ix.oninput = () => { F.x = ix.value; chk() }
        const iy = stop(add(pb, 'input', 'field')); iy.type = 'number'; iy.style.width = '80px'; iy.value = F.y; iy.oninput = () => { F.y = iy.value; chk() }
        const me = add(pb, 'button', 'btn', '用我在村裡的位置'); me.onclick = () => { const q = X.stall && X.stall.pos(); if (!q) return note('先回到村莊再按（攤位會擺在你腳下前方）', 4000); [F.x, F.y] = q; ix.value = q[0]; iy.value = q[1]; chk() }
        const sp = add(pb, 'span', 'hint', '')
        const tr = add(fg, 'div', 'gmkv'); add(tr, 'span', '', '布棚'); const ts = stop(add(add(tr, 'b', ''), 'select', 'field'))
        ;((X.stall && X.stall.tints) || ['1', '2', '3', '4', '5', '6']).forEach((n, i) => { const o = add(ts, 'option', '', n); o.value = i }); ts.value = F.tint; ts.onchange = () => { F.tint = +ts.value }
        add(gs, 'div', 'gml', '商品（每一列：道具、強化等級或每次數量、單價、庫存＝可以賣幾次）')
        const rl = add(gs, 'div', 'gmx'), keys = Object.keys(X.items).filter((k) => k !== 'gold' && k !== 'dia' && X.items[k].name).sort((a, b) => (!!X.items[a].slot - !!X.items[b].slot) || (X.items[a].q || 0) - (X.items[b].q || 0))
        const isStack = (k) => !!(X.stall && X.stall.stack(k))
        const rows = () => {
            rl.textContent = ''
            F.rows.forEach((r, i) => {
                const ln = add(rl, 'div', 'gmsrow'), ks = stop(add(ln, 'select', 'field'))
                add(ks, 'option', '', '選擇道具').value = ''
                for (const k of keys) { const o = add(ks, 'option', '', `${X.items[k].slot ? (X.rarity[X.items[k].q || 0] || X.rarity[0])[0] + '｜' : '道具｜'}${X.items[k].name}`); o.value = k }
                ks.value = r.k; ks.onchange = () => { r.k = ks.value; if (isStack(r.k)) r.e = 0; else r.n = 1; rows(); chk() }
                const num = (key, ph, w, dis) => { const lb = add(ln, 'label', ''); add(lb, 'small', '', ph); const e = stop(add(lb, 'input', 'field')); e.type = 'number'; e.min = 0; e.value = r[key]; e.disabled = !!dis; e.oninput = () => { r[key] = e.value; chk() }; return e }
                num('e', '強化 +', '64px', !r.k || isStack(r.k)); num('n', '每次幾個', '80px', !r.k || !isStack(r.k)); num('price', '單價 ◆', '110px'); num('qty', '庫存', '80px')
                const rm = add(ln, 'button', 'btn', '✕'); rm.onclick = () => { F.rows.splice(i, 1); if (!F.rows.length) F.rows.push({ k: '', e: 0, n: 1, price: '', qty: 1 }); rows(); chk() }
            })
            const ad = add(rl, 'button', 'btn', '＋ 加一列'); ad.onclick = () => { F.rows.push({ k: '', e: 0, n: 1, price: '', qty: 1 }); rows(); chk() }
        }
        const sumEl = add(gs, 'div', 'gmnote', ''), go2 = add(gs, 'button', 'btn big', '')
        const items = () => F.rows.filter((r) => r.k).map((r) => ({ k: r.k, e: +r.e || 0, n: +r.n || 1, price: +r.price, qty: +r.qty }))
        function chk() {
            const it = items(), x = Math.round(+F.x), y = Math.round(+F.y)
            sp.textContent = F.x !== '' && F.y !== '' && X.stall ? X.stall.spot(x, y) : ''
            const tot = it.reduce((a, r) => a + (r.price > 0 && r.qty > 0 ? r.price * r.qty : 0), 0)
            sumEl.textContent = it.length ? `共 ${it.length} 項；全部賣完最多回收 ◆ ${fmt(tot)}（鑽石離開經濟，不給任何人）。` : '還沒有商品'
            go2.disabled = !it.length || F.x === '' || F.y === '' || !F.name; go2.textContent = S.gfa ? '⚠ 再按一次確認建立' : '建立供應攤'
        }
        go2.onclick = async () => {
            if (!S.gfa) { S.gfa = true; chk(); return }
            S.gfa = false; go2.disabled = true
            try {
                const r = await rpc('gm_stall_open', { p_name: F.name, p_owner: F.owner, p_x: Math.round(+F.x), p_y: Math.round(+F.y), p_tint: F.tint | 0, p_hours: +F.hours, p_items: items(), p_cur: 'dia' })
                if (r.ok) { note(`供應攤 #${r.stall} 已開張`, 4000); S.gf = null; go('stalls') }
                else { note((GW[r.reason] || r.reason) + (r.k ? r.k : '') + (r.why ? r.why : ''), 6000); chk() }
            } catch (e) { note(errMsg(e)); chk() }
        }
        rows(); chk()
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        const load = () => rpc('gm_stalls', { p_user: S.suser ? S.suser.id : null, p_env: S.senv || 'all', p_limit: 120, p_offset: 0 }).then((r) => {
            if (!box.isConnected) return
            box.textContent = ''; const c = r.cfg || {}, sm = r.sum || {}
            const chk = add(box, 'div', 'gmchk')
            const ON = { off: '關閉', tester: '只有測試玩家', all: '所有玩家' }, ENV = { prod: '正式站', beta: 'Beta' }
            kv(chk, '開放', c.on && typeof c.on === 'object' ? Object.keys(c.on).map((k) => `${ENV[k] || k}：${ON[c.on[k]] || c.on[k]}`).join('、') : ON[c.on] || String(c.on == null ? '—' : c.on)); kv(chk, '開放的站', (c.env || []).map((k) => ENV[k] || k).join('、') || '全部')
            kv(chk, 'GM／測試帳號', c.staff ? '正式站也可以開一般攤位與購買（經營者開放）' : '正式站不能開一般攤位、不能買玩家的商品（測試資源不流進玩家市場）；GM 的寶物供應走供應攤')
            kv(chk, '規則', `租金 ◉ ${fmt(c.rent)}・成交貨幣 ${c.cur === 'dia' ? '鑽石' : '金幣'}・手續費 ${c.fee}%（${c.fee_by === 'buyer' ? '買家' : '賣家'}負擔）・${c.hours} 小時・最多 ${c.max} 件・單價 ${fmt(c.pmin)}～${fmt(c.pmax)}`); kv(chk, '近 7 天成交', `${fmt(sm.n)} 件・◆ ${fmt(sm.dia)}（手續費 ◆ ${fmt(sm.dfee)}）・最高單價 ◆ ${fmt(sm.dmax)}${+sm.gold ? `；改版前的金幣攤位 ◉ ${fmt(sm.gold)}（手續費 ◉ ${fmt(sm.fee)}）` : ''}`)
            kv(chk, '間距', `左右 ${c.gx || '—'}・上下 ${c.gy || '—'}（腳底到腳底）`); kv(chk, '近 7 天 GM 供應攤', `${fmt(sm.gm_n)} 筆・回收 ◆ ${fmt(sm.gm_dia)}${+sm.gm_gold ? `、◉ ${fmt(sm.gm_gold)}` : ''}（全額離開經濟，和玩家成交分開記錄）`)
            const wc = typeof c.want === 'object' && c.want ? c.want : null, ws = r.wsum || {}
            if (wc || (r.wants || []).length) kv(chk, '收購', `${wc ? Object.keys(wc).map((k) => `${ENV[k] || k}：${ON[wc[k]] || wc[k]}`).join('、') : '—'}・每攤最多 ${c.wmax || '—'} 張・裝備每張最多 ${c.wqty || '—'} 件・材料每組最多 ${c.wlot || '—'} 個、最多 ${c.wlots || '—'} 組｜收購中 ${fmt(ws.on)} 張・市集保管 ◆ ${fmt(ws.held)}${+ws.held_gold ? `、◉ ${fmt(ws.held_gold)}` : ''}｜近 7 天成交 ${fmt(ws.n)} 筆・◆ ${fmt(ws.dia)}（手續費 ◆ ${fmt(ws.dfee)}）`)
            add(box, 'div', 'gml', `營業中的攤位（${r.open.length}）`)
            if (!r.open.length) add(box, 'div', 'hint', '目前沒有營業中的攤位')
            else table(box, ['#', '站', '店名', '攤主', '位置', '剩', '開張', '到期', ''], r.open.map((t) => {
                const who = add(document.createElement('span'), 'button', 'gmpk', t.owner || '?'); who.onclick = () => go('assets', { user: { id: t.user, name: t.owner || '?' } })
                const cl = add(document.createElement('span'), 'button', 'btn', '收攤'); cl.onclick = async () => {
                    const why = prompt(t.kind === 'gm' ? `收掉 GM 供應攤 #${t.id}「${t.name}」？剩下的庫存會作廢（不給任何人）。\n請填原因：` : `由營運收掉攤位 #${t.id}「${t.name}」？未售出的商品會寄回給攤主。\n請填原因：`); if (!why) return
                    try { const x = await rpc('gm_stall_close', { p_id: t.id, p_note: why }); note(x.ok ? (t.kind === 'gm' ? '已收攤，剩下的庫存已作廢' : `已收攤，寄回 ${x.n} 件`) : '這個攤位已經收掉了', 4000); load() } catch (e) { note(errMsg(e)) }
                }
                if (t.kind === 'gm') { who.textContent = `${t.owner}（GM 供應：${t.by || '?'}）`; who.onclick = null }
                const act = document.createElement('span'); act.appendChild(cl)
                if (t.sink) add(act, 'span', 'st done', '供應攤（全額回收）')
                else if (t.kind === 'player' && t.role === 'gm') { // 經營者授權的 GM 一般攤位（例如 #9）→ 轉成 GM 供應攤：商品、識別碼、價格、歷史都不變，之後的成交金幣全額回收
                    const cv = add(act, 'button', 'btn', '轉成供應攤'); cv.onclick = async () => {
                        const why = prompt(`把 GM 的一般攤位 #${t.id}「${t.name}」轉成 GM 供應攤？\n・商品、識別碼、價格、上架時間都不變；已完成的交易不撤銷\n・之後的成交所得 100% 回收（不寄所得信給 GM）\n・尚未領取的成交所得信會一併作廢（視為回收）\n這是經營者授權的經濟調控，請填授權與原因：`); if (!why) return
                        try { const x = await rpc('gm_stall_sink', { p_id: t.id, p_reason: why }); note(x.ok ? `#${t.id} 已轉成供應攤${x.mails ? `，作廢 ${x.mails} 封未領所得信（${CU(x.cur)}${fmt(x.mail_gold)}）` : ''}` : ({ reason: '原因要 2–200 字', done: '已經轉換過了', owner: '只能轉換 GM 帳號的一般攤位', gone: '攤位已經收掉了' })[x.reason] || x.reason, 5000); load() } catch (e) { note(errMsg(e)) }
                    }
                }
                return [t.id, t.env, t.name + (t.cur === 'dia' ? '' : '（金幣）'), who, t.x + ', ' + t.y, t.left, day(t.at), day(t.exp) + (t.late ? '（已過期，待收）' : ''), act]
            }))
            // T-WANT 攤位收購：收購單（預存、已收、保管中、已退還）與每一筆成交；預存＝已付＋保管＋退還，對不上就是異常
            const WST = { on: '收購中', done: '已收滿', cancel: '攤主取消', back: '收攤／到期' }, pk = (id, nm) => { const b = add(document.createElement('span'), 'button', 'gmpk', nm || '?'); b.onclick = () => go('assets', { user: { id, name: nm || '?' } }); return b }
            const wg = (z) => { const s = gear(document.createElement('span'), z); if (z.lot > 1) s.append(` ×${z.lot}／組`); return s }
            if ((r.wants || []).length) {
                add(box, 'div', 'gml', `收購單（最近 ${r.wants.length} 張）`)
                table(box, ['#', '時間', '站', '攤位', '狀態', '收購物品', '單價', '已收／數量', '保管中', '已退還', '收購者', '到貨／退款信'], r.wants.map((z) => [z.id, day(z.at), z.env, '#' + z.stall + ' ' + (z.sname || ''), WST[z.st] || z.st, wg(z), CU(z.cur) + fmt(z.price), `${z.got}／${z.qty}`, CU(z.cur) + fmt(z.held), +z.refund ? CU(z.cur) + fmt(z.refund) : '—', pk(z.buyer, z.bn), (z.mail ? '#' + z.mail : '—') + (z.rmail ? '／退 #' + z.rmail : '')]))
                add(box, 'div', 'gml', `收購成交紀錄（最近 ${(r.fills || []).length} 筆）`)
                if (!(r.fills || []).length) add(box, 'div', 'hint', '沒有紀錄')
                else table(box, ['時間', '站', '收購單', '物品', '數量', '單價', '手續費', '賣家（原識別碼）', '收購者', '到貨信', ''], r.fills.map((z) => { const fl = document.createElement('span'); if (z.flag) add(fl, 'span', 'st wait', '留意'); return [day(z.at), z.env, '#' + z.want + '（攤 #' + z.stall + '）', gear(document.createElement('span'), z), z.n, CU(z.cur) + fmt(z.price), CU(z.cur) + fmt(z.fee) + ' → 實得 ' + CU(z.cur) + fmt(z.net), pk(z.seller, (z.sn || '?') + ((z.us || []).length ? ' #' + z.us.join(' #') : '')), pk(z.buyer, z.bn), z.mail ? '#' + z.mail : '—', fl] }))
            }
            add(box, 'div', 'gml', `GM 供應攤成交（最近 ${(r.sales || []).length} 筆；全額回收）`)
            if (!(r.sales || []).length) add(box, 'div', 'hint', '沒有紀錄')
            else table(box, ['時間', '站', '攤位', '商品', '價格（回收）', '買家（新識別碼）'], r.sales.map((z) => {
                const bu = add(document.createElement('span'), 'button', 'gmpk', (z.bn || '?') + (z.bu ? ' #' + z.bu : '')); bu.onclick = () => go('assets', { user: { id: z.buyer, name: z.bn || '?' } })
                return [day(z.at), z.env, '#' + z.stall, gear(document.createElement('span'), z), CU(z.cur) + fmt(z.price), bu]
            }))
            add(box, 'div', 'gml', `上架與成交紀錄（最近 ${r.rows.length} 筆）`)
            if (!r.rows.length) add(box, 'div', 'hint', '沒有紀錄')
            else table(box, ['時間', '站', '狀態', '商品', '售價', '手續費', '賣家（原識別碼）', '買家（新識別碼）', '所得／返還信', ''], r.rows.map((x) => {
                const se = add(document.createElement('span'), 'button', 'gmpk', (x.sn || '?') + (x.u == null ? '' : ' #' + x.u)); se.onclick = () => go('assets', { user: { id: x.seller, name: x.sn || '?' } })
                let bu = '—'; if (x.buyer) { bu = add(document.createElement('span'), 'button', 'gmpk', (x.bn || '?') + (x.bu == null ? '' : ' #' + x.bu)); bu.onclick = () => go('assets', { user: { id: x.buyer, name: x.bn || '?' } }) }
                const fl = document.createElement('span'); if (x.flag) add(fl, 'span', 'st wait', '留意')
                if (x.qty != null) { se.textContent = x.sn || '?'; se.onclick = null; return [day(x.sold || x.at), x.env, (x.st === 'back' ? '已作廢' : x.st === 'sold' ? '售完' : '販售中') + `（已賣 ${x.sold_n}・剩 ${x.qty}）`, gear(document.createElement('span'), x), CU(x.cur) + fmt(x.price) + ' / 次', 'GM 供應（全額回收）', se, '—', '—', fl] }
                return [day(x.sold || x.at), x.env, STT[x.st] + (x.st === 'back' && x.why ? '（' + (CW[x.why] || x.why) + '）' : ''), gear(document.createElement('span'), x), CU(x.cur) + fmt(x.price), x.fee == null ? '—' : CU(x.cur) + fmt(x.fee) + ' → 實得 ' + CU(x.cur) + fmt(x.net), se, bu, x.mail ? '#' + x.mail + (x.claimed ? ' 已領' : ' 未領') : '—', fl]
            }))
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        load(); return
    }

    // ───────────────────────── 即時交易與贈送：每一筆成交（雙方、內容、鑽石、手續費、時間）；警示只標記，不自動處分
    if (tab === 'trades') {
        add(wrap, 'div', 'gmnote', '玩家之間面對面的交易與贈送（贈送＝其中一方沒有給任何東西）。雙方的東西在同一筆資料庫交易裡交換；裝備換成對方帳號的新識別碼，履歷可以往前與往後追。低價轉讓、大額鑽石、反覆單向轉移、短時間集中到同一人都只標記「留意」並列在「資產異常」，不會自動處分。')
        const bar = add(wrap, 'div', 'gmbar'), pick = (k, v, t, d) => { const b = add(bar, 'button', 'btn' + ((S[k] || d) === v ? ' on' : ''), t); b.onclick = () => go('trades', { [k]: v }) }
        for (const [k, t] of [['all', '全部站'], ['prod', '正式站'], ['beta', '測試站']]) pick('tenv', k, t, 'all')
        for (const [k, t] of [['all', '全部'], ['gift', '贈送'], ['low', '單向轉移'], ['dia', '有鑽石'], ['flag', '有警示']]) pick('tkind', k, t, 'all')
        if (S.tuser) { add(bar, 'span', 'to', '只看：' + S.tuser.name + (S.twith ? ' ↔ ' + S.twith.name : '')); const c = add(bar, 'button', 'btn', '看全部玩家'); c.onclick = () => go('trades', { tuser: null, twith: null }) }
        if (!S.tuser || !S.twith) { const pk = add(wrap, 'details', 'gmlg'); add(pk, 'summary', '', S.tuser ? '再指定對方（只看這兩人之間）' : '只看某位玩家'); picker(pk, (u) => go('trades', S.tuser ? { twith: u } : { tuser: u })) }
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        rpc('gm_trades', { p_user: S.tuser ? S.tuser.id : null, p_with: S.tuser && S.twith ? S.twith.id : null, p_env: S.tenv || 'all', p_kind: S.tkind || 'all', p_limit: 120, p_offset: 0 }).then((r) => {
            if (!box.isConnected) return
            box.textContent = ''; const c = r.cfg || {}, sm = r.sum || {}, ON = { off: '關閉', tester: '只有測試玩家', all: '所有玩家' }, chk = add(box, 'div', 'gmchk')
            kv(chk, '開放', `正式站：${ON[(c.on || {}).prod] || '關閉'}、Beta：${ON[(c.on || {}).beta] || '關閉'}`); kv(chk, '規則', `鑽石手續費 ${c.fee}%（${c.fee_by === 'buyer' ? '付款方' : '收款方'}負擔）・純物品免費・一次最多 ${c.max} 件裝備`)
            kv(chk, '近 7 天', `${fmt(sm.n)} 筆（贈送 ${fmt(sm.gift)}、其他單向 ${fmt(sm.low)}）・◆ ${fmt(sm.dia)}（手續費 ◆ ${fmt(sm.fee)}）`); kv(chk, '進行中', fmt(r.live) + ' 筆')
            if (!r.rows.length) return void add(box, 'div', 'hint', '沒有紀錄')
            const side = (o) => { const s = document.createElement('span'); let n = 0; const sep = () => { if (n++) s.append('、') }
                for (const x of (o && o.items) || []) { sep(); gear(s, x); s.append(` #${x.u}→#${x.to_u}`) }
                for (const k in (o && o.stk) || {}) if (o.stk[k] > 0) { sep(); gear(s, { k, n: o.stk[k] }) }
                if (o && +o.dia > 0) { sep(); s.append(`◆ ${fmt(o.pay)}（手續費 ${fmt(o.fee)}，實收 ${fmt(o.net)}）`) }
                if (!n) s.textContent = '—'; return s }
            const who = (id, n) => { const b = add(document.createElement('span'), 'button', 'gmpk', n || '?'); b.onclick = () => go('trades', { tuser: { id, name: n || '?' }, twith: null }); return b }
            add(box, 'div', 'gml', `成交紀錄（最近 ${r.rows.length} 筆）`)
            table(box, ['時間', '站', '#', '類型', '甲', '甲給出', '乙', '乙給出', ''], r.rows.map((t) => { const fl = document.createElement('span'); if (t.flag) add(fl, 'span', 'st wait', '留意')
                return [day(t.at), t.env, '#' + t.id, t.gift ? '贈送' : t.way ? '單向' : '交易', who(t.a, t.an), side((t.res || {}).a), who(t.b, t.bn), side((t.res || {}).b), fl] }))
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 回收：篩選 → 預覽 → 建立案件 → 凍結 → 執行 → 返還
    if (tab === 'recall') {
        S.view = S.view || 'list'
        const back = (t) => { const b = add(wrap, 'button', 'btn', '← ' + t); b.onclick = () => go('recall', { view: 'list', pv: null, cid: null }) }
        if (S.view === 'list') {
            const nb = add(wrap, 'button', 'btn big', '新增回收案件'); nb.onclick = () => go('recall', { view: 'new', pv: null })
            const gate = add(wrap, 'div', 'gmnote', ''), list = add(wrap, 'div', 'gmlog'); list.textContent = '載入中…'
            rpc('gm_recall_list', {}).then((r) => {
                if (!list.isConnected) return
                gate.textContent = r.exec === 'all' ? '回收已開放對所有帳號執行。' : '目前只開放對測試帳號執行回收／凍結／返還。一般玩家的案件可以建立與預覽，但要等營運確認補償標準、由後端開放後才能執行。'; if (r.exec === 'all') gate.classList.add('warn')
                list.textContent = ''; if (!r.rows.length) add(list, 'div', 'hint', '還沒有回收案件')
                for (const c of r.rows) {
                    const b = add(list, 'button', 'gmpk'); add(b, 'span', 'st ' + (c.state === 'done' ? 'done' : c.state === 'void' ? 'canc' : 'wait'), CST[c.state]); add(b, 'b', '', `#${c.id} ${c.title}`)
                    add(b, 'span', '', `${c.users} 人・${c.n} 件・${day(c.done_at || c.at)}`); b.onclick = () => go('recall', { view: 'case', cid: c.id })
                }
            }).catch((e) => { if (list.isConnected) list.textContent = errMsg(e) })
            return
        }
        if (S.view === 'new') {
            back('回案件清單')
            const F = S.f = Object.assign({ roles: ['player'], q: [3], user: null, k: '', src: '', from: '', to: '', emin: '', emax: '', dia: 50, gold: 0, enh: true, title: '', reason: '', mt: '', mb: '' }, S.f || {})
            const f2 = add(wrap, 'div', 'gm2c'); let fc = add(f2, 'div', 'gmcol') // 寬畫面兩欄
            const chips = (label, opts, arr) => { add(fc, 'div', 'gml', label); const c = add(fc, 'div', 'rschips'); for (const [v, t] of opts) { const b = add(c, 'button', 'gmtab' + (arr.includes(v) ? ' on' : ''), t); b.onclick = () => { const i = arr.indexOf(v); if (i < 0) arr.push(v); else arr.splice(i, 1); S.pv = null; go('recall') } } }
            const inp = (par, key, ph, type) => { const e = stop(add(par, type === 'area' ? 'textarea' : 'input', 'field')); if (type && type !== 'area') e.type = type; e.placeholder = ph || ''; e.value = F[key]; e.oninput = () => { F[key] = e.value }; return e }
            chips('對象', [['player', '一般玩家'], ['tester', '測試玩家'], ['gm', 'GM']], F.roles)
            chips('品質（不選 = 全部）', X.rarity.slice(0, 5).map((r, i) => [i, r[0]]), F.q)
            add(fc, 'div', 'gml', '指定玩家（選填）')
            if (F.user) { const c = add(fc, 'div', 'gmto'); add(c, 'b', '', F.user.name); add(c, 'span', '', ''); const x = add(c, 'button', 'btn', '清除'); x.onclick = () => { F.user = null; S.pv = null; go('recall') } } else picker(fc, (u) => { F.user = u; S.pv = null; go('recall') }, '不指定 = 所有符合對象的玩家')
            add(fc, 'div', 'gml', '指定裝備／取得來源（選填）')
            const r1 = add(fc, 'div', 'gmadd'), ks = add(r1, 'select', 'field'), ss = add(r1, 'select', 'field')
            ks.innerHTML = '<option value="">所有裝備</option>'; for (const k of Object.keys(X.items).filter((k) => X.items[k].slot).sort((a, b) => (X.items[a].q || 0) - (X.items[b].q || 0))) { const o = add(ks, 'option', '', `${X.rarity[X.items[k].q || 0][0]}｜${X.items[k].name}`); o.value = k }
            ss.innerHTML = '<option value="">所有來源</option>'; for (const k of ['drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'migrate', 'return', 'pending']) { const o = add(ss, 'option', '', SRC[k]); o.value = k }
            ks.value = F.k; ss.value = F.src; ks.onchange = () => { F.k = ks.value }; ss.onchange = () => { F.src = ss.value }
            fc = add(f2, 'div', 'gmcol')
            add(fc, 'div', 'gml', '取得時間（選填；舊版資產沒有取得時間，不會被時間條件選中）')
            const r2 = add(fc, 'div', 'gmadd'); inp(r2, 'from', '', 'datetime-local'); inp(r2, 'to', '', 'datetime-local')
            add(fc, 'div', 'gml', '強化等級範圍（選填）')
            const r3 = add(fc, 'div', 'gmadd'); inp(r3, 'emin', '最低 +', 'number'); inp(r3, 'emax', '最高 +', 'number')
            add(fc, 'div', 'gml', '補償（每件）')
            const r4 = add(fc, 'div', 'gmadd'); inp(r4, 'dia', '鑽石', 'number'); inp(r4, 'gold', '金幣', 'number')
            const ck = add(fc, 'label', 'gmck'), cb = add(ck, 'input', ''); cb.type = 'checkbox'; cb.checked = !!F.enh; cb.onchange = () => { F.enh = cb.checked }; add(ck, 'span', '', '另外原樣退還強化花掉的金幣與強化石')
            add(fc, 'div', 'gmnote', '左：每件補償的鑽石；右：每件補償的金幣。補償會用系統郵件寄給玩家。')
            const filter = () => { const f = {}; if (F.roles.length) f.roles = F.roles; if (F.q.length) f.q = F.q; if (F.user) f.user = F.user.id; if (F.k) f.k = [F.k]; if (F.src) f.src = [F.src]
                if (F.from) f.from = new Date(F.from).toISOString(); if (F.to) f.to = new Date(F.to).toISOString(); if (F.emin !== '') f.emin = +F.emin; if (F.emax !== '') f.emax = +F.emax; return f }
            const rule = () => { const qs = F.q.length ? F.q : [0, 1, 2, 3, 4, 5], d = {}, g = {}; for (const q of qs) { if (+F.dia > 0) d[q] = Math.floor(+F.dia); if (+F.gold > 0) g[q] = Math.floor(+F.gold) } return { dia: d, gold: g, enh: !!F.enh } }
            const pb = add(wrap, 'button', 'btn big', '預覽（不會改動任何資料）'), out = add(wrap, 'div', 'gmx')
            const show = () => {
                out.textContent = ''; const P = S.pv; if (!P) return
                const box = add(out, 'div', 'gmchk all'); add(box, 'div', 'gmchk-t', '回收預覽')
                kv(box, '範圍', `${P.total.users} 位玩家・${P.total.n} 件裝備`, 'hot'); kv(box, '補償合計', comp(P.total))
                if (!P.items.length) { add(box, 'div', 'gmnote', '沒有符合條件的裝備。'); return }
                add(out, 'div', 'gml', '各玩家補償')
                table(out, ['玩家', '身分', '件數', '鑽石', '金幣', '強化石'], P.users.map((u) => [u.name, role(u.role), u.n, u.dia, u.gold, u.stone]))
                add(out, 'div', 'gml', '裝備明細')
                table(out, ['玩家', '裝備', '位置', '來源', '取得時間', '補償'], P.items.map((it) => { const s = document.createElement('span'); gear(s, it); if (it.busy) add(s, 'small', '', '（已在其他案件）'); return [it.name, s, LOC[it.loc] || it.loc, it.src ? (it.src === 'legacy' ? '舊版資產' : SRC[it.src] || it.src) : '無紀錄', day(it.at), comp(it.comp)] }))
                add(out, 'div', 'gml', '建立案件')
                const m = add(out, 'div', 'gmmail'); inp(m, 'title', '案件名稱（例如：封測紫裝回收）').maxLength = 60; inp(m, 'reason', '回收原因（只有營運看得到）').maxLength = 300
                inp(m, 'mt', '補償信標題（空白 = 案件名稱）').maxLength = 40; const ta = inp(m, 'mb', '補償信內容', 'area'); ta.rows = 4; ta.maxLength = 1000
                add(m, 'div', 'gmnote', '建立後是「草稿」：只是把清單存下來，不會動到任何玩家的東西。之後還要再按一次「執行回收」並輸入確認文字才會真的回收與寄出補償。')
                const cb2 = add(m, 'button', 'btn big', '建立案件（草稿）')
                cb2.onclick = async () => {
                    if (!F.title.trim() || !F.reason.trim()) return note('請填寫案件名稱與回收原因')
                    cb2.disabled = true
                    try { const r = await rpc('gm_recall_create', { p_title: F.title.trim(), p_reason: F.reason.trim(), p_filter: filter(), p_comp: rule(), p_mail: { title: F.mt.trim(), body: F.mb.trim() } })
                        if (!r.ok) { cb2.disabled = false; return note(WHY[r.reason] || '建立失敗：' + r.reason, 6000) }
                        note(`已建立案件 #${r.id}（草稿）`, 4000); Object.assign(F, { title: '', reason: '', mt: '', mb: '' }); go('recall', { view: 'case', cid: r.id, pv: null })
                    } catch (e) { cb2.disabled = false; note(errMsg(e)) }
                }
            }
            pb.onclick = async () => { pb.disabled = true; out.textContent = '計算中…'; try { S.pv = await rpc('gm_recall_preview', { p_filter: filter(), p_comp: rule() }) } catch (e) { S.pv = null; out.textContent = errMsg(e); pb.disabled = false; return } pb.disabled = false; show() }
            show(); return
        }
        // 案件內容
        back('回案件清單')
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        const load = () => rpc('gm_recall_get', { p_id: S.cid }).then((c) => {
            if (!box.isConnected) return
            box.textContent = ''; if (!c.ok) { box.textContent = WHY[c.reason] || '找不到案件'; return }
            const hd = add(box, 'div', 'gmchk' + (c.state === 'done' ? '' : ' all')); add(hd, 'div', 'gmchk-t', `#${c.id} ${c.title}`)
            kv(hd, '狀態', CST[c.state], 'hot'); kv(hd, '原因', c.reason); kv(hd, '建立', `${c.by}・${day(c.at)}`)
            if (c.done_at) kv(hd, '執行', `${c.done_by}・${day(c.done_at)}`)
            const live = c.items.filter((x) => x.state === 'listed' || x.state === 'frozen'), tot = (c.state === 'done' ? c.items.filter((x) => x.state === 'recalled' || x.state === 'returned') : live).reduce((s, x) => ({ n: s.n + x.n, dia: s.dia + (x.comp.dia || 0), gold: s.gold + (x.comp.gold || 0), stone: s.stone + (x.comp.stone || 0) }), { n: 0, dia: 0, gold: 0, stone: 0 })
            kv(hd, '範圍', `${new Set(c.items.map((x) => x.user)).size} 位玩家・${tot.n} 件`); kv(hd, '補償', c.sum ? comp(c.sum) : comp(tot) + '（預估；執行時依當下的強化等級重算）')
            kv(hd, '補償信', (c.mail && c.mail.title) || c.title)
            if (!c.gate) add(hd, 'div', 'gmnote warn', WHY.gate)
            const sel = new Set()
            table(box, [c.state === 'done' ? '選' : '', '玩家', '裝備', '位置', '來源', '狀態', '補償'], c.items.map((it) => {
                const s = document.createElement('span'); gear(s, it); let pick = ''
                if (c.state === 'done' && it.state === 'recalled') { pick = document.createElement('input'); pick.type = 'checkbox'; pick.onchange = () => { if (pick.checked) sel.add(it.id); else sel.delete(it.id) } }
                return [pick, it.name, s, LOC[it.loc] || it.loc, it.src ? (it.src === 'legacy' ? '舊版資產' : SRC[it.src] || it.src) : '無紀錄', IST[it.state] || it.state, comp(it.comp)]
            }))
            if (c.comps.length) { add(box, 'div', 'gml', '已寄出的補償'); table(box, ['玩家', '內容', '寄出', '狀態'], c.comps.map((p) => [p.name, p.items.map((x) => iname(x.k) + ' ×' + fmt(x.n)).join('、') || '（沒有補償）', day(p.at), p.revoked ? '已收回' : p.claimed ? '已領取' : p.mail ? '尚未領取' : '—'])) }
            const act = async (fn, args, okMsg) => { try { const r = await rpc(fn, args); if (!r.ok) return note(WHY[r.reason] || '操作失敗：' + r.reason, 6000); note(okMsg(r), 6000); load() } catch (e) { note(errMsg(e)) } }
            const row = add(box, 'div', 'gmbtns')
            if (c.state === 'draft' || c.state === 'frozen') {
                const fz = add(row, 'button', 'btn', c.state === 'draft' ? '凍結裝備' : '解除凍結'); fz.disabled = !c.gate
                fz.onclick = () => act('gm_recall_freeze', { p_id: c.id, p_on: c.state === 'draft' }, (r) => (c.state === 'draft' ? `已凍結 ${r.n} 件：玩家暫時不能強化、販售這些裝備` : '已解除凍結'))
                const vd = add(row, 'button', 'btn', '作廢案件'); vd.onclick = () => { if (confirm('作廢這個案件？（不會動到玩家的東西；凍結中的裝備會解除）')) act('gm_recall_void', { p_id: c.id }, () => '案件已作廢') }
                add(box, 'div', 'gml', '執行回收')
                add(box, 'div', 'gmnote warn', `執行後：清單上的裝備會從玩家的穿戴欄、背包、暫存箱、倉庫、未領郵件與未結算戰利品移除，並寄出補償信。原始資料會保留，可以從這裡返還。請輸入「RECALL ${c.id}」確認。`)
                const er = add(box, 'div', 'gmbar'), ci = stop(add(er, 'input', 'field')); ci.placeholder = 'RECALL ' + c.id; const ex = add(er, 'button', 'btn', '執行回收'); ex.disabled = true
                ci.oninput = () => { ex.disabled = !c.gate || ci.value.trim() !== 'RECALL ' + c.id }
                ex.onclick = () => { ex.disabled = true; act('gm_recall_exec', { p_id: c.id, p_confirm: ci.value.trim() }, (r) => `已回收 ${r.recalled} 件（${r.users} 位玩家）${r.missing ? '，' + r.missing + ' 件執行時已不在' : ''}；補償 ${comp(r)}`) }
            } else if (c.state === 'done') {
                const r1 = add(row, 'button', 'btn', '返還勾選的裝備'), r2 = add(row, 'button', 'btn', '全部返還'); r1.disabled = r2.disabled = !c.gate
                const msg = (r) => `已返還 ${r.returned} 件${r.full ? '，' + r.full + ' 件因背包已滿未返還' : ''}${r.revoked ? '；收回 ' + r.revoked + ' 封未領的補償信' : ''}${r.kept ? '；' + r.kept + ' 位玩家已領取補償（不追回）' : ''}`
                r1.onclick = () => { if (!sel.size) return note('請先勾選要返還的裝備'); if (confirm(`返還勾選的 ${sel.size} 件裝備？`)) act('gm_recall_return', { p_id: c.id, p_items: [...sel] }, msg) }
                r2.onclick = () => { if (confirm('把這個案件回收的裝備全部還給玩家？尚未領取的補償信會一併收回。')) act('gm_recall_return', { p_id: c.id, p_items: null }, msg) }
                add(box, 'div', 'gmnote', '返還會照回收當時的原始資料（含強化等級）放回玩家背包。')
            }
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        load(); return
    }

    if (tab === 'econ') {
        S.days = S.days || 7; S.env = S.env || ''; S.role = S.role || 'player'
        const seg = add(wrap, 'div', 'rschips')
        for (const [d, t] of [[1, '今天'], [7, '7 天'], [30, '30 天']]) { const b = add(seg, 'button', 'gmtab' + (S.days === d ? ' on' : ''), t); b.onclick = () => go('econ', { days: d, ec: null }) }
        add(seg, 'span', 'gmnote', '｜'); for (const [v, t] of [['', '所有環境'], ['prod', '正式'], ['beta', 'Beta']]) { const b = add(seg, 'button', 'gmtab' + (S.env === v ? ' on' : ''), t); b.onclick = () => go('econ', { env: v }) }
        add(seg, 'span', 'gmnote', '｜'); for (const [v, t] of [['player', '一般玩家'], ['tester', '測試玩家'], ['gm', 'GM'], ['', '全部']]) { const b = add(seg, 'button', 'gmtab' + (S.role === v ? ' on' : ''), t); b.onclick = () => go('econ', { role: v }) }
        const box = add(wrap, 'div', 'gmx')
        const show = (E) => {
            box.textContent = ''
            add(box, 'div', 'gml', '目前持有量'); const H = E.hold || {}, rs = ['player', 'tester', 'gm'].filter((r) => H[r])
            table(box, ['身分', '帳號', '金幣', '鑽石', '強化石', '手記', ...X.rarity.slice(0, 5).map((r) => r[0].replace('色', '') + '裝')], rs.map((r) => [role(r), H[r].n, H[r].gold, H[r].dia, H[r].stone, H[r].jobbook, ...H[r].gear.slice(0, 5).map((n, i) => `${fmt(n)}（${H[r].owners[i]} 人）`)]))
            { const sb = add(box, 'button', 'btn', '更新持有量快照'); sb.title = '重新計算所有存檔的持有量（10 分鐘內重複按會沿用同一份）'; sb.onclick = async () => { sb.disabled = true; try { await rpc('gm_econ_snap', {}); go('econ', { ec: null }) } catch (e) { note(errMsg(e)); sb.disabled = false } } }
            add(box, 'div', 'gmnote', `快照時間 ${E.hold_at ? day(E.hold_at) : '尚未建立'}（打開這一頁不會重新計算；要最新的數字請按「更新持有量快照」）。未領郵件 ${E.pending.mails} 封：◉ ${fmt(E.pending.gold)}、鑽石 ${fmt(E.pending.dia)}。括號是持有該品質的人數。`)
            const rows = E.daily.filter((r) => (!S.env || r[1] === S.env) && (!S.role || r[2] === S.role))
            const sum = (m, dim) => rows.reduce((s, r) => s + (r[3] === m && (dim == null || r[4] === dim) ? +r[5] : 0), 0)
            const by = (pre) => { const o = {}; for (const r of rows) if (r[3].startsWith(pre)) o[r[3].slice(pre.length)] = (o[r[3].slice(pre.length)] || 0) + +r[5]; return o }
            const days = [...new Set(rows.map((r) => r[0]))].sort().reverse(), dsum = (d, pre) => rows.reduce((s, r) => s + (r[0] === d && r[3].startsWith(pre) ? +r[5] : 0), 0)
            if (!rows.length) { add(box, 'div', 'hint', '這個範圍還沒有紀錄（v1.0.5 上線之後才開始統計）'); return }
            const GI = { pickup: '副本拾取', clear: '通關／首通獎勵', autosell: '背包滿自動販售', shop_sell: '賣給商人', mail: '郵件', item_use: '使用金幣袋', client: '其他（用戶端回報，已受上限限制）' }, GO = { enhance: '強化', shop_buy: '商店購買', potion: '治癒藥水', job_reset: '洗點', client: '其他（商店、洗點等）' }
            Object.assign(GI, { stall: '擺攤成交所得（玩家間轉移）', supply: '測試補給', gm_stall: 'GM 供應攤' }); Object.assign(GO, { stall_buy: '擺攤購買（玩家間轉移）', gm_stall: 'GM 供應攤購買（全額回收）', jobreset: '回溯沙漏' })
            GI.vwheel = '村莊小瑪莉獎金'; GO.vwheel = '村莊小瑪莉投入'
            // 統一口徑（伺服器 _econ_kind；經濟健康檢查用同一份）：faucet 產出、sink 回收、xfer 玩家間轉移（不算產出也不算回收）、gm GM 發放、test 測試資源
            const KN = { faucet: '產出（系統給玩家）', sink: '回收（離開經濟）', xfer: '玩家間轉移（不算產出／回收）', gm: 'GM 發放（郵件，另計）', test: '測試資源（另計）', other: '其他' }, kd = E.kinds || {}
            const kindOf = (m) => kd[m] || (m === 'stall_fee' || m === 'wheel_in:gold' ? 'sink' : m.startsWith('gold_in:') ? 'faucet' : m.startsWith('gold_out:') ? 'sink' : 'other')
            const gl = {}; for (const r of rows) if (r[3].startsWith('gold_in:') || r[3].startsWith('gold_out:') || r[3] === 'stall_fee' || r[3] === 'wheel_in:gold') { const kk = kindOf(r[3]); (gl[kk] = gl[kk] || {})[r[3]] = (gl[kk][r[3]] || 0) + +r[5] }
            const lab = (m) => m === 'stall_fee' ? '擺攤租金（與改版前的金幣手續費）' : m === 'wheel_in:gold' ? '付費轉盤（已取消）' : m.startsWith('gold_in:') ? GI[m.slice(8)] || m.slice(8) : GO[m.slice(9)] || m.slice(9)
            const tot = (kk) => Object.values(gl[kk] || {}).reduce((a, b) => a + b, 0)
            add(box, 'div', 'gml', `金幣流向（期間合計）　產出 ◉ ${fmt(tot('faucet'))}・回收 ◉ ${fmt(tot('sink'))}・淨增 ◉ ${fmt(tot('faucet') - tot('sink'))}`)
            table(box, ['口徑', '項目', '金幣'], ['faucet', 'sink', 'xfer', 'gm', 'test', 'other'].flatMap((kk) => Object.keys(gl[kk] || {}).sort((a, b) => gl[kk][b] - gl[kk][a]).map((m, i) => [i ? '' : KN[kk], lab(m), gl[kk][m]])))
            { // 鑽石流向（不和金幣加總）：玩家之間的流通、手續費與商店回收、信件發放分開
                const DI = { mail: '信件（活動、獎勵、GM）', stall: '擺攤成交所得', trade: '即時交易收到' }, DO = { stall_buy: '擺攤購買', trade: '即時交易給出', gm_stall: 'GM 供應攤購買' }, DF = { stall: '擺攤手續費', trade: '即時交易手續費' }, DK = { dia_faucet: '產出', dia_sink: '回收（離開經濟）', dia_xfer: '玩家間轉移', dia_gm: '信件發放', other: '其他' }
                const dk = {}; for (const r of rows) if (/^dia_(in|out|fee):/.test(r[3])) { const kk = kd[r[3]] || 'other'; (dk[kk] = dk[kk] || {})[r[3]] = (dk[kk][r[3]] || 0) + +r[5] }
                const dl = (m) => { const i = m.indexOf(':'), k = m.slice(i + 1); return (m.startsWith('dia_in') ? DI : m.startsWith('dia_out') ? DO : DF)[k] || GO[k] || GI[k] || k }
                if (Object.keys(dk).length) { add(box, 'div', 'gml', '鑽石流向（期間合計）'); table(box, ['口徑', '項目', '鑽石'], Object.keys(DK).flatMap((kk) => Object.keys(dk[kk] || {}).sort((a, b) => dk[kk][b] - dk[kk][a]).map((m, i) => [i ? '' : DK[kk], dl(m), dk[kk][m]]))) }
            }
            add(box, 'div', 'gmnote', '玩家間轉移（擺攤、即時交易與贈送）只是換手，不算產出也不算回收；租金、手續費與 GM 供應攤成交算回收；GM 郵件發放與測試補給分開列，不混進遊戲產出。')
            const gi = by('gold_in:'), go2 = by('gold_out:'); void gi; void go2
            add(box, 'div', 'gml', '每日'); table(box, ['日期', '場次', '通關', '金幣產出', '金幣消耗', '鑽石（郵件）', '強化石產出'], days.map((d) => [d.slice(5), dsum(d, 'runs'), dsum(d, 'clears'), dsum(d, 'gold_in:'), dsum(d, 'gold_out:'), dsum(d, 'dia_in:'), dsum(d, 'stone_in')]))
            { // 自動狩獵與手動（P0-09）：auto_* 是自動狩獵開場的場次（途中接手操作仍算在內），手動＝全部－自動
                const ds = [...new Set(rows.filter((r) => r[3] === 'runs').map((r) => r[4]))].sort(), h = (x) => (x / 3600).toFixed(1), g2 = (dm) => sum('gold_in:pickup', dm) + sum('gold_in:clear', dm), gear = (pre, dm, q) => rows.reduce((s, r) => s + ((dm == null || r[4] === dm || r[4].startsWith(dm + ':')) && (r[3] === pre + q || r[3].startsWith(pre + q + ':')) ? +r[5] : 0), 0)
                const line = (nm, dm) => { const n = sum('runs', dm), a = sum('auto_runs', dm), g = g2(dm), ag = sum('auto_gold', dm), t = sum('secs', dm), at = sum('auto_secs', dm), mk = (k, n, w, t, g, q) => [k[0], k[1], n, n ? (w / n * 100).toFixed(0) + '%' : '—', h(t), g, t ? Math.round(g / t * 3600) : '—', ...q]; const Q = [0, 1, 2, 3, 4].map((q) => gear('gear:q', dm, q)), A = [0, 1, 2, 3, 4].map((q) => gear('auto_gear:q', dm, q)); return [mk([nm, '自動'], a, sum('auto_clears', dm), at, ag, A), mk(['', '手動'], n - a, sum('clears', dm) - sum('auto_clears', dm), t - at, g - ag, Q.map((x, i) => x - A[i]))] }
                add(box, 'div', 'gml', '自動狩獵與手動'); table(box, ['副本', '方式', '場次', '通關率', '時數', '金幣', '金幣／小時', ...X.rarity.slice(0, 5).map((r) => r[0].replace('色', ''))], [...line('全部'), ...ds.flatMap((dm) => line(dgName(dm), dm))])
                add(box, 'div', 'gmnote', '金幣＝拾取＋通關獎勵（不含賣裝備）。自動＝用自動狩獵開場的場次，途中自己接手也算在這裡。這項統計從正式開服版本開始記錄，之前的場次都算在「手動」。')
            }
            add(box, 'div', 'gml', '各副本難度的實際掉寶（怪物掉落＋轉盤）')
            const dims = [...new Set(rows.filter((r) => r[3] === 'runs').map((r) => r[4]))].sort()
            const gq = (dim, q) => rows.reduce((s, r) => s + (r[4] === dim && r[3].startsWith('gear:q' + q + ':') ? +r[5] : 0), 0)
            table(box, ['副本', '場次', '通關', ...X.rarity.slice(0, 5).map((r) => r[0].replace('色', '')), '紫／場'], dims.map((dm) => { const n = sum('runs', dm); return [dgName(dm), n, sum('clears', dm), gq(dm, 0), gq(dm, 1), gq(dm, 2), gq(dm, 3), gq(dm, 4), n ? (gq(dm, 3) / n).toFixed(3) : '—'] }))
            add(box, 'div', 'gml', '強化'); table(box, ['品質', '成功', '失敗（銷毀）'], X.rarity.slice(0, 5).map((r, i) => [r[0], sum('enh_ok', 'q' + i), sum('enh_fail', 'q' + i)]).filter((r) => r[1] || r[2]))
            add(box, 'div', 'gmnote', `強化花費：◉ ${fmt(sum('gold_out:enhance'))}、強化石 ${fmt(sum('stone_out:enhance'))}`)
            add(box, 'div', 'gml', '裝備商人'); add(box, 'div', 'gmnote', `收購 ${fmt(sum('shop_sell_n'))} 件，付出 ◉ ${fmt(sum('gold_in:shop_sell'))}；玩家購買花費 ◉ ${fmt(sum('gold_out:shop_buy'))}`)
            { // 治癒藥水：購買（瓶數、花費）與各副本難度實際喝掉的量（pot_gold = 喝掉的藥水折合金幣）
                const pb = by('pot_buy:'), pu = by('pot_use:'), pk = Object.keys({ ...pb, ...pu }), runs = sum('runs'), pg = sum('pot_gold'), pick = sum('gold_in:pickup') + sum('gold_in:clear')
                add(box, 'div', 'gml', '治癒藥水')
                if (!pk.length) add(box, 'div', 'gmnote', '這個範圍還沒有藥水的購買或消耗紀錄')
                else {
                    add(box, 'div', 'gmnote', `購買花費 ◉ ${fmt(sum('gold_out:potion'))}；${pk.map((k) => `${iname(k)}　買 ${fmt(pb[k] || 0)}・喝 ${fmt(pu[k] || 0)}`).join('；')}`)
                    add(box, 'div', 'gmnote', `喝掉的藥水折合 ◉ ${fmt(pg)}${runs ? `（平均每場 ◉ ${(pg / runs).toFixed(1)}）` : ''}${pick ? `，佔副本金幣產出（拾取＋通關）的 ${(pg / pick * 100).toFixed(1)}%` : ''}`)
                    const pd = [...new Set(rows.filter((r) => r[3] === 'pot_gold').map((r) => r[4]))].sort()
                    if (pd.length) table(box, ['副本', '場次', '藥水花費', '每場', '拾取金幣／場', '藥水佔比'], pd.map((dm) => { const n = sum('runs', dm), g = sum('pot_gold', dm), gi2 = sum('gold_in:pickup', dm); return [dgName(dm), n, g, n ? (g / n).toFixed(1) : '—', n ? (gi2 / n).toFixed(0) : '—', gi2 ? (g / gi2 * 100).toFixed(1) + '%' : '—'] }))
                }
            }
            add(box, 'div', 'gml', '討伐寶箱小瑪莉（2026-12-28 取消，以下是取消前的紀錄）'); const wo = by('wheel_out:')
            add(box, 'div', 'gmnote', `付費轉動 ${fmt(sum('spins'))} 次，收入 ◉ ${fmt(sum('wheel_in:gold'))}、鑽石 ${fmt(sum('wheel_in:dia'))}；支出 ${Object.keys(wo).map((k) => iname(k) + ' ×' + fmt(wo[k])).join('、') || '—'}`)
            add(box, 'div', 'gml', '異常與回收'); const fc = E.flags || {}
            add(box, 'div', 'gmnote', `待處理異常　高 ${fc['open:3'] || 0}・中 ${fc['open:2'] || 0}・低 ${fc['open:1'] || 0}；期間回收 ${fmt(sum('recall_n'))} 件，補償 鑽石 ${fmt(sum('comp:dia'))}、◉ ${fmt(sum('comp:gold'))}、強化石 ${fmt(sum('comp:stone'))}`)
            for (const c of E.recalls) add(box, 'div', 'gmnote', `案件 #${c.id}「${c.title}」${CST[c.state]}　${day(c.at)}${c.sum ? '　回收 ' + c.sum.recalled + ' 件、補償 ' + comp(c.sum) : ''}`)
        }
        if (S.ec && S.ecDays === S.days) show(S.ec)
        else { box.textContent = '載入中…'; rpc('gm_econ', { p_days: S.days }).then((E) => { S.ec = E; S.ecDays = S.days; if (box.isConnected) show(E) }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) }) }
    }
}
window.OL_GMX = { render }
})()
