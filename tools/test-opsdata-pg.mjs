// 營運數據接口 v1：在「真的 PostgreSQL」上測 ops_api 的並行行為（PGlite 只有一條連線，做不到）
//   PGBIN=<psql 所在資料夾> PGPORT=54470 node tools/test-opsdata-pg.mjs
//   拋棄式叢集（系統暫存資料夾/ol-opsdata-pg），載入 origin/main 的 schema.sql＋loot.sql 再套 patch-opsdata.sql。完全不連線正式服。
//   每個 API 請求照 PostgREST 的做法：交易裡 set local role anon、set_config('request.headers')、呼叫、讀 response.status
import { spawn, spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { make, hashHex, sqlLine } from './ops-api-key.mjs'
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
    const p = spawn(BIN + '/psql', ['-h', '127.0.0.1', '-p', PORT, '-U', user, '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8', PGPASSWORD: pw, PGCONNECT_TIMEOUT: '10' } })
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
await q(`revoke create on schema public from public`) // 同 PostgreSQL 15 以後與 Supabase
await q(patch); await q(patch)
ok(true, '真的 PostgreSQL（' + (await q('show server_version')) + '）：origin/main＋更新檔兩次')
ok((await q(`select count(*) from pg_roles where rolname = 'ops_reader'`)) === '0', '沒有建立 ops_reader')
// 一位玩家：登入兩次 → 一列登入紀錄
const uid = (await q(`insert into auth.users (email, is_anonymous) values ('', true) returning id`)).split('\n')[0].trim()
const boot = () => run(`begin; select set_config('request.jwt.sub', '${uid}', true), set_config('request.headers', '{"x-ol-client":"prod.229.0"}', true); set local role authenticated; select public.account_bootstrap() ->> 'role'; commit;`)
await boot(); const b2 = await boot()
ok(b2.out.includes('player') && (await q(`select count(*) from public.seen_day where user_id = '${uid}'`)) === '1', '玩家登入兩次 → 登入照常、seen_day 一列')

