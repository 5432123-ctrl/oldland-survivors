// 典藏錄：統一收藏圖鑑（T-CODEX）。收藏內容在 src/codexdef.js，伺服器函式在 supabase/schema.sql 的 @codex 區塊。伺服器沒開放時不顯示任何入口。
// 這支只做四件事：
//   一、進村莊時問一次 codex_state（已登錄的格子、典藏點數、階級）；之後只在典藏錄裡的操作後更新。戰鬥中不連線。
//   二、永久能力 bonus()：完成的藏品組能力加總（沒有總上限），由 game.js 的 gearTotal／calcStats 取用——和魂魄收藏分開計算、各算一次。
//   三、視窗：左邊是分冊（各章節＋魂魄），中間是一組一組的陳列架，點格子看需要哪一件、去哪裡打、背包裡哪幾件可以交；登錄前一定先確認。
//   四、魂魄分冊：直接讀招魂系統現有的資料（已收服的魂魄、12 組收藏），這裡只顯示，不另外存、不另外算能力。
'use strict'
window.OL_CODEXUI = (E) => {
    const D = window.OL_CODEX; if (!D) return null
    const C = { st: null, at: 0, busy: false, off: false, w: null, vol: '', flt: 'all', q: '', sel: null, pick: 0, cf: null, cfT: 0, view: 'sets', msg: '', warn: false, fx: null, up: null, sc: {} }
    const QN = ['白', '綠', '藍', '紫', '紅'], BN = { hp: ['最大生命', 0], atk: ['攻擊力', 0], def: ['防禦', 0], aspd: ['攻擊速度', 1], spd: ['移動速度', 1], crit: ['爆擊率', 1] }
    const WHY = { net: '連線不穩，請稍後再試。', offline: '連線中，請稍後再試。', ops: '典藏錄暫停登錄中，請稍後再試。', off: '典藏錄目前沒有開放。', stale: '進度正在同步，請再按一次。', restart: '遊戲已更新，請重新整理頁面。', banned: '這個帳號目前無法登錄。', old: '典藏錄目前沒有開放。',
        have: '這一格已經登錄過了。', noitem: '背包裡找不到這件裝備（穿在身上或放在倉庫的要先拿到背包）。', mismatch: '這件裝備不是這一格要的。', low: '這件裝備的強化等級不夠。', locked: '這件裝備上鎖了，先到背包解鎖。', frozen: '這件裝備正在處理中，暫時不能登錄。', trade: '這件裝備正放在交易視窗裡。', cannot: '這一格目前不能登錄。', bad: '這一格目前不能登錄。',
        role: '只有測試帳號可以領取測試補給。', prod: '測試補給只在 Beta 站。', cooldown: '領得太頻繁了，等一下再領。' }
    const el = (s) => document.querySelector(s), esc = E.esc, I = (k) => E.ITEMS[k] || { name: k, q: 0 }
    const on = () => !!(C.st && C.st.on), test = () => !!(C.st && C.st.test), got = (sid, i) => (on() && C.st.got[sid] ? C.st.got[sid][i] : undefined)
    const slotPts = (k, e) => { let m = 1; for (const [lv, x] of D.em) if (e >= lv) { m = x; break } return D.qp[I(k).q | 0] * m }
    const setN = (sid) => D.sets[sid].s.reduce((a, _, i) => a + (got(sid, i) != null ? 1 : 0), 0), setDone = (sid) => setN(sid) >= D.sets[sid].s.length
    const pct = (v) => +(v * 100).toFixed(1), bText = (b) => Object.keys(BN).filter((k) => b[k]).map((k) => `${BN[k][0]} +${BN[k][1] ? pct(b[k]) + '%' : b[k]}`).join('、')
    const VOLS = [...D.vols, { id: 'soul', name: '魂魄', sub: '已收服的魂魄' }], vIco = (v) => E.aurl(v.id === 'soul' ? 'ui/altar.png' : v.dg ? 'ui/chap-' + v.dg + '.png' : 'ui/btn-equip2.png')
    const setsOf = (vid) => Object.keys(D.sets).filter((s) => D.sets[s].vol === vid), TOTAL = Object.values(D.sets).reduce((a, s) => a + s.s.reduce((b, [k, e]) => b + slotPts(k, e), 0), 0)
    // 裝備收藏的永久能力（完成的藏品組加總；沒有總上限）。沒開放＝全部 0
    function bonus() {
        const b = { hp: 0, atk: 0, def: 0, aspd: 0, spd: 0, crit: 0 }; if (!on()) return b
        for (const sid in D.sets) if (setDone(sid)) for (const k in D.sets[sid].b) b[k] = +(b[k] + D.sets[sid].b[k]).toFixed(4)
        return b
    }
    const rankI = () => { let n = -1; if (on()) D.ranks.forEach((r, i) => { if (C.st.marks.includes(r.id)) n = Math.max(n, i) }); return n }
    // 手上可以交出去的裝備（正式站＝背包；Beta＝測試裝備）。回傳這一格的候選：[{ u, k, e, lk, ok, why }]，可以登錄的排前面、強化等級低的優先
    const inv = () => (test() ? (C.st.tg || []) : (E.save.bag || []).filter((o) => o && E.ITEMS[o.k] && E.ITEMS[o.k].slot))
    function cands(sid, i, all) {
        const [k, need] = D.sets[sid].s[i]
        return (all || inv()).filter((o) => o.k === k).map((o) => { const e = o.e | 0, why = e < need ? 'low' : o.lk ? 'locked' : ''; return { u: o.u, k, e, lk: !!o.lk, ok: !why, why } }).sort((a, b) => (b.ok - a.ok) || (a.e - b.e) || (a.u - b.u))
    }
    // 收藏提示（2027-01-02）：這一件裝備（種類＋強化等級）對我還有沒有收藏價值。一律照已登錄的格子算，不看裝備名稱。
    //   mark：'ok' 可收藏（至少一格還沒登錄、強化等級也夠）、'miss' 收藏缺件（還有格子沒登錄，但強化等級不夠）、'done' 相關的格子都登錄了、'' 不是收藏品或典藏錄沒開放
    const IX = {}; for (const sid in D.sets) D.sets[sid].s.forEach(([k, need], i) => { (IX[k] = IX[k] || []).push([sid, i, need]) })
    const open0 = (k) => (on() && IX[k] ? IX[k].filter(([sid, i]) => got(sid, i) == null) : [])
    const mark = (k, e) => { if (!on() || !IX[k]) return ''; const L = open0(k); return !L.length ? 'done' : L.some((x) => x[2] <= (e | 0)) ? 'ok' : 'miss' }
    const need = (k) => open0(k).map(([sid, , n]) => ({ name: D.sets[sid].name, e: n, n: setN(sid), m: D.sets[sid].s.length })).sort((a, b) => a.e - b.e)
    const canReg = (sid, i, all) => got(sid, i) == null && cands(sid, i, all).some((c) => c.ok)
    const volReady = (vid) => { if (vid === 'soul' || !on()) return 0; const all = inv(); let n = 0; for (const sid of setsOf(vid)) D.sets[sid].s.forEach((_, i) => { if (canReg(sid, i, all)) n++ }); return n }
    const anyReady = () => D.vols.some((v) => volReady(v.id) > 0)

    function css() {
        if (el('#cxCss')) return
        const s = document.createElement('style'); s.id = 'cxCss'; s.textContent = `
#cxW { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; background: #000b; padding: 8px; }
#cxW .cx { width: min(980px, 100%); height: min(680px, 100%); display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden; }
#cxW .wtitle { flex: none; height: 28px; font-size: 18px; } #cxW .wx { width: 44px; height: 38px; right: -8px; top: -9px; font-size: 17px; }
#cxW .chd { flex: none; display: flex; align-items: center; gap: 12px; margin: 4px 2px 8px; padding: 6px 10px; border: 1px solid #7a5f35; border-radius: 6px; background: linear-gradient(90deg, #3a2b18e6, #1f1810e6 60%); cursor: pointer; }
#cxW .chd:hover { filter: brightness(1.12); }
#cxW .med { flex: none; position: relative; width: 54px; height: 60px; display: flex; align-items: center; justify-content: center; font: bold 20px/1 Georgia, serif; color: #2a1a06; text-shadow: 0 1px 0 #fff5;
    clip-path: polygon(50% 0, 100% 24%, 100% 76%, 50% 100%, 0 76%, 0 24%); background: linear-gradient(160deg, #6d6558, #3d382f); }
#cxW .med::before { content: ""; position: absolute; inset: 4px; clip-path: inherit; background: linear-gradient(160deg, #8b8272, #4c463b); z-index: -1; }
#cxW .med.t1 { background: linear-gradient(160deg, #e0a56a, #8a5426); } #cxW .med.t1::before { background: linear-gradient(160deg, #f3c592, #b06f36); }
#cxW .med.t2 { background: linear-gradient(160deg, #eef2f6, #8e99a6); } #cxW .med.t2::before { background: linear-gradient(160deg, #ffffff, #b5c0cc); }
#cxW .med.t3 { background: linear-gradient(160deg, #fff0a0, #c98a1a); } #cxW .med.t3::before { background: linear-gradient(160deg, #fff7c8, #f0b83c); }
#cxW .med.t4 { background: linear-gradient(160deg, #ffd0c0, #c0302a); filter: drop-shadow(0 0 6px #ff6a5a); } #cxW .med.t4::before { background: linear-gradient(160deg, #fff0e0, #ff8a6a 55%, #ffd766); }
#cxW .crk { flex: 1; min-width: 0; } #cxW .crk b { font-size: 18px; color: #ffe9b0; letter-spacing: 2px; } #cxW .crk small { margin-left: 8px; font-size: 13px; color: #cdbb93; }
#cxW .cbar { position: relative; height: 12px; margin-top: 5px; border: 2px solid #14100b; border-radius: 7px; background: #2a2118; box-shadow: 0 0 0 1px #8a6a34; overflow: hidden; }
#cxW .cbar i { display: block; height: 100%; background: linear-gradient(#ffe88a, #f4a92a 55%, #c9741a); transition: width .7s cubic-bezier(.2,.8,.3,1); }
#cxW .cnx { margin-top: 3px; font-size: 13px; color: #cdbb93; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } #cxW .cnx b { font-size: 13px; color: #ffe07a; letter-spacing: 0; }
#cxW .cbn { flex: none; max-width: 300px; display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; } #cxW .cbn span { padding: 2px 7px; border: 1px solid #6b5636; border-radius: 10px; background: #14100bcc; font-size: 12.5px; color: #a8e08e; white-space: nowrap; }
#cxW .cbn em { font-style: normal; font-size: 12.5px; color: #9a8b6c; }
#cxW .cmain { flex: 1; min-height: 0; display: grid; grid-template-columns: 148px 1fr 258px; gap: 8px; }
#cxW .cvs { display: flex; flex-direction: column; gap: 5px; overflow-y: auto; scrollbar-width: none; }
#cxW .cv { position: relative; display: grid; grid-template-columns: 34px 1fr; align-items: center; gap: 6px; min-height: 52px; padding: 4px 6px 4px 8px; border: 1px solid #5c4828; border-left: 5px solid #5c4828; border-radius: 3px 8px 8px 3px; background: linear-gradient(90deg, #2c2218, #1a140e); color: #cdbb93; text-align: left; cursor: pointer; font: inherit; }
#cxW .cv img { width: 34px; height: 34px; object-fit: contain; image-rendering: pixelated; filter: grayscale(.5) brightness(.8); } #cxW .cv b { display: block; font-size: 14px; line-height: 1.15; } #cxW .cv small { font-size: 12.5px; color: #9a8b6c; }
#cxW .cv.on { border-color: #ffd766; border-left-color: #ffd766; background: linear-gradient(90deg, #5a4220, #2a1f12); color: #fff3cf; box-shadow: 0 0 10px #ffc64a55; } #cxW .cv.on img { filter: none; } #cxW .cv.full small { color: #a8e08e; }
#cxW .cv u { position: absolute; right: 5px; bottom: 5px; min-width: 18px; height: 18px; padding: 0 4px; box-sizing: border-box; border-radius: 9px; background: #e0482e; color: #fff; font: bold 12px/18px sans-serif; text-align: center; text-decoration: none; box-shadow: 0 0 8px #ff7a4a; animation: cxdot 1s infinite alternate; }
@keyframes cxdot { to { transform: scale(1.15); } }
#cxW .cmid { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
#cxW .cft { flex: none; display: flex; align-items: center; gap: 5px; margin-bottom: 6px; } #cxW .cft .fbtn { min-height: 34px; padding: 0 11px; font-size: 14px; } #cxW .cft .fbtn.on { border-color: #ffd766; color: #fff3cf; background: #5a4220; }
#cxW .cft input { flex: 1; min-width: 60px; height: 34px; box-sizing: border-box; padding: 0 9px; border: 1px solid #6b5636; border-radius: 4px; background: #120e0a; color: #ffeec4; font: 14px inherit; }
#cxW .cls { flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; touch-action: pan-y; display: flex; flex-direction: column; gap: 7px; padding-right: 3px; }
#cxW .cs { position: relative; padding: 6px 9px 9px; border: 1px solid #6b5636; border-radius: 6px; background: linear-gradient(#2f251ae6, #1d1710e6); }
#cxW .cs::after { content: ""; position: absolute; left: 6px; right: 6px; bottom: 4px; height: 5px; border-radius: 2px; background: linear-gradient(#7a5a30, #3a2913); box-shadow: 0 2px 3px #000a; pointer-events: none; }
#cxW .cs .ct { display: flex; align-items: baseline; gap: 8px; margin-bottom: 3px; } #cxW .cs .ct b { font-size: 15px; color: #ffeec4; } #cxW .cs .ct em { font-style: normal; font-size: 13px; color: #cdbb93; } #cxW .cs .ct span { margin-left: auto; font-size: 13px; color: #9a8b6c; text-align: right; }
#cxW .cs.ok { border-color: #c9a24a; background: linear-gradient(#4a3a1ce6, #2a2012e6); box-shadow: inset 0 0 18px #ffc64a22; } #cxW .cs.ok .ct span { color: #a8e08e; } #cxW .cs.ok .ct em { color: #ffd766; }
#cxW .cs.fx { animation: cxset 1.2s; } @keyframes cxset { 20% { box-shadow: 0 0 26px #ffe08a, inset 0 0 30px #ffc64a88; filter: brightness(1.5); } }
#cxW .cr { display: flex; flex-wrap: wrap; gap: 2px; }
#cxW .slot { width: 50px; height: 51px; } #cxW .slot .ico { width: 36px; height: 36px; }
#cxW .slot.no .ico { filter: grayscale(1) brightness(.42) contrast(1.2); opacity: .7; } #cxW .slot.no::after { opacity: .3; }
#cxW .slot.rdy { animation: cxrdy 1s infinite alternate; z-index: 1; } #cxW .slot.rdy .ico { filter: grayscale(.3) brightness(.85); opacity: 1; } @keyframes cxrdy { from { filter: drop-shadow(0 0 2px #ffd766); } to { filter: brightness(1.25) drop-shadow(0 0 7px #ffe08a); } }
#cxW .slot.cur { outline: 2px solid #fff3cf; outline-offset: -3px; border-radius: 6px; }
#cxW .slot .nd { position: absolute; left: 4px; top: 3px; font: bold 11px/1 "Trebuchet MS", sans-serif; font-style: normal; color: #ffb07a; text-shadow: 0 1px 0 #000, 1px 0 0 #000, -1px 0 0 #000, 0 -1px 0 #000; pointer-events: none; }
#cxW .slot.got .nd { color: #ffd766; }
#cxW .slot .sl { position: absolute; right: 2px; bottom: 3px; width: 17px; height: 17px; border-radius: 50%; background: radial-gradient(#e0523a, #8a1c12); box-shadow: 0 0 0 1.5px #ffd7a0, 0 1px 2px #000; color: #ffe9c0; font: bold 11px/17px sans-serif; text-align: center; pointer-events: none; }
#cxW .slot.stamp .sl { animation: cxst .55s cubic-bezier(.2,1.6,.4,1); } #cxW .slot.stamp .ico { animation: cxin .6s; } @keyframes cxst { from { transform: scale(3.4) rotate(-40deg); opacity: 0; } } @keyframes cxin { from { filter: brightness(3); transform: scale(1.5); } }
#cxW .cnone { padding: 26px 10px; text-align: center; font-size: 14px; color: #9a8b6c; }
#cxW .cdt { position: relative; display: flex; flex-direction: column; min-height: 0; padding: 8px 10px; border: 1px solid #6b5636; border-radius: 6px; background: #17120dcc; overflow-y: auto; }
#cxW .cdt .dh { display: flex; align-items: center; gap: 9px; } #cxW .cdt .dh .slot { flex: none; cursor: default; } #cxW .cdt .dh b { display: block; font-size: 16px; line-height: 1.2; } #cxW .cdt .dh small { font-size: 13px; color: #cdbb93; }
#cxW .cdt .dl { margin-top: 7px; font-size: 13px; color: #cdbb93; line-height: 1.45; } #cxW .cdt .dl > span { display: block; margin-top: 6px; font-size: 12.5px; color: #9a8b6c; letter-spacing: 1px; } #cxW .cdt .dl b { color: #ffeec4; }
#cxW .cdt .dx { position: absolute; right: 4px; top: 4px; width: 34px; height: 30px; display: none; }
#cxW .cc { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 48px; margin-top: 4px; padding: 2px 8px 2px 2px; box-sizing: border-box; border: 1px solid #5c4828; border-radius: 5px; background: #221a12; color: #cdbb93; font: 13px inherit; text-align: left; cursor: pointer; }
#cxW .cc .slot { flex: none; width: 42px; height: 43px; pointer-events: none; } #cxW .cc .slot .ico { width: 30px; height: 30px; } #cxW .cc b { color: #ffeec4; font-size: 14px; } #cxW .cc.on { border-color: #ffd766; background: #4a3a1c; box-shadow: 0 0 8px #ffc64a55; } #cxW .cc.no { opacity: .6; cursor: default; } #cxW .cc.no small { color: #ff9d86; }
#cxW .cdt .btn { flex: none; position: sticky; bottom: -2px; z-index: 2; width: 100%; min-height: 46px; margin-top: 8px; font-size: 16px; } #cxW .cdt .btn.go:not(:disabled) { color: #3a1c00; font-weight: bold; text-shadow: 0 1px 0 #fff6; border-color: #fff0b0; background: linear-gradient(#ffe88a, #f2ab34 60%, #d9851f); box-shadow: 0 0 14px #ffb43a88; }
#cxW .cmsg { min-height: 0; margin-top: 5px; font-size: 13px; color: #a8e08e; } #cxW .cmsg.warn { color: #ff9d86; }
#cxW .ctest { flex: none; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 2px 6px; padding: 4px 8px; border: 1px dashed #5fa8d8; border-radius: 5px; background: #10202ccc; font-size: 13px; color: #a8d4f0; } #cxW .ctest .fbtn { min-height: 32px; font-size: 13px; }
#cxW .crl { display: flex; flex-direction: column; gap: 6px; } #cxW .crw { display: grid; grid-template-columns: 50px 1fr auto; align-items: center; gap: 10px; padding: 6px 10px; border: 1px solid #5c4828; border-radius: 6px; background: #221a12; }
#cxW .crw .med { width: 42px; height: 47px; font-size: 16px; } #cxW .crw b { font-size: 15px; color: #ffeec4; } #cxW .crw small { display: block; font-size: 13px; color: #cdbb93; } #cxW .crw .rw { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #ffe07a; } #cxW .crw .rw .slot { width: 40px; height: 41px; cursor: default; } #cxW .crw .rw .slot .ico { width: 28px; height: 28px; }
#cxW .crw.got { border-color: #5f9a4e; } #cxW .crw.got small { color: #a8e08e; } #cxW .crw.lock { opacity: .72; }
#cxW .csoul .ff { display: flex; flex-wrap: wrap; gap: 3px; } #cxW .csoul .ff span { width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; border: 1px solid #5c4828; border-radius: 5px; background: #120e0a; } #cxW .csoul .ff span.lock { filter: grayscale(1) brightness(.4); }
#cxW .cf { position: absolute; inset: 0; z-index: 5; display: flex; align-items: center; justify-content: center; background: #000c; padding: 10px; }
#cxW .cf > div { width: min(400px, 100%); padding: 14px 16px; border: 2px solid #c9a24a; border-radius: 8px; background: linear-gradient(#3a2b18, #1b140d); box-shadow: 0 8px 30px #000; text-align: center; }
#cxW .cf h3 { margin: 0 0 8px; font-size: 18px; color: #ffe9b0; letter-spacing: 3px; } #cxW .cf .it { display: flex; align-items: center; justify-content: center; gap: 10px; margin: 8px 0; font-size: 17px; } #cxW .cf .it .slot { cursor: default; } #cxW .cf .ar { font-size: 22px; color: #ffd766; }
#cxW .cf p { margin: 6px 0; font-size: 14px; color: #e9d7ac; line-height: 1.5; } #cxW .cf p.w { padding: 6px 8px; border: 1px solid #e0482e; border-radius: 5px; background: #3a120ccc; color: #ffb4a0; font-weight: bold; }
#cxW .cf .bs { display: flex; gap: 8px; margin-top: 12px; } #cxW .cf .bs .btn { flex: 1; min-height: 48px; font-size: 16px; }
#cxW .cup { position: absolute; inset: 0; z-index: 6; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; background: radial-gradient(#3a2608ee, #000e 70%); text-align: center; animation: cxup .5s; cursor: pointer; } @keyframes cxup { from { opacity: 0; } }
#cxW .cup .med { width: 108px; height: 120px; font-size: 42px; animation: cxmed .9s cubic-bezier(.2,1.5,.4,1); } @keyframes cxmed { from { transform: scale(.2) rotate(-30deg); opacity: 0; } }
#cxW .cup h3 { margin: 0; font-size: 15px; color: #cdbb93; letter-spacing: 6px; } #cxW .cup b { font-size: 30px; color: #ffe9b0; letter-spacing: 6px; text-shadow: 0 0 18px #ffb43a; } #cxW .cup p { margin: 0; font-size: 14px; color: #e9d7ac; }
@media (max-width: 820px), (max-height: 520px) { #cxW { padding: 0; } #cxW .cx { width: 100%; height: 100%; } #cxW .cbn { display: none; }
    #cxW .cmain { grid-template-columns: 1fr; grid-template-rows: auto 1fr; } #cxW .cvs { flex-direction: row; overflow-x: auto; overflow-y: hidden; padding-bottom: 2px; } #cxW .cv { flex: none; min-width: 118px; border-left-width: 1px; border-top: 4px solid #5c4828; border-radius: 3px 3px 8px 8px; } #cxW .cv.on { border-top-color: #ffd766; }
    #cxW .cdt { display: none; position: absolute; left: 0; right: 0; bottom: 0; z-index: 4; max-height: 74%; border: 0; border-top: 2px solid #c9a24a; border-radius: 12px 12px 0 0; background: #17120df7; box-shadow: 0 -8px 24px #000c; padding: 10px 14px 14px; } #cxW .cdt.open { display: flex; } #cxW .cdt .dx { display: block; } #cxW .cdt .dh { padding-right: 36px; } }
@media (max-height: 520px) and (min-width: 560px) { #cxW .chd { margin-bottom: 4px; padding: 2px 10px; } #cxW .med { width: 36px; height: 40px; font-size: 14px; } #cxW .crk b { font-size: 15px; } #cxW .cbar { display: inline-block; vertical-align: middle; width: 34%; margin: 0 8px 0 0; } #cxW .cnx { display: inline-block; vertical-align: middle; width: 58%; margin: 0; }
    #cxW .cmain { grid-template-columns: 112px 1fr; grid-template-rows: 1fr; } #cxW .cvs { flex-direction: column; overflow-y: auto; overflow-x: hidden; } #cxW .cv { min-width: 0; min-height: 44px; grid-template-columns: 26px 1fr; border-top-width: 1px; border-left: 5px solid #5c4828; border-radius: 3px 8px 8px 3px; } #cxW .cv.on { border-left-color: #ffd766; } #cxW .cv img { width: 26px; height: 26px; } #cxW .cv b { font-size: 13px; }
    #cxW .cdt { left: auto; top: 0; width: min(300px, 62%); max-height: none; border-top: 0; border-left: 2px solid #c9a24a; border-radius: 12px 0 0 12px; } #cxW .wtitle { height: 22px; font-size: 15px; } }
`; document.head.appendChild(s)
    }

    const ico = (k, cls, inner) => `<span class="slot${I(k).q ? ' q' + I(k).q : ''}${cls ? ' ' + cls : ''}"><i class="ico" style="${E.icoPos(I(k))}"></i>${inner || ''}</span>`
    const medal = (i) => `<span class="med t${i < 0 ? 0 : Math.floor(i / 2) + 1}">${i < 0 ? '—' : ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][i]}</span>`
    const rwText = (r) => r.rw.map(([k, n]) => `${I(k).name} ×${n}`).join('、')
    function headHtml() {
        const ri = rankI(), nx = D.ranks[ri + 1], p = C.st.pts | 0, lo = ri < 0 ? 0 : D.ranks[ri].p, w = nx ? Math.max(0, Math.min(100, (p - lo) / (nx.p - lo) * 100)) : 100, b = bonus(), bt = Object.keys(BN).filter((k) => b[k])
        return `<div class="chd" data-a="rank" title="查看典藏階級">${medal(ri)}<div class="crk"><b>${ri < 0 ? '尚未入館' : esc(D.ranks[ri].name)}</b><small>典藏點數 ${p.toLocaleString()}／${TOTAL.toLocaleString()}</small><div class="cbar"><i style="width:${w}%"></i></div>`
            + `<div class="cnx">${nx ? `再 <b>${nx.p - p}</b> 點晉升「${esc(nx.name)}」：${esc(rwText(nx))}` : '已經是最高階級'}</div></div>`
            + `<div class="cbn">${bt.length ? bt.map((k) => `<span>${BN[k][0]} +${BN[k][1] ? pct(b[k]) + '%' : b[k]}</span>`).join('') : '<em>完成任何一組藏品就能得到永久能力</em>'}</div></div>`
    }
    function volsHtml() {
        return VOLS.map((v) => {
            let n, m, rd = 0
            if (v.id === 'soul') { const T = E.tf(); m = T ? Object.keys(T.forms).length : 0; n = T ? Object.keys(T.forms).filter((f) => T.un.has(f)).length : 0 }
            else { const ss = setsOf(v.id); m = ss.reduce((a, s) => a + D.sets[s].s.length, 0); n = ss.reduce((a, s) => a + setN(s), 0); rd = volReady(v.id) }
            return `<button class="cv${C.vol === v.id && C.view === 'sets' ? ' on' : ''}${m && n >= m ? ' full' : ''}" data-v="${v.id}"><img src="${vIco(v)}" alt=""><span><b>${esc(v.name)}</b><small>${n}／${m}</small></span>${rd ? `<u>${rd}</u>` : ''}</button>`
        }).join('')
    }
    function slotHtml(sid, i, all) {
        const [k, need] = D.sets[sid].s[i], g = got(sid, i), rdy = g == null && canReg(sid, i, all), cur = C.sel && C.sel[0] === sid && C.sel[1] === i, fx = C.fx && C.fx[0] === sid && C.fx[1] === i
        return `<button class="slot${I(k).q ? ' q' + I(k).q : ''}${g != null ? ' got' : ' no'}${rdy ? ' rdy' : ''}${cur ? ' cur' : ''}${fx ? ' stamp' : ''}" data-s="${sid}:${i}" title="${esc(I(k).name)}${need ? ' +' + need : ''}"><i class="ico" style="${E.icoPos(I(k))}"></i>${need ? `<em class="nd">+${need}</em>` : ''}${g != null ? '<span class="sl">✔</span>' : ''}</button>`
    }
    function setsHtml() {
        const all = inv(), q = C.q.trim().toLowerCase()
        const list = setsOf(C.vol).filter((sid) => {
            const S = D.sets[sid]
            if (C.flt === 'rdy' && !S.s.some((_, i) => canReg(sid, i, all))) return false
            if (C.flt === 'todo' && setDone(sid)) return false
            return !q || S.name.toLowerCase().includes(q) || S.s.some(([k]) => I(k).name.toLowerCase().includes(q))
        })
        if (!list.length) return `<div class="cnone">${C.flt === 'rdy' ? (test() ? '測試裝備裡沒有這一冊可以登錄的裝備。按上面的「領取測試裝備」。' : '背包裡沒有這一冊可以登錄的裝備。<br>點任何一格，可以看到那件裝備要去哪裡取得。') : q ? '找不到符合的藏品。' : '這一冊全部完成了。'}</div>`
        return list.map((sid) => { const S = D.sets[sid], n = setN(sid), ok = n >= S.s.length
            return `<div class="cs${ok ? ' ok' : ''}${C.fx && C.fx[0] === sid && C.fx[2] ? ' fx' : ''}" data-set="${sid}"><div class="ct"><b>${esc(S.name)}</b><em>${ok ? '✔ 完成' : n + '／' + S.s.length}</em><span>${bText(S.b)}</span></div><div class="cr">${S.s.map((_, i) => slotHtml(sid, i, all)).join('')}</div></div>` }).join('')
    }
    function soulHtml() {
        const T = E.tf(); if (!T) return '<div class="cnone">招魂還沒有開放。</div>'
        const tb = T.bonus()
        let h = `<div class="cs ok"><div class="ct"><b>魂魄收藏的永久能力</b><span>${bText(tb) || '還沒有完成任何魂魄收藏'}</span></div><div class="cr" style="font-size:13px;color:#cdbb93;line-height:1.5">魂魄第一次取得就永久收服並計入收藏，不需要消耗。魂魄只能在招魂師莫迪恩的祭壇由招魂與融合取得。</div></div>`
        for (const id in T.sets) { const S = T.sets[id], n = S.f.filter((f) => T.un.has(f)).length, ok = n >= S.f.length
            h += `<div class="cs csoul${ok ? ' ok' : ''}"><div class="ct"><b>${esc(S.name)}</b><em>${ok ? '✔ 完成' : n + '／' + S.f.length}</em><span>${bText(S.b)}</span></div><div class="ff">${S.f.map((f) => `<span class="${T.un.has(f) ? '' : 'lock'}" title="${esc(T.name(f))}">${T.ico(f)}</span>`).join('')}</div></div>` }
        return h
    }
    function rankHtml() {
        const p = C.st.pts | 0
        return '<div class="crl">' + D.ranks.map((r, i) => { const g = C.st.marks.includes(r.id)
            return `<div class="crw${g ? ' got' : ' lock'}">${medal(i)}<div><b>${esc(r.name)}</b><small>${g ? '✔ 已晉升' : `典藏點數 ${r.p}（還差 ${Math.max(0, r.p - p)}）`}</small></div><div class="rw">${r.rw.map(([k, n]) => ico(k, '', `<b>${n}</b>`)).join('')}</div></div>` }).join('')
            + `<div class="cnone" style="padding:10px">每登錄一件裝備就累積典藏點數：白 ${D.qp[0]}・綠 ${D.qp[1]}・藍 ${D.qp[2]}・紫 ${D.qp[3]}・紅 ${D.qp[4]}；需要強化的格子點數加倍（+4 以上 ×${D.em[1][1]}、+7 以上 ×${D.em[0][1]}）。<br>晉升獎勵${test() ? '在 Beta 站只記錄、不寄出' : '寄到信箱，每一階只有一次'}。</div></div>`
    }
    function detailHtml() {
        if (!C.sel) return `<div class="dl" style="margin:auto;text-align:center">點任何一格藏品<br>查看需要的裝備與取得方式<br><br><b style="color:#ffd766">發光的格子</b>＝${test() ? '測試裝備' : '背包'}裡有可以登錄的裝備</div>`
        const [sid, i] = C.sel, S = D.sets[sid], [k, need] = S.s[i], it = I(k), g = got(sid, i), col = E.RARITY[it.q | 0][1], cs = g == null ? cands(sid, i) : []
        let h = `<button class="wx dx" data-a="dx" aria-label="收起">✕</button><div class="dh">${ico(k, g != null ? 'got' : '', need ? `<em class="en">+${need}</em>` : '')}<div><b style="color:${col}">${esc(it.name)}${need ? ' +' + need + ' 以上' : ''}</b><small>${QN[it.q | 0]}色・典藏點數 ${slotPts(k, need)}・${esc(S.name)}</small></div></div>`
        if (g != null) return h + `<div class="dl"><b style="color:#a8e08e">✔ 已登錄</b>${g ? `（交出的是 +${g}）` : ''}<br>這件藏品已經永久收進典藏館。</div>`
        const src = E.src(k), buy = E.buy(k)
        h += `<div class="dl"><span>取得方式</span>${src.length ? src.map(([d, f, w]) => `${esc(d)}・${esc(f)}<small style="color:#9a8b6c">　${esc(w)}</small>`).join('<br>') : '目前沒有副本掉落'}${buy ? `<br>裝備商人班洛　◉ ${(+buy).toLocaleString()}` : ''}${need ? `<br>取得後到鐵匠葛倫那裡強化到 <b>+${need}</b>` : ''}</div>`
        h += `<div class="dl"><span>${test() ? 'Beta 測試裝備' : '背包'}裡的這件裝備</span></div>`
        if (!cs.length) h += `<div class="dl" style="color:#9a8b6c">${test() ? '沒有。按上面的「領取測試裝備」。' : '沒有。穿在身上或放在倉庫的要先拿到背包。'}</div>`
        else {
            if (!cs.some((c) => c.u === C.pick && c.ok)) C.pick = (cs.find((c) => c.ok) || {}).u || 0
            h += cs.slice(0, 6).map((c) => `<button class="cc${c.u === C.pick ? ' on' : ''}${c.ok ? '' : ' no'}" data-c="${c.u}"${c.ok ? '' : ' disabled'}>${ico(k, '', c.e ? `<em class="en">+${c.e}</em>` : '')}<span><b>${esc(it.name)}${c.e ? ' +' + c.e : ''}</b><br><small>${c.why === 'low' ? `強化不足（需要 +${need}）` : c.why === 'locked' ? '🔒 已上鎖，先到背包解鎖' : c.e > need ? `超過需要的等級（+${need}）` : '可以登錄'}</small></span></button>`).join('') + (cs.length > 6 ? `<div class="dl" style="color:#9a8b6c">…還有 ${cs.length - 6} 件</div>` : '')
        }
        h += `<div class="cmsg${C.warn ? ' warn' : ''}">${esc(C.msg)}</div><button class="btn go" data-a="reg"${C.pick && !C.busy ? '' : ' disabled'}>${C.busy ? '登錄中…' : '登錄到典藏館'}</button>`
        return h
    }
    function confirmHtml() {
        const { sid, i, c } = C.cf, [k, need] = D.sets[sid].s[i], it = I(k), over = c.e > need, rare = (it.q | 0) >= 3, left = Math.max(0, Math.ceil((C.cfT - Date.now()) / 1000))
        return `<div class="cf"><div><h3>登錄藏品</h3><div class="it">${ico(k, '', c.e ? `<em class="en">+${c.e}</em>` : '')}<b style="color:${E.RARITY[it.q | 0][1]}">${esc(it.name)}${c.e ? ' +' + c.e : ''}</b><span class="ar">➜</span>${medal(rankI())}</div>`
            + `<p>這件裝備會<b style="color:#ffb4a0">永久交給典藏館</b>，登錄之後<b style="color:#ffb4a0">不能取回</b>。</p>`
            + (over ? `<p class="w">這件已經強化到 +${c.e}，這一格只需要 +${need}。<br>多出來的強化不會退還。</p>` : '') + (rare && !over ? `<p class="w">這是${QN[it.q | 0]}色裝備，請確認不再需要它。</p>` : '')
            + (test() ? '<p style="color:#a8d4f0">Beta 站：只消耗測試裝備，不會動到你的背包。</p>' : '')
            + `<div class="bs"><button class="btn" data-a="cfno">取消</button><button class="btn" data-a="cfok"${left ? ' disabled' : ''}>${left ? `確認（${left}）` : '確認登錄'}</button></div></div></div>`
    }
    function render() {
        if (!C.w || !on()) return
        const win = C.w.firstChild, ls = win.querySelector('.cls'); if (ls) C.sc[C.view + C.vol] = ls.scrollTop
        const soul = C.vol === 'soul', rank = C.view === 'rank'
        win.innerHTML = `<div class="wtitle"><span>典藏錄</span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div>${headHtml()}`
            + (test() ? `<div class="ctest">🧪 Beta 站：只消耗「測試裝備」，不會動到背包；進度和正式站分開。${C.st.kit && !soul && !rank ? `<button class="fbtn" data-a="kit"${C.busy ? ' disabled' : ''}>領取這一冊的測試裝備</button>` : ''}<span>手上 ${(C.st.tg || []).length} 件</span></div>` : '')
            + `<div class="cmain"><div class="cvs">${volsHtml()}</div><div class="cmid">`
            + (rank ? `<div class="cft"><button class="fbtn" data-a="back">◀ 回到藏品</button><b style="color:#ffe9b0;letter-spacing:3px">典藏階級</b></div><div class="cls">${rankHtml()}</div>`
                : soul ? `<div class="cls">${soulHtml()}</div>`
                : `<div class="cft">${[['all', '全部'], ['rdy', '可登錄'], ['todo', '未完成']].map(([f, n]) => `<button class="fbtn${C.flt === f ? ' on' : ''}" data-f="${f}">${n}</button>`).join('')}<input type="search" placeholder="搜尋藏品或裝備" value="${esc(C.q)}" maxlength="12" aria-label="搜尋"></div><div class="cls">${setsHtml()}</div>`)
            + `</div><div class="cdt${C.sel && !soul && !rank ? ' open' : ''}">${soul || rank ? '<div class="dl" style="margin:auto;text-align:center">' + (rank ? '登錄藏品累積典藏點數<br>就能晉升階級' : '魂魄收藏<br>由招魂系統提供') + '</div>' : detailHtml()}</div></div>`
            + (C.cf ? confirmHtml() : '') + (C.up ? upHtml() : '')
        const l2 = win.querySelector('.cls'); if (l2) l2.scrollTop = C.sc[C.view + C.vol] || 0
        const inp = win.querySelector('.cft input'); if (inp) inp.oninput = () => { C.q = inp.value; const l = win.querySelector('.cls'); if (l) l.innerHTML = setsHtml() }
        C.fx = null
    }
    const upHtml = () => { const i = D.ranks.findIndex((r) => r.id === C.up), r = D.ranks[i]; return `<div class="cup" data-a="upx"><h3>典藏階級晉升</h3>${medal(i)}<b>${esc(r.name)}</b><p>${test() ? 'Beta 站只記錄階級，不寄出獎勵' : `館方的謝禮已經寄到信箱：${esc(rwText(r))}`}</p><p style="color:#9a8b6c">點一下繼續</p></div>` }
    const say = (t, warn) => { C.msg = t || ''; C.warn = !!warn }
    function apply(r) { if (!r || !C.st) return; for (const k of ['got', 'pts', 'marks', 'tg']) if (k in r) C.st[k] = r[k] }
    function cfTick() { if (!C.cf || !C.w) return; if (Date.now() < C.cfT) { setTimeout(cfTick, 250) } const b = C.w.querySelector('[data-a="cfok"]'); if (b) { const left = Math.max(0, Math.ceil((C.cfT - Date.now()) / 1000)); b.disabled = !!left; b.textContent = left ? `確認（${left}）` : '確認登錄' } }
    function ask() {
        if (!C.sel || C.busy) return; const [sid, i] = C.sel, c = cands(sid, i).find((x) => x.u === C.pick && x.ok); if (!c) return
        const [k, need] = D.sets[sid].s[i]; C.cf = { sid, i, c }; C.cfT = c.e > need || (I(k).q | 0) >= 3 ? Date.now() + 1500 : 0 // 稀有或強化過頭的：確認鍵晚 1.5 秒才能按，避免連點
        render(); if (C.cfT) setTimeout(cfTick, 250); E.tone(520, 0.06, 'triangle', 0.05)
    }
    async function reg() {
        if (!C.cf || C.busy || Date.now() < C.cfT) return
        const { sid, i, c } = C.cf; C.cf = null; C.busy = true; say(''); render(); let r = null
        try { r = test() ? await E.rpc('codex_reg', { p_sid: sid, p_i: i, p_u: c.u, p_rev: 0 }) : await E.townRpc('codex_reg', { p_sid: sid, p_i: i, p_u: c.u }) } catch (e) { r = { ok: false, reason: E.noFn(e) ? 'old' : 'net' } }
        C.busy = false
        if (r && r.ok) {
            apply(r); C.fx = [sid, i, r.done]; C.pick = 0
            E.tone(660, 0.07, 'triangle', 0.06); E.tone(990, 0.12, 'triangle', 0.06, 0, 0.07)
            if (!r.done) E.changed() // 收藏提示跟著更新（完成一組時下面會再通知一次能力變動）
            if (r.done) { say(`「${D.sets[sid].name}」完成：${bText(D.sets[sid].b)}`); E.tone(784, 0.12, 'triangle', 0.07, 0, 0.18); E.tone(1047, 0.16, 'triangle', 0.07, 0, 0.3); E.tone(1568, 0.4, 'triangle', 0.06, 0, 0.44); E.changed() }
            else say('登錄完成，典藏點數 +' + slotPts(c.k, D.sets[sid].s[i][1]))
            if (r.up && r.up.length) { C.up = r.up[r.up.length - 1]; if (!test() && E.mailPoll) try { E.mailPoll() } catch (_) { } }
            // 同一組還有可以登錄的格子就直接跳到下一格，不用一格一格回頭點
            const nx = D.sets[sid].s.findIndex((_, j) => canReg(sid, j)); if (nx >= 0) C.sel = [sid, nx]
        } else {
            const why = (r && r.reason) || 'net'; say(WHY[why] || WHY.net, true); E.tone(180, 0.2, 'square', 0.05)
            if (why === 'have') { apply(r); E.changed() } if (why === 'off' || why === 'old') { await sync(true); if (!on()) return close() }
        }
        hud(); render()
    }
    async function kit() {
        if (C.busy || !test()) return; C.busy = true; render(); let r = null
        try { r = await E.rpc('codex_kit', { p_vol: C.vol }) } catch (e) { r = { ok: false, reason: 'net' } }
        C.busy = false
        if (r && r.ok) { C.st.tg = r.tg; C.flt = 'rdy'; say(`拿到 ${r.add} 件測試裝備`); E.tone(784, 0.1, 'triangle', 0.05) } else say(WHY[(r && r.reason)] || WHY.net, true)
        render()
    }
    function close() { if (!C.w) return; C.w.remove(); C.w = null; C.cf = null; C.up = null; window.removeEventListener('keydown', key, true) }
    const key = (e) => { if (e.code !== 'Escape') return; e.stopPropagation(); e.preventDefault(); if (C.up) { C.up = null; render() } else if (C.cf) { C.cf = null; render() } else if (C.view === 'rank') { C.view = 'sets'; render() } else if (C.sel && C.w.querySelector('.cdt.open') && getComputedStyle(C.w.querySelector('.cdt .dx')).display !== 'none') { C.sel = null; render() } else close() }
    function click(e) {
        if (e.target === C.w) return close()
        const q = (s) => e.target.closest(s); let b
        if ((b = q('[data-a]'))) { const a = b.dataset.a
            if (a === 'x') return close(); if (a === 'upx') { C.up = null; return render() } if (a === 'cfno') { C.cf = null; return render() } if (a === 'cfok') return reg()
            if (a === 'reg') return ask(); if (a === 'kit') return kit(); if (a === 'dx') { C.sel = null; return render() }
            if (a === 'rank') { C.view = C.view === 'rank' ? 'sets' : 'rank'; C.sel = null; E.tone(760, 0.05, 'triangle', 0.04); return render() } if (a === 'back') { C.view = 'sets'; return render() } return }
        if (C.cf || C.up) return
        if ((b = q('[data-v]'))) { C.vol = b.dataset.v; C.view = 'sets'; C.sel = null; say(''); E.tone(760, 0.05, 'triangle', 0.04); return render() }
        if ((b = q('[data-f]'))) { C.flt = b.dataset.f; E.tone(760, 0.05, 'triangle', 0.04); return render() }
        if ((b = q('[data-s]'))) { const [sid, i] = b.dataset.s.split(':'); C.sel = [sid, +i]; C.pick = 0; say(''); E.tone(820, 0.05, 'sine', 0.04); return render() }
        if ((b = q('[data-c]'))) { if (b.disabled) return; C.pick = +b.dataset.c; return render() }
    }
    async function open(vol) {
        if (C.w) return close()
        if (!on()) { E.gearToast(C.off || !E.acct() ? WHY.off : WHY.offline, true); if (!C.off) sync(true); return }
        css(); E.hideTip(); if (E.joyStop) E.joyStop(); say(''); C.cf = null; C.up = null; C.sel = null; C.view = 'sets'
        if (vol && VOLS.some((v) => v.id === vol)) C.vol = vol
        else if (!C.vol || C.vol === 'soul') C.vol = (D.vols.find((v) => volReady(v.id) > 0) || D.vols.find((v) => setsOf(v.id).some((s) => !setDone(s))) || D.vols[0]).id // 先翻到有東西可以登錄的那一冊
        const w = document.createElement('div'); w.id = 'cxW'; w.innerHTML = '<div class="win cx"></div>'; C.w = w; document.body.appendChild(w)
        w.addEventListener('click', click); window.addEventListener('keydown', key, true); render(); E.tone(660, 0.08, 'triangle', 0.05)
        if (Date.now() - C.at > 5000) { await sync(true); if (C.w) { if (on()) render(); else close() } }
    }
    // 進村莊讀一次；資料庫還沒有這組函式＝整個關閉（入口不出現）
    async function sync(force) {
        if (C.busy || C.off || !E.acct() || (C.st && !force)) return
        try {
            const r = await E.rpc('codex_state', {}); if (!r || !r.ok) throw new Error('net')
            const was = on(); C.st = r.on ? { ...r, got: r.got || {}, marks: r.marks || [], tg: r.tg || [] } : { on: false }; C.at = Date.now()
            if (was !== on() || on()) E.changed()
        } catch (e) { if (E.noFn(e)) { C.off = true; C.st = { on: false } } }
        hud()
    }
    function hud() { } // 入口是村莊裡的典藏官（NPC 頭上的提示由 game.js 依 ready() 顯示）
    function town() { if (!C.st || Date.now() - C.at > 300000) sync(true) }
    return { C, D, mark, need, open, close, sync, town, bonus, on, test, ready: () => on() && anyReady(), isOpen: () => !!C.w, rankName: () => { const i = rankI(); return i < 0 ? '' : D.ranks[i].name } }
}
