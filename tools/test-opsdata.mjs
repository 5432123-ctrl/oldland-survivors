// 營運數據接口 v1（@opsdata）的測試：node tools/test-opsdata.mjs
//   PGlite（模擬 Supabase 的預設權限：public 的新函式／表自動授權給 anon、authenticated、service_role）
//   1～6 都在「現在的 schema.sql」上驗證（2026-12-29 起；以前是在舊版＋更新檔的資料庫上測，等於沒有測到現在的函式）
//   7. 歷史演練：2026-12-15 上線的更新檔，用當時的版本比對（現在的升級路徑由 test-p0-upgrade.mjs 驗證）
//   2. 歸因 account_ref：只記第一次、24 小時、清洗、不能直接改欄位、未登入拒絕
//   3. 每日登入 seen_day：冪等、站別、用戶端讀寫不到、長期保存
//   4. ops_api（HTTPS）：沒帶／格式錯／錯的／撤銷／過期的憑證 → 401；玩家與 GM 叫不到；頻率限制；不接受其他查詢；失敗不寫入、不回顯憑證；內部錯誤不外洩細節；沒有 ops_reader
//   5. 快照內容：契約欄位、登入留存不輸出開始記錄前的世代、戰友關係數
//   6. 權限檢查會擋下「對 PUBLIC 開放的函式」；還原檔可以還原、再套一次
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'
import { make, hashHex, sqlLine } from './ops-api-key.mjs'
const root = new URL('..', import.meta.url)
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const was = (c, f = 'supabase/schema.sql') => execSync(`git show ${c}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
const PRE = `alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;`
let fails = 0, passes = 0
const ok = (c, m) => { if (c) passes++; else { fails++; console.log('  ✗ ' + m) } }
const deny = async (db, sql, m) => { try { await db.exec(sql); ok(false, m + '（沒有被拒絕）') } catch (e) { ok(/permission denied|read-only|must be|not allowed/i.test(e.message), m + '：' + e.message) } }
const as = async (db, role, f, uid) => db.transaction(async (tx) => { if (uid) await tx.query(`select set_config('request.jwt.sub', $1, true)`, [uid]); await tx.exec(`set local role ${role}`); return f(tx) })

// ── 1. 帳號
const { db, rpc, anon, user } = await boot({ sql: [PRE, read('../supabase/schema.sql'), read('../supabase/loot.sql')] })
const g1 = await anon(), g2 = await anon(), old = await user('old@example.com'), tst = await user('tester@example.com'), gm = await user('gm@example.com')
for (const u of [g1, g2, old, tst, gm]) await rpc(u, 'account_bootstrap', {}, 'prod.228.0')
await db.exec(`update public.profiles set role = 'tester' where id = '${tst}'; update public.profiles set role = 'gm' where id = '${gm}';
    update public.profiles set created_at = now() - interval '40 days' where id = '${old}';`)
for (const u of [g1, old]) await rpc(u, 'save_put', { p_data: { name: 'x', gold: 123, eq: {} }, p_rev: 0 }, 'prod.228.0')
// ── 2. 歸因
const ref = (u, r, m) => rpc(u, 'account_ref', { p_ref: r, p_utm: m }, 'prod.229.0')
let r = await ref(g1, 'oltest001', { source: 'facebook' })
ok(r.status === 200 && r.body === true, '新帳號第一次記錄來源 → true')
let row = (await db.query(`select ref, utm, ref_at from public.profiles where id = '${g1}'`)).rows[0]
ok(row.ref === 'oltest001' && JSON.stringify(row.utm) === '{"source":"facebook"}' && row.ref_at, '記下 ref／utm／ref_at')
r = await ref(g1, 'other999', { source: 'line' })
ok(r.body === false, '已經記過 → false')
ok(JSON.stringify((await db.query(`select ref, utm, ref_at from public.profiles where id = '${g1}'`)).rows[0]) === JSON.stringify(row), '已經記過的來源不能覆寫')
r = await ref(g2, ` 活動'"; drop table x;--${'a'.repeat(60)}`, { source: 'fb page!', medium: '中文', evil: 'x', content: 'a.b_c-d' })
row = (await db.query(`select ref, utm from public.profiles where id = '${g2}'`)).rows[0]
ok(r.body === true && row.ref === ('droptablex--' + 'a'.repeat(60)).slice(0, 32) && row.ref.length === 32, '清洗 ref：只留合法字元、截斷 32 字（' + row.ref + '）')
ok(JSON.stringify(row.utm) === '{"source":"fbpage","content":"a.b_c-d"}', 'utm 只留四個鍵、清洗後空的鍵不寫（' + JSON.stringify(row.utm) + '）')
const g3 = await anon(); await rpc(g3, 'account_bootstrap', {}, 'prod.229.0')
ok((await ref(g3, '中文 ', { source: '！！' })).body === false && (await db.query(`select ref_at from public.profiles where id = '${g3}'`)).rows[0].ref_at === null, '清洗後是空的 → false、不寫、之後仍可記錄')
ok((await ref(g3, 'x', { source: 'y'.repeat(5000), medium: 'z' })).body === true, '超大 utm 不採用（只留 ref）')
ok((await db.query(`select utm from public.profiles where id = '${g3}'`)).rows[0].utm === null, '超大 utm 沒有寫入')
ok((await ref(old, 'oltest002', { source: 'facebook' })).body === false, '建立超過 24 小時的帳號 → false')
ok((await db.query(`select ref_at from public.profiles where id = '${old}'`)).rows[0].ref_at === null, '舊帳號不被歸因給新活動')
ok((await rpc(null, 'account_ref', { p_ref: 'x' })).status >= 400, '未登入不能呼叫')
await deny(db, `set role authenticated; select set_config('request.jwt.sub', '${g3}', false); update public.profiles set ref = 'hack' where id = '${g3}'`, '玩家不能直接改 profiles.ref')
await db.exec('reset role')

// ── 3. 每日登入
const sd = async (u) => (await db.query(`select day::text, env from public.seen_day where user_id = '${u}' order by env`)).rows
await rpc(g1, 'account_bootstrap', {}, 'prod.229.0'); await rpc(g1, 'account_bootstrap', {}, 'prod.229.0'); await rpc(g1, 'account_bootstrap', {}, 'beta.229.0')
ok((await sd(g1)).length === 1 && (await sd(g1))[0].env === 'prod', '同一天載入三次只有一列；一般玩家送 beta 標頭也算正式站')
await rpc(tst, 'account_bootstrap', {}, 'beta.229.0'); await rpc(tst, 'account_bootstrap', {}, 'prod.229.0')
ok(JSON.stringify((await sd(tst)).map((x) => x.env)) === '["beta","prod"]', '測試帳號在 Beta 與正式站各一列')
const today = (await db.query(`select (now() at time zone 'Asia/Taipei')::date::text d`)).rows[0].d
ok((await sd(g1))[0].day === today, '日期是台灣日期')
{   // 同一天第二次登入不產生新的資料列版本（沒有寫入）
    const x0 = (await db.query(`select xmin::text x from public.seen_day where user_id = '${g1}'`)).rows[0].x
    await rpc(g1, 'account_bootstrap', {}, 'prod.229.0')
    ok((await db.query(`select xmin::text x from public.seen_day where user_id = '${g1}'`)).rows[0].x === x0, '重複登入不改寫既有列')
}
await deny(db, `set role authenticated; select * from public.seen_day`, '玩家讀不到 seen_day'); await db.exec('reset role')
await deny(db, `set role authenticated; insert into public.seen_day values ('${g1}', current_date - 1, 'prod')`, '玩家寫不進 seen_day'); await db.exec('reset role')
await deny(db, `set role anon; select * from public.seen_day`, 'anon 讀不到 seen_day'); await db.exec('reset role')
{   // seen_day 不存在時登入照常（失敗不影響登入）
    await db.exec(`alter table public.seen_day rename to seen_day_x`)
    const b = await rpc(g2, 'account_bootstrap', {}, 'prod.229.0')
    ok(b.status === 200 && b.body.role === 'player', 'seen_day 寫不進去時登入照常')
    await db.exec(`alter table public.seen_day_x rename to seen_day`)
}
await db.exec(`insert into public.seen_day values ('${old}', (now() at time zone 'Asia/Taipei')::date - 401, 'prod'), ('${old}', (now() at time zone 'Asia/Taipei')::date - 399, 'prod')`)
await db.query(`select public._asset_prune()`)
ok((await db.query(`select count(*)::int n from public.seen_day where user_id = '${old}' and day < current_date - 390`)).rows[0].n === 2, '每日登入長期保存：每天的清理不刪舊紀錄（P0-19 裁定；原本是 400 天）')

// ── 4. ops_api（營運部的 HTTPS 接口）
const K1 = make(), K2 = make(), K3 = make()
await db.exec(sqlLine('ops-a', hashHex(K1), 180) + sqlLine('ops-old', hashHex(K2), 180) + `insert into public.ops_keys (label, hash, expires_at) values ('ops-exp', '\\x${hashHex(K3)}', now() - interval '1 minute');`)
await db.exec(`update public.ops_keys set revoked_at = now() where label = 'ops-old'`)
const api = (key, what, uid = null) => rpc(uid, 'ops_api', what === undefined ? {} : { p_what: what }, undefined, undefined, undefined, key === undefined ? undefined : { 'x-ol-ops-key': key })
const keyRow = async (l) => (await db.query(`select n_used::int n, last_used_at, last_snapshot_at, last_attribution_at, xmin::text x from public.ops_keys where label = $1`, [l])).rows[0]
const seen = [] // 所有回應：之後確認沒有任何一個回顯憑證
const call = async (...a) => { const r = await api(...a); seen.push(r); return r }
const k0 = await keyRow('ops-a')
for (const [k, m] of [[undefined, '沒帶憑證'], ['', '空字串'], ['olk_short', '格式錯'], ['Bearer ' + K1, '多了前綴'], [K1 + 'x', '多一個字'], [make(), '格式對但不存在'], [K2, '已撤銷'], [K3, '已過期'], [`olk_'; select 1; --${'a'.repeat(30)}`, 'SQL 字元'], ['olk_' + 'A'.repeat(5000), '超長']]) {
    const r = await call(k, 'snapshot')
    ok(r.status === 401 && JSON.stringify(r.body) === '{"error":"unauthorized"}', m + ' → 401 unauthorized（' + r.status + ' ' + JSON.stringify(r.body).slice(0, 80) + '）')
}
ok((await keyRow('ops-a')).x === k0.x && (await keyRow('ops-old')).n === 0, '失敗的請求不寫入任何東西（不會因為被亂試而產生寫入）')
let rs = await call(K1, 'snapshot')
ok(rs.status === 200 && rs.body.schema === 'oldland.ops.snapshot/1' && rs.body.source.env === 'prod', '有效憑證取得快照（200，原契約 JSON）')
const snap = rs.body
for (const k of ['at', 'day', 'accounts', 'daily', 'cohorts', 'coverage', 'newbie', 'econ', 'market', 'friends', 'raids', 'bugs', 'flags_open', 'ops']) ok(k in snap, '快照有 ' + k)
ok(!('error' in snap), '成功的回應不夾帶額外欄位')
const direct = (await db.query(`select public.ops_snapshot() s`)).rows[0].s
ok(JSON.stringify(Object.keys(direct).sort()) === JSON.stringify(Object.keys(snap).sort()), 'ops_api 回傳的欄位和 ops_snapshot() 完全相同（契約不變）')
rs = await call(K1, 'snapshot')
ok(rs.status === 429 && rs.body.error === 'rate_limited' && rs.body.retry_after >= 1 && rs.body.retry_after <= 60 && Number(rs.headers['Retry-After']) === rs.body.retry_after, '同一把憑證 60 秒內再取快照 → 429＋Retry-After（' + JSON.stringify(rs.body) + '）')
let ra = await call(K1, 'attribution')
ok(ra.status === 200 && ra.body.schema === 'oldland.mkt.attribution/1' && Array.isArray(ra.body.items) && 'organic' in ra.body, '歸因查詢獨立計算頻率 → 200（原契約 JSON）')
ok((await call(K1, 'attribution')).status === 429, '歸因 60 秒內再取 → 429')
const k1 = await keyRow('ops-a')
ok(k1.n === 2 && k1.last_used_at && k1.last_snapshot_at && k1.last_attribution_at, '記錄使用次數與時間（成功 2 次；被限制的不算）')
for (const w of [undefined, null, '', 'both', 'SNAPSHOT', "snapshot'; select 1; --", 'select * from public.saves', 'ops_keys']) {
    const r = await call(K1, w)
    ok(r.status === 400 && r.body.error === 'bad_request', '不接受其他查詢：' + JSON.stringify(w) + ' → 400')
}
ok((await keyRow('ops-a')).n === 2, '被拒絕的查詢不計次')
await db.exec(`update public.ops_keys set last_snapshot_at = now() - interval '61 seconds' where label = 'ops-a'`)
ok((await call(K1, 'snapshot')).status === 200, '60 秒後可以再取')
// 玩家、GM：帶著有效憑證也叫不到（ops_api 只授權給 anon；登入中的玩家是 authenticated）
await db.exec(`update public.ops_keys set last_snapshot_at = null, last_attribution_at = null where label = 'ops-a'`)
for (const [u, m] of [[g1, '訪客玩家'], [old, 'Google 玩家'], [gm, 'GM']]) {
    const r = await call(K1, 'snapshot', u)
    ok([401, 403].includes(r.status) && !(r.body && r.body.schema), m + '帶有效憑證也叫不到 ops_api（' + r.status + '）')
}
for (const [u, m] of [[g1, '玩家'], [null, '未登入'], [gm, 'GM']]) ok([401, 403].includes((await rpc(u, 'ops_snapshot')).status) && [401, 403].includes((await rpc(u, 'ops_attribution')).status), m + '叫不到 ops_snapshot／ops_attribution')
await deny(db, `set role anon; select * from public.ops_keys`, 'anon 讀不到 ops_keys'); await db.exec('reset role')
await deny(db, `set role authenticated; select * from public.ops_keys`, '玩家讀不到 ops_keys'); await db.exec('reset role')
await deny(db, `set role anon; update public.ops_keys set revoked_at = null where label = 'ops-old'`, 'anon 不能復原撤銷的憑證'); await db.exec('reset role')
await deny(db, `set role anon; select public.ops_snapshot()`, 'anon 不能直接執行 ops_snapshot'); await db.exec('reset role')
ok((await db.query(`select count(*)::int n from public.ops_keys o where o::text like '%olk_%'`)).rows[0].n === 0, '資料庫裡沒有任何憑證明文（只有 SHA-256）')
// 內部錯誤：不回傳錯誤細節，照樣計次
await db.exec(`alter table public.seen_day rename to seen_day_x`)
let ri = await call(K1, 'snapshot')
ok(ri.status === 500 && JSON.stringify(ri.body) === '{"error":"internal"}', '內部錯誤只回 500 internal，不洩漏細節（' + JSON.stringify(ri.body) + '）')
await db.exec(`alter table public.seen_day_x rename to seen_day`)
ok((await call(K1, 'snapshot')).status === 429, '失敗的計算也算一次（不能靠反覆失敗繞過頻率限制）')
ok(seen.every((r) => !JSON.stringify(r).includes(K1) && !JSON.stringify(r).includes(K2) && !JSON.stringify(r).includes(K3) && !JSON.stringify(r).includes('olk_')), '沒有任何回應（含錯誤）回顯憑證')
{   // 函式本身：security definer＋固定 search_path、volatile、只有 anon 能執行、沒有任何角色叫 ops_reader
    const f = (await db.query(`select p.prosecdef d, p.provolatile v, p.proconfig::text c, has_function_privilege('public', p.oid, 'execute') pub, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('service_role', p.oid, 'execute') sr from pg_proc p where p.oid = 'public.ops_api(text)'::regprocedure`)).rows[0]
    ok(f.d && f.v === 'v' && /search_path=/.test(f.c) && !f.pub && f.a && !f.u, 'ops_api：security definer、search_path 固定、只有 anon 能執行（' + JSON.stringify(f) + '）')
    ok((await db.query(`select count(*)::int n from pg_roles where rolname = 'ops_reader'`)).rows[0].n === 0, '沒有建立 ops_reader（營運部沒有資料庫登入帳號）')
    const src = (await db.query(`select prosrc from pg_proc where oid = 'public.ops_api(text)'::regprocedure`)).rows[0].prosrc
    ok(!/\bexecute\b\s+(format|'|\w+\s*\|\|)/i.test(src) && !/raise\s+(exception|notice|log|warning)/i.test(src), 'ops_api 沒有動態 SQL、不丟例外或記錄（不在錯誤紀錄留下請求內容）')
}
// stable：彙總函式裡不能寫入（資料庫保證）
await db.exec(`create or replace function public._t_stable() returns int language plpgsql stable as $$ begin insert into public.seen_day values ('${g1}', current_date - 9, 'prod'); return 1; end $$`)
try { await db.query('select public._t_stable()'); ok(false, 'stable 函式竟然能寫入') } catch (e) { ok(/non-volatile/.test(e.message), 'stable 函式裡的寫入被資料庫拒絕：' + e.message) }
await db.exec('drop function public._t_stable()')

// ── 5. 快照內容
{
    // 註冊在開始記錄之前的世代不輸出（不當成 0）；之後的世代有 d1
    const n1 = await anon(), n2 = await anon()
    await rpc(n1, 'account_bootstrap', {}, 'prod.229.0'); await rpc(n2, 'account_bootstrap', {}, 'prod.229.0')
    await db.exec(`update public.profiles set created_at = now() - interval '2 days' where id in ('${n1}', '${n2}');
        update public.profiles set created_at = now() - interval '6 days' where id = '${g2}';
        delete from public.seen_day; insert into public.seen_day select id, (now() at time zone 'Asia/Taipei')::date - 2, 'prod' from public.profiles where id in ('${n1}', '${n2}');
        insert into public.seen_day values ('${n1}', (now() at time zone 'Asia/Taipei')::date - 1, 'prod');
        insert into public.friends (env, user_id, fid) values ('prod', '${g1}', '${g2}'), ('prod', '${g2}', '${g1}');
        insert into public.friend_reqs (env, from_uid, to_uid, at) values ('prod', '${g1}', '${n1}', now()), ('prod', '${g1}', '${n2}', now() - interval '20 days')`)
    const s = (await db.query(`select public.ops_snapshot() s`)).rows[0].s
    const lc = s.login_cohorts || []
    const d2 = (await db.query(`select ((now() at time zone 'Asia/Taipei')::date - 2)::text d`)).rows[0].d
    const c2 = lc.find((x) => x.day === d2)
    ok(lc.length >= 1 && lc.every((x) => x.day >= d2) && c2 && c2.n === 2 && c2.d1 === 1, '登入留存：只輸出開始記錄後的世代，d1 正確（' + JSON.stringify(lc) + '）')
    ok(s.coverage.seen_day && s.coverage.seen_day[0] === d2, 'coverage 有 seen_day 的起始日')
    ok('raid_rooms' in s.coverage, 'coverage 有團本房間的涵蓋範圍')
    ok(s.friends.links === 2 && s.friends.pairs === 1 && s.friends.users === 2 && s.friends.pending === 1, '戰友：links 是雙向列數、pairs 是關係數、pending 不含逾期邀請（' + JSON.stringify(s.friends) + '）')
    // P2-03A：正式開服的新功能（活躍任務、小瑪莉、自動狩獵），只有彙總、只算正式站
    ok(s.act === null && s.vwheel === null && s.hunt === null, '新功能還沒有資料：null（資料不足），不是 0')
    await db.exec(`with w as (select date_trunc('week', now() at time zone 'Asia/Taipei')::date wk) insert into public.act_week (user_id, env, wk, pts, dia) select u::uuid, e, w.wk, p, d from w, (values ('${n1}', 'prod', 80, 1200), ('${n2}', 'prod', 25, 200), ('${g1}', 'prod', 0, 0), ('${n1}', 'beta', 100, 2000)) t(u, e, p, d);
        insert into public.vw_ops (user_id, key, env, n, cost, res, dia, gold, var, pool) values ('${n1}', 'p2-a', 'prod', 10, 100000, '[]', 40, 3500, 1, 'x'), ('${n1}', 'p2-b', 'prod', 1, 10000, '[]', 0, 500, 1, 'x'), ('${n2}', 'p2-c', 'prod', 1, 10000, '[]', 10, 0, 1, 'x'), ('${n2}', 'p2-d', 'beta', 10, 100000, '[]', 1000, 0, 1, 'x');
        insert into public.hunt_day (user_id, env, day, used_s, card_s, runs) values ('${n1}', 'prod', (now() at time zone 'Asia/Taipei')::date, 0, 3600, 9), ('${n2}', 'beta', (now() at time zone 'Asia/Taipei')::date, 0, 7200, 18)`)
    const s1 = (await db.query(`select public.ops_snapshot() s`)).rows[0].s
    ok(JSON.stringify(s1.act && s1.act[0].slice(1)) === '[2,2,1,1,0,1400]', '活躍任務：得分人數、各階段人數、已發鑽石（' + JSON.stringify(s1.act) + '）')
    ok(JSON.stringify(s1.vwheel && s1.vwheel[0].slice(1)) === '[2,12,120000,50,4000,11]', '小瑪莉：人數、次數、投入、鑽石、退回、單人最多（' + JSON.stringify(s1.vwheel) + '）')
    ok(JSON.stringify(s1.hunt && s1.hunt[0].slice(1)) === '[1,9,3600]', '自動狩獵：人數、場次、秒數（' + JSON.stringify(s1.hunt) + '）')
    ok(![n1, n2, g1].some((u) => JSON.stringify([s1.act, s1.vwheel, s1.hunt]).includes(u.slice(0, 8))), '新欄位不含帳號代碼')
    await db.exec(`delete from public.seen_day`)
    const s0 = (await db.query(`select public.ops_snapshot() s`)).rows[0].s
    ok(s0.login_cohorts === null, '還沒有任何登入紀錄時 login_cohorts 是 null（資料不足），不是 0')
}

// ── 正式服唯讀查核 SQL 可以執行，而且在套用後的資料庫上結果符合期望
{
    await db.exec(`create function public._t_trg() returns trigger language plpgsql security definer as $$ begin return new; end $$; grant execute on function public._t_trg() to public`) // 模擬平台的 trigger 函式（不能直接呼叫）
    const res = await db.exec(read('../supabase/ops-data-audit-readonly.sql'))
    const sel = res.filter((x) => x.fields && x.fields.length && !/QUERY PLAN/.test(x.fields[0].name))
    ok(sel[1].rows.length === 1 && sel[1].rows[0].callable === false && !sel[1].rows.some((x) => x.callable), '查核 2：trigger 函式列出但標成不能呼叫，沒有能呼叫的')
    ok(sel[2].rows.length >= 2 && sel[2].rows.every((x) => Number(x.ops_reader_should_be_0) === 0), '查核 3：API 角色設定、沒有 ops_reader')
    const fpr = Object.fromEntries(sel[4].rows.map((x) => [x.f, x]))
    ok(sel[4].rows.length === 6 && sel[4].rows.every((x) => x.definer && /search_path=/.test(String(x.proconfig))), '查核 5：6 個函式都在、security definer、search_path 固定（指紋是 2026-12-15 那一版的，放在歷史演練核對）')
    ok(fpr.ops_api.anon && !fpr.ops_api.auth && !fpr.ops_api.pub && ['ops_snapshot', 'ops_attribution'].every((k) => !fpr[k].anon && !fpr[k].auth && !fpr[k].pub) && fpr.account_ref.auth && !fpr.account_ref.anon, '查核 5：權限符合（ops_api 只有 anon、彙總函式誰都不能、account_ref 只有登入玩家）')
    ok(sel[5].rows.length === 2 && sel[5].rows.every((x) => x.rls && !x.anon && !x.auth && !x.pub), '查核 6：ops_keys、seen_day 開 RLS、用戶端沒有任何權限')
    ok(sel[6].rows.length === 3 && sel[6].rows.filter((x) => x.active).length === 1 && !('hash' in sel[6].rows[0]), '查核 7：憑證清單（不含雜湊），有效的只有一把')
    ok(res.some((x) => x.fields && x.fields[0] && /QUERY PLAN/.test(x.fields[0].name)), '查核 9：快照耗時（explain analyze）可以執行')
}
// ── 6. 權限檢查會擋下對 PUBLIC 開放的函式；還原與再套用
const sec = read('../supabase/schema.sql'), part = sec.slice(sec.indexOf('-- @opsdata-begin'), sec.indexOf('-- @opsdata-end'))
try { await db.exec('begin;' + part + 'commit;'); ok(true) } catch (e) { ok(false, '對 PUBLIC 開放但不能直接呼叫的 trigger 函式（平台的 rls_auto_enable 那類）不應該讓更新檔失敗：' + e.message); await db.exec('rollback').catch(() => { }) }
await db.exec('drop function public._t_trg()')
for (const [mk, m] of [
    ["create function public.leaky() returns int language sql as 'select 1'; grant execute on function public.leaky() to public", '對 PUBLIC 開放的一般函式'],
    ["create function public.leaky() returns int language sql security definer as 'select 1'; grant execute on function public.leaky() to public", '對 PUBLIC 開放的 security definer 函式'],
    ["create function public.leaky() returns setof record language sql as 'select 1'; grant execute on function public.leaky() to public", '對 PUBLIC 開放、回傳 record 的函式'],
]) {
    await db.exec(mk)
    try { await db.exec('begin;' + part + 'commit;'); ok(false, '權限檢查沒有擋下' + m) } catch (e) { ok(/對 PUBLIC 開放執行的函式.*leaky/.test(e.message), '權限檢查擋下' + m) }
    await db.exec('rollback').catch(() => { }); await db.exec('drop function public.leaky')
}
for (const [mk, undo, m, re] of [
    ['grant execute on function public.ops_api(text) to authenticated', 'revoke execute on function public.ops_api(text) from authenticated', 'ops_api 開給登入玩家', /ops_api 的權限/],
    ['grant execute on function public.ops_snapshot() to anon', 'revoke execute on function public.ops_snapshot() from anon', '彙總函式開給 anon', /彙總函式開放/],
    ['grant select on public.ops_keys to authenticated', 'revoke select on public.ops_keys from authenticated', 'ops_keys 開給玩家', /資料表開放/],
    ['create role ops_reader login', 'drop role ops_reader', '有 ops_reader', /ops_reader/],
]) {
    const tail = part.slice(part.lastIndexOf('-- 權限檢查'))
    await db.exec(mk)
    try { await db.exec(tail); ok(false, '權限檢查沒有擋下' + m) } catch (e) { ok(re.test(e.message), '權限檢查擋下' + m + '：' + e.message) }
    await db.exec(undo)
}
await db.close()
// ── 7. 歷史演練：v1.18.3 之後上線的 patch-opsdata.sql（ab15d88 的前一版 → 當時的新版 b16cdf6）
{
    const BASE = was('82a508c'), REL = was('b16cdf6'), LOOT = was('b16cdf6', 'supabase/loot.sql')
    const { db, rpc, anon, user, refresh } = await boot({ sql: [PRE, BASE, LOOT] })
    const g1 = await anon(), old = await user('old@example.com')
    for (const u of [g1, old]) { await rpc(u, 'account_bootstrap', {}, 'prod.228.0'); await rpc(u, 'save_put', { p_data: { name: 'x', gold: 123, eq: {} }, p_rev: 0 }, 'prod.228.0') }
    const dump = async () => JSON.stringify((await db.query(`select (select jsonb_agg(to_jsonb(s) - 'updated_at' order by user_id) from public.saves s) a,
        (select jsonb_agg(to_jsonb(p) - 'last_seen' - 'ref' - 'utm' - 'ref_at' order by id) from public.profiles p) b,
        (select count(*) from public.mails) c, (select count(*) from public.asset_log) d, (select jsonb_agg(to_jsonb(g) order by k) from public.game_config g) e`)).rows[0])
    const before = await dump()
    const patch = read('../supabase/patch-opsdata.sql')
    await db.exec(patch); await db.exec(patch); await refresh()
    ok(before === await dump(), '套用更新檔後玩家存檔、帳號、信件、履歷、設定不變')
    ok((await db.query(`select count(*)::int n from public.profiles where ref is not null or utm is not null or ref_at is not null`)).rows[0].n === 0, '既有帳號的歸因欄位維持 null（不回填）')
    ok((await db.query(`select count(*)::int n from public.seen_day`)).rows[0].n === 0, '不捏造歷史登入紀錄（套用時 seen_day 是空的）')
    { // 查核 SQL 裡的函式指紋是這一次部署的版本
        const sel = (await db.exec(was('b16cdf6', 'supabase/ops-data-audit-readonly.sql'))).filter((x) => x.fields && x.fields.length && !/QUERY PLAN/.test(x.fields[0].name))
        ok(sel[0].rows.every((x) => x.state === 'new') && sel[4].rows.length === 6 && sel[4].rows.every((x) => x.ok), '查核 1、5：套用後的函式指紋和當時的查核 SQL 一致')
    }
    // 和整份新版 schema.sql 建出來的函式一字不差
    {
        const full = await boot({ sql: [PRE, REL, LOOT] })
        const q = `select p.oid::regprocedure::text f, md5(p.prosrc) h, coalesce(array_to_string(p.proconfig, ','), '') c, p.provolatile v, p.prosecdef d,
            has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`
        const A = (await db.query(q)).rows, B = (await full.db.query(q)).rows
        const diff = B.filter((b) => JSON.stringify(A.find((a) => a.f === b.f)) !== JSON.stringify(b)).map((b) => b.f)
        ok(A.length === B.length && !diff.length, '舊版＋更新檔（兩次）＝整份新版（函式內容、設定、權限）' + (diff.length ? '：' + diff.join(' ') : ''))
        const cols = `select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' and table_name in ('profiles', 'seen_day') order by 1, 2`
        ok(JSON.stringify((await db.query(cols)).rows) === JSON.stringify((await full.db.query(cols)).rows), '欄位與新版一致')
        await full.db.close()
    }
    await rpc(g1, 'account_bootstrap', {}, 'prod.229.0')
    const keep = await dump()
    await db.exec(read('../supabase/patch-opsdata-rollback.sql')); await db.exec(read('../supabase/patch-opsdata-rollback.sql'))
    ok((await db.query(`select to_regclass('public.seen_day') t, to_regclass('public.ops_keys') k, to_regprocedure('public.ops_snapshot()') f, to_regprocedure('public.ops_api(text)') a`)).rows.every((x) => !x.t && !x.k && !x.f && !x.a), '還原：資料表、函式都移除（執行兩次也可以）')
    ok(keep === await dump(), '還原後玩家資料不變')
    {
        const base = await boot({ sql: [PRE, BASE, LOOT] })
        const q = `select p.oid::regprocedure::text f, md5(p.prosrc) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`
        ok(JSON.stringify((await db.query(q)).rows) === JSON.stringify((await base.db.query(q)).rows), '還原後所有函式和 origin/main 一致')
        await base.db.close()
    }
    ok((await rpc(g1, 'account_bootstrap', {}, 'prod.229.0')).status === 200, '還原後登入照常')
    await db.exec(patch)
    ok((await db.query(`select to_regclass('public.seen_day') is not null t, to_regclass('public.ops_keys') is not null k, (select count(*)::int from public.ops_keys) n`)).rows.every((x) => x.t && x.k && x.n === 0), '還原後可以再套用（憑證表是空的：要重新發憑證）')
    await refresh()
    {   // 前置檢查：正式服的函式和 origin/main 不一樣就整份不套
        await db.exec(read('../supabase/patch-opsdata-rollback.sql'))
        await db.exec(`create or replace function public._asset_prune() returns jsonb language plpgsql security definer set search_path = '' as $$ begin return '{}'::jsonb; end $$`)
        try { await db.exec(patch); ok(false, '前置檢查沒有擋下不一致的函式') } catch (e) { ok(/不一致/.test(e.message), '前置檢查擋下和 origin/main 不一致的函式') }
        await db.exec('rollback').catch(() => { })
    }
    await db.close()
}
console.log(`${fails ? '✗' : '✓'} test-opsdata：${passes} 項通過，${fails} 項失敗`)
process.exit(fails ? 1 : 0)
