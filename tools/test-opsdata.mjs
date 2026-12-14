// 營運數據接口 v1（@opsdata）的測試：node tools/test-opsdata.mjs
//   PGlite（模擬 Supabase 的預設權限：public 的新函式／表自動授權給 anon、authenticated、service_role）
//   1. 升級預演：origin/main 的 schema.sql ＋ 玩家資料 → 套 patch-opsdata.sql 兩次 → 函式和整份新版 schema.sql 一字不差、玩家資料不變
//   2. 歸因 account_ref：只記第一次、24 小時、清洗、不能直接改欄位、未登入拒絕
//   3. 每日登入 seen_day：冪等、站別、用戶端讀寫不到、保留期限清理
//   4. ops_reader：只能執行兩個函式、讀不到任何表、偽造 JWT 也呼叫不到玩家函式、改成讀寫交易也寫不進去、不屬於任何角色
//   5. 快照內容：契約欄位、登入留存不輸出開始記錄前的世代、戰友關係數
//   6. 權限檢查會擋下「對 PUBLIC 開放的函式」；還原檔可以還原、再套一次
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'
import { scram } from './ops-reader-password.mjs'
const root = new URL('..', import.meta.url)
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const baseSchema = execSync('git show origin/main:supabase/schema.sql', { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
const PRE = `alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;`
let fails = 0, passes = 0
const ok = (c, m) => { if (c) passes++; else { fails++; console.log('  ✗ ' + m) } }
const deny = async (db, sql, m) => { try { await db.exec(sql); ok(false, m + '（沒有被拒絕）') } catch (e) { ok(/permission denied|read-only|must be|not allowed/i.test(e.message), m + '：' + e.message) } }
const as = async (db, role, f, uid) => db.transaction(async (tx) => { if (uid) await tx.query(`select set_config('request.jwt.sub', $1, true)`, [uid]); await tx.exec(`set local role ${role}`); return f(tx) })

// ── 1. 升級預演
const { db, rpc, anon, user, refresh } = await boot({ sql: [PRE, baseSchema, read('../supabase/loot.sql')] })
const g1 = await anon(), g2 = await anon(), old = await user('old@example.com'), tst = await user('tester@example.com'), gm = await user('gm@example.com')
for (const u of [g1, g2, old, tst, gm]) await rpc(u, 'account_bootstrap', {}, 'prod.228.0')
await db.exec(`update public.profiles set role = 'tester' where id = '${tst}'; update public.profiles set role = 'gm' where id = '${gm}';
    update public.profiles set created_at = now() - interval '40 days' where id = '${old}';`)
for (const u of [g1, old]) await rpc(u, 'save_put', { p_data: { name: 'x', gold: 123, eq: {} }, p_rev: 0 }, 'prod.228.0')
const dump = async () => JSON.stringify((await db.query(`select (select jsonb_agg(to_jsonb(s) - 'updated_at' order by user_id) from public.saves s) a,
    (select jsonb_agg(to_jsonb(p) - 'last_seen' - 'ref' - 'utm' - 'ref_at' order by id) from public.profiles p) b,
    (select count(*) from public.mails) c, (select count(*) from public.asset_log) d, (select jsonb_agg(to_jsonb(g) order by k) from public.game_config g) e`)).rows[0])
const before = await dump()
const patch = read('../supabase/patch-opsdata.sql')
await db.exec(patch); await db.exec(patch); await refresh()
ok(before === await dump(), '套用更新檔後玩家存檔、帳號、信件、履歷、設定不變')
ok((await db.query(`select count(*)::int n from public.profiles where ref is not null or utm is not null or ref_at is not null`)).rows[0].n === 0, '既有帳號的歸因欄位維持 null（不回填）')
ok((await db.query(`select count(*)::int n from public.seen_day`)).rows[0].n === 0, '不捏造歷史登入紀錄（套用時 seen_day 是空的）')
// 和整份新版 schema.sql 建出來的函式一字不差
{
    const full = await boot({ sql: [PRE, read('../supabase/schema.sql'), read('../supabase/loot.sql')] })
    const q = `select p.oid::regprocedure::text f, md5(p.prosrc) h, coalesce(array_to_string(p.proconfig, ','), '') c, p.provolatile v, p.prosecdef d,
        has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('ops_reader', p.oid, 'execute') o
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`
    const A = (await db.query(q)).rows, B = (await full.db.query(q)).rows
    const diff = B.filter((b) => JSON.stringify(A.find((a) => a.f === b.f)) !== JSON.stringify(b)).map((b) => b.f)
    ok(A.length === B.length && !diff.length, '舊版＋更新檔（兩次）＝整份新版（函式內容、設定、權限）' + (diff.length ? '：' + diff.join(' ') : ''))
    const cols = `select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' and table_name in ('profiles', 'seen_day') order by 1, 2`
    ok(JSON.stringify((await db.query(cols)).rows) === JSON.stringify((await full.db.query(cols)).rows), '欄位與新版一致')
    await full.db.close()
}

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
const pr = (await db.query(`select public._asset_prune() r`)).rows[0].r
ok(pr.seen_day === 1 && (await sd(old)).length === 1, '保留期限：刪 400 天以前的登入紀錄')

// ── 4. ops_reader
const fx = (await db.query(`select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and has_function_privilege('ops_reader', p.oid, 'execute') order by 1`)).rows.map((x) => x.f)
ok(JSON.stringify(fx) === '["ops_attribution()","ops_snapshot()"]', 'ops_reader 在 public 只能執行兩個函式：' + fx.join(' '))
const tb = (await db.query(`select c.oid::regclass::text t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not in ('pg_catalog', 'information_schema') and c.relkind in ('r','p','v','m','S') and has_table_privilege('ops_reader', c.oid, 'select')`)).rows
ok(tb.length === 0, 'ops_reader 讀不到任何資料表：' + tb.map((x) => x.t).join(' '))
const ro = (await db.query(`select rolsuper, rolinherit, rolcreaterole, rolbypassrls, rolconnlimit, rolcanlogin, rolpassword is null nopw from pg_authid where rolname = 'ops_reader'`)).rows[0]
ok(!ro.rolsuper && !ro.rolinherit && !ro.rolcreaterole && !ro.rolbypassrls && ro.rolconnlimit === 2 && ro.rolcanlogin && ro.nopw, 'ops_reader 角色屬性（noinherit、連線數 2、沒有密碼＝還不能登入）')
ok((await db.query(`select count(*)::int n from pg_auth_members where member = 'ops_reader'::regrole`)).rows[0].n === 0, 'ops_reader 不屬於任何角色')
// 以 ops_reader 登入時 SET ROLE 只能切到自己是成員的角色（PGlite 的連線身分是超級使用者，不能直接試 SET ROLE，所以查成員關係）
ok((await db.query(`select bool_or(pg_has_role('ops_reader', r.oid, 'member')) b from pg_roles r where r.rolname <> 'ops_reader'`)).rows[0].b === false, 'ops_reader 不能切換成其他任何角色（不是任何角色的成員）')
const snap = await as(db, 'ops_reader', async (tx) => (await tx.query(`select public.ops_snapshot() s`)).rows[0].s)
ok(snap && snap.schema === 'oldland.ops.snapshot/1' && snap.source.env === 'prod', 'ops_reader 可以取得快照')
for (const k of ['at', 'day', 'accounts', 'daily', 'cohorts', 'coverage', 'newbie', 'econ', 'market', 'friends', 'raids', 'bugs', 'flags_open', 'ops']) ok(k in snap, '快照有 ' + k)
const at = await as(db, 'ops_reader', async (tx) => { const a = (await tx.query(`select public.ops_snapshot() s`)).rows[0]; return (await tx.query(`select public.ops_attribution() a`)).rows[0].a })
ok(at.schema === 'oldland.mkt.attribution/1' && Array.isArray(at.items), '同一個交易裡先快照再歸因（鎖可以重入）')
for (const [sql, m] of [
    ['select count(*) from public.profiles', '直接讀 profiles'], ['select * from public.seen_day', '直接讀 seen_day'], ['select data from public.saves', '直接讀 saves'],
    [`select * from auth.users`, '讀 auth.users'], [`select public.account_ref('x', null)`, '呼叫 account_ref'],
    [`select public._asset_prune()`, '呼叫內部函式'],
]) await deny(db, `set role ops_reader; ${sql}`, 'ops_reader ' + m), await db.exec('reset role')
// 偽造 JWT：自己設定 request.jwt.* 冒充玩家，也呼叫不到任何玩家函式（沒有執行權限）
for (const fn of ['account_bootstrap()', `save_put('{}'::jsonb, 1)`, 'gm_upkeep()', `account_ref('x')`])
    await deny(db, `select set_config('request.jwt.sub', '${g1}', false); select set_config('request.jwt.claims', '{"sub":"${g1}","role":"authenticated"}', false); set role ops_reader; select public.${fn}`, 'ops_reader 偽造身分呼叫 ' + fn), await db.exec(`reset role; select set_config('request.jwt.sub', '', false)`)
// 唯讀預設可以被連線端改掉——真正擋住寫入的是權限
await deny(db, `set role ops_reader; set default_transaction_read_only = off; begin read write; insert into public.seen_day values ('${g1}', current_date - 3, 'prod'); commit`, 'ops_reader 改成讀寫交易也寫不進去')
await db.exec('rollback').catch(() => { }); await db.exec('reset role')
// 玩家與訪客叫不到營運函式（PostgREST 會回權限錯誤）
for (const [u, m] of [[g1, '訪客'], [null, '未登入']]) ok([401, 403].includes((await rpc(u, 'ops_snapshot')).status) && [401, 403].includes((await rpc(u, 'ops_attribution')).status), m + '叫不到 ops_snapshot／ops_attribution')
ok((await rpc(gm, 'ops_snapshot')).status === 403, 'GM 的玩家登入也叫不到（只給 ops_reader）')
{   // 密碼工具產生的 SCRAM 驗證值，資料庫原樣接受（不會再雜湊一次）；之後角色可以登入
    const v = scram('test-only-' + crypto.randomBytes(8).toString('hex'), crypto.randomBytes(16)).verifier
    await db.exec(`alter role ops_reader password '${v}'`)
    ok((await db.query(`select rolpassword from pg_authid where rolname = 'ops_reader'`)).rows[0].rolpassword === v, 'SCRAM 驗證值原樣存入（明文密碼不經過資料庫）')
    await db.exec(`alter role ops_reader password null`)
}
// stable：函式裡不能寫入（資料庫保證）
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
    const s = await as(db, 'ops_reader', async (tx) => (await tx.query(`select public.ops_snapshot() s`)).rows[0].s)
    const lc = s.login_cohorts || []
    const d2 = (await db.query(`select ((now() at time zone 'Asia/Taipei')::date - 2)::text d`)).rows[0].d
    const c2 = lc.find((x) => x.day === d2)
    ok(lc.length >= 1 && lc.every((x) => x.day >= d2) && c2 && c2.n === 2 && c2.d1 === 1, '登入留存：只輸出開始記錄後的世代，d1 正確（' + JSON.stringify(lc) + '）')
    ok(s.coverage.seen_day && s.coverage.seen_day[0] === d2, 'coverage 有 seen_day 的起始日')
    ok('raid_rooms' in s.coverage, 'coverage 有團本房間的涵蓋範圍')
    ok(s.friends.links === 2 && s.friends.pairs === 1 && s.friends.users === 2 && s.friends.pending === 1, '戰友：links 是雙向列數、pairs 是關係數、pending 不含逾期邀請（' + JSON.stringify(s.friends) + '）')
    await db.exec(`delete from public.seen_day`)
    const s0 = await as(db, 'ops_reader', async (tx) => (await tx.query(`select public.ops_snapshot() s`)).rows[0].s)
    ok(s0.login_cohorts === null, '還沒有任何登入紀錄時 login_cohorts 是 null（資料不足），不是 0')
}

// ── 正式服唯讀查核 SQL 可以執行，而且在套用後的資料庫上結果符合期望
{
    const res = await db.exec(read('../supabase/ops-reader-audit-readonly.sql'))
    const sel = res.filter((x) => x.fields && x.fields.length && !/QUERY PLAN/.test(x.fields[0].name))
    ok(sel[0].rows.every((x) => x.state === 'new'), '查核 1：函式是 new')
    ok(sel[1].rows.length === 0, '查核 2：沒有對 PUBLIC 開放的 public 函式')
    ok(sel[4].rows.length === 0, '查核 4b：沒有 PUBLIC 能建立物件的 schema')
    ok(JSON.stringify(sel[6].rows.map((x) => x.fn).sort()) === '["ops_attribution()","ops_snapshot()"]', '查核 6：ops_reader 只能執行兩個函式（' + sel[6].rows.map((x) => x.schema + '.' + x.fn).join(' ') + '）')
    ok(sel[7].rows.length === 0, '查核 7：ops_reader 沒有任何資料表權限')
    ok(sel[8].rows.length === 0, '查核 7b：ops_reader 不能在任何 schema 建立物件')
    ok(sel[10].rows.length === 5 && sel[10].rows.every((x) => x.ok), '查核 9：函式指紋全部一致')
    ok(res.some((x) => x.fields && x.fields[0] && /QUERY PLAN/.test(x.fields[0].name)), '查核 11：快照耗時（explain analyze）可以執行')
}
// ── 6. 權限檢查會擋下對 PUBLIC 開放的函式；還原與再套用
const sec = read('../supabase/schema.sql'), part = sec.slice(sec.indexOf('-- @opsdata-begin'), sec.indexOf('-- @opsdata-end'))
await db.exec(`create function public.leaky() returns int language sql as 'select 1'; grant execute on function public.leaky() to public`)
try { await db.exec('begin;' + part + 'commit;'); ok(false, '權限檢查沒有擋下對 PUBLIC 開放的函式') } catch (e) { ok(/預期外的函式.*leaky/.test(e.message), '權限檢查擋下對 PUBLIC 開放的函式：' + e.message) }
await db.exec('rollback').catch(() => { }); await db.exec('drop function public.leaky()')
const keep = await dump()
await db.exec(read('../supabase/patch-opsdata-rollback.sql')); await db.exec(read('../supabase/patch-opsdata-rollback.sql'))
ok((await db.query(`select count(*)::int n from pg_roles where rolname = 'ops_reader'`)).rows[0].n === 0 && (await db.query(`select to_regclass('public.seen_day') t, to_regprocedure('public.ops_snapshot()') f`)).rows.every((x) => !x.t && !x.f), '還原：角色、資料表、函式都移除（執行兩次也可以）')
ok(keep === await dump(), '還原後玩家資料不變')
{
    const base = await boot({ sql: [PRE, baseSchema, read('../supabase/loot.sql')] })
    const q = `select p.oid::regprocedure::text f, md5(p.prosrc) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`
    ok(JSON.stringify((await db.query(q)).rows) === JSON.stringify((await base.db.query(q)).rows), '還原後所有函式和 origin/main 一致')
    await base.db.close()
}
ok((await rpc(g1, 'account_bootstrap', {}, 'prod.229.0')).status === 200, '還原後登入照常')
await db.exec(patch)
ok((await db.query(`select count(*)::int n from pg_roles where rolname = 'ops_reader'`)).rows[0].n === 1, '還原後可以再套用')
ok((await db.query(`select to_regclass('public.seen_day') is not null t`)).rows[0].t && (await db.query(`select count(*)::int n from pg_roles where rolname = 'ops_reader'`)).rows[0].n === 1, '再套用後角色與資料表都在')
{   // 前置檢查：正式服的函式和 origin/main 不一樣就整份不套
    await db.exec(read('../supabase/patch-opsdata-rollback.sql'))
    await db.exec(`create or replace function public._asset_prune() returns jsonb language plpgsql security definer set search_path = '' as $$ begin return '{}'::jsonb; end $$`)
    try { await db.exec(patch); ok(false, '前置檢查沒有擋下不一致的函式') } catch (e) { ok(/不一致/.test(e.message), '前置檢查擋下和 origin/main 不一致的函式') }
    await db.exec('rollback').catch(() => { })
}
await db.close()
console.log(`${fails ? '✗' : '✓'} test-opsdata：${passes} 項通過，${fails} 項失敗`)
process.exit(fails ? 1 : 0)
