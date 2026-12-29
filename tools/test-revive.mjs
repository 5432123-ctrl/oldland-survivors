// 死亡復活（schema.sql 的 @revive）的伺服器測試：PGlite＋schema.sql＋loot.sql＋loot-beta.sql，只在記憶體，不連任何線上服務。
//   node tools/test-revive.mjs
// 驗證：第 1 次扣 20、第 2 次扣 50、第 3 次拒絕；同一次重送不重複扣款（含同時送到）；Beta 只扣測試錢包、正式站只扣存檔；
//       別人的場次／已結算／被取代／測試場次／終局王已倒下／不存在（團本、世界 BOSS 沒有場次）／站別不符／鑽石不夠一律拒絕且沒有副作用；
//       正式站開關 off 時不能用；權限（未登入、內部函式）；結算時 run_obs、全服首殺、最快通關記下伺服器的次數；
//       舊版資料庫＋patch-revive.sql 套兩次＝新版 schema.sql；還原檔回到舊版。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'

const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.306.1', PROD = 'prod.306.1'
const call = async (uid, fn, args, cl) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const mkSave = (dia) => ({ ep: 1, gold: 0, dia, bag: Array(40).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} })
let nU = 0
const mk = async (role, dia = 0, tdia = null) => {
    const u = await user(`rv${++nU}@example.test`); await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(dia), p_rev: 0 })
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, '復活' + nU])
    await db.query(`update public.saves set data = data || jsonb_build_object('dia', $2::numeric) where user_id = $1`, [u, dia]) // 鑽石只能由伺服器寫入（save_put 不收）
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'castle', 0), ($1, 'forge', 0) on conflict do nothing`, [u])
    if (tdia !== null) await db.query(`insert into public.soul_tdia (user_id, n) values ($1, $2)`, [u, tdia])
    return u
}
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])
const dia = async (u) => +(await sv(u)).data.dia
const tdia = async (u) => +((await q1(`select n from public.soul_tdia where user_id = $1`, [u])) || { n: 0 }).n
const runRow = (id) => q1(`select * from public.runs where id = $1`, [id])
const logs = async (u) => (await q1(`select count(*)::int c from public.audit_log where actor = $1 and action = 'revive'`, [u])).c
const start = async (u, cl, dg = 'goblin') => { const r = await call(u, 'run_start', { p_dungeon: dg, p_diff: 0, p_cls: 'knight' }, cl); if (!r.ok) throw new Error('run_start ' + JSON.stringify(r)); return r.run }
const rev = async (u, run, nn, cl) => call(u, 'run_revive', { p_run: run, p_n: nn, p_rev: (await sv(u)).rev }, cl)
const cfg = (v) => db.query(`update public.game_config set v = $1::jsonb where k = 'revive'`, [JSON.stringify(v)])
const C0 = (await q1(`select v from public.game_config where k = 'revive'`)).v

ok(C0.on.prod === 'off' && C0.on.beta === 'all' && C0.cost[0] === 20 && C0.cost[1] === 50 && C0.max === 2, '預設設定：正式站 off、Beta all、20／50、每場 2 次', C0)

// ── 1. Beta 站：只扣 Beta 測試錢包
{
    const T = await mk('tester', 500, 100), run = await start(T, BETA), r0 = await sv(T)
    let r = await rev(T, run, 1, BETA)
    ok(r.ok && !r.dup && r.cost === 20 && r.cur === 'tdia' && r.bal === 80 && r.n === 1, '第 1 次復活：扣測試鑽石 20（餘 80）', r)
    ok(await tdia(T) === 80 && await dia(T) === 500 && (await sv(T)).rev === r0.rev && !('data' in r), 'Beta：存檔的鑽石與版本都沒有動，也不回傳存檔', { t: await tdia(T), d: await dia(T) })
    r = await rev(T, run, 2, BETA)
    ok(r.ok && r.cost === 50 && r.bal === 30 && (await runRow(run)).revives === 2, '第 2 次復活：扣 50（餘 30），場次記 2 次', r)
    r = await rev(T, run, 3, BETA)
    ok(!r.ok && r.reason === 'limit' && r.rv === 2 && await tdia(T) === 30, '第 3 次：拒絕（limit），不扣款', r)
    r = await rev(T, run, 1, BETA)
    ok(r.ok && r.dup && r.cost === 0 && await tdia(T) === 30, '重送第 1 次：回成功（dup）但不再扣款', r)
    r = await rev(T, run, 2, BETA)
    ok(r.ok && r.dup && await tdia(T) === 30 && await logs(T) === 2, '重送第 2 次：不再扣款；紀錄只有兩筆', { r, logs: await logs(T) })
    const e = await q1(`select coalesce(sum(v), 0)::int s from public.econ_daily where m = 'tdia_out:revive' and env = 'beta'`)
    ok(e.s === 70, '經濟統計：tdia_out:revive 共 70（Beta 站）', e)
    // 同時送到兩個同樣的請求：只扣一次
    const run2 = await start(T, BETA), p = (await sv(T)).rev
    const [a, b] = await Promise.all([call(T, 'run_revive', { p_run: run2, p_n: 1, p_rev: p }, BETA), call(T, 'run_revive', { p_run: run2, p_n: 1, p_rev: p }, BETA)])
    ok(a.ok && b.ok && [a, b].filter((x) => x.dup).length === 1 && await tdia(T) === 10 && (await runRow(run2)).revives === 1, '同一次復活同時送兩次：一個扣款、一個 dup，只扣一次', { a, b })
    r = await rev(T, run2, 2, BETA)
    ok(!r.ok && r.reason === 'dia' && r.bal === 10 && r.cost === 50 && (await runRow(run2)).revives === 1 && await tdia(T) === 10 && await dia(T) === 500, '測試鑽石不夠：拒絕（dia），不會改扣存檔裡的真實鑽石、次數不變', r)
    const T2 = await mk('tester', 999), run3 = await start(T2, BETA)
    r = await rev(T2, run3, 1, BETA)
    ok(!r.ok && r.reason === 'dia' && r.bal === 0 && await dia(T2) === 999 && !(await q1(`select 1 x from public.soul_tdia where user_id = $1`, [T2])), '沒有測試錢包（沒領過補給）：拒絕，不扣存檔、不建立錢包', r)
    r = await rev(T, run2, 3, BETA)
    ok(!r.ok && r.reason === 'seq' && r.rv === 1, '跳號（場次記 1 次、要求第 3 次）：seq', r)
    const i = await call(T, 'revive_info', {}, BETA)
    ok(i.ok && i.on && i.cur === 'tdia' && i.bal === 10 && i.max === 2 && i.cost.join() === '20,50', 'revive_info（Beta）：開放、測試錢包餘額、20／50', i)
}

// ── 2. 正式站：開關 off 時完全不能用；打開後扣存檔的鑽石
{
    const P = await mk('player', 100), run = await start(P, PROD)
    let r = await rev(P, run, 1, PROD)
    ok(!r.ok && r.reason === 'off' && await dia(P) === 100 && (await runRow(run)).revives === 0, '正式站 off：拒絕，不扣款', r)
    ok((await call(P, 'revive_info', {}, PROD)).on === false, 'revive_info（正式站 off）：on = false')
    const T = await mk('tester', 100, 100), tr = await start(T, PROD)
    r = await rev(T, tr, 1, PROD)
    ok(!r.ok && r.reason === 'off', '正式站 off：測試帳號在內測服也不能用', r)
    r = await rev(T, tr, 1, BETA)
    ok(!r.ok && r.reason === 'env' && await tdia(T) === 100 && await dia(T) === 100, '內測服開的場次改送 Beta 標頭：拒絕（env），兩個錢包都不動', r)
    const P0 = await mk('player', 100), pb = await start(P0, BETA)
    r = await rev(P0, pb, 1, BETA)
    ok(!r.ok && (r.reason === 'off' || r.reason === 'env') && await dia(P0) === 100, '一般玩家送 Beta 標頭：照正式站的規則（off），不扣款', r)

    await cfg({ ...C0, on: { prod: 'all', beta: 'all' } })
    const r0 = await sv(P)
    r = await rev(P, run, 1, PROD)
    ok(r.ok && r.cost === 20 && r.cur === 'dia' && r.bal === 80 && r.rev === r0.rev + 1 && r.data && r.data.dia === 80, '正式站 all：第 1 次扣存檔鑽石 20，存檔版本 +1 並回傳新存檔', r)
    ok(await dia(P) === 80 && (await sv(P)).rev === r0.rev + 1, '存檔：鑽石 80', await sv(P))
    r = await call(P, 'run_revive', { p_run: run, p_n: 2, p_rev: r0.rev }, PROD)
    ok(!r.ok && r.reason === 'stale' && await dia(P) === 80 && (await runRow(run)).revives === 1, '帶舊的存檔版本：stale，不扣款', r)
    r = await call(P, 'run_revive', { p_run: run, p_n: 1, p_rev: r0.rev }, PROD)
    ok(r.ok && r.dup && r.rev === r0.rev + 1 && r.data.dia === 80 && await dia(P) === 80, '回應遺失後用舊版本重送第 1 次：dup，附上目前存檔，不再扣款', r)
    const P2 = await mk('player', 70), run2 = await start(P2, PROD)
    r = await rev(P2, run2, 1, PROD); ok(r.ok && r.bal === 50, '另一位玩家：第 1 次 20（餘 50）', r)
    r = await rev(P2, run2, 2, PROD); ok(r.ok && r.bal === 0 && await dia(P2) === 0, '第 2 次 50（餘 0）', r)
    const P3 = await mk('player', 19), run3 = await start(P3, PROD), s3 = await sv(P3)
    r = await rev(P3, run3, 1, PROD)
    ok(!r.ok && r.reason === 'dia' && r.bal === 19 && await dia(P3) === 19 && (await sv(P3)).rev === s3.rev && (await runRow(run3)).revives === 0 && await logs(P3) === 0, '鑽石不夠（19 < 20）：拒絕，存檔、版本、次數、紀錄都不變', r)
    const e = await q1(`select coalesce(sum(v), 0)::int s from public.econ_daily where m = 'dia_out:revive' and env = 'prod'`)
    ok(e.s === 90, '經濟統計：dia_out:revive 共 90（正式站）', e)
    const i = await call(P, 'revive_info', {}, PROD)
    ok(i.ok && i.on && i.cur === 'dia' && i.bal === 80, 'revive_info（正式站 all）：用存檔鑽石', i)

    // ── 3. 不能復活的場次：一律拒絕且沒有副作用
    const X = await mk('player', 500), xr = await start(X, PROD)
    r = await rev(P2, xr, 1, PROD)
    ok(!r.ok && r.reason === 'norun' && await dia(X) === 500 && await dia(P2) === 0 && (await runRow(xr)).revives === 0, '別人的場次：norun', r)
    r = await rev(X, '00000000-0000-0000-0000-000000000001', 1, PROD)
    ok(!r.ok && r.reason === 'norun' && await dia(X) === 500, '不存在的場次（團本、世界 BOSS、演習沒有伺服器場次）：norun', r)
    const s = await call(X, 'run_settle', { p_run: xr, p_rev: (await sv(X)).rev, p_t: 100, p_gold: 0, p_kills: 3, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'dead' }, PROD)
    r = await rev(X, xr, 1, PROD)
    ok(s.ok && !r.ok && r.reason === 'norun' && await dia(X) === 500, '已結算的場次：norun', r)
    const o1 = await start(X, PROD), o2 = await start(X, PROD)
    r = await rev(X, o1, 1, PROD)
    ok(!r.ok && r.reason === 'norun' && (await runRow(o1)).sup && await dia(X) === 500, '被新場次取代的舊場次：norun', r)
    await db.query(`update public.runs set is_test = true where id = $1`, [o2])
    r = await rev(X, o2, 1, PROD)
    ok(!r.ok && r.reason === 'norun' && await dia(X) === 500, 'GM 測試場次（is_test）：norun', r)
    const o3 = await start(X, PROD)
    await db.query(`update public.runs set lords = 1 where id = $1`, [o3])
    r = await rev(X, o3, 1, PROD)
    ok(!r.ok && r.reason === 'won' && await dia(X) === 500, '終局王已經倒下（通關後倒下）：won', r)
    const o4 = await start(X, PROD)
    await db.query(`update public.runs set started_at = now() - interval '4 hours' where id = $1`, [o4])
    r = await rev(X, o4, 1, PROD)
    ok(!r.ok && r.reason === 'norun', '3 小時前開的場次：norun', r)
    const o5 = await start(X, PROD)
    await cfg({ ...C0, on: { prod: 'all', beta: 'all' }, dg: ['castle', 'forge'] })
    r = await rev(X, o5, 1, PROD)
    ok(!r.ok && r.reason === 'dungeon' && await dia(X) === 500, '設定只開放第三、四章（dg）：哥布林之夜拒絕', r)
    await cfg({ ...C0, on: { prod: 'all', beta: 'all' }, cost: [20, 0] })
    r = await rev(X, o5, 1, PROD); const r2 = await rev(X, o5, 2, PROD)
    ok(r.ok && r.cost === 20 && !r2.ok && r2.reason === 'limit' && await dia(X) === 480, '設定的第 2 次價格填 0：第 2 次不開放（不會變成免費）', r2)
    await db.query(`update public.profiles set banned = true where id = $1`, [X])
    r = await rev(X, o5, 2, PROD)
    ok(!r.ok && r.reason === 'banned', '停權：banned', r)
    await cfg({ ...C0, on: { prod: 'all', beta: 'all' } })
}

// ── 4. 權限
{
    const a = await rpc(null, 'run_revive', { p_run: '00000000-0000-0000-0000-000000000001', p_n: 1, p_rev: 0 }, PROD)
    ok(a.status !== 200, '未登入（anon）不能呼叫 run_revive', a.status)
    ok((await rpc(null, 'revive_info', {}, PROD)).status !== 200, '未登入不能呼叫 revive_info')
    const pv = await q1(`select has_function_privilege('anon', 'public.run_revive(uuid, integer, integer)', 'execute') a1,
        has_function_privilege('authenticated', 'public.run_revive(uuid, integer, integer)', 'execute') a2,
        has_function_privilege('anon', 'public.revive_info()', 'execute') a3,
        has_function_privilege('authenticated', 'public._rv_rule(text)', 'execute') a4,
        exists (select 1 from pg_proc p, aclexplode(p.proacl) x where p.proname = 'run_revive' and x.grantee = 0 and x.privilege_type = 'EXECUTE') a5,
        (select prosecdef and proconfig::text like '%search_path=%' from pg_proc where proname = 'run_revive') a6`)
    ok(!pv.a1 && pv.a2 && !pv.a3 && !pv.a4 && !pv.a5 && pv.a6, '權限：anon／PUBLIC 不能執行，authenticated 可以；_rv_rule 是內部函式；security definer＋固定 search_path', pv)
    const u = await mk('player', 100)
    ok((await rpc(u, '_rv_rule', { p_role: 'gm' })).status === 404, '內部函式 _rv_rule 不能用 RPC 呼叫')
    const deny = async (q) => { try { await db.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.sub', $1, true)`, [u]); await tx.exec('set local role authenticated'); await tx.query(q) }); return false } catch (e) { return /permission denied/.test(e.message) } }
    ok(await deny(`update public.runs set revives = 0`), '登入的玩家直接改 runs.revives → permission denied')
}

