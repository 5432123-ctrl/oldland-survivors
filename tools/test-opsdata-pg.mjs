// 營運數據接口 v1：在「真的 PostgreSQL」上以 ops_reader 身分登入測試（PGlite 做不到的部分：密碼登入、SET ROLE、連線數上限、兩條連線同時取快照）
//   PGBIN=<psql 所在資料夾> PGPORT=54470 node tools/test-opsdata-pg.mjs
//   拋棄式叢集（系統暫存資料夾/ol-opsdata-pg），載入 origin/main 的 schema.sql＋loot.sql 再套 patch-opsdata.sql。完全不連線正式服。
//   ops_reader 的密碼用 tools/ops-reader-password.mjs 的 SCRAM 算法產生驗證值、經 TCP 以 scram-sha-256 登入（和 Supabase 相同的驗證方式）
import { spawn, spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { scram } from './ops-reader-password.mjs'
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin'
const PORT = process.env.PGPORT || '54470', DATA = process.env.PGDATA_DIR || path.join(os.tmpdir(), 'ol-opsdata-pg')
const root = new URL('..', import.meta.url)
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' })
if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
// postgres 走信任（測試用）；其他角色一律 scram-sha-256（Supabase／Supavisor 也是 SCRAM）
fs.writeFileSync(path.join(DATA, 'pg_hba.conf'), ['host all postgres 127.0.0.1/32 trust', 'host all postgres ::1/128 trust', 'host all all 127.0.0.1/32 scram-sha-256', 'host all all ::1/128 scram-sha-256', ''].join('\n'))
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=30`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' })
if (r0.status !== 0) throw new Error('pg_ctl start 失敗（看 ' + path.join(DATA, 'log.txt') + '）')
process.on('exit', () => spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' }))
const run = (sql, user = 'postgres', pw = '') => new Promise((res) => {
    const p = spawn(BIN + '/psql', ['-h', '127.0.0.1', '-p', PORT, '-U', user, '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8', PGPASSWORD: pw, PGCONNECT_TIMEOUT: '10' } })
    let out = '', err = ''; p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { err += d })
    p.on('close', (code) => res({ out: out.split(String.fromCharCode(13)).join('').trim(), err, code })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR') || r.code) throw new Error(r.err.slice(0, 1500)); return r.out }
const fix10 = (s) => s.replace(/execute function public\.(\w+)\(\)/g, 'execute procedure public.$1()') // PostgreSQL 10 的觸發器語法
let fails = 0, n = 0
const ok = (c, m) => { n++; if (!c) { fails++; console.log('✗ ' + m) } else console.log('✓ ' + m) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await q(`create extension if not exists pgcrypto;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select public.digest($1, 'sha256') $$;
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;`)
await q(fix10(execSync('git show origin/main:supabase/schema.sql', { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })))
await q(fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8'))
// pgcrypto 的函式對 PUBLIC 開放執行（PostgreSQL 預設）：拿掉，模擬「public 裡只有遊戲函式」；Supabase 的 pgcrypto 在 extensions schema
await q(`revoke execute on all functions in schema public from public`)
const patch = fs.readFileSync(new URL('../supabase/patch-opsdata.sql', import.meta.url), 'utf8')
// PostgreSQL 10 預設 PUBLIC 能在 public 建表（15 以後與 Supabase 沒有）：更新檔的權限檢查要擋下來、整份還原
let r1 = await run(patch)
ok(r1.code !== 0 && /ops_reader 能在 schema 建立物件.*：public/.test(r1.err) && (await q(`select count(*) from pg_roles where rolname = 'ops_reader'`)) === '0', '權限檢查擋下「PUBLIC 能在 public 建表」，整份還原、沒有留下角色')
await q(`revoke create on schema public from public`)
await q(patch); await q(patch)
ok(true, '真的 PostgreSQL（' + (await q('show server_version')) + '）：origin/main＋更新檔兩次')
// 一位玩家：登入兩次 → 一列登入紀錄
const uid = (await q(`insert into auth.users (email, is_anonymous) values ('', true) returning id`)).split('\n')[0].trim()
const boot = () => run(`begin; select set_config('request.jwt.sub', '${uid}', true), set_config('request.headers', '{"x-ol-client":"prod.229.0"}', true); set local role authenticated; select public.account_bootstrap() ->> 'role'; commit;`)
await boot(); const b2 = await boot()
ok(b2.out.includes('player') && (await q(`select count(*) from public.seen_day where user_id = '${uid}'`)) === '1', '玩家登入兩次 → 登入照常、seen_day 一列')

// ── ops_reader 真的以密碼登入
const PW = 'T' + crypto.randomBytes(18).toString('hex')
ok((await run(`select 1`, 'ops_reader', PW)).code !== 0, '還沒設定密碼時 ops_reader 不能登入')
await q(`alter role ops_reader password '${scram(PW, crypto.randomBytes(16)).verifier}'`)
const ops = (sql) => run(sql, 'ops_reader', PW)
let r = await ops(`select current_user, current_setting('default_transaction_read_only'), current_setting('statement_timeout'), current_setting('idle_in_transaction_session_timeout')`)
ok(r.code === 0 && r.out === 'ops_reader|on|90s|1min', '以 SCRAM 密碼登入成功；角色預設值：唯讀、90 秒、閒置交易 60 秒（' + r.out + r.err.trim() + '）')
ok((await run(`select 1`, 'ops_reader', PW + 'x')).code !== 0, '密碼錯誤登入失敗')
r = await ops(`select public.ops_snapshot() ->> 'schema'; select public.ops_attribution() ->> 'schema'`)
ok(r.code === 0 && r.out === 'oldland.ops.snapshot/1\noldland.mkt.attribution/1', 'ops_reader 取得快照與歸因（' + (r.out || r.err.trim()) + '）')
// 營運部 pull 的身分檢查（原樣）：權限太大就拒絕取數
r = await ops(`begin read only;
select coalesce((select r.rolsuper or r.rolbypassrls or r.rolcreaterole from pg_roles r where r.rolname = current_user), true) as power,
    has_table_privilege('public.profiles', 'select') or has_table_privilege('public.saves', 'select') or has_table_privilege('public.bug_reports', 'select') as reads,
    has_table_privilege('public.profiles', 'update') or has_table_privilege('public.saves', 'update') as writes,
    to_regprocedure('public.ops_snapshot()') is not null as snap, current_setting('transaction_read_only') as ro;
rollback;`)
r.out = r.out.split('\n').filter((l) => !/^(BEGIN|ROLLBACK)$/.test(l)).join('\n')
ok(r.code === 0 && r.out === 'f|f|f|t|on', '營運部 pull 的身分檢查通過（' + r.out + '）')
for (const [sql, m] of [
    ['select count(*) from public.profiles', '直接讀 profiles'], ['select * from public.seen_day', '直接讀 seen_day'], ['select * from auth.users', '讀 auth.users'],
    ['set role authenticated', 'SET ROLE authenticated'], ['set role service_role', 'SET ROLE service_role'], ['set role postgres', 'SET ROLE postgres'],
    [`select set_config('request.jwt.sub', '${uid}', false); select public.account_bootstrap()`, '偽造 JWT 呼叫 account_bootstrap'],
    [`select set_config('request.jwt.sub', '${uid}', false); select public.save_put('{}'::jsonb, 1)`, '偽造 JWT 呼叫 save_put'],
    [`select set_config('request.jwt.sub', '${uid}', false); select public.account_ref('x', null)`, '偽造 JWT 呼叫 account_ref'],
    [`set default_transaction_read_only = off; begin read write; insert into public.seen_day values ('${uid}', current_date - 5, 'prod'); commit;`, '改成讀寫交易後寫入'],
    [`create table public.x (a int)`, '在 public 建表'],
    [`set default_transaction_read_only = off; begin read write; create table public.x (a int); commit;`, '改成讀寫交易後在 public 建表'],
]) { const x = await ops(sql); ok(x.code !== 0 && /permission denied|must be member|read-only/i.test(x.err), 'ops_reader ' + m + ' 被拒絕（' + (x.err.match(/ERROR:\s*(.*)/) || [, x.err])[1].trim().slice(0, 80) + '）') }
ok((await q(`select count(*) from public.seen_day where user_id = '${uid}'`)) === '1', '上面的寫入都沒有發生')

// ── 兩條連線同時取快照：第二條拿到 busy；第一條結束後可以再取
{
    const a = ops(`begin; select length(public.ops_snapshot()::text) > 0; select pg_sleep(3); commit;`)
    await sleep(1200)
    const b = await ops(`select public.ops_snapshot() ->> 'schema'`)
    const ra = await a
    ok(ra.code === 0 && b.code !== 0 && /ops data busy/.test(b.err), '同一時間只算一份快照：另一條連線拿到 busy（' + (b.err.match(/ERROR:\s*(.*)/) || [, b.out])[1] + '）')
    ok((await ops(`select public.ops_snapshot() ->> 'schema'`)).out === 'oldland.ops.snapshot/1', '第一條結束後可以再取')
}
// ── 連線數上限 2：第三條連線被拒絕
{
    const hold = [ops(`select pg_sleep(3)`), ops(`select pg_sleep(3)`)]
    await sleep(1200)
    const c = await ops(`select 1`)
    await Promise.all(hold)
    ok(c.code !== 0 && /too many connections/i.test(c.err), '連線數上限 2：第三條連線被拒絕（' + (c.err.match(/FATAL:\s*(.*)/) || [, c.err])[1].trim() + '）')
}
// ── 緊急停用
await q(`alter role ops_reader nologin`)
ok((await ops(`select 1`)).code !== 0, '緊急停用（nologin）後不能登入')
await q(`alter role ops_reader login`)
// ── 還原與再套用（真的 PostgreSQL 上 drop owned／drop role）
const rb = fs.readFileSync(new URL('../supabase/patch-opsdata-rollback.sql', import.meta.url), 'utf8')
await q(rb); await q(rb)
ok((await q(`select count(*) from pg_roles where rolname = 'ops_reader'`)) === '0' && (await q(`select to_regclass('public.seen_day') is null`)) === 't', '還原：角色與資料表移除（兩次）')
ok((await boot()).out.includes('player'), '還原後玩家登入照常')
await q(patch)
ok((await q(`select count(*) from pg_roles where rolname = 'ops_reader'`)) === '1', '還原後可以再套用')
console.log(`${fails ? '✗' : '✓'} test-opsdata-pg：${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