const K1 = make(), K2 = make()
await q(sqlLine('ops-a', hashHex(K1), 180) + sqlLine('ops-b', hashHex(K2), 180))
// PostgREST 的一個請求（anon 角色；extra：呼叫前在同一個交易裡多做的事，例如縮短逾時、睡一下）
const api = async (key, what, { extra = '', after = '' } = {}) => {
    const hdr = JSON.stringify(key === undefined ? {} : { 'x-ol-ops-key': key }).replace(/'/g, "''")
    const r = await run(`begin; set local role anon; ${extra} select set_config('request.headers', '${hdr}', true) is not null;
select (select coalesce(x ->> 'schema', x ->> 'error') from public.ops_api('${what}') x);
select coalesce(nullif(current_setting('response.status', true), ''), '200'); ${after} commit;`)
    const L = r.out.split('\n'); return { code: r.code, err: r.err, status: L[2], v: L[1] }
}
let r = await api(K1, 'snapshot')
ok(r.status === '200' && r.v === 'oldland.ops.snapshot/1', '有效憑證 → 200 快照（' + r.status + ' ' + r.v + r.err.slice(0, 200) + '）')
r = await api(K1, 'snapshot'); ok(r.status === '429' && r.v === 'rate_limited', '60 秒內再取 → 429')
r = await api(make(), 'snapshot'); ok(r.status === '401' && r.v === 'unauthorized', '錯的憑證 → 401')
r = await api(undefined, 'snapshot'); ok(r.status === '401', '沒帶憑證 → 401')
// 同一把憑證同時兩個請求：第二個等第一個結束（列鎖），看到已經用過 → 429；只計一次
{
    const n0 = Number(await q(`select n_used from public.ops_keys where label = 'ops-a'`))
    const A = api(K1, 'attribution', { after: 'select pg_sleep(2);' }); await sleep(400)
    const t0 = Date.now(), B = await api(K1, 'attribution'), a = await A
    ok(a.status === '200' && B.status === '429' && Date.now() - t0 > 1000, '同一把憑證同時兩個請求：第一個 200、第二個等它結束後 429（' + a.status + '/' + B.status + '，等了 ' + (Date.now() - t0) + ' ms）')
    ok(Number(await q(`select n_used from public.ops_keys where label = 'ops-a'`)) === n0 + 1, '同時兩個請求只計一次')
}
// 另一份正在算（全服同一時間一份）：另一把憑證拿到 503 busy，不排隊
{
    const A = run(`begin; select pg_advisory_xact_lock(20261215, 1); select pg_sleep(2); commit;`); await sleep(400)
    const t0 = Date.now(), B = await api(K2, 'snapshot'); const ms = Date.now() - t0; await A
    ok(B.status === '503' && B.v === 'busy' && ms < 1500, '另一份正在算 → 503 busy、立刻回應（' + B.status + '，' + ms + ' ms）')
    ok(Number(await q(`select n_used from public.ops_keys where label = 'ops-b'`)) === 0, 'busy 不計次（稍後可以重試）')
    r = await api(K2, 'snapshot'); ok(r.status === '200', '算完後另一把憑證可以取')
}
// 逾時：statement_timeout 照樣中止（不會被函式裡的錯誤處理吞掉變成 500），也不留下任何寫入
{
    await q(`update public.ops_keys set last_snapshot_at = null where label = 'ops-b'`)
    const n0 = await q(`select n_used from public.ops_keys where label = 'ops-b'`)
    const A = run(`begin; select 1 from public.ops_keys where label = 'ops-b' for update; select pg_sleep(2); commit;`); await sleep(400)
    const B = await api(K2, 'snapshot', { extra: "set local statement_timeout = '500ms';" }); await A
    ok(B.code !== 0 && /statement timeout/.test(B.err), '逾時照樣中止請求（' + (B.err.match(/ERROR:\s*(.*)/) || [, B.err])[1].trim().slice(0, 80) + '）')
    ok((await q(`select n_used from public.ops_keys where label = 'ops-b'`)) === n0, '逾時的請求沒有留下寫入')
}
// 能直接登入資料庫的其他角色（例如備份角色）：PUBLIC 沒有任何執行或讀取權限 → 叫不到 ops_api、彙總函式，讀不到憑證表
{
    const PW = 'T' + crypto.randomBytes(18).toString('hex')
    await q(`set password_encryption = 'scram-sha-256'; create role x_login login password '${PW}'`)
    for (const [sql, m] of [[`select public.ops_api('snapshot')`, 'ops_api'], [`select public.ops_snapshot()`, 'ops_snapshot'], [`select * from public.ops_keys`, 'ops_keys'], [`select * from public.seen_day`, 'seen_day']]) {
        const x = await run(sql, 'x_login', PW)
        ok(x.code !== 0 && /permission denied/.test(x.err), '可登入的其他角色碰不到 ' + m + '（' + (x.err.match(/ERROR:\s*(.*)/) || [, x.err])[1].trim().slice(0, 70) + '）')
    }
    await q(`drop role x_login`)
}
// 撤銷：立即生效
await q(`update public.ops_keys set revoked_at = now(), last_attribution_at = null where label = 'ops-a'`)
r = await api(K1, 'attribution'); ok(r.status === '401', '撤銷後立即 401')
// 還原兩次、再套用
const rb = fs.readFileSync(new URL('../supabase/patch-opsdata-rollback.sql', import.meta.url), 'utf8')
await q(rb); await q(rb)
ok((await q(`select coalesce(to_regclass('public.seen_day')::text, '-') || coalesce(to_regclass('public.ops_keys')::text, '-') || coalesce(to_regprocedure('public.ops_api(text)')::text, '-')`)) === '---', '還原（兩次）：資料表與函式移除')
ok((await boot()).out.includes('player'), '還原後玩家登入照常')
await q(patch); ok((await q(`select count(*) from public.ops_keys`)) === '0', '還原後可以再套用（憑證要重新發）')
console.log((fails ? '✗' : '✓') + ` test-opsdata-pg：${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
