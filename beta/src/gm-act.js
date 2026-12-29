// OLDLAND Survivors — 營運管理的「每週活躍」「村莊小瑪莉」查詢（正式開服優化 P0-11、P0-20C）。GM 點開分頁時才下載；全部唯讀，資料來自 gm_act／gm_act_user／gm_vwheel（伺服器驗證 GM 身分）
(() => {
'use strict'
const fmt = (n) => (+n || 0).toLocaleString(), day = (t) => (t ? new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')
const ON = { off: '關閉', tester: '測試玩家', all: '所有玩家' }, FK = { act_speed: '短時間大量得分', act_runs: '一天手動通關過多', act_err: '計點失敗' }
function render(body, tab, X) {
    const { add, stop, rpc } = X, S = X.st, wrap = add(body, 'div', 'gmx')
    S.aenv = S.aenv || 'prod'
    const err = (e) => (/PGRST202|could not find|404/i.test(String((e && e.code) || '') + (e && e.message)) ? '伺服器還沒有這項功能。' : '載入失敗：' + (e && e.message))
    const table = (par, head, rows) => { const w = add(par, 'div', 'gmtw'), t = add(w, 'table', 'gmtbl'), hr = add(add(t, 'thead'), 'tr'); for (const h of head) add(hr, 'th', '', h); const tb = add(t, 'tbody'); for (const r of rows) { const tr = add(tb, 'tr'); for (const c of r) { const td = add(tr, 'td'); if (c instanceof Node) td.appendChild(c); else td.textContent = c == null ? '' : typeof c === 'number' ? fmt(c) : c } } }
    const kv = (par, k, v, hot) => { const r = add(par, 'div', 'gmkv' + (hot ? ' hot' : '')); add(r, 'span', '', k); add(r, 'b', '', v) }
    const card = (t) => { const c = add(box, 'div', 'gmchk'); add(c, 'div', 'gmchk-t', t); return c }
    const seg = add(wrap, 'div', 'rschips'); for (const [k, t] of [['prod', '正式站'], ['beta', 'Beta']]) { const b = add(seg, 'button', 'gmtab' + (S.aenv === k ? ' on' : ''), t); b.onclick = () => { S.aenv = k; S.auser = null; X.go(tab) } }
    const box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
    if (tab === 'vwheel') {
        rpc('gm_vwheel', { p_env: S.aenv, p_days: 14 }).then((r) => {
            if (!box.isConnected) return; box.textContent = ''; const c = card('設定'), T = r.theory
            kv(c, '開放', ON[r.cfg && r.cfg.on && r.cfg.on[S.aenv]] || '關閉'); kv(c, '獎池', T ? `${r.cfg.pool.length} 格・單次期望 ${+T.dia} 鑽・標準差 ${Math.sqrt(+T.var).toFixed(1)}・金幣返還 ${fmt(T.gold)}` : '還沒有獎池（不開放）', !!r.bad); if (r.bad) kv(c, '設定問題', r.bad, true)
            const s = r.sum, m = card('最近 14 天'); kv(m, '轉動', `${fmt(s.n)} 次・${fmt(s.users)} 人`); kv(m, '金幣', `投入 ${fmt(s.cost)}・獎金 ${fmt(s.gold)}・淨回收 ${fmt(s.cost - s.gold)}`); kv(m, '鑽石', `發出 ${fmt(s.dia)}・理論 ${fmt(s.th)}・相差 ${s.z == null ? '—' : s.z + ' 個標準差'}`, Math.abs(s.z) >= 4.5)
            table(card('每日'), ['日期', '次數', '人數', '金幣投入', '金幣獎金', '鑽石發出', '理論', '標準差'], r.days.filter((d) => +d.n).map((d) => [d.day.slice(5), +d.n, d.users, +d.cost, +d.gold, +d.dia, +d.th, d.z == null ? '—' : String(d.z)]))
            const nm = (k, q) => (k === 'gear' ? ['白', '綠', '藍', '紫', '紅', '金'][q] + '裝（' + (r.gears && r.gears[q]) + ' 件平均抽）' : k === 'dia' ? '鑽石' : k === 'gold' ? '金幣' : k === 'none' ? '沒中' : (X.items[k] || { name: k }).name)
            if (r.cells) { const n = r.cells.reduce((a, x) => a + +x.hit, 0); table(card('各格實際與理論（目前的獎池）'), ['獎項', '機率', '實際次數', '理論次數'], r.cells.map((x) => [nm(x.k, x.q) + (x.n && x.k !== 'gear' ? ' ×' + fmt(x.n) : ''), +(x.p * 100).toFixed(4) + '%', +x.hit, Math.round(n * x.p)])) }
            table(card('鑽石獲得最多'), ['玩家', '次數', '金幣投入', '鑽石'], r.top.map((t) => [t.name || '（未命名）', +t.n, +t.cost, +t.dia]))
        }).catch((e) => { if (box.isConnected) box.textContent = err(e) }); return
    }
    const user = (id, name) => { S.auser = { id, name }; X.go('act') }
    if (S.auser) {
        rpc('gm_act_user', { p_uid: S.auser.id, p_env: S.aenv }).then((r) => {
            if (!box.isConnected) return; box.textContent = ''; const b = add(box, 'button', 'btn', '← 回到每週彙總'); b.onclick = () => { S.auser = null; X.go('act') }
            table(card(`${r.name || S.auser.name || ''}：最近 8 週`), ['週', '點數', '各任務', '自己領', '自動補發', '鑽石', '關帳'], r.weeks.map((w) => [w.wk, w.pts, Object.keys(w.pt).map((k) => `${k} ${w.pt[k]}`).join('・'), w.got.join('、') || '—', w.aut.join('、') || '—', w.dia, day(w.closed_at)]))
            table(card('最近得分'), ['時間', '任務', '次數', '點數', '代號'], r.log.map((l) => [day(l.at), l.task, l.n, l.pts, l.ref]))
        }).catch((e) => { if (box.isConnected) box.textContent = err(e) }); return
    }
    rpc('gm_act', { p_env: S.aenv, p_weeks: 8 }).then((r) => {
        if (!box.isConnected) return; box.textContent = ''; const c = card('設定'); kv(c, '開放', ON[r.on] || '關閉'); kv(c, '第一個週期', r.from || '—'); if (r.eff) kv(c, '有效參與', `通關，或戰鬥 ${r.eff.t} 秒以上・擊倒精英或王 ${r.eff.el} 隻以上・有操作的時間 ${Math.round(r.eff.a * 100)}% 以上・中途撤退不算`); if (r.tgt) kv(c, '本週指定挑戰', r.tgt); kv(c, '領獎門檻', r.gate ? '至少一項主動參與的任務得分（簽到、自動狩獵不算）' : '沒有'); kv(c, '開放中的任務', r.tasks.filter((t) => t.on).map((t) => `${t.t} ${t.pt}／上限 ${t.cap}`).join('、') || '—'); if (r.bad) kv(c, '設定問題', r.bad, true); if (+r.open) kv(c, '還沒關帳的舊週', fmt(r.open) + ' 筆（排程每 10 分鐘處理）', true)
        for (const w of r.weeks) { const k = card(`${w.wk} 起的一週`); kv(k, '參加', `${fmt(w.users)} 人（另有測試／GM ${fmt(w.staff)}）・平均 ${w.avg == null ? '—' : w.avg} 點`); kv(k, '發出鑽石', fmt(w.dia)); table(k, ['階段', '鑽石', '達成', '自己領', '自動補發'], w.tiers.map((t) => [t.pt + ' 點', +t.dia, +t.hit, +t.got, +t.aut])); kv(k, '各任務得分人數', r.tasks.filter((t) => w.tasks[t.k]).map((t) => `${t.t} ${fmt(w.tasks[t.k])}`).join('・') || '—') }
        const f = card('異常標記（最近 14 天，只供查核）'); if (!r.flags.length) add(f, 'div', 'hint', '沒有'); else table(f, ['玩家', '種類', '次數', '最近', '內容'], r.flags.map((x) => { const b = document.createElement('button'); b.className = 'gmpk'; b.textContent = x.name || '（未命名）'; b.onclick = () => user(x.user_id, x.name); return [b, FK[x.kind] || x.kind, x.n, day(x.last_at), JSON.stringify(x.detail)] }))
        const q = card('查個別玩家'), row = add(q, 'div', 'gmbar'), i = stop(add(row, 'input', 'field')), g = add(row, 'button', 'btn', '搜尋'), res = add(q, 'div', 'gmpick'); i.placeholder = '搜尋玩家（名稱或信箱）'; i.maxLength = 60
        g.onclick = async () => { res.textContent = '搜尋中…'; try { const l = await rpc('gm_list_players', { p_search: i.value.trim(), p_limit: 12, p_offset: 0 }); res.textContent = l.length ? '' : '找不到玩家'; for (const p of l) add(res, 'button', 'gmpk', p.name || '（未命名）').onclick = () => user(p.id, p.name) } catch (e) { res.textContent = err(e) } }
        i.onkeydown = (e) => { e.stopPropagation(); if (e.code === 'Enter') g.click() }
    }).catch((e) => { if (box.isConnected) box.textContent = err(e) })
}
window.OL_GMACT = { render }
})()