// ── 5. 結算紀錄：營運觀察、全服首殺、最快通關都帶著伺服器記的次數
{
    // 第四章（forge，有 sf1）的設定在 loot_beta：Beta 測試帳號照記首殺
    const T = await mk('tester', 0, 1000), run = await start(T, BETA, 'forge')
    await db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [run])
    let r = await rev(T, run, 1, BETA); ok(r.ok, '凜冬熔爐：倒下後復活 1 次', r)
    await call(T, 'run_drop', { p_run: run, p_src: 'lord' }, BETA)
    const s = await call(T, 'run_settle', { p_run: run, p_rev: (await sv(T)).rev, p_t: 400, p_gold: 0, p_kills: 10, p_won: true, p_hp50: true, p_king: true, p_first: true }, BETA)
    const o = await q1(`select rv from public.run_obs where run = $1`, [run]), f = await q1(`select rv, run from public.dg_sfirst where env = 'beta' and dungeon = 'forge' and diff = 0`)
    ok(s.ok && s.sum.won && o && o.rv === 1, '結算：營運觀察 run_obs.rv = 1', { won: s.sum && s.sum.won, o })
    ok(f && f.run === run && f.rv === 1, '全服首殺：dg_sfirst.rv = 1（名稱、秒數照舊由伺服器決定）', f)
    r = await rev(T, run, 2, BETA)
    ok(!r.ok && r.reason === 'norun' && (await runRow(run)).revives === 1, '結算之後不能再復活', r)
    const c = await call(T, 'submit_clear', { p_dungeon: 'forge', p_diff: 0, p_secs: 400, p_cls: 'knight' }, BETA)
    const cr = await q1(`select rv, secs from public.clear_records where user_id = $1 and dungeon = 'forge'`, [T])
    ok(c.ok && cr && cr.rv === 1 && cr.secs >= 400 && cr.secs <= 460 && cr.secs === s.sum.cs, '最快通關：clear_records.rv = 1（取最近一場的伺服器紀錄，用戶端無法指定）', cr)
    // 沒有復活的場次：0
    const P = await mk('player', 0), pr = await start(P, PROD)
    const s2 = await call(P, 'run_settle', { p_run: pr, p_rev: (await sv(P)).rev, p_t: 60, p_gold: 0, p_kills: 1, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'dead' }, PROD)
    ok(s2.ok && (await q1(`select rv from public.run_obs where run = $1`, [pr])).rv === 0, '沒有復活的場次：run_obs.rv = 0')
}

