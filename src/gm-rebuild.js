// OLDLAND Survivors — 營運管理的「晨曦城重建」分頁（T-REBUILD）。GM 點開分頁時才下載；所有操作都走伺服器的 gm_rb_*（伺服器驗證 GM 身分、必填原因、留下紀錄）
//   總覽：各工程的狀態、進度、各類資源的捐獻總量 → 開放／暫停／關閉（回到未開放，已累積的點數保留）／改需求
//   設定：開放對象、貢獻換算、建材掉落（數字由創辦人裁定；這裡只是執行裁定的工具）
//   貢獻排行（即時累計，含被排除在排名外的帳號）、每日快照、捐獻紀錄、異常捐獻
//   建築外觀預覽：在遊戲裡（Beta）打開重建視窗，測試玩家最下面有「外觀預覽」，只影響自己的畫面
(() => {
'use strict'
const fmt = (n) => (+n || 0).toLocaleString(), day = (t) => (t ? new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—')
const ON = { off: '關閉', tester: '測試玩家', all: '所有玩家' }, ST = { locked: '未開放', open: '開放捐獻中', paused: '暫停', done: '已完工' }
const PN = { bridge: '銀流河大橋', base: '城鎮基礎建設', guild: '公會街', market: '琥珀商業街', casino: '金獅館', castle: '晨曦城堡' }
const WHY = { bad: '內容不正確', reason: '原因要寫 5～500 個字', done: '這項工程已經完工（或全城已結算），不能再改', field: '欄位或數值不在允許的範圍' }
function render(body, tab, X) {
    const { add, stop, rpc } = X, S = X.st, wrap = add(body, 'div', 'gmx')
    S.rbenv = S.rbenv || 'beta'; S.rbv = S.rbv || 'main'
    const err = (e) => (/PGRST202|could not find|404/i.test(String((e && e.code) || '') + (e && e.message)) ? '伺服器還沒有這項功能。' : '載入失敗：' + (e && e.message))
    const table = (par, head, rows) => { const w = add(par, 'div', 'gmtw'), t = add(w, 'table', 'gmtbl'), hr = add(add(t, 'thead'), 'tr'); for (const h of head) add(hr, 'th', '', h); const tb = add(t, 'tbody'); for (const r of rows) { const tr = add(tb, 'tr'); for (const c of r) { const td = add(tr, 'td'); if (c instanceof Node) td.appendChild(c); else td.textContent = typeof c === 'number' ? fmt(c) : String(c == null ? '' : c) } } return t }
    const kv = (par, k, v, hot) => { const r = add(par, 'div', 'gmkv' + (hot ? ' hot' : '')); add(r, 'span', '', k); add(r, 'b', '', v); return r }
    const seg = add(wrap, 'div', 'rschips')
    for (const [k, t] of [['beta', 'Beta'], ['prod', '正式站']]) { const b = add(seg, 'button', 'gmtab' + (S.rbenv === k ? ' on' : ''), t); b.onclick = () => { S.rbenv = k; X.go(tab) } }
    for (const [k, t] of [['main', '工程與設定'], ['rank', '貢獻排行'], ['log', '捐獻紀錄'], ['odd', '異常捐獻']]) { const b = add(seg, 'button', 'gmtab' + (S.rbv === k ? ' on' : ''), t); b.onclick = () => { S.rbv = k; X.go(tab) } }
    const msg = add(wrap, 'div', 'hint'), box = add(wrap, 'div', 'gmx'); box.textContent = '載入中…'
    const card = (t) => { const c = add(box, 'div', 'gmchk'); add(c, 'div', 'gmchk-t', t); return c }
    const site = S.rbenv === 'prod' ? '正式站' : 'Beta'
    const why = (q) => { const r = prompt(q + '\n\n請寫原因（5 個字以上，會留在操作紀錄）：', ''); return r == null ? null : r.trim() }
    const done = (x, okText) => { if (x && x.ok) { msg.textContent = okText; setTimeout(() => X.go(tab), 600) } else msg.textContent = '沒有執行：' + (WHY[x && x.reason] || (x && x.reason) || '伺服器沒有回應') }
    const fail = (e) => { msg.textContent = err(e) }
    if (S.rbv === 'rank') {
        rpc('gm_rb_rank', { p_env: S.rbenv, p_limit: 200 }).then((r) => {
            if (!box.isConnected) return; box.textContent = ''
            table(card(`${site}：個人貢獻（即時累計；「榜上」是每日刷新的名次）`), ['#', '玩家', '身分', '累計貢獻', '筆數', '建材點', '金幣點', '鑽石點', '持有 木／石／鐵', '累計取得建材', '榜上', '最後捐獻'],
                r.rows.map((x, i) => [i + 1, x.name || '（未命名）', (x.banned ? '停權・' : '') + (x.role || ''), +x.pts, +x.n, +x.d_mat, +x.d_gold, +x.d_dia, `${fmt(x.wood)}／${fmt(x.stone)}／${fmt(x.iron)}`, +x.got, x.r == null ? '—' : x.r, day(x.last_at)]))
            table(card('排行快照（每天一份；final＝全部完工時的最終結算）'), ['日期', '種類', '時間', '上榜人數', '總貢獻'], r.hist.map((h) => [h.day, h.kind === 'final' ? '最終結算' : '每日', day(h.at), +h.n, +h.tot]))
        }).catch((e) => { if (box.isConnected) box.textContent = err(e) }); return
    }
    if (S.rbv === 'log') {
        const load = (name) => rpc('gm_rb_log', { p_env: S.rbenv, p_name: name || '', p_limit: 100, p_before: null }).then((r) => {
            if (!box.isConnected) return; box.textContent = ''
            const q = card('捐獻紀錄（新的在前，最多 100 筆）'), row = add(q, 'div', 'gmbar'), i = stop(add(row, 'input', 'field')), g = add(row, 'button', 'btn', '查這位玩家'); i.placeholder = '玩家名稱（完整）；空白＝全部'; i.maxLength = 40; i.value = name || ''
            g.onclick = () => { box.textContent = '載入中…'; load(i.value.trim()) }; i.onkeydown = (e) => { e.stopPropagation(); if (e.code === 'Enter') g.click() }
            table(q, ['編號', '時間', '玩家', '工程', '木材', '石材', '鐵礦', '金幣', '鑽石', '貢獻點', '工程進度（前→後）', '扣款來源'], r.rows.map((l) => [String(l.id), day(l.at), l.name || '（未命名）', PN[l.proj] || l.proj, +l.wood, +l.stone, +l.iron, +l.gold, +l.dia, +l.pts, `${fmt(l.p0)} → ${fmt(l.p1)}`, l.cur === 'test' ? 'Beta 測試錢包' : '存檔']))
        }).catch((e) => { if (box.isConnected) box.textContent = err(e) })
        load(''); return
    }
    if (S.rbv === 'odd') {
        rpc('gm_rb_odd', { p_env: S.rbenv }).then((r) => {
            if (!box.isConnected) return; box.textContent = ''
            add(box, 'div', 'hint', '只列出來供判讀，系統不會自動處理。大額捐獻本身不是違規——搭配資產履歷確認金幣、鑽石的來源。')
            table(card('單筆貢獻最大的 20 筆'), ['編號', '時間', '玩家', '工程', '貢獻點', '金幣', '鑽石', '建材數'], r.big.map((x) => [String(x.id), day(x.at), x.name || '（未命名）', PN[x.proj] || x.proj, +x.pts, +x.gold, +x.dia, +x.mat]))
            table(card('一分鐘內 20 筆以上'), ['玩家', '時間', '筆數', '貢獻點'], r.burst.map((x) => [x.name || '（未命名）', day(x.m), +x.n, +x.pts]))
            table(card('單日占全服一半以上'), ['日期', '玩家', '貢獻點', '占比'], r.day.map((x) => [x.day, x.name || '（未命名）', +x.pts, x.pct + '%']))
            table(card('建材帳不平（捐出＋持有 超過 累計取得）'), ['玩家', '累計取得', '已捐', '持有'], r.neg.map((x) => [x.name || '（未命名）', +x.got, +x.d_mat, +x.held]))
        }).catch((e) => { if (box.isConnected) box.textContent = err(e) }); return
    }
    rpc('gm_rb_state', {}).then((r) => {
        if (!box.isConnected) return; box.textContent = ''
        const E = r.envs[S.rbenv] || { proj: [], tot: {}, held: {} }, C = r.cfg || {}
        const o = card(`${site}：總覽`)
        kv(o, '開放對象', ON[(C.on || {})[S.rbenv]] || '關閉', (C.on || {})[S.rbenv] === 'off')
        kv(o, '全城進度', `${fmt(E.proj.reduce((a, p) => a + +p.pts, 0))}／${fmt(E.proj.reduce((a, p) => a + +p.need, 0))} 點・完工 ${E.proj.filter((p) => p.st === 'done').length}／${E.proj.length}`)
        kv(o, '捐獻總量', `${fmt(E.tot.n)} 筆・木材 ${fmt(E.tot.wood)}・石材 ${fmt(E.tot.stone)}・鐵礦 ${fmt(E.tot.iron)}・金幣 ${fmt(E.tot.gold)}・鑽石 ${fmt(E.tot.dia)}`)
        kv(o, '玩家手上的建材', `木材 ${fmt(E.held.wood)}・石材 ${fmt(E.held.stone)}・鐵礦 ${fmt(E.held.iron)}（累計掉落 ${fmt(E.held.got)}）・捐獻者 ${fmt(E.held.u)} 人`)
        kv(o, '貢獻榜', `上次刷新 ${day(E.rank_at)}（每天台灣時間 00:00 後第一次有人查看時刷新）`)
        kv(o, '最終結算', E.final_at ? `已於 ${day(E.final_at)} 結算：名次凍結、稱號已發放` : '尚未結算（最後一項工程完工的那一刻自動結算）', !!E.final_at)
        const p = card('工程（開放順序由你決定；同一時間可以開放不只一項）')
        table(p, ['#', '工程', '狀態', '進度', '需求', '捐獻', '開放時間', '完工時間', '操作'], E.proj.map((x) => {
            const ops = document.createElement('span'), name = PN[x.id] || x.id
            const btn = (t, fn) => { const b = document.createElement('button'); b.className = 'gmpk'; b.textContent = t; b.onclick = fn; ops.appendChild(b) }
            const act = (a, label, warn) => btn(label, () => { const w = why(`${site}〈${name}〉：${label}。${warn}`); if (w == null) return; rpc('gm_rb_proj', { p_env: S.rbenv, p_id: x.id, p_act: a, p_need: null, p_reason: w }).then((z) => done(z, `${name}：已${label}`), fail) })
            if (x.st !== 'done' && !E.final_at) {
                if (x.st !== 'open') act('open', '開放捐獻', +x.pts >= +x.need ? '已累積的點數已經達標，開放後會立刻完工。' : '玩家可以開始捐獻；達標的那一刻自動完工。')
                if (x.st === 'open') act('pause', '暫停', '暫停期間不收捐獻、不扣玩家資源，外觀維持施工中。')
                if (x.st !== 'locked') act('close', '關閉', '回到未開放（外觀變回廢墟），已累積的點數保留。')
                btn('改需求', () => { const n = prompt(`${site}〈${name}〉新的需求點數（目前 ${fmt(x.need)}，已累積 ${fmt(x.pts)}）。\n開放中而且已累積的點數達到新需求時，會立刻完工。`, String(x.need)); if (n == null) return; const v = Math.floor(+String(n).replace(/,/g, '')); if (!(v >= 1)) { msg.textContent = '需求要是 1 以上的整數'; return } const w = why(`把〈${name}〉的需求改成 ${fmt(v)} 點。`); if (w == null) return; rpc('gm_rb_proj', { p_env: S.rbenv, p_id: x.id, p_act: 'need', p_need: v, p_reason: w }).then((z) => done(z, `${name}：需求已改成 ${fmt(v)}`), fail) })
            }
            const s = x.sum || {}
            return [+x.ord, name, ST[x.st] || x.st, (+x.need > 0 ? Math.floor(+x.pts / +x.need * 1000) / 10 : 0) + '%（' + fmt(x.pts) + '）', +x.need, `${fmt(s.n)} 筆／${fmt(s.u)} 人`, day(x.opened_at), day(x.done_at), ops]
        }))
        add(p, 'div', 'hint', '工程完工只改變外觀，裡面的功能（公會、商店、賭場、攻城）要另外開放。完工後不能再改，也不會再收任何捐獻。最後一項完工時立刻結算排名、發放稱號、貢獻榜換成紀念碑。')
        const c = card('設定（兩站共用一份；數字由創辦人裁定）')
        const edit = (label, key, fields, cur) => { const row = kv(c, label, fields.map(([k, n]) => `${n} ${fmt(cur[k])}`).join('・')); const b = add(row, 'button', 'gmpk', '修改'); b.onclick = () => { const patch = {}; for (const [k, n, hint] of fields) { const v = prompt(`${label}：${n}${hint ? '（' + hint + '）' : ''}`, String(cur[k] == null ? 0 : cur[k])); if (v == null) return; const x = Math.floor(+String(v).replace(/,/g, '')); if (!(x >= 0)) { msg.textContent = '要是 0 以上的整數'; return } if (x !== +cur[k]) patch[k] = x } if (!Object.keys(patch).length) return; const w = why(`修改${label}：${Object.keys(patch).map((k) => `${(fields.find((f) => f[0] === k) || [])[1]} → ${fmt(patch[k])}`).join('、')}。改了立刻對兩站生效。`); if (w == null) return; rpc('gm_rb_cfg', { p_patch: { [key]: patch }, p_reason: w }).then((z) => done(z, `${label}已更新`), fail) } }
        edit('貢獻換算', 'pt', [['wood', '木材 1 個＝', '點'], ['stone', '石材 1 個＝', '點'], ['iron', '鐵礦 1 個＝', '點'], ['gold', '金幣幾枚＝1 點', '枚'], ['dia', '鑽石 1 顆＝', '點']], C.pt || {})
        edit('建材掉落', 'drop', [['elite', '精英怪掉 1 個的機率', '十萬分之幾；25000＝25%'], ['king', '首領每隻', '個'], ['lord', '終局王每隻', '個'], ['cap', '單場上限', '個']], C.drop || {})
        for (const k of ['beta', 'prod']) { const row = kv(c, (k === 'prod' ? '正式站' : 'Beta') + '開放對象', ON[(C.on || {})[k]] || '關閉'); for (const m of ['off', 'tester', 'all']) { if ((C.on || {})[k] === m) continue; const b = add(row, 'button', 'gmpk', '改成' + ON[m]); b.onclick = () => { const w = why(`把${k === 'prod' ? '正式站' : 'Beta'}的晨曦城重建改成「${ON[m]}」。${k === 'prod' && m !== 'off' ? '\n⚠ 正式站開放需要創辦人授權，而且要先確認用戶端版本已經上線。' : ''}`); if (w == null) return; rpc('gm_rb_cfg', { p_patch: { on: { [k]: m } }, p_reason: w }).then((z) => done(z, '開放對象已更新'), fail) } } }
        add(c, 'div', 'hint', '建材三種的比例（木 60／石 30／鐵 10）與稱號名次對照寫在設定裡，需要改時請工程處理。緊急時可以在「緊急控制」關閉「晨曦城重建」：捐獻立刻停止，不影響掉落與進度。')
        add(box, 'div', 'hint', '建築外觀預覽：在 Beta 遊戲裡找重建工頭多恩，重建視窗最下面的「外觀預覽」可以把整座城切成廢墟／建設中／完工（只影響自己的畫面）；走近個別建築按互動，可以單獨切換那一棟。')
    }).catch((e) => { if (box.isConnected) box.textContent = err(e) })
}
window.OL_GMRB = { render }
})()
