// 鑽石轉移手續費的定案規格（創辦人 2026-12-29）：收款方負擔 5%、無條件進位；擺攤、交易、贈送同一套；純物品免費。用戶端顯示要和伺服器結算完全相同。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db } = await boot(); let n = 0, bad = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, c || x === undefined ? '' : JSON.stringify(x).slice(0, 500)) }
const rd = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n'), src = rd('src/game.js'), split = new Function(src.match(/^function feeSplit\(.*$/m)[0] + ';return feeSplit')()
const get = async () => Object.fromEntries((await db.query(`select k, v from public.game_config where k in ('stall', 'trade')`)).rows.map((r) => [r.k, r.v])), right = (c) => c.fee === 5 && c.fee_by === 'seller' && c.fee_round === 'ceil'
let c = await get(); ok(right(c.stall) && right(c.trade), '全新安裝：擺攤與交易都是收款方 5%、無條件進位', c)
await db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do nothing`)
await db.query(`update public.game_config set v = v || '{"fee":10,"fee_by":"buyer","fee_round":"floor"}' where k in ('stall', 'trade')`)
for (let i = 0; i < 2; i++) await db.exec(rd('supabase/launch/cfg-d.sql')); c = await get(); ok(right(c.stall) && right(c.trade), '既有資料庫：不論之前調成什麼，套用 cfg-d 後都對齊定案（重複套用相同）', [c.stall.fee_by, c.trade])
ok(c.trade.on.prod === 'off', '套用後交易仍然沒有對外開放')
const S = Object.fromEntries((await db.query(`select n, public._xfer_split(n, $1) s from (select generate_series(1, 3000) n union all select unnest(array[9999, 10000, 10001, 99999, 1234567, 9999999])) z`, [c.trade])).rows.map((r) => [r.n, r.s])), diff = Object.entries(S).filter(([k, s]) => { const m = split(+k, c.trade); return m.pay !== +s.pay || m.fee !== +s.fee || m.net !== +s.net })
ok(!diff.length, `用戶端顯示＝伺服器結算：${Object.keys(S).length} 種金額`, diff.slice(0, 5))
ok(Object.entries(S).every(([k, s]) => +s.pay === +k && +s.fee === Math.ceil(+k * 5 / 100 - 1e-9) && +s.pay === +s.fee + +s.net && +s.net >= 0), '付款方付的就是標價；手續費無條件進位；付出＝手續費＋實收')
ok([[2, 1, 1], [20, 1, 19], [21, 2, 19], [100, 5, 95], [101, 6, 95]].every(([k, f, m]) => +S[k].fee === f && +S[k].net === m), '例：2→收 1 得 1、20→收 1 得 19、21→收 2 得 19、101→收 6 得 95')
const z = (await db.query(`select public._xfer_split(0, $1) s`, [c.trade])).rows[0].s; ok(+z.fee === 0 && +z.net === 0, '沒有鑽石（純物品交換或贈送）：不收手續費', z)
console.log(`${n - bad}／${n} 通過`); process.exit(bad ? 1 : 0)