// ── 6. 歷史演練（v1.21.0，2026-12-22）：舊版＋patch-revive.sql（套兩次）＝當時的新版；還原檔回到舊版。現在的升級路徑由 test-p0-upgrade.mjs 驗證
{
    const BASE = process.env.REVIVE_BASE || '11c3d08', REL = '8c106ff'
    const root = new URL('../', import.meta.url), rd = (f) => fs.readFileSync(new URL(f, root), 'utf8')
    const old = execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
    const now = await boot({ sql: [execSync(`git show ${REL}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }), rd('supabase/loot.sql')] })
    const beta = fs.existsSync(new URL('supabase/loot-beta.sql', root)) ? [rd('supabase/loot-beta.sql')] : []
    const A = await boot({ sql: [old, rd('supabase/loot.sql'), ...beta] }), patch = rd('supabase/patch-revive.sql')
    const fnSig = async (d) => new Map((await d.query(`select p.oid::regprocedure::text s, md5(replace(p.prosrc, chr(13), '')) h, p.prosecdef, p.provolatile, coalesce(p.proconfig::text, '') c, coalesce(p.proacl::text, '') a
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows.map((r) => [r.s, JSON.stringify(r)]))
    const cols = async (d) => (await d.query(`select table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') x from information_schema.columns
        where table_schema = 'public' and table_name in ('runs', 'run_obs', 'dg_sfirst', 'clear_records') order by 1`)).rows.map((r) => r.x).join('\n')
    const O0 = await fnSig(A.db)
    await A.db.exec(patch); await A.db.exec(patch)
    const N = await fnSig(now.db), Pt = await fnSig(A.db)
    const diff = [...new Set([...N.keys(), ...Pt.keys()])].filter((k) => N.get(k) !== Pt.get(k))
    ok(diff.length === 0, `舊版＋patch-revive.sql 兩次＝當時的新版 schema.sql（${N.size} 個函式：內容、權限、security definer、search_path 都相同）`, diff)
    ok(await cols(A.db) === await cols(now.db), '欄位相同（runs、run_obs、dg_sfirst、clear_records）')
    const cv = await A.db.query(`select v from public.game_config where k = 'revive'`)
    ok(cv.rows.length === 1 && cv.rows[0].v.on.prod === 'off', '套用後的設定：正式站 off')
    await A.db.exec(rd('supabase/patch-revive-rollback.sql'))
    const R = await fnSig(A.db), back = [...new Set([...O0.keys(), ...R.keys()])].filter((k) => O0.get(k) !== R.get(k))
    ok(back.length === 0 && !(await A.db.query(`select 1 from public.game_config where k = 'revive'`)).rows.length, '還原檔：函式回到套用前（run_revive、revive_info 移除），設定移除', back)
}

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
