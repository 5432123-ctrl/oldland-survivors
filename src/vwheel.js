// 村莊小瑪莉（P0-20C，正式開服優化）：只有技術準備，還沒有正式機台與入口（獎池與畫面待裁定）。
// 結果全部由伺服器決定（supabase/schema.sql 的 vw_spin）。這支提供「轉一次並正確更新存檔」的流程，之後的機台畫面直接呼叫 spin()，用回傳的 res 播演出。
// 測試介面：測試玩家在主控台執行 __game.VWH.test()；伺服器沒開放時只會顯示沒有開放。
'use strict'
window.OL_VWHEEL = (E) => {
    const V = { info: null, busy: false, pend: null, w: null }
    const WHY = { net: '連線不穩，再按一次會接續同一次結果。', ops: '目前暫停開放。', off: '目前沒有開放。', stale: '進度正在同步，請再按一次。', gold: '金幣不夠。', restart: '遊戲已更新，請重新整理頁面。', banned: '這個帳號目前無法使用。', bad: '次數不正確。' }
    const newKey = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12))
    async function state() { try { V.info = await E.rpc('vw_state', {}) } catch (e) { V.info = null } return V.info }
    async function flush() { for (let i = 0; i < 40 && (E.ACCT.dirty || E.ACCT.busy); i++) { if (!E.ACCT.busy && (!i || !E.ACCT.fails)) E.cloudPush(); else if (!E.ACCT.busy) break; await E.fgWait(200) } return !E.ACCT.dirty }
    // 轉 n 下。沒收到回應時保留請求代號：下一次按下去先問同一個代號，伺服器會回原本的結果，不會多扣一次
    async function spin(n) {
        if (V.busy) return { ok: false, reason: 'busy' }
        V.busy = true; let r = null
        const p = V.pend && V.pend.n === n ? V.pend : (V.pend = { n, key: newKey() })
        try {
            for (let a = 0; a < 2; a++) {
                r = await flush() ? await E.rpc('vw_spin', { p_n: n, p_rev: E.ACCT.rev, p_key: p.key }) : { ok: false, reason: 'net', keep: true }
                if (!r || r.reason !== 'stale') break
                E.ACCT.dirty = true
            }
        } catch (e) { r = { ok: false, reason: E.noFn(e) ? 'off' : 'net', keep: true } } finally { V.busy = false }
        if (!r) r = { ok: false, reason: 'net', keep: true }
        if (!r.keep) V.pend = null
        if (r.ok && r.data && typeof r.rev === 'number') { E.ACCT.rev = r.rev; E.ACCT.dirty = false; E.useSave(r.data); E.putMeta(); E.refreshMenu(); try { E.renderGear() } catch (_) { } if (r.mail && E.mailPoll) E.mailPoll(true) }
        else if (r.reason === 'stale' && E.cloudTouch) { E.cloudTouch(); E.cloudPush() }
        return r
    }
    function close() { if (V.w) V.w.remove(); V.w = null }
    const nm = (k) => (k === 'dia' ? '鑽石' : k === 'gold' ? '金幣' : k === 'none' ? '沒中' : (E.ITEMS[k] || { name: k }).name)
    // 測試用的最小介面：不是正式畫面
    async function test() {
        const s = await state(); if (!s || !s.on) { E.gearToast('村莊小瑪莉目前沒有開放。', true); return false }
        close(); const w = document.createElement('div'); w.id = 'vwT'; V.w = w; w.style.cssText = 'position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:#000a'
        w.innerHTML = `<div class="win" style="width:min(420px,94vw);text-align:center"><div class="wtitle"><span>小瑪莉測試</span><button class="wx" data-x="1">✕</button></div><div style="font-size:13px">${s.pool.map((p) => `${E.esc(nm(p.k))}${p.n ? ' ×' + p.n : ''} ${+(p.p * 100).toFixed(4)}%`).join('・')}</div><div class="vr" style="min-height:70px;margin:10px 0;font-size:14px"></div>${s.ns.map((n) => `<button class="btn" style="min-height:44px" data-n="${n}">轉 ${n} 次（◉ ${(s.cost * n).toLocaleString()}）</button>`).join(' ')}</div>`
        w.onclick = async (e) => {
            if (e.target === w || e.target.dataset.x) return close(); const n = +e.target.dataset.n; if (!n || V.busy) return
            const o = w.querySelector('.vr'); o.textContent = '…'; const r = await spin(n); if (!V.w) return
            o.textContent = r.ok ? r.res.map((x) => nm(x[1]) + (x[2] ? '×' + x[2] : '')).join('、') + `｜合計 鑽石 ${r.dia}、金幣 ${r.gold}` + (r.mail ? '（背包放不下的寄到信箱）' : '') : WHY[r.reason] || WHY.net
        }
        document.body.appendChild(w); return true
    }
    return { V, state, spin, test, close, isOpen: () => !!V.w }
}
