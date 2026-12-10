// v1.13.0 Beta 測試裝備清除演練（PGlite）：supabase/gear-beta-audit-readonly.sql 與 gear-beta-purge.sql。
//   測試帳號的新裝備（背包、裝備欄、暫存箱、倉庫、存檔備份、未領信件、未結算場次與盤面）全部拿掉並備份；
//   舊裝備、金幣、強化石、其他附件、一般玩家的存檔一個字都不動；重複執行不重複；擺攤中有新裝備時整筆中止；清除後舊畫面寫不回去。
//   node tools/test-gear-purge.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
import { execSync } from 'node:child_process'
const pre = (p) => execSync('git show 7b1e227:' + p, { maxBuffer: 1 << 26 }).toString() // 發布前：正式 loot v19、測試 loot_beta v20（新裝備賣價 0）
const { db, rpc, user } = await boot({ sql: [read('supabase/schema.sql'), pre('supabase/loot.sql'), pre('supabase/loot-beta.sql')] })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const call = async (u, fn, a = {}, ch = 'beta.146.1') => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const getSave = async (u) => one(`select data, rev from public.saves where user_id = $1`, [u])
const A = await user('a@x'), T = await user('t@x')
const base = () => ({ ep: 1, gold: 777, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 900, gift: {}, meta: {}, name: '勇者', cls: 'knight' })
for (const u of [A, T]) { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: base(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
const st = (u, n) => ({ k: 'stone', u, n })
const dT = base(); dT.bag[0] = { k: 'g_body2a', u: 501, e: 5 }; dT.bag[1] = { k: 'g_sword2', u: 502, e: 3 }; dT.bag[2] = st(503, 40); dT.bag[5] = { k: 'c_neck4', u: 504 }
dT.eq = { weapon: { k: 'g_sword2', u: 505, e: 7 }, hand: { k: 'g_hand4', u: 506, e: 2 }, ring: { k: 'g_ring2', u: 507 } }
dT.box = [{ k: 'c_legs3', u: 508 }, { k: 'c_head2', u: 509 }]; dT.wh = [{ k: 'g_foot2', u: 510 }, { k: 'w_belt2', u: 511 }, st(512, 99)]
const dA = base(); dA.bag[0] = { k: 'g_sword4', u: 601, e: 9 }; dA.eq = { body: { k: 'c_body2k', u: 602 } }; dA.wh = [{ k: 'g_neck2', u: 603 }]
await db.query(`update public.saves set data = $2 where user_id = $1`, [T, dT]); await db.query(`update public.saves set data = $2 where user_id = $1`, [A, dA])
await db.query(`insert into public.save_backups (user_id, data, rev, reason) values ($1, $2, 1, 'test')`, [T, dT])
await db.query(`insert into public.mails (user_id, sender, title, items) values ($1, 'gm', 'm', $2), ($1, 'gm', 'm2', $3), ($1, 'gm', 'claimed', $2)`, [T, JSON.stringify([{ k: 'g_body2s', n: 1 }, { k: 'stone', n: 10 }]), JSON.stringify([{ k: 'g_sword2', n: 1 }])])
await db.query(`update public.mails set claimed_at = now() where title = 'claimed'`)
const board = [['g_hand4', 1, 2], ['stone', 3, 40], ['g_sword3', 1, 5]]
await db.query(`insert into public.runs (user_id, dungeon, diff, loot, board) values ($1, 'goblin', 2, $2, $3), ($1, 'goblin', 2, $4, null)`, [T, JSON.stringify([['g_legs3', 1, 0], ['g_ring3', 1, 0], ['g_hand4', 1, 2]]), JSON.stringify(board), JSON.stringify([['g_sword2', 1, 0]])])
const sA0 = await getSave(A), sT0 = await getSave(T)
// 盤點（唯讀）
const aud = (await db.query(read('supabase/gear-beta-audit-readonly.sql'))).rows
const H = (loc) => aud.filter((r) => r.sec === 'holdings' && r.loc === loc).reduce((a, r) => a + +r.n, 0)
ok(H('bag') === 2 && H('eq') === 1 && H('box') === 1 && H('wh') === 1 && H('backup') === 5 && H('mail') === 1 && H('run') === 2 && H('board') === 1, '盤點：各位置的新裝備件數正確', aud)
ok(aud.filter((r) => r.sec === 'holdings').every((r) => r.role === 'tester'), '盤點：持有者都是測試帳號（一般玩家 0）')
ok((await one(`select count(*)::int c from public.saves where user_id = $1`, [A])).c === 1 && JSON.stringify((await getSave(A)).data) === JSON.stringify(sA0.data), '盤點是唯讀的')
// 擺攤中有新裝備 → 中止
await db.query(`insert into public.stalls (env, user_id, name, x, y, expires_at, left_n) values ('beta', $1, 's', 0, 0, now() + interval '1 day', 1)`, [T])
await db.query(`insert into public.stall_items (stall_id, env, seller, k, u, price) values ((select max(id) from public.stalls), 'beta', $1, 'g_head2', 999, 10)`, [T])
let err = null; try { await db.exec(read('supabase/gear-beta-purge.sql')) } catch (e) { err = e.message; await db.exec('rollback') }
ok(err && /擺攤中有測試裝備/.test(err) && JSON.stringify((await getSave(T)).data) === JSON.stringify(sT0.data), '擺攤中有新裝備：整筆中止、什麼都沒改', err)
await db.query(`update public.stall_items set state = 'back' where k = 'g_head2'`)
// 清除（兩次）
await db.exec(read('supabase/gear-beta-purge.sql')); await db.exec(read('supabase/gear-beta-purge.sql'))
const sT = await getSave(T), sA = await getSave(A), NEW = new Set(globalThis.OL_LOOT.GEAR_NEW)
const all = (d) => [...d.bag.filter(Boolean), ...Object.values(d.eq), ...d.box, ...d.wh]
ok(!all(sT.data).some((o) => NEW.has(o.k)), '測試帳號：背包、裝備欄、暫存箱、倉庫都沒有新裝備了')
ok(JSON.stringify(all(sT.data).map((o) => o.u).sort()) === JSON.stringify([502, 503, 505, 507, 509, 511, 512]), '測試帳號：舊裝備與強化石（含強化等級）全部留著', all(sT.data))
ok(sT.data.bag.length === dT.bag.length && sT.data.bag[1].e === 3 && sT.data.eq.weapon.e === 7 && sT.data.gold === 777 && sT.data.wh[1].n === 99, '測試帳號：背包格數、強化等級、金幣、堆疊數量不變')
ok(sT.rev === sT0.rev + 1, '測試帳號：存檔版本 +1（只加一次）', [sT0.rev, sT.rev])
ok(JSON.stringify(sA.data) === JSON.stringify(sA0.data) && sA.rev === sA0.rev, '一般玩家：存檔一個字都沒動（含紅裝、倉庫）')
const bk = (await one(`select data from public.save_backups where user_id = $1`, [T])).data
ok(!all(bk).some((o) => NEW.has(o.k)) && all(bk).length === 7, '存檔備份：新裝備拿掉，其他保留（備份還原帶不回來）')
const ms = (await db.query(`select title, items from public.mails where user_id = $1 order by id`, [T])).rows
ok(JSON.stringify(ms.map((m) => m.items)) === JSON.stringify([[{ k: 'stone', n: 10 }], [{ k: 'g_sword2', n: 1 }], [{ k: 'g_body2s', n: 1 }, { k: 'stone', n: 10 }]]), '信件：未領取的只拿掉新裝備附件；已領取的歷史信件不動', ms)
const rs = (await db.query(`select loot, board from public.runs where user_id = $1 order by started_at, id`, [T])).rows
const r1 = rs.find((r) => r.board), r2 = rs.find((r) => !r.board)
ok(JSON.stringify(r1.loot) === JSON.stringify([['g_ring3', 1, 0]]) && JSON.stringify(r1.board) === JSON.stringify([['stone', 1, 2], ['stone', 3, 40], ['g_sword3', 1, 5]]) && JSON.stringify(r2.loot) === JSON.stringify([['g_sword2', 1, 0]]), '未結算場次：戰利品拿掉新裝備；盤面的新裝備格改成強化石、機率不變', rs)
const bak = (await db.query(`select loc, count(*)::int n from public.bak_v1130_testgear group by loc order by loc`)).rows
ok(JSON.stringify(bak) === JSON.stringify([{ loc: 'backup', n: 5 }, { loc: 'board', n: 1 }, { loc: 'mail', n: 1 }, { loc: 'run', n: 2 }, { loc: 'save', n: 5 }]), '備份表：每件都留了完整內容（重複執行不重複）', bak)
ok((await one(`select count(*)::int c from public.asset_log where ev = 'gone' and user_id = $1 and ref ->> 'why' like 'v1.13.0%'`, [T])).c === 5, '資產紀錄：存檔裡拿掉的 5 件各記一筆 gone')
// 清除後：舊畫面用舊版本存檔 → stale；新版本但把裝備放回背包 → 伺服器不收
let r = await call(T, 'save_put', { p_data: dT, p_rev: sT0.rev }); ok(r.ok === false || r._err || (await getSave(T)).rev === sT.rev, '舊畫面（舊版本）存檔：被當成過期，寫不回去', r)
const dBack = JSON.parse(JSON.stringify(sT.data)); dBack.bag[0] = { k: 'g_body2a', u: 501, e: 5 }
r = await call(T, 'save_put', { p_data: dBack, p_rev: sT.rev }); const s2 = await getSave(T)
ok(!all(s2.data).some((o) => NEW.has(o.k)), '新版本存檔偷塞回新裝備：伺服器不收', [r, s2.data.bag[0]])
const aud2 = (await db.query(read('supabase/gear-beta-audit-readonly.sql'))).rows.filter((x) => x.sec === 'holdings')
ok(!aud2.length, '清除後再盤點：所有位置都是 0', aud2)
// 發布後（loot 有 gn）再執行清除：一律不動（新裝備已是玩家的合法資產）
await db.query(`update public.game_config set v = v || jsonb_build_object('gn', (select v -> 'gn' from public.game_config where k = 'loot_beta')) where k = 'loot'`)
const dP = JSON.parse(JSON.stringify((await getSave(A)).data)); dP.bag[3] = { k: 'g_body2a', u: 777 }; await db.query(`update public.saves set data = $2 where user_id = $1`, [A, dP])
const nb0 = (await one(`select count(*)::int c from public.bak_v1130_testgear`)).c
await db.exec(read('supabase/gear-beta-purge.sql'))
ok((await getSave(A)).data.bag[3].k === 'g_body2a' && (await one(`select count(*)::int c from public.bak_v1130_testgear`)).c === nb0, '發布後重複執行清除：自動跳過，玩家的新裝備不受影響')
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
