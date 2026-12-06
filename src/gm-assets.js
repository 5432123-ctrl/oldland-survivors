// OLDLAND Survivors — GM 面板的「資產／異常／回收／經濟」分頁（v1.0.5）與「舊訪客移植」分頁（v1.0.6）。
// 只有 GM 點開這幾個分頁時才由 game.js 動態載入：一般玩家不會下載這個檔案，也不會多發任何請求。
// 所有資料都來自伺服器的 gm_* 函式（伺服器逐一驗證 GM 身分）；這裡只負責顯示與送出操作。
// window.OL_GMX.render(body, tab, ctx)　ctx：{ add, stop, rpc, note, rebuild, top, st, items, rarity, roles, dungeons, me }
(() => {
'use strict'
const SRC = { drop: '怪物掉落', wheel: '免費轉盤', spin: '付費轉盤', mail: '系統郵件', buy: '商店購買', supply: '測試補給', legacy: '舊版資產（來源未記錄）', return: '回收返還', migrate: '舊版訪客資料移植', pending: '尚未入帳' }
const EV = { ...SRC, legacy: '舊版資產', enh_ok: '強化成功', enh_fail: '強化失敗（裝備消失）', sell: '賣給商人', autosell: '背包滿自動販售', gone: '從存檔消失', recall: '營運回收', return: '回收返還' }
const LOC = { eq: '穿戴中', bag: '背包', box: '暫存箱', wh: '倉庫', mail: '未領郵件', run: '未結算場次' }
const KIND = { dup_uid: '裝備識別碼重複', uid_ahead: '識別碼超過帳號計數', unknown_item: '不明道具', locked_q: '持有尚未開放的品質', enh_bad: '強化等級不合理', stack_bad: '堆疊數量不合理', no_origin: '裝備沒有取得紀錄',
    gear_count: '高品質裝備偏多', wh_over: '倉庫超過容量', gold_high: '金幣持有偏高', dia_mismatch: '鑽石與取得紀錄不符', fast_clear: '通關時間過短', job_fast: 'JOB 經驗成長過快', lucky: '掉寶運氣偏高',
    gold_cap: '結算金幣超過上限（已裁切）', kills_cap: '結算擊殺數超過上限（已裁切）', drop_reject: '掉落判定被伺服器拒絕', dup_settle: '重複結算（已擋下）', save_fix: '存檔多出道具（已移除）' }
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
    const iname = (k) => (X.items[k] ? X.items[k].name : k === 'gold' ? '金幣' : k === 'dia' ? '鑽石' : k)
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
                    : it.src ? `${SRC[it.src] || it.src}・${day(it.at)}` + (it.ref && it.ref.dg ? `・${dgName(it.ref.dg + '@' + it.ref.diff)}` : '') : '沒有取得紀錄')
                const hist = add(d, 'div', 'gmbody'); hist.textContent = '展開後載入流通紀錄…'
                d.ontoggle = async () => {
                    if (!d.open || d._ld) return; d._ld = 1
                    try { const h = await rpc('gm_asset_log', { p_user: S.user.id, p_u: it.u }); hist.textContent = h.map((x) => `${day(x.at)}　${EV[x.ev] || x.ev}${x.e ? ' +' + x.e : ''}${x.ref && x.ref.gold ? '　◉ ' + fmt(x.ref.gold) : ''}${x.ref && x.ref.case ? '　案件 #' + x.ref.case : ''}${x.env ? '　' + x.env : ''}`).join('\n') || '沒有紀錄' }
                    catch (e) { hist.textContent = errMsg(e) }
                }
            }
            if (others.length) { add(box, 'div', 'gml', '道具'); add(box, 'div', 'gmnote', others.map((x) => `${iname(x.k)} ×${fmt(x.n)}（${LOC[x.loc] || x.loc}）`).join('、')) }
            if (a.mails.length) { add(box, 'div', 'gml', `未領郵件（${a.mails.length} 封）`); for (const m of a.mails) add(box, 'div', 'gmnote', `${day(m.at)}「${m.title}」：${m.items.map((x) => iname(x.k) + ' ×' + fmt(x.n)).join('、')}`) }
            if (a.runs.length) { add(box, 'div', 'gml', `未結算戰利品（${a.runs.length} 場）`); for (const r of a.runs) add(box, 'div', 'gmnote', `${day(r.at)} ${dgName(r.dg + '@' + r.diff)}：${r.loot.map((x) => iname(x[0]) + ' ×' + x[1]).join('、') || '—'}${r.stones ? '、強化石 ×' + r.stones : ''}`) }
            if (a.flags.length) { add(box, 'div', 'gml', `異常紀錄（${a.flags.length}）`); for (const f of a.flags) add(box, 'div', 'gmnote' + (f.sev >= 3 && f.state === 'open' ? ' warn' : ''), `${day(f.last_at)}　[${SEV[f.sev]}] ${KIND[f.kind] || f.kind} ×${f.n}（${FST[f.state]}）`) }
            if (a.recalls.length) { add(box, 'div', 'gml', `回收紀錄（${a.recalls.length}）`); for (const r of a.recalls) add(box, 'div', 'gmnote', `案件 #${r.case}「${r.title}」：${iname(r.k)}${r.e ? ' +' + r.e : ''}　${IST[r.state] || r.state}　補償 ${comp(r.comp)}`) }
            add(box, 'div', 'gml', '最近的資產履歷')
            if (!a.log.length) add(box, 'div', 'hint', '沒有紀錄')
            else table(box, ['時間', '事件', '裝備', '環境'], a.log.map((x) => [day(x.at), EV[x.ev] || x.ev, iname(x.k) + (x.e ? ' +' + x.e : '') + ' #' + x.u, x.env || '—']))
            const rb = add(box, 'button', 'btn', '以這位玩家建立回收篩選'); rb.onclick = () => go('recall', { view: 'new', f: { ...S.f, user: S.user }, pv: null })
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        return
    }

    // ───────────────────────── 異常：記錄與人工判讀。不會自動回收或停權
    if (tab === 'flags') {
        add(wrap, 'div', 'gmnote', '這裡只記錄「需要人看一眼」的狀況。統計上的異常不代表作弊——運氣好也會出現在這裡；系統不會因此自動回收資產或停權。')
        const seg = add(wrap, 'div', 'gmseg'); S.fs = S.fs || 'open'
        for (const k of ['open', 'watch', 'ok', 'all']) { const b = add(seg, 'button', 'gmtab' + (S.fs === k ? ' on' : ''), FST[k]); b.onclick = () => go('flags', { fs: k }) }
        const bar = add(wrap, 'div', 'gmbar'), info = add(bar, 'div', 'gmnote', ''), scan = add(bar, 'button', 'btn', '立即掃描'); info.style.flex = '1'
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
        scan.onclick = async () => { scan.disabled = true; scan.textContent = '掃描中…'; try { const r = await rpc('gm_scan', {}); note(`掃描完成：${r.found} 筆需要留意`, 4000) } catch (e) { note(errMsg(e)) } scan.disabled = false; scan.textContent = '立即掃描'; load() }
        load(); return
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
            const chips = (label, opts, arr) => { add(wrap, 'div', 'gml', label); const c = add(wrap, 'div', 'rschips'); for (const [v, t] of opts) { const b = add(c, 'button', 'gmtab' + (arr.includes(v) ? ' on' : ''), t); b.onclick = () => { const i = arr.indexOf(v); if (i < 0) arr.push(v); else arr.splice(i, 1); S.pv = null; go('recall') } } }
            const inp = (par, key, ph, type) => { const e = stop(add(par, type === 'area' ? 'textarea' : 'input', 'field')); if (type && type !== 'area') e.type = type; e.placeholder = ph || ''; e.value = F[key]; e.oninput = () => { F[key] = e.value }; return e }
            chips('對象', [['player', '一般玩家'], ['tester', '測試玩家'], ['gm', 'GM']], F.roles)
            chips('品質（不選 = 全部）', X.rarity.slice(0, 5).map((r, i) => [i, r[0]]), F.q)
            add(wrap, 'div', 'gml', '指定玩家（選填）')
            if (F.user) { const c = add(wrap, 'div', 'gmto'); add(c, 'b', '', F.user.name); add(c, 'span', '', ''); const x = add(c, 'button', 'btn', '清除'); x.onclick = () => { F.user = null; S.pv = null; go('recall') } } else picker(wrap, (u) => { F.user = u; S.pv = null; go('recall') }, '不指定 = 所有符合對象的玩家')
            add(wrap, 'div', 'gml', '指定裝備／取得來源（選填）')
            const r1 = add(wrap, 'div', 'gmadd'), ks = add(r1, 'select', 'field'), ss = add(r1, 'select', 'field')
            ks.innerHTML = '<option value="">所有裝備</option>'; for (const k of Object.keys(X.items).filter((k) => X.items[k].slot).sort((a, b) => (X.items[a].q || 0) - (X.items[b].q || 0))) { const o = add(ks, 'option', '', `${X.rarity[X.items[k].q || 0][0]}｜${X.items[k].name}`); o.value = k }
            ss.innerHTML = '<option value="">所有來源</option>'; for (const k of ['drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'migrate', 'return', 'pending']) { const o = add(ss, 'option', '', SRC[k]); o.value = k }
            ks.value = F.k; ss.value = F.src; ks.onchange = () => { F.k = ks.value }; ss.onchange = () => { F.src = ss.value }
            add(wrap, 'div', 'gml', '取得時間（選填；舊版資產沒有取得時間，不會被時間條件選中）')
            const r2 = add(wrap, 'div', 'gmadd'); inp(r2, 'from', '', 'datetime-local'); inp(r2, 'to', '', 'datetime-local')
            add(wrap, 'div', 'gml', '強化等級範圍（選填）')
            const r3 = add(wrap, 'div', 'gmadd'); inp(r3, 'emin', '最低 +', 'number'); inp(r3, 'emax', '最高 +', 'number')
            add(wrap, 'div', 'gml', '補償（每件）')
            const r4 = add(wrap, 'div', 'gmadd'); inp(r4, 'dia', '鑽石', 'number'); inp(r4, 'gold', '金幣', 'number')
            const ck = add(wrap, 'label', 'gmck'), cb = add(ck, 'input', ''); cb.type = 'checkbox'; cb.checked = !!F.enh; cb.onchange = () => { F.enh = cb.checked }; add(ck, 'span', '', '另外原樣退還強化花掉的金幣與強化石')
            add(wrap, 'div', 'gmnote', '左：每件補償的鑽石；右：每件補償的金幣。補償會用系統郵件寄給玩家。')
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

    // ───────────────────────── 舊訪客移植（v1.0.6）：舊版本機訪客存檔的移植申請 → GM 審核 → 核准／拒絕
    if (tab === 'legacy') {
        const LST = { pending: '待審核', approved: '已核准', rejected: '已拒絕', all: '全部' }, MODE = { replace: '以舊角色為主', merge: '加進目前的帳號' }
        const LWHY = { gone: '找不到這筆申請。', state: '這筆申請已經處理過了。', mode: '請選擇移植方式。', noacct: '目標帳號已不存在。', banned: '目標帳號已被停權。', done: '這個帳號已經移植過一份舊進度。',
            dup: '同一份舊存檔已經移植到其他帳號。', progress: '目標帳號已經有新版進度，只能用「加進目前的帳號」。', over: '倉庫與暫存箱放不下所有道具，請玩家先整理倉庫。' }
        const CLS = { knight: '騎士', mage: '法師', archer: '弓手', swordsman: '武士' }
        const sevc = (s) => (s >= 3 ? 'gmsev3' : s === 2 ? 'gmsev2' : s === 1 ? 'gmsev1' : '')
        const sumTxt = (s) => s ? `${CLS[s.cls] || s.cls || '—'}・◉ ${fmt(s.gold)}${+s.dia ? '・鑽石 ' + fmt(s.dia) : ''}・討伐 ${fmt(s.wins)}・道具 ${fmt(s.items)} 件` : '—'
        const jobTxt = (j) => Object.keys(j || {}).map((k) => `${CLS[k] || k} Lv${j[k]}`).join('、') || '—'
        const acctTxt = (r) => (r.acct || '（尚未建立角色）') + '・' + (r.guest ? '訪客帳號' : r.email || 'Google')
        if (!S.lid) {
            S.ls = S.ls || 'pending'
            add(wrap, 'div', 'gmnote', '舊版的訪客只把進度存在玩家自己的瀏覽器，伺服器沒有任何紀錄。玩家用原本的瀏覽器開新版、登入後送出的舊存檔會出現在這裡；GM 審核、核准之後才會寫進玩家的帳號。')
            const seg = add(wrap, 'div', 'rschips'); for (const k of ['pending', 'approved', 'rejected', 'all']) { const b = add(seg, 'button', 'gmtab' + (S.ls === k ? ' on' : ''), LST[k]); b.onclick = () => go('legacy', { ls: k }) }
            const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
            rpc('gm_legacy_list', { p_state: S.ls }).then((rows) => {
                if (!box.isConnected) return
                box.textContent = ''; if (!rows.length) { add(box, 'div', 'hint', S.ls === 'pending' ? '目前沒有待審核的申請。' : '沒有紀錄。'); return }
                table(box, ['', '#', '舊角色', '目標帳號', '異常', '狀態', '時間', '舊存檔內容'], rows.map((r) => {
                    const f = document.createElement('span'); f.textContent = r.flags ? `${r.flags} 項` : '無'; f.className = sevc(r.sev)
                    const b = document.createElement('button'); b.className = 'btn'; b.textContent = '查看'; b.onclick = () => go('legacy', { lid: r.id })
                    return [b, '#' + r.id, r.name || '（未命名）', acctTxt(r), f, LST[r.state], day(r.done || r.at), sumTxt(r.sum)]
                }))
            }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
            return
        }
        const bk = add(wrap, 'button', 'btn', '← 回申請清單'); bk.onclick = () => go('legacy', { lid: null })
        const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
        const load = () => rpc('gm_legacy_get', { p_id: S.lid }).then((c) => {
            if (!box.isConnected) return
            box.textContent = ''; if (!c.ok) { box.textContent = LWHY[c.reason] || '找不到這筆申請'; return }
            const s = c.review.sum, T = c.target
            const hd = add(box, 'div', 'gmchk' + (c.state === 'pending' ? ' all' : '')); add(hd, 'div', 'gmchk-t', `申請 #${c.id}　${LST[c.state]}`)
            kv(hd, '送出時間', day(c.at) + (c.env ? `（${c.env === 'beta' ? 'Beta' : '正式站'}）` : ''))
            if (c.done) kv(hd, '處理時間', day(c.done) + (c.mode ? '・' + MODE[c.mode] : '')); if (c.note) kv(hd, 'GM 說明', c.note)
            const tg = add(box, 'div', 'gmchk'); add(tg, 'div', 'gmchk-t', '目標帳號（移植到這裡）')
            kv(tg, '角色', (T.name || '（尚未建立角色）') + '・' + role(T.role) + (T.banned ? '・停權中' : '')); kv(tg, '登入方式', T.guest ? '訪客帳號（未綁定 Google）' : 'Google ' + (T.email || ''))
            kv(tg, '最後上線', day(T.last)); kv(tg, '目前進度', `◉ ${fmt(T.gold)}・鑽石 ${fmt(T.dia)}・討伐 ${fmt(T.wins)}・道具 ${fmt(T.items)} 件${T.blank ? '（還沒有進度）' : ''}`)
            const ol = add(box, 'div', 'gmchk'); add(ol, 'div', 'gmchk-t', '舊存檔（玩家瀏覽器送來的資料，未經伺服器驗證）')
            kv(ol, '角色名稱', s.name || '（未命名）', 'hot'); kv(ol, '職業', CLS[s.cls] || s.cls || '—'); kv(ol, '金幣／鑽石', `◉ ${fmt(s.gold)}・鑽石 ${fmt(s.dia)}${+s.meta ? `（另有舊王國強化 ◉ ${fmt(s.meta)}，照規則換成金幣）` : ''}`)
            kv(ol, '討伐', `${fmt(s.wins)} 次・最佳 ${s.best ? Math.floor(s.best / 60) + ':' + String(Math.floor(s.best % 60)).padStart(2, '0') : '—'}`); kv(ol, 'JOB', jobTxt(s.job))
            kv(ol, '通關紀錄', Object.keys(s.clears || {}).map((k) => `${dgName(k.includes('@') ? k : k + '@0')} ×${s.clears[k]}`).join('、') || '—')
            kv(ol, '裝備', X.rarity.slice(0, 6).map((r, i) => (s.gear && s.gear[i] ? `${r[0]} ${s.gear[i]}` : '')).filter(Boolean).join('・') || '—'); kv(ol, '強化石', fmt(s.stone))
            if (c.name_owner) add(box, 'div', 'gmnote gmsev3', `⚠ 舊名稱「${c.name_owner.name}」已經被另一個帳號使用（${c.name_owner.guest ? '訪客帳號' : 'Google 帳號'}，最後上線 ${day(c.name_owner.last)}）。核准後角色和資產會正常移入，但名稱沿用不了，玩家登入時要重新取一個名稱。那個帳號常常是同一位玩家先用 Google 登入時自動建立的，請先和玩家確認。`)
            add(box, 'div', 'gml', '異常提示（只是提示，請 GM 判斷）')
            if (!c.review.flags.length) add(box, 'div', 'gmnote', '沒有發現異常。')
            for (const f of c.review.flags) { const d = add(box, 'div', 'gmnote ' + sevc(f.sev)); d.textContent = `【${SEV[f.sev]}】${f.d}${f.n != null ? '（' + fmt(f.n) + '）' : ''}` }
            if (c.similar.length) { add(box, 'div', 'gml', '相似的其他申請（同名稱或有 3 件以上相同的道具）'); for (const o of c.similar) add(box, 'div', 'gmnote gmsev2', `#${o.id} ${o.name || ''} → ${o.acct || '（尚未建立角色）'}（${LST[o.state]}）`) }
            add(box, 'div', 'gml', '舊存檔道具明細')
            table(box, ['位置', '道具', '品質', '備註'], c.review.items.map((it) => {
                const sp = document.createElement('span'); gear(sp, it)
                const nt = !it.ok ? '不明道具：不會移入' : it.gear && (it.e > 15 || it.e < 0) ? '強化等級會裁切到 0～15' : ''
                return [LOC[it.loc] || it.loc, sp, it.q == null ? '—' : (X.rarity[it.q] || [it.q])[0], nt]
            }))
            if (c.state === 'pending') {
                add(box, 'div', 'gml', '移植預覽（核准前不會改動任何資料）')
                const P = c.preview, row = (m) => { const p = P[m]; return [MODE[m], p.ok ? '可以' : (m === 'replace' && !T.blank ? '不行：帳號已有進度' : `不行：放不下 ${p.over} 件`), CLS[p.cls] || p.cls || '—', '◉ ' + fmt(p.gold) + (p.dia ? '・鑽石 ' + fmt(p.dia) : ''), fmt(p.wins), jobTxt(p.job), `穿戴 ${p.eq}・背包 ${p.bag}・暫存箱 ${p.box}・倉庫 ${p.wh}`, fmt(p.clears), p.dropped.length ? p.dropped.length + ' 件不移入' : '—'] }
                table(box, ['方式', '可否', '職業', '金幣／鑽石', '討伐', 'JOB', '道具位置', '通關副本', '不移入'], ['replace', 'merge'].map(row))
                add(box, 'div', 'gmnote', '以舊角色為主：舊角色的職業、穿戴、背包、倉庫照原樣，帳號原本的東西放進暫存箱（只適用還沒有進度的帳號）。加進目前的帳號：帳號原本的東西不動，舊角色的道具放進倉庫（滿了放暫存箱）。兩種方式都是金幣、鑽石相加，JOB 取較高者、通關紀錄取較好者，不會減少帳號原有的任何東西；核准前會先備份帳號的存檔。')
                add(box, 'div', 'gmnote', '移入的裝備在資產履歷記成「舊版訪客資料移植」，和其他裝備一樣適用回收政策（例如全服紫裝回收），不會另外補償。建議請玩家在核准時停留在登入畫面，核准後重新開啟遊戲。')
                let mode = P.replace.ok ? 'replace' : P.merge.ok ? 'merge' : ''
                const seg = add(box, 'div', 'rschips'), mb = {}
                for (const m of ['replace', 'merge']) { const b = mb[m] = add(seg, 'button', 'gmtab' + (mode === m ? ' on' : ''), MODE[m]); b.disabled = !P[m].ok; b.onclick = () => { mode = m; for (const k in mb) mb[k].classList.toggle('on', k === m) } }
                const ni = stop(add(box, 'input', 'field')); ni.placeholder = 'GM 說明（拒絕時必填，會顯示給玩家）'; ni.maxLength = 300
                const br = add(box, 'div', 'gmbtns'), ap = add(br, 'button', 'btn big', '核准移植'), rj = add(br, 'button', 'btn', '拒絕')
                ap.disabled = !mode
                const act = async (args, msg) => { ap.disabled = rj.disabled = true; try { const r = await rpc('gm_legacy_decide', args); if (!r.ok) { ap.disabled = rj.disabled = false; return note(LWHY[r.reason] || '操作失敗：' + r.reason, 7000) } note(msg(r), 7000); load() } catch (e) { ap.disabled = rj.disabled = false; note(errMsg(e)) } }
                ap.onclick = () => { if (!mode) return; if (!confirm(`把舊角色「${s.name || '未命名'}」移植到「${T.name || '（尚未建立角色）'}」？\n方式：${MODE[mode]}\n\n會先備份帳號目前的存檔，再寫入。同一份舊存檔之後不能再移植。`)) return
                    act({ p_id: c.id, p_ok: true, p_mode: mode, p_note: ni.value.trim() }, (r) => `已移植：${r.moved} 件道具${r.dropped.length ? `（${r.dropped.length} 件不明道具未移入）` : ''}${r.name ? '，角色名稱「' + r.name + '」' : '，舊名稱已被使用或不合規：請玩家重新命名'}`) }
                rj.onclick = () => { if (!ni.value.trim()) return note('拒絕時請填寫說明（會顯示給玩家）'); if (confirm('拒絕這筆申請？玩家之後可以重新申請。')) act({ p_id: c.id, p_ok: false, p_note: ni.value.trim() }, () => '已拒絕') }
            } else if (c.state === 'approved' && c.result) {
                const R = c.result, rs = add(box, 'div', 'gmchk'); add(rs, 'div', 'gmchk-t', '移植結果')
                kv(rs, '方式', MODE[c.mode]); kv(rs, '角色名稱', R.name || '（沿用失敗，玩家需重新命名）'); kv(rs, '移入', `◉ ${fmt(R.gold)}・鑽石 ${fmt(R.dia)}・道具 ${fmt(R.moved.filter((x) => x.from !== 'target').length)} 件`)
                if (R.dropped.length) kv(rs, '未移入', R.dropped.map((x) => x.k).join('、'))
                kv(rs, '存檔版本', `${R.rev - 1} → ${R.rev}（核准前的存檔已備份）`)
                const a = add(rs, 'button', 'btn', '查看這個帳號的資產'); a.onclick = () => go('assets', { user: { id: T.id, name: T.name || '（尚未建立角色）' } })
            }
        }).catch((e) => { if (box.isConnected) box.textContent = errMsg(e) })
        load(); return
    }

    // ───────────────────────── 經濟：持有量（快照）＋每日彙總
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
            add(box, 'div', 'gmnote', `快照時間 ${day(E.hold_at)}（10 分鐘內重複查看不會重新計算）。未領郵件 ${E.pending.mails} 封：◉ ${fmt(E.pending.gold)}、鑽石 ${fmt(E.pending.dia)}。括號是持有該品質的人數。`)
            const rows = E.daily.filter((r) => (!S.env || r[1] === S.env) && (!S.role || r[2] === S.role))
            const sum = (m, dim) => rows.reduce((s, r) => s + (r[3] === m && (dim == null || r[4] === dim) ? +r[5] : 0), 0)
            const by = (pre) => { const o = {}; for (const r of rows) if (r[3].startsWith(pre)) o[r[3].slice(pre.length)] = (o[r[3].slice(pre.length)] || 0) + +r[5]; return o }
            const days = [...new Set(rows.map((r) => r[0]))].sort().reverse(), dsum = (d, pre) => rows.reduce((s, r) => s + (r[0] === d && r[3].startsWith(pre) ? +r[5] : 0), 0)
            if (!rows.length) { add(box, 'div', 'hint', '這個範圍還沒有紀錄（v1.0.5 上線之後才開始統計）'); return }
            const GI = { pickup: '副本拾取', clear: '通關／首通獎勵', autosell: '背包滿自動販售', shop_sell: '賣給商人', mail: '郵件', client: '其他（用戶端回報，已受上限限制）' }, GO = { enhance: '強化', shop_buy: '商店購買', client: '其他（商店、洗點等）' }
            add(box, 'div', 'gml', '金幣流向（期間合計）'); const gi = by('gold_in:'), go2 = by('gold_out:')
            table(box, ['產出', '金幣', '消耗', '金幣'], Array.from({ length: Math.max(Object.keys(gi).length, Object.keys(go2).length, 1) }, (_, i) => { const a = Object.keys(gi)[i], b = Object.keys(go2)[i]; return [a ? GI[a] || a : '', a ? gi[a] : '', b ? GO[b] || b : '', b ? go2[b] : ''] }))
            add(box, 'div', 'gml', '每日'); table(box, ['日期', '場次', '通關', '金幣產出', '金幣消耗', '鑽石（郵件）', '強化石產出'], days.map((d) => [d.slice(5), dsum(d, 'runs'), dsum(d, 'clears'), dsum(d, 'gold_in:'), dsum(d, 'gold_out:'), dsum(d, 'dia_in:'), dsum(d, 'stone_in')]))
            add(box, 'div', 'gml', '各副本難度的實際掉寶（怪物掉落＋轉盤）')
            const dims = [...new Set(rows.filter((r) => r[3] === 'runs').map((r) => r[4]))].sort()
            const gq = (dim, q) => rows.reduce((s, r) => s + (r[4] === dim && r[3].startsWith('gear:q' + q + ':') ? +r[5] : 0), 0)
            table(box, ['副本', '場次', '通關', ...X.rarity.slice(0, 5).map((r) => r[0].replace('色', '')), '紫／場'], dims.map((dm) => { const n = sum('runs', dm); return [dgName(dm), n, sum('clears', dm), gq(dm, 0), gq(dm, 1), gq(dm, 2), gq(dm, 3), gq(dm, 4), n ? (gq(dm, 3) / n).toFixed(3) : '—'] }))
            add(box, 'div', 'gml', '強化'); table(box, ['品質', '成功', '失敗（銷毀）'], X.rarity.slice(0, 5).map((r, i) => [r[0], sum('enh_ok', 'q' + i), sum('enh_fail', 'q' + i)]).filter((r) => r[1] || r[2]))
            add(box, 'div', 'gmnote', `強化花費：◉ ${fmt(sum('gold_out:enhance'))}、強化石 ${fmt(sum('stone_out:enhance'))}`)
            add(box, 'div', 'gml', '裝備商人'); add(box, 'div', 'gmnote', `收購 ${fmt(sum('shop_sell_n'))} 件，付出 ◉ ${fmt(sum('gold_in:shop_sell'))}；玩家購買花費 ◉ ${fmt(sum('gold_out:shop_buy'))}`)
            add(box, 'div', 'gml', '轉盤（小瑪莉）'); const wo = by('wheel_out:')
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
