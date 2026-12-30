// 開一個拋棄式的真 PostgreSQL（載入 schema.sql＋loot.sql）→ 執行一支需要外部資料庫的測試 → 關掉並刪除。只在本機。
//   node tools/pg-run.mjs <測試檔> [參數…]　（PGBIN＝psql 所在資料夾、PGPORT＝埠，預設 54516；測試會收到 PGBIN／PGPORT／PGDATABASE）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin', PORT = process.env.PGPORT || '54516', DATA = path.join(os.tmpdir(), 'ol-pgrun-' + (process.env.PGPORT || '54516'))
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' }); if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=80 -c deadlock_timeout=200ms -c allow_system_table_mods=on`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' }); if (r0.status !== 0) throw new Error('pg_ctl start 失敗')
const stop = () => { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' }); try { fs.rmSync(DATA, { recursive: true, force: true }) } catch (_) { } }
const run = (sql) => new Promise((res) => {
    const p = spawn(BIN + '/psql', ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }), ob = [], eb = []
    p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)); p.stdin.on('error', () => { }); p.on('close', () => res({ out: Buffer.concat(ob).toString('utf8').replace(/\r/g, ''), err: Buffer.concat(eb).toString('utf8') })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
let code = 1
try {
    const fix10 = (s) => s.replace(/execute function /g, 'execute procedure ').replace(/ as materialized \(/g, ' as (') // 本機的 PostgreSQL 10：觸發器寫法不同；returns void 的 SQL 函式不能以 select 文字結尾
        .replace(/language sql volatile set search_path = '' as \$\$ (select set_config\('ol\.dia_ref'[^$]*?) \$\$/, (_, x) => `language plpgsql volatile set search_path = '' as $$ begin perform ${x.slice(7).replace(/;\s*$/, '')}; end $$`), read = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')
    await q(`create schema ext; create extension if not exists pgcrypto schema ext;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select ext.digest($1, 'sha256') $$; create function pg_catalog.gen_random_uuid() returns uuid language sql volatile as $$ select ext.gen_random_uuid() $$;
create role anon nologin; create role authenticated nologin; create role service_role nologin; create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$; grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`)
    await q(fix10(read('schema.sql'))); await q(read('loot.sql'))
    code = spawnSync(process.execPath, process.argv.slice(2), { stdio: 'inherit', env: { ...process.env, PGBIN: BIN, PGPORT: PORT, PGDATABASE: 'postgres' } }).status ?? 1
} catch (e) { console.log(e.message) } finally { stop() }
process.exit(code)
