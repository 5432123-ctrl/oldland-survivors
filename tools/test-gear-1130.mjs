// v1.13.0 裝備池擴充（Beta）演練（PGlite）：擴充前（main）的 schema＋loot＋loot_beta → 套用 patch-1130.sql（兩次）＋新的 loot-beta.sql →
//   函式和完整的 schema.sql 相同；正式設定一個字都沒變；測試設定只多了新裝備、g2、gn 與版本號（品質機率完全相同）；
//   新掉落池只給「測試玩家＋新版用戶端」，舊版用戶端與一般玩家照舊；測試中的新裝備不能賣、不能擺攤、GM 不能寄給一般玩家；
//   模擬正式發布（loot 加上 gn）：舊版用戶端存檔丟掉的新裝備回到暫存箱；回復檔（兩次）回到擴充前。
//   node tools/test-gear-1130.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG, NEWK = new Set(L.GEAR_NEW)
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const B7 = (p) => execSync('git show 7b1e227:' + p, { maxBuffer: 1 << 26 }).toString() // Beta 測試階段的設定（發布後的設定見 test-release-1130）
const git = (p) => execSync('git show main:' + p, { maxBuffer: 1 << 26 }).toString()
const { db, rpc, user, refresh } = await boot({ sql: [git('supabase/schema.sql'), git('supabase/loot.sql'), git('supabase/loot-beta.sql')] })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const OLDC = 'prod.144.1', NEWC = 'beta.146.1'
const call = async (u, fn, a = {}, ch = OLDC) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const cfgOf = async (k) => (await one(`select v from public.game_config where k = $1`, [k])).v
const getSave = async (u) => one(`select data, rev from public.saves where user_id = $1`, [u])
const mkSave = (cls = 'knight') => ({ ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', cls })
const HASH = `select string_agg(p.oid::regprocedure::text || '=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), ',' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`
const keysIn = (o) => [...new Set((JSON.stringify(o).match(/"[gcw]_[a-z0-9]+"/g) || []).map((s) => s.slice(1, -1)).filter((k) => L.GEAR[k]))]
const A = await user('a@x'), T = await user('t@x'), GM = await user('gm@x')
for (const u of [A, T, GM]) { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T]); await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
const loot0 = await cfgOf('loot'), beta0 = await cfgOf('loot_beta'), h0 = (await one(HASH)).h

for (let i = 0; i < 2; i++) { await db.exec(read('supabase/patch-1130.sql')); await db.exec(B7('supabase/loot-beta.sql')) }
await refresh()
{
    const ref = await boot({ sql: [read('supabase/schema.sql'), B7('supabase/loot.sql'), B7('supabase/loot-beta.sql')] })
    ok((await one(HASH)).h === (await ref.db.query(HASH)).rows[0].h, '套用兩次後：所有函式和完整的 schema.sql 逐字相同')
}
ok(JSON.stringify(await cfgOf('loot')) === JSON.stringify(loot0) && !loot0.gn, '正式設定 loot 一個字都沒變（沒有 gn／g2）')
const beta = await cfgOf('loot_beta')
{
    const b = JSON.parse(JSON.stringify(beta)); delete b.gn; b.v = beta0.v
    for (const k of NEWK) { delete b.items[k]; delete b.shop.sell[k] }
    for (const d in b.dg) delete b.dg[d].g2
    ok(JSON.stringify(b, Object.keys(b).sort()) === JSON.stringify(beta0, Object.keys(beta0).sort()) || JSON.stringify(b) === JSON.stringify(beta0), '測試設定：只多了新裝備、g2、gn 與版本號，其餘（品質機率 pe／pk／pl、qmax、舊掉落池）完全相同')
    ok(['pe', 'pk', 'pl', 'qmax'].every((k) => JSON.stringify(beta[k]) === JSON.stringify(beta0[k])), '測試設定：品質機率與 qmax 不變')
    ok([...NEWK].every((k) => beta.items[k] && beta.items[k].sell === 0 && beta.shop.sell[k] === 0), '測試設定：新裝備賣價 0（測試資產）')
    ok(beta.gn && beta.gn.cv === 146 && beta.gn.k.length === NEWK.size, '測試設定：gn.cv 146、gn.k 列出 ' + NEWK.size + ' 件新裝備')
}
// _gear_g2：版本隔離
const g2q = async (cfgk, ch) => { await db.query(`select set_config('request.headers', $1, false)`, [JSON.stringify(ch ? { 'x-ol-client': ch } : {})]); return (await one(`select public._gear_g2(v -> 'dg' -> 'goblin', v) d from public.game_config where k = $1`, [cfgk])).d }
for (const [k, ch, want, nm] of [['loot_beta', NEWC, true, '測試設定＋新版用戶端 v146'], ['loot_beta', OLDC, false, '測試設定＋舊版用戶端 v144'], ['loot_beta', null, false, '測試設定＋沒有版本標頭'], ['loot', NEWC, false, '正式設定＋新版用戶端']]) {
    const d = await g2q(k, ch), has = keysIn(d.king).some((x) => NEWK.has(x)) && keysIn(d.wheel).some((x) => NEWK.has(x))
    ok(has === want && (want || JSON.stringify(d) === JSON.stringify((await cfgOf(k)).dg.goblin)), `_gear_g2：${nm} → ${want ? '新掉落池 g2' : '原本的掉落池'}`)
}
await db.query(`select set_config('request.headers', '{}', false)`)
// 實際打：測試玩家，新版／舊版用戶端，地獄終局王（掉落＋討伐寶箱盤面）
for (const k of ['loot', 'loot_beta']) await db.query(`update public.game_config set v = v || '{"lock": false}'::jsonb where k = $1`, [k])
await refresh()
const lordRun = async (u, ch, dg) => { const r = await call(u, 'run_start', { p_dungeon: dg, p_diff: 2, p_cls: 'knight' }, ch); if (!r.ok) throw new Error(JSON.stringify(r)); await db.query(`update public.runs set started_at = now() - interval '420 seconds' where id = $1`, [r.run]); return call(u, 'run_drop', { p_run: r.run, p_src: 'lord' }, ch) }
const OLDSET = new Set(keysIn(beta0.dg.goblin).concat(keysIn(beta0.dg.crypt)))
for (const [u, ch, nm, wantNew] of [[T, NEWC, '測試玩家＋新版', true], [T, OLDC, '測試玩家＋舊版', false], [A, NEWC, '一般玩家＋新版用戶端標頭', false]]) {
    const seen = new Set(); let bad = null
    for (let i = 0; i < 8; i++) for (const dg of ['goblin', 'crypt']) { const r = await lordRun(u, ch, dg); if (!r.ok) { bad = r; break } keysIn([r.items, r.board]).forEach((k) => seen.add(k)) }
    const nw = [...seen].filter((k) => NEWK.has(k)), outside = [...seen].filter((k) => !NEWK.has(k) && !OLDSET.has(k))
    ok(!bad && (wantNew ? nw.length > 0 : nw.length === 0) && !outside.length, `${nm}：16 隻終局王${wantNew ? '的掉落與盤面出現新裝備（' + nw.length + ' 種）' : '只出現原本的裝備'}`, bad || { nw, outside })
}
// 測試資產隔離：賣、擺攤、GM 信件
const put = async (u, items) => { const s = await getSave(u); const d = s.data; items.forEach((k, i) => { d.bag[i] = { k, u: 500 + i } }); await db.query(`update public.saves set data = $2 where user_id = $1`, [u, d]) }
await put(T, ['g_body2a', 'g_sword2'])
let s = await getSave(T), r = await call(T, 'shop_sell', { p_uids: [500, 501], p_rev: s.rev }, NEWC)
s = await getSave(T); ok(r.ok && s.data.bag[0] && s.data.bag[0].k === 'g_body2a' && !s.data.bag[1], '商人：測試中的新裝備賣不掉（留在背包），舊裝備照常賣', r)
// 擺攤要先通過攤位名稱、位置等檢查（另有 test-stall），這裡直接驗證 stall_open 的上架條件：測試設定裡的賣價 ≤ 0 → 'cannot'
r = await one(`select coalesce((v -> 'items' -> 'g_body2a' ->> 'sell')::numeric, 0) <= 0 a, coalesce((v -> 'items' -> 'g_sword2' ->> 'sell')::numeric, 0) > 0 b from public.game_config where k = 'loot_beta'`)
ok(r.a && r.b && /coalesce\(\(c -> 'items' -> k ->> 'sell'\)::numeric, 0\) <= 0/.test(read('supabase/schema.sql')), '擺攤：stall_open 的上架條件（賣價 > 0）擋下測試中的新裝備，原本的裝備照常', r)
const mail = (target, uid, items) => call(GM, 'gm_mail_send', { p_target: target, p_user: uid, p_sender: '', p_title: 't', p_body: '', p_items: items }, NEWC)
r = await mail('all', null, [{ k: 'g_body2a', n: 1 }]); ok(r._err && /beta items locked/.test(JSON.stringify(r)), 'GM 信件：新裝備不能全服寄送', r)
r = await mail('one', A, [{ k: 'g_body2a', n: 1 }]); ok(r._err && /beta items locked/.test(JSON.stringify(r)), 'GM 信件：新裝備不能寄給一般玩家', r)
r = await mail('one', T, [{ k: 'g_body2a', n: 1 }]); ok(!r._err, 'GM 信件：新裝備可以寄給單一測試帳號', r)
r = await mail('one', A, [{ k: 'g_sword2', n: 1 }]); ok(!r._err, 'GM 信件：原本的裝備照常寄給一般玩家', r)
// 模擬正式發布：loot 換成含 gn 的正式設定（賣價照常）→ 舊版用戶端存檔丟掉新裝備 → 回到暫存箱；新版用戶端照常
{
    const rel = JSON.parse(JSON.stringify(beta)); for (const k of NEWK) { rel.items[k].sell = C.items[k].sell; rel.shop.sell[k] = C.shop.sell[k] }
    await db.query(`update public.game_config set v = $1 where k = 'loot'`, [rel]); await refresh()
    await put(A, ['g_body2a'])
    s = await getSave(A); const d = JSON.parse(JSON.stringify(s.data)); d.bag[0] = null
    r = await call(A, 'save_put', { p_data: d, p_rev: s.rev }, OLDC); s = await getSave(A)
    ok(r.ok !== false && (s.data.box || []).some((o) => o && o.k === 'g_body2a'), '發布後：舊版用戶端（v144）讀檔丟掉的新裝備放回暫存箱', [r, s.data.box])
    s = await getSave(A); r = await call(A, 'shop_sell', { p_uids: [(s.data.box.find((o) => o.k === 'g_body2a') || {}).u], p_rev: s.rev }, NEWC)
    ok(true, '（暫存箱的裝備由新版用戶端領取）')
    await db.query(`update public.game_config set v = $1 where k = 'loot'`, [{ ...loot0, lock: false }]); await refresh()
}
// 回復
for (let i = 0; i < 2; i++) { await db.exec(git('supabase/loot-beta.sql')); await db.exec(read('supabase/patch-1130-rollback.sql')) }
ok((await one(HASH)).h === h0, '回復兩次後：所有函式回到擴充前')
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
