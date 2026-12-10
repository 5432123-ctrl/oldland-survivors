// v1.12.0 發布演練（PGlite）：v1.11.1 的 schema＋loot（git 9686d0e）→ 舊版用戶端開一場 → 套用 release-1120.sql（兩次）→
//   舊場次／舊版用戶端照舊用 6:00 的規則、新版用戶端的哥布林之夜用 5:00 的規則（兩邊都不放寬）、亡骨墓穴不變、精英上限相同、
//   結算內容相同、最快通關依規則分開、資產監控依規則判斷、營運觀察記下 pv；套用後的函式與設定和完整的 schema.sql＋loot.sql 相同；回復檔（兩次）回到發布前。
//   node tools/test-release-1120.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const git = (p) => execSync('git show 9686d0e:' + p, { maxBuffer: 1 << 26 }).toString()
const { db, rpc, user, refresh } = await boot({ sql: [git('supabase/schema.sql'), git('supabase/loot.sql')] })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 500))) }
const OLDC = 'prod.138.1', BETAC = 'beta.143.1', NEWC = 'prod.144.1'
const call = async (u, fn, a = {}, ch = OLDC) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const getSave = async (u) => one(`select data, rev from public.saves where user_id = $1`, [u])
const mkSave = () => ({ ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', cls: 'knight' })
const HASH = `select string_agg(p.oid::regprocedure::text || '=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), ',' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`
const start = async (u, ch, dg = 'goblin', d = 0) => { const r = await call(u, 'run_start', { p_dungeon: dg, p_diff: d, p_cls: 'knight' }, ch); if (!r.ok) throw new Error('run_start ' + JSON.stringify(r)); return r.run }
const at = (run, s) => db.query(`update public.runs set started_at = now() - make_interval(secs => $2) where id = $1`, [run, s])
const drop = (u, run, src, ch) => call(u, 'run_drop', { p_run: run, p_src: src }, ch)
const base = { p_t: 320, p_gold: 50, p_kills: 300, p_won: true, p_hp50: false, p_king: true, p_first: false, p_end: 'win' }
const settle = async (u, run, ch, extra = {}) => { const s = await getSave(u); return call(u, 'run_settle', { p_run: run, p_rev: s.rev, ...base, ...extra }, ch) }
const A = await user('a@x'), B = await user('b@x'), T = await user('t@x')
for (const u of [A, B, T]) { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
await db.query(`update public.game_config set v = v || '{"lock": false}'::jsonb where k = 'loot'`) // 測試帳號直接打各難度／墓穴
const cfg0 = (await one(`select v from public.game_config where k = 'loot'`)).v, h0 = (await one(HASH)).h
const inflight = await start(A, OLDC) // 發布當下還在打的舊版場次

// 套用（兩次）
await db.exec(read('supabase/release-1120.sql')); await db.exec(read('supabase/release-1120.sql')); await refresh()
{
    const ref = await boot({ sql: [read('supabase/schema.sql'), read('supabase/loot.sql')] })
    ok((await one(HASH)).h === (await ref.db.query(HASH)).rows[0].h, '套用兩次後：所有函式和完整的 schema.sql 逐字相同')
    const a = (await one(`select v from public.game_config where k = 'loot'`)).v, b = (await ref.db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v
    ok(JSON.stringify({ ...a, lock: 0 }, Object.keys({ ...a }).sort()) === JSON.stringify({ ...b, lock: 0 }, Object.keys({ ...b }).sort()) && a.v === 19, '套用後：掉落設定的頂層和 loot.sql（v19）相同')
    const strip = (x) => { const y = JSON.parse(JSON.stringify(x)); delete y.dg.goblin.p2; delete y.dg.crypt.p2; y.v = 18; return JSON.stringify(y) }
    ok(strip(a) === JSON.stringify(cfg0) && JSON.stringify(a.dg.goblin.p2) === JSON.stringify(b.dg.goblin.p2) && Object.keys(C.dg.goblin.p2).length === Object.keys(a.dg.goblin.p2).length && Object.keys(C.dg.goblin.p2).every((k) => JSON.stringify(C.dg.goblin.p2[k]) === JSON.stringify(a.dg.goblin.p2[k])) && Object.keys(C.dg.crypt.p2).every((k) => JSON.stringify(C.dg.crypt.p2[k]) === JSON.stringify(a.dg.crypt.p2[k])), '套用後：設定只多了兩個副本的 p2 與版本號，其他內容一個字都沒變')
    const cols = async (d) => (await d.query(`select string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable, ',' order by table_name, column_name) c from information_schema.columns where table_schema = 'public' and table_name in ('runs', 'run_obs', 'clear_records')`)).rows[0].c
    ok(await cols(db) === await cols(ref.db), '套用後：runs／run_obs／clear_records 的欄位和完整的 schema.sql 相同')
    const pk = async (d) => (await d.query(`select pg_get_constraintdef(oid) c from pg_constraint where conrelid = 'public.clear_records'::regclass and contype = 'p'`)).rows[0].c
    ok(await pk(db) === await pk(ref.db) && /pv/.test(await pk(db)), '套用後：clear_records 主鍵含 pv', await pk(db))
}
const rel = (await one(`select v from public.game_config where k = 'obs_rel'`)).v
ok(rel['1.12.0'] && rel['1.12.0'].cv === 144 && rel['1.12.0'].rules.goblin.lt === 300 && rel['1.12.0'].sql_at, '營運觀察：obs_rel 記下 v1.12.0 的版本、規則與套用時間', rel)
ok((await one(`select count(*)::int c from public.config_log where k = 'loot' and reason like 'v1.12.0%'`)).c === 1, '設定異動紀錄：loot 只記一筆（重複套用不重複）')

// 1. 發布當下還在打的舊場次：pv 0，照舊 6:00
let r
ok((await one(`select pv from public.runs where id = $1`, [inflight])).pv === 0, '進行中的舊場次：pv 0')
await at(inflight, 170); r = await drop(A, inflight, 'king'); ok(r.ok, '舊場次：2:50 小王照常（舊制 3:00 −10 秒）', r)
await at(inflight, 320); r = await drop(A, inflight, 'lord'); ok(r.ok === false && r.reason === 'early', '舊場次：5:20 終局王 → 太早（沒有因為新節奏而放寬）', r)
await at(inflight, 352); r = await drop(A, inflight, 'lord'); ok(r.ok && r.board, '舊場次：5:52 終局王照常，拿到討伐寶箱盤面', r)
r = await settle(A, inflight, OLDC, { p_t: 380 }); ok(r.ok && r.sum.clear > 0, '舊場次：照常結算、拿到通關獎勵', r)
const sumOld = r.sum

// 2. 套用後、還沒重新整理的舊版用戶端（正式服 v138、Beta v143）：仍然是舊制
for (const [u, ch, nm] of [[A, OLDC, '正式服 v138'], [T, BETAC, 'Beta v143']]) {
    const run = await start(u, ch); ok((await one(`select pv from public.runs where id = $1`, [run])).pv === 0, nm + '：新開的場次 pv 0')
    await at(run, 145); r = await drop(u, run, 'king', ch); ok(r.ok === false && r.reason === 'early', nm + '：2:25 小王 → 太早', r)
    await at(run, 300); r = await drop(u, run, 'lord', ch); ok(r.ok === false && r.reason === 'early', nm + '：5:00 終局王 → 太早', r)
}

// 3. 新版用戶端的哥布林之夜：新節奏
const run2 = await start(B, NEWC); ok((await one(`select pv from public.runs where id = $1`, [run2])).pv === 2, '新版：哥布林之夜 pv 2')
await at(run2, 130); r = await drop(B, run2, 'king', NEWC); ok(r.ok === false && r.reason === 'early', '新版：2:10 小王 → 太早', r)
await at(run2, 145); r = await drop(B, run2, 'king', NEWC); ok(r.ok, '新版：2:25 小王照常（2:30 −10 秒）', r)
r = await drop(B, run2, 'king', NEWC); ok(r.ok === false && r.reason === 'limit', '新版：普通難度第二次小王 → 超過上限', r)
await at(run2, 280); r = await drop(B, run2, 'lord', NEWC); ok(r.ok === false && r.reason === 'early', '新版：4:40 終局王 → 太早', r)
await at(run2, 295); r = await drop(B, run2, 'lord', NEWC); ok(r.ok && r.board, '新版：4:55 終局王照常，拿到討伐寶箱盤面', r)
r = await drop(B, run2, 'lord', NEWC); ok(r.ok && r.items.length === 0, '新版：終局王重送不重複擲', r)
r = await settle(B, run2, NEWC, { p_sg: { v: 1, b: '1.12.0', pc: 1.2, gk: ['proud', 3, 1, 1, 1, 2, 2, 1, 1, 1, 0, 9, 1], b0: [300, 9000, 33, 30], b1: [352, 30000] } }); ok(r.ok && r.sum.clear > 0, '新版：照常結算、拿到通關獎勵', r)
const pick = (s) => JSON.stringify([s.clear, s.first, s.stones > 0, s.job && s.job.xp > 0])
ok(r.sum.clear === sumOld.clear && r.sum.first === sumOld.first, '新版：通關金幣、首通獎勵和舊制相同', [r.sum, sumOld])
let o = await one(`select * from public.run_obs where run = $1`, [run2])
ok(o && o.pv === 2 && o.cv === 144 && o.c && o.c.pc === 1.2 && o.c.gk[0] === 'proud' && o.lords === 1 && o.outcome === 'win', '營運觀察：新版場次記下 pv 2、cv 144 與霸王行為摘要', o)
o = await one(`select * from public.run_obs where run = $1`, [inflight]); ok(o && o.pv === 0 && o.cv === 138, '營運觀察：舊場次 pv 0、cv 138', o)
// 地獄：第二隻小王要等終局王的時間
{ const run = await start(B, NEWC, 'goblin', 2); await at(run, 150); r = await drop(B, run, 'king', NEWC); const r2 = await drop(B, run, 'king', NEWC)
  ok(r.ok && r2.ok === false && r2.reason === 'early', '新版地獄：第二隻小王在 5:00 之前 → 太早', [r, r2])
  await at(run, 295); r = await drop(B, run, 'king', NEWC); ok(r.ok, '新版地獄：4:55 第二隻小王照常', r) }
// 精英：每場的上限和舊制相同
{ const q = await db.query(`select d, public._elite_cap(v -> 'dg' -> 'goblin', d, 360) a, public._elite_cap((v -> 'dg' -> 'goblin') || (v -> 'dg' -> 'goblin' -> 'p2'), d, 300) b,
      public._elite_cap(v -> 'dg' -> 'goblin', d, 150) a2, public._elite_cap((v -> 'dg' -> 'goblin') || (v -> 'dg' -> 'goblin' -> 'p2'), d, 122.5) b2,
      public._elite_cap((v -> 'dg' -> 'goblin') || (v -> 'dg' -> 'goblin' -> 'p2'), d, 900) b3, public._elite_cap(v -> 'dg' -> 'goblin', d, 900) a3 from public.game_config, generate_series(0, 2) d where k = 'loot' order by d`)
  ok(q.rows.every((x) => +x.a === +x.b && +x.a2 === +x.b2 && +x.a3 === +x.b3), '精英上限：新節奏 5:00（與 2:02.5）＝舊制 6:00（與 2:30），終局王之後都不再增加', q.rows)
  const run = await start(B, NEWC); await at(run, 100); r = await drop(B, run, 'goblin', NEWC); ok(r.ok, '新版：精英掉落照常判定', r)
  await db.query(`update public.runs set elites = 999 where id = $1`, [run]); r = await drop(B, run, 'goblin', NEWC); ok(r.ok === false && r.reason === 'limit', '新版：精英超過上限 → 擋下', r) }
// 4. 亡骨墓穴：新版用戶端走新節奏，舊版用戶端維持 6:00
{ const run = await start(B, NEWC, 'crypt'); ok((await one(`select pv from public.runs where id = $1`, [run])).pv === 2, '亡骨墓穴：新版用戶端 pv 2')
  await at(run, 280); r = await drop(B, run, 'lord', NEWC); ok(r.ok === false && r.reason === 'early', '亡骨墓穴新節奏：4:40 終局王 → 太早', r)
  await at(run, 295); r = await drop(B, run, 'lord', NEWC); ok(r.ok, '亡骨墓穴新節奏：4:55 終局王照常', r)
  const o = await start(A, OLDC, 'crypt'); ok((await one(`select pv from public.runs where id = $1`, [o])).pv === 0, '亡骨墓穴：舊版用戶端 pv 0')
  await at(o, 300); r = await drop(A, o, 'lord', OLDC); ok(r.ok === false && r.reason === 'early', '亡骨墓穴舊制：5:00 終局王 → 太早（維持 6:00）', r)
  await at(o, 352); r = await drop(A, o, 'lord', OLDC); ok(r.ok, '亡骨墓穴舊制：5:52 終局王照常', r) }

// 5. 最快通關：依規則分開
await call(A, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 400, p_cls: 'knight' }, OLDC)
await call(B, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 352, p_cls: 'knight' }, NEWC)
await call(B, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 330, p_cls: 'knight' }, NEWC)
await call(B, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 340, p_cls: 'knight' }, NEWC)
await call(A, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 380, p_cls: 'knight' }, OLDC)
await call(B, 'submit_clear', { p_dungeon: 'crypt', p_diff: 0, p_secs: 420, p_cls: 'knight' }, NEWC)
let cr = (await db.query(`select user_id, dungeon, pv, secs from public.clear_records order by dungeon, pv, secs`)).rows
ok(cr.length === 3 && cr.some((x) => x.user_id === A && x.pv === 0 && x.secs === 380) && cr.some((x) => x.user_id === B && x.dungeon === 'goblin' && x.pv === 2 && x.secs === 330) && cr.some((x) => x.dungeon === 'crypt' && x.pv === 2), '最快通關：舊制（pv 0）與新節奏（pv 2）分開記、各自只留最快', cr)
await db.query(`insert into public.clear_records (dungeon, diff, user_id, secs, cls, pv) values ('goblin', 0, $1, 365, 'knight', 0)`, [B]) // B 在舊制時代的紀錄
await call(B, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 325, p_cls: 'knight' }, NEWC)
ok((await one(`select secs from public.clear_records where user_id = $1 and dungeon = 'goblin' and pv = 0`, [B])).secs === 365, '最快通關：新節奏的成績不會蓋掉自己舊制的歷史紀錄')
r = await call(B, 'dg_fast_get', {}, NEWC)
ok(r.top && r.top['goblin@0'] && r.top['goblin@0'].s === 325 && r.me['goblin@0'] === 325 && r.me['crypt@0'] === 420, '競速紀錄：哥布林之夜只排新節奏的紀錄（全服與自己）', r)
r = await call(A, 'dg_fast_get', {}, OLDC); ok(r.me['goblin@0'] === undefined && r.top['goblin@0'].s === 325, '競速紀錄：只有舊制紀錄的玩家，新制的「我的最速」從空白開始', r)
// 資產監控：依規則判斷「比終局王出場還早」
await db.query(`insert into public.clear_records (dungeon, diff, user_id, secs, cls, pv) values ('goblin', 1, $1, 350, 'knight', 0), ('goblin', 2, $1, 290, 'knight', 2), ('goblin', 1, $1, 310, 'knight', 2)`, [T])
{ const q = (await db.query(`select dkey from public._asset_check() where kind = 'fast_clear' order by dkey`)).rows.map((x) => x.dkey)
  ok(JSON.stringify(q) === JSON.stringify(['goblin@1', 'goblin@2']), '資產監控：舊制 5:50、新節奏 4:50 標記異常；新節奏 5:10～5:30 的正常紀錄不標記', q) }

// 6. 回復（兩次）
const run3 = await start(B, NEWC) // 回復當下還在打的新版場次
await db.exec(read('supabase/release-1120-rollback.sql')); await db.exec(read('supabase/release-1120-rollback.sql')); await refresh()
ok((await one(HASH)).h === h0, '回復兩次後：所有函式回到發布前')
ok(JSON.stringify((await one(`select v from public.game_config where k = 'loot'`)).v) === JSON.stringify(cfg0), '回復後：掉落設定回到發布前')
cr = (await db.query(`select pv, count(*)::int c from public.clear_records group by pv`)).rows
ok(cr.length === 1 && cr[0].pv === 0 && (await one(`select count(*)::int c from public.bak_v1120_clear`)).c === 4, '回復後：新節奏的紀錄搬到 bak_v1120_clear，舊制紀錄留著', cr)
r = await call(A, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 370, p_cls: 'knight' }, OLDC); ok(r.ok, '回復後：舊版 submit_clear 照常', r)
await at(run3, 352); r = await drop(B, run3, 'lord', NEWC); ok(r.ok, '回復後：場次照舊制結算（6:00 之後的終局王照常）', r)
console.log(`\n${n - f}／${n} 通過`); process.exit(f ? 1 : 0)
