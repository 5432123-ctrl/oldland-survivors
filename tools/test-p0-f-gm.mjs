// 營運管理的「活動」分頁：每週活躍彙總、個別玩家、村莊小瑪莉統計都讀得到並顯示正確（本機資料庫＋無頭瀏覽器）
//   node tools/test-p0-f-gm.mjs [截圖資料夾]　　埠：54456～54458
import fs from 'node:fs'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const O = process.argv[2] || ''
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fails++; console.log((c ? '✓ ' : '✗ ') + m, c || x === undefined ? '' : JSON.stringify(x).slice(0, 900)) }
const { c, until, kill } = await boot({ ports: { db: 54456, web: 54457, cdp: 54458 }, limit: 300000, name: '管理測試' })
const ev = (s) => evaluate(c, `(0, eval)(${JSON.stringify(s)})`), sql = async (q) => { const r = await fetch('http://localhost:54456/__sql', { method: 'POST', body: JSON.stringify({ q }) }); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j }
const shot = async (f) => { if (!O) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${O}/gm-${f}.png`, Buffer.from(r.data, 'base64')) }
try {
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  const U = (await sql('select user_id from public.saves limit 1'))[0].user_id
  await sql(`update public.game_config set v = v || jsonb_build_object('on', '{"prod":"all","beta":"tester"}'::jsonb, 'from', jsonb_build_object('prod', to_char(public._act_wk(), 'YYYY-MM-DD'), 'beta', '2026-12-28')) where k = 'act'`)
  for (let i = 0; i < 5; i++) await sql(`select public._act('${U}', 'prod', 'sign', 'g${i}', '{}')`)
  await sql(`select public._act('${U}', 'prod', 'raid', 'r:g', '{"win":true,"part":true,"n":4}')`)
  await sql(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"pool":[{"k":"dia","n":400,"p":0.0005},{"k":"dia","n":100,"p":0.005},{"k":"dia","n":30,"p":0.02},{"k":"dia","n":10,"p":0.12},{"k":"dia","n":5,"p":0.30},{"k":"gold","n":5000,"p":0.15},{"k":"none","p":0.4045}]}' where k = 'vwheel'`)
  await sql(`update public.saves set data = data || '{"gold":900000}' where user_id = '${U}'`)
  for (let i = 0; i < 6; i++) { const rev = (await sql(`select rev from public.saves where user_id = '${U}'`))[0].rev; { const r = await ev(`OLAccount.rpc('vw_spin', { p_n: 10, p_rev: ${rev}, p_key: 'gmtest-000${i}' }).then((r) => ({ ok: r.ok, reason: r.reason }), (e) => ({ e: e.message }))`); ok(r.ok, '轉 10 次 #' + (i + 1), r) } }
  await sql(`update public.profiles set role = 'gm' where id = '${U}'`)
  await ev(`(async () => { window.__box = document.createElement('div'); document.body.innerHTML = ''; document.body.style.overflow = 'auto'; document.body.appendChild(__box); __box.id = 'infoBody'; __box.style.cssText = 'padding:14px;height:900px;overflow:auto;background:#1b1712;color:#eee';
    const load = (s) => new Promise((r) => { const e = document.createElement('script'); e.src = s; e.onload = r; document.head.appendChild(e) }); await load('src/gm-ops.js');
    const add = (p, t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x) e.textContent = x; p.appendChild(e); return e }, st = {}, G = window.OLLoot || {};
    window.__tab = (t) => { __box.innerHTML = ''; OL_GMO.shell(__box, { tab: t, host: 'web', add, stop: (e) => e, rpc: OLAccount.rpc, note: () => {}, st, items: G.ITEMS || {}, rarity: G.RARITY || [], roles: {}, me: '${U}', dungeons: [], go: (x) => __tab(x) }) } })()`)
  const text = async (t) => { await until(`document.querySelectorAll('.gmx .gmchk').length > 1`); const x = (await ev(`document.querySelector('.gmx').innerText`)).replace(/\s+/g, ' '); await shot(t); return x }
  await ev(`__tab('vwheel')`); let x = await text('vwheel'); ok(/7 格・單次期望 4 鑽/.test(x) && /60 次・1 人/.test(x) && /投入 600,000/.test(x) && /各格實際與理論/.test(x), '村莊小瑪莉：獎池、次數、金幣投入、各格實際與理論', x)
  await sql(`update public.profiles set role = 'player' where id = '${U}'`); const G2 = (await sql(`select public._act_wk()::text w`))[0].w
  await sql(`insert into public.asset_flags(user_id, kind, sev, detail) values ('${U}', 'act_speed', 1, '{"pt":70}')`)
  const A = (await sql(`select count(*)::int c from public.act_week where user_id = '${U}' and pts = 50`))[0].c; await sql(`update public.profiles set role = 'gm' where id = '${U}'`)
  await ev(`__tab('act')`); x = await text('act'); ok(A === 1 && x.includes(G2 + ' 起的一週') && /25 點 200/.test(x) && /100 點 800/.test(x) && /另有測試／GM 1/.test(x) && /短時間大量得分/.test(x), '每週活躍：週期、四個階段、GM 自己不算進玩家人數、異常標記', x)
  await ev(`document.querySelector('.gmtbl .gmpk').click()`); await sleep(500); x = await text('user'); ok(/管理測試：最近 8 週/.test(x) && /raid4 25/.test(x) && /sign 25/.test(x) && /最近得分/.test(x), '個別玩家：各週進度與得分紀錄', x)
} catch (e) { ok(false, e.message) } finally { await Promise.race([c.send('Browser.close').catch(() => {}), sleep(3000)]); kill(); await sleep(500) } // 用瀏覽器自己的關閉指令：只停父行程會留下佔著埠的 Chrome
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
