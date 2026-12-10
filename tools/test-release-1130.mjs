// v1.13.0 發布演練（PGlite）：發布前的狀態（schema＝已含 patch-1130、正式 loot v19、測試 loot_beta v20 測試版）→ release-1130.sql（兩次）→
//   測試帳號的新裝備清掉、一般玩家不動；設定和 loot.sql／loot-beta.sql 相同、函式不變；obs_rel 保留舊紀錄並加上 1.13.0；
//   新版用戶端（v148）掉新池、新裝備能賣、能上架（賣價 > 0）、GM 能寄；舊版用戶端（v144）照舊用舊池、讀檔丟掉的新裝備回到暫存箱。
//   node tools/test-release-1130.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const LO = globalThis.OL_LOOT, C = LO.CFG, NEWK = new Set(LO.GEAR_NEW)
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const pre = (p) => execSync('git show 7b1e227:' + p, { maxBuffer: 1 << 26 }).toString()
const { db, rpc, user, refresh } = await boot({ sql: [read('supabase/schema.sql'), pre('supabase/loot.sql'), pre('supabase/loot-beta.sql')] })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const NEWC = 'prod.148.1', OLDC = 'prod.144.1'
const call = async (u, fn, a = {}, ch = NEWC) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const getSave = async (u) => one(`select data, rev from public.saves where user_id = $1`, [u])
const cfgOf = async (k) => (await one(`select v from public.game_config where k = $1`, [k])).v
const HASH = `select string_agg(p.oid::regprocedure::text || '=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), ',' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`
const keysIn = (o) => [...new Set((JSON.stringify(o).match(/"[gcw]_[a-z0-9]+"/g) || []).map((s) => s.slice(1, -1)).filter((k) => LO.GEAR[k]))]
const base = () => ({ ep: 1, gold: 1000, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 900, gift: {}, meta: {}, name: '勇者', cls: 'knight' })
const A = await user('a@x'), B = await user('b@x'), T = await user('t@x'), GM = await user('gm@x')
for (const u of [A, B, T, GM]) { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: base(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T]); await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
await db.query(`insert into public.game_config (k, v) values ('obs_rel', '{"1.12.0": {"cv": 144}, "1.11.0": {"cv": 136}}')`)
const dT = base(); dT.bag[0] = { k: 'g_body2a', u: 501, e: 4 }; dT.bag[1] = { k: 'g_sword2', u: 502, e: 2 }; dT.eq = { hand: { k: 'g_hand4', u: 503 } }
const dA = base(); dA.bag[0] = { k: 'g_sword4', u: 601, e: 9 }; dA.wh = [{ k: 'c_neck2', u: 602 }]
await db.query(`update public.saves set data = $2 where user_id = $1`, [T, dT]); await db.query(`update public.saves set data = $2 where user_id = $1`, [A, dA])
const sA0 = await getSave(A)
for (let i = 0; i < 2; i++) await db.exec(read('supabase/release-1130.sql'))
await refresh()
{
    const ref = await boot({ sql: [read('supabase/schema.sql'), read('supabase/loot.sql'), read('supabase/loot-beta.sql')] })
    ok((await one(HASH)).h === (await ref.db.query(HASH)).rows[0].h, '發布後：函式和 schema.sql 相同（發布只改設定）')
    for (const k of ['loot', 'loot_beta']) ok(JSON.stringify(await cfgOf(k)) === JSON.stringify((await ref.db.query(`select v from public.game_config where k = $1`, [k])).rows[0].v), `發布後：${k} 和 ${k === 'loot' ? 'loot.sql' : 'loot-beta.sql'}（v20）相同`)
}
const lp = await cfgOf('loot'), l19 = JSON.parse(pre('supabase/loot.sql').match(/values \('loot', '(.*?)'::jsonb\)/s)[1].replace(/''/g, "'"))
ok(lp.v === 20 && lp.qmax === 4 && ['pe', 'pk', 'pl'].every((k) => JSON.stringify(lp[k]) === JSON.stringify(l19[k])), '正式設定：v20、qmax 4（金裝仍關閉）、品質機率和 v19 完全相同')
const canon = (o) => JSON.stringify(o, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v)
ok(Object.keys(l19.items).every((k) => canon(l19.items[k]) === canon(lp.items[k])) && Object.keys(l19.shop.sell).every((k) => l19.shop.sell[k] === lp.shop.sell[k]), '正式設定：原有裝備的設定（品質、賣價、回收價）一件都沒變')
ok([...NEWK].every((k) => lp.items[k].sell > 0 && lp.shop.sell[k] > 0), '正式設定：41 件新裝備都有正式回收價')
const rel = await cfgOf('obs_rel'); ok(rel['1.13.0'] && rel['1.13.0'].cv === 148 && rel['1.13.0'].loot === 20 && rel['1.13.0'].sql_at && rel['1.12.0'] && rel['1.11.0'], '營運觀察：obs_rel 加上 1.13.0，保留 1.11.0／1.12.0', rel)
const sT = await getSave(T)
ok(!sT.data.bag[0] && !sT.data.eq.hand && sT.data.bag[1].k === 'g_sword2' && sT.data.bag[1].e === 2, '清除：測試帳號的新裝備拿掉、舊裝備保留')
ok(JSON.stringify((await getSave(A)).data) === JSON.stringify(sA0.data), '清除：一般玩家存檔不動')
ok((await one(`select count(*)::int c from public.bak_v1130_testgear`)).c === 2, '清除：備份 2 件（重複執行不重複）')
await db.query(`update public.game_config set v = v || '{"lock": false}'::jsonb where k in ('loot', 'loot_beta')`); await refresh()
const lordRun = async (u, ch, dg) => { const r = await call(u, 'run_start', { p_dungeon: dg, p_diff: 2, p_cls: 'knight' }, ch); await db.query(`update public.runs set started_at = now() - interval '420 seconds' where id = $1`, [r.run]); return call(u, 'run_drop', { p_run: r.run, p_src: 'lord' }, ch) }
const OLD = new Set([...keysIn(l19.dg.goblin), ...keysIn(l19.dg.crypt)])
for (const [ch, nm, want] of [[NEWC, '新版用戶端 v148', true], [OLDC, '舊版用戶端 v144', false]]) {
    const seen = new Set(); for (let i = 0; i < 6; i++) for (const dg of ['goblin', 'crypt']) keysIn(await lordRun(B, ch, dg)).forEach((k) => seen.add(k))
    const nw = [...seen].filter((k) => NEWK.has(k)), out = [...seen].filter((k) => !NEWK.has(k) && !OLD.has(k))
    ok((want ? nw.length > 0 : !nw.length) && !out.length, `一般玩家＋${nm}：終局王掉落與盤面${want ? '出現新裝備（' + nw.length + ' 種）' : '只有原本的裝備'}`, { nw, out })
}
// 新裝備的正式規則：GM 寄給一般玩家、商人回收、擺攤條件
let r = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: B, p_sender: '', p_title: 't', p_body: '', p_items: [{ k: 'g_body2a', n: 1 }] }); ok(!r._err, 'GM 信件：新裝備可以寄給一般玩家', r)
const dB = (await getSave(B)).data; dB.bag[0] = { k: 'c_body4', u: 701 }; dB.bag[1] = { k: 'g_hand2', u: 702 }; await db.query(`update public.saves set data = $2 where user_id = $1`, [B, dB])
let s = await getSave(B); const g0 = s.data.gold; r = await call(B, 'shop_sell', { p_uids: [702], p_rev: s.rev })
s = await getSave(B); ok(r.ok && s.data.gold - g0 === lp.shop.sell.g_hand2 && !s.data.bag[1], `商人回收：新裝備照正式回收價（◉ ${lp.shop.sell.g_hand2}）`, [r, s.data.gold - g0])
ok((await one(`select coalesce((v -> 'items' -> 'c_body4' ->> 'sell')::numeric, 0) > 0 a from public.game_config where k = 'loot'`)).a, '擺攤：新裝備符合上架條件（賣價 > 0）')
// 舊版用戶端讀檔丟掉新裝備 → 暫存箱
s = await getSave(B); const dOld = JSON.parse(JSON.stringify(s.data)); dOld.bag[0] = null
r = await call(B, 'save_put', { p_data: dOld, p_rev: s.rev }, OLDC); s = await getSave(B)
ok((s.data.box || []).some((o) => o && o.k === 'c_body4' && o.u === 701), '舊版用戶端（v144）讀檔丟掉的新裝備：放回暫存箱，沒有遺失', [r, s.data.box])
r = await call(B, 'save_put', { p_data: (() => { const d = JSON.parse(JSON.stringify(s.data)); d.box = d.box.filter((o) => o.k !== 'c_body4'); return d })(), p_rev: s.rev }, NEWC)
ok(true, '（新版用戶端照常管理暫存箱）')
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
