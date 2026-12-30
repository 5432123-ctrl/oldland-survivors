// 封測獎勵與寵物箱的真實並發測試（P0-18）：每個請求是一個獨立的 psql 程序（獨立連線與交易），在本機拋棄式的 PostgreSQL 上同時執行；另外用真的 psql 跑一次封測 PVP 匯出工具。
//   node tools/test-p0-g-concurrency.mjs        PGBIN 預設 Reallusion 附的 PostgreSQL 10；埠 54460；測完關閉。完全不連線上服務。
// 封測限定寵物禮包（二選一）的發放與選擇也在這裡驗並發；其他規則在 test-cbtpack.mjs。
// 不變量：一筆名單最多發一份（不管幾條連線、幾個帳號同時）；箱子有幾個就只開幾次；沒有死結；失敗的請求什麼都不留。
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { verify } from './pvp/export-cbt.mjs'
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin', PORT = process.env.PGPORT || '54460', DATA = path.join(os.tmpdir(), 'ol-p0g-pg')
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' }); if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=80 -c allow_system_table_mods=on`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' }); if (r0.status !== 0) throw new Error('pg_ctl start 失敗')
const stop = () => spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' })
const run = (sql) => new Promise((res) => {
    const p = spawn(BIN + '/psql', ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    const ob = [], eb = []; p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)); p.stdin.on('error', () => { })
    p.on('close', () => res({ out: Buffer.concat(ob).toString('utf8').replace(/\r/g, ''), err: Buffer.concat(eb).toString('utf8') })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (/ERROR|錯誤/.test(r.err)) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT|DETAIL|HINT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const rpc = async (uid, fn, args = {}, hold = 0) => {
    const r = await run(`begin;\nselect set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', '{"x-ol-client":"prod.378.1"}', true);\nset local role authenticated;\nselect 'R:' || to_jsonb(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')}))::text;\n${hold ? `select pg_sleep(${hold});` : ''}\ncommit;`)
    const l = r.out.split('\n').find((x) => x.startsWith('R:')); return l ? JSON.parse(l.slice(2)) : { _err: r.err.trim().slice(0, 300) }
}
let fails = 0, n = 0; const ok = (c, m, x) => { n++; if (!c) fails++; console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 600)) }
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), times = (k, f) => Promise.all(Array.from({ length: k }, (_, i) => f(i)))
try {
    const sql = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/execute function /g, 'execute procedure ').replace(/ as materialized \(/g, ' as (').replace(/normalize\((.*), NFKC\)/g, '($1)')
        .replace(/language sql volatile set search_path = '' as \$\$ (select set_config\('ol\.dia_ref'[^$]*?);? \$\$;/, (_, b) => `language plpgsql volatile set search_path = '' as $$ begin perform ${b.slice(7)}; end $$;`) // PostgreSQL 10 的 SQL 函式不能宣告 void 又回傳值（正式環境的版本可以）
    await q(`create schema ext; create extension if not exists pgcrypto schema ext;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select ext.digest($1, 'sha256') $$;
create function pg_catalog.gen_random_uuid() returns uuid language sql volatile as $$ select ext.gen_random_uuid() $$;
create role anon nologin; create role authenticated nologin; create role service_role nologin; create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`)
    await q(sql('schema.sql')); await q(sql('loot.sql')); await q(sql('schema.sql')); ok(true, 'schema.sql＋loot.sql 套用成功，schema.sql 可以重跑')
    await q(`update public.game_config set v = '2' where k = 'epoch'; update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'cbtrw'; update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}') where k in ('xmas', 'seat'); update public.game_config set v = v - 'pack' where k = 'cbt'`)
    let k = 0
    const acct = async (mail) => { const id = (await q(`insert into auth.users (email) values (${lit(mail)}) returning id`)).split('\n')[0]; await rpc(id, 'account_bootstrap'); return { id, nm: 'Con' + (++k) } }
    const enlist = (mail, boxes) => q(`insert into public.cbt_roster (user_id, email, google, role, days, pets, boxes) values (gen_random_uuid(), ${lit(mail)}, true, 'player', 3, '{xp_snow,xp_star}', ${boxes})`)
    const st = async (ids) => JSON.parse(await q(`select jsonb_build_object('pets', (select coalesce(sum(n), 0) from public.pets where user_id = any(x.u)), 'box', (select coalesce(sum(box), 0) from public.xmas_acct where user_id = any(x.u)), 'notes', (select count(*) from public.cbt_rw where user_id = any(x.u))) from (select array[${ids.map(lit).join()}]::uuid[] u) x`))
    // 一、第一個交易發完還沒提交時，第二個裝置同時查詢
    { await enlist('h@x.tw', 2); const U = await acct('h@x.tw'); const a = rpc(U.id, 'claim_name', { p_name: U.nm }, 2); await wait(500); const b = rpc(U.id, 'cbtrw_sync'); const [ra, rb] = await Promise.all([a, b]); const s = await st([U.id]); ok(ra.ok && rb.ok && s.pets === 2 && s.box === 2 && s.notes === 1, '取名的交易還沒提交、另一個裝置同時查詢：只發一份', { rb, s }) }
    // 二、同一帳號 10 條連線同時：取名＋查詢混合，5 輪
    for (let i = 0; i < 5; i++) { const m = `m${i}@x.tw`; await enlist(m, 3); const U = await acct(m); const r = await times(10, (j) => j % 2 ? rpc(U.id, 'cbtrw_sync') : rpc(U.id, 'claim_name', { p_name: U.nm })), s = await st([U.id]); ok(!r.some((x) => x._err) && s.pets === 2 && s.box === 3 && s.notes === 1, `同一帳號 10 條連線同時（第 ${i + 1} 輪）：只發一份、沒有死結`, { s, e: r.filter((x) => x._err).slice(0, 1) }) }
    // 三、同一個信箱的兩個帳號同時建立角色，5 輪
    for (let i = 0; i < 5; i++) { const m = `d${i}@x.tw`; await enlist(m, 1); const A = await acct(m), B = await acct(m); const r = await Promise.all([A, B, A, B].map((U, j) => j < 2 ? rpc(U.id, 'claim_name', { p_name: U.nm }) : rpc(U.id, 'cbtrw_sync'))), s = await st([A.id, B.id]); ok(!r.some((x) => x._err) && s.pets === 2 && s.box === 1, `同一個信箱的兩個帳號同時（第 ${i + 1} 輪）：兩邊加起來只有一份`, { s, e: r.filter((x) => x._err).slice(0, 1) }) }
    // 四、箱子有 3 個，10 條連線同時開；同時查詢與換寵物
    { await enlist('b@x.tw', 3); const U = await acct('b@x.tw'); await rpc(U.id, 'claim_name', { p_name: U.nm }); const r = await times(14, (j) => j < 10 ? rpc(U.id, 'xmas_box_open') : j < 12 ? rpc(U.id, 'cbtrw_sync') : rpc(U.id, 'pet_set', { p_k: 'xp_snow' })), o = r.slice(0, 10), s = await st([U.id]); ok(o.filter((x) => x.ok).length === 3 && o.filter((x) => x.reason === 'none').length === 7 && s.box === 0 && s.pets === 5 && !r.some((x) => x._err), '3 個箱子、10 條連線同時開：剛好開 3 次', { s, e: r.filter((x) => x._err).slice(0, 1) }) }
    // 五、限定寵物禮包剛設定好，全部的人同時進城；接著每個人同時選兩隻
    { await q(`insert into public.game_config (k, v) values ('cbt', '{"pack":["cp_dog","cp_cat"]}') on conflict (k) do update set v = game_config.v || excluded.v`); const us = (await q(`select distinct on (p.id) p.id from public.profiles p join auth.users u on u.id = p.id where p.name is not null and u.email like 'm%'`)).split('\n'); const r = await times(20, (j) => rpc(us[j % us.length], 'cbtrw_sync')); const g = JSON.parse(await q(`select jsonb_build_object('n', count(*), 'u', count(distinct user_id)) from public.cbt_packs`)); ok(us.length === 5 && g.n === 5 && g.u === 5 && !r.some((x) => x._err), '禮包設定後 5 個人各 4 條連線同時進城：每人剛好一份', { g, e: r.filter((x) => x._err).slice(0, 1) })
        for (const u of us) {
            const z = await times(12, (j) => rpc(u, 'cbtpet_pick', { p_k: j % 2 ? 'cp_dog' : 'cp_cat' })), w = z.filter((x) => x.ok), own = (await q(`select coalesce(string_agg(k, ','), '') from public.pets where user_id = '${u}' and k like 'cp%'`)), log = +(await q(`select count(*) from public.audit_log where action = 'cbt_pick' and target = '${u}'`)), ro = await q(`select cbt_pet from public.cbt_roster where cbt_to = '${u}'`)
            ok(w.length === 6 && w.filter((x) => !x.again).length === 1 && w.every((x) => x.k === own) && z.filter((x) => x.reason === 'picked' && x.k === own).length === 6 && log === 1 && ro === own, '同一份禮包 12 條連線同時選兩隻不同的：只成立一次，其他人看到同一個結果', { own, log, ro, r: z.map((x) => x.ok ? (x.again ? 'again' : 'ok') : x.reason || x._err) })
        }
    }
    // 六、真的 psql：匯出工具
    {
        const [A, B] = (await q(`select id || ',' || name from public.profiles where name is not null limit 2`)).split('\n').map((x) => x.split(',')), side = (x) => ({ n: x[1], c: 'knight', lv: 1, sk: '', dy: 0, eq: {}, job: { knight: { lv: 1, n: {} } }, un: [] })
        await q(`insert into public.pvp_battles (env, atk, def, an, dn, ac, dc, alv, dlv, ark, drk, seed, init, key, st, win, vok, res, done_at) values ('prod', ${lit(A[0])}, ${lit(B[0])}, ${lit(A[1])}, ${lit(B[1])}, 'knight', 'knight', 1, 1, 2, 1, 4503599627370495, ${lit({ v: 1, tmax: 60, bal: {}, a: side(A), d: side(B) })}::jsonb, 'abcdefgh1', 'done', true, true, '{"w":1,"t":600,"s":20,"ha":500,"hd":0,"why":"ko","da":10,"dd":5}'::jsonb, now())`)
        const out = path.join(DATA, 'x'), conn = `host=localhost port=${PORT} user=postgres dbname=postgres`, p = await new Promise((res) => { const c = spawn(process.execPath, [fileURLToPath(new URL('./pvp/export-cbt.mjs', import.meta.url)), '--db', conn, '--db', conn, '--out', out], { env: { ...process.env, PGBIN: BIN } }); let t = ''; c.stdout.on('data', (d) => { t += d }); c.stderr.on('data', (d) => { t += d }); c.on('close', (code) => res({ code, t })) })
        const row = p.code === 0 ? JSON.parse(fs.readFileSync(path.join(out, 'battles.jsonl'), 'utf8').trim()) : {}; ok(p.code === 0 && !verify(out).length && row.seed === '4503599627370495' && row.init && !JSON.stringify(row).includes(A[0]) && !JSON.stringify(row).includes(A[1]), '匯出工具經 psql 讀真的 PostgreSQL：同一場合併成一筆、亂數種子不失真、去識別化、核對通過', p.code ? p.t.slice(0, 400) : undefined)
        const v = spawnSync(process.execPath, [fileURLToPath(new URL('./pvp/export-cbt.mjs', import.meta.url)), '--verify', out], { encoding: 'utf8' }); ok(v.status === 0, '--verify：通過', v.stdout.trim())
        const d = spawnSync(process.execPath, [fileURLToPath(new URL('./pvp/export-cbt.mjs', import.meta.url)), '--db', conn, '--out', fileURLToPath(new URL('../tools/zz-out', import.meta.url))], { encoding: 'utf8', env: { ...process.env, PGBIN: BIN } }); ok(d.status === 2 && d.stderr.includes('.gitignore'), '輸出到倉庫裡沒有排除的位置：拒絕', d.stderr.trim())
    }
} catch (e) { fails++; console.log('✗', e.stack) } finally { stop(); await wait(500); try { fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch (_) { } }
console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
