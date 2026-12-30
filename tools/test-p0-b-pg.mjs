// P0-14 真正同時送出的請求（本機 PostgreSQL，每個請求一個獨立連線與交易）：node tools/test-p0-b-pg.mjs
//   洗點、使用道具、存檔、結算、信件同時到：每一個動作最多生效一次，資產總量＝開始的總量＋成功的動作造成的變動
//   拋棄式叢集建在系統暫存資料夾（ol-p0b-pg-<埠>），測完關閉；PGBIN 預設 Reallusion 附的 PostgreSQL 10，PGPORT 預設 54412。完全不連線正式服
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin', PORT = process.env.PGPORT || '54412', DATA = path.join(os.tmpdir(), 'ol-p0b-pg-' + PORT)
const stop = (m = 'fast') => spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', m, 'stop'], { stdio: 'ignore' })
if (fs.existsSync(DATA)) { stop('immediate'); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' }); if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=80 -c allow_system_table_mods=on`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' }); if (r0.status !== 0) throw new Error('pg_ctl start 失敗')
const run = (sql) => new Promise((res) => {
    const p = spawn(BIN + '/psql', ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }), ob = [], eb = []
    p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)); p.stdin.on('error', () => { }); p.on('close', () => res({ out: Buffer.concat(ob).toString('utf8').replace(/\r/g, ''), err: Buffer.concat(eb).toString('utf8') })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : typeof v === 'object' ? `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb` : `'${v.replace(/'/g, "''")}'`
const rpc = async (u, fn, args = {}, hold = 0) => {
    const r = await run(`begin;\nselect set_config('request.jwt.sub', ${lit(u)}, true), set_config('request.headers', '{"x-ol-client":"prod.400.0"}', true);\nset local role authenticated;
select 'R:' || to_jsonb(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')}))::text;\n${hold ? `select pg_sleep(${hold});` : ''}\ncommit;`)
    const l = r.out.split('\n').find((x) => x.startsWith('R:')); return l ? JSON.parse(l.slice(2)) : { _err: r.err.trim().slice(0, 400) }
}
let fail = 0; const ok = (c, m, x) => { if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
try {
    const rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')
    await q(`create schema ext; create extension if not exists pgcrypto schema ext;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select ext.digest($1, 'sha256') $$;
create function pg_catalog.gen_random_uuid() returns uuid language sql volatile as $$ select ext.gen_random_uuid() $$;
create role anon nologin; create role authenticated nologin; create role service_role nologin; create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`)
    await q(rd('schema.sql').replace(/execute function /g, 'execute procedure ').replace(/ as materialized \(/g, ' as (').replace(/language sql volatile set search_path = '' as \$\$ select set_config\((.*)\) \$\$;/g, (m, a) => `language plpgsql volatile set search_path = '' as $$ begin perform set_config(${a}); end $$;`)); await q(rd('loot.sql')); await q(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
    const bagOf = (l) => { const b = Array(C.bag).fill(null); l.forEach((o, i) => { b[i] = o }); return b }
    let sq = 0
    const mk = async (o = {}) => {
        const u = (await q(`insert into auth.users (email) values ('b${++sq}@x') returning id`)).split('\n')[0], d = { ep: 1, cls: 'knight', gold: 10000, dia: 50, bag: bagOf([]), eq: {}, box: [], wh: [], uid: 500, gift: {}, meta: {}, job: {}, ...o }
        await rpc(u, 'account_bootstrap'); await rpc(u, 'save_put', { p_data: d, p_rev: 0 }); await q(`update public.saves set data = ${lit(d)}, rev = rev + 1 where user_id = ${lit(u)}`); return u
    }
    const get = async (u) => JSON.parse(await q(`select jsonb_build_object('data', data, 'rev', rev) from public.saves where user_id = ${lit(u)}`)), cnt = (d, k) => [...d.bag, ...d.box, ...(d.wh || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
    const many = (n, f) => Promise.all(Array.from({ length: n }, (_, i) => f(i)))
    const nodes = JSON.parse(await q(`select public._cfg() -> 'job' -> 'nodes' -> 'knight'`)), root = Object.keys(nodes).find((k) => nodes[k][1] > 0)

    { // 同一個金幣袋連點 10 次
        const u = await mk({ gold: 0, bag: bagOf([{ u: 1, k: 'purse', n: 5 }]) }), s = await get(u), r = await many(10, () => rpc(u, 'item_use', { p_u: 1, p_rev: s.rev })), a = await get(u)
        ok(r.filter((x) => x.ok).length === 1 && r.every((x) => x.ok || x.reason === 'stale') && a.data.gold === 200 && cnt(a.data, 'purse') === 4, '同時使用同一個金幣袋 10 次：只生效一次', r.map((x) => x.reason || x._err || 'ok'))
    }
    { // 洗點
        const u = await mk({ gold: 5000, job: { knight: { lv: 10, xp: 0, n: { [root]: 1 }, load: null, rs: 1, xv: 2 } } }), s = await get(u), r = await many(8, () => rpc(u, 'job_reset', { p_cls: 'knight', p_rev: s.rev })), a = await get(u)
        ok(r.filter((x) => x.ok).length === 1 && a.data.gold === 4700 && a.data.job.knight.rs === 2, '同時洗點 8 次：只扣一次錢', [r.map((x) => x.reason || x._err || 'ok'), a.data.gold])
    }
    { // 使用道具還沒提交時，另一台裝置送來使用前的存檔
        const u = await mk({ gold: 0, bag: bagOf([{ u: 1, k: 'purse', n: 1 }, { u: 2, k: 'nb_box' }]) }), s = await get(u)
        const [a, b] = await Promise.all([rpc(u, 'item_use', { p_u: 1, p_rev: s.rev }, 1.2), new Promise((z) => setTimeout(z, 300)).then(() => rpc(u, 'save_put', { p_data: s.data, p_rev: s.rev }))]), e = await get(u)
        ok(a.ok && b.conflict && e.data.gold === 200 && cnt(e.data, 'purse') === 0, '使用道具的途中送來舊存檔：等使用完成後拒收，道具不會回來', [a.ok, b.conflict, b._err])
        const s2 = await get(u), [c, d] = await Promise.all([rpc(u, 'save_put', { p_data: { ...s2.data, best: 5 }, p_rev: s2.rev }, 1.2), new Promise((z) => setTimeout(z, 300)).then(() => rpc(u, 'item_use', { p_u: 2, p_rev: s2.rev }))]), f = await get(u)
        ok(c.ok && d.reason === 'stale' && cnt(f.data, 'nb_box') === 1, '存檔的途中送來使用道具：版本不符、箱子還在，重試就可以', [c.ok, d.reason, d._err])
    }
    { // 兩台裝置同時存檔，內容都不對
        const u = await mk({ bag: bagOf([{ u: 1, k: 'stone', n: 50 }, { u: 2, k: 'pot_r', n: 30 }]) }), s = await get(u)
        const r = await many(12, (i) => rpc(u, 'save_put', { p_data: { ...s.data, gold: i * 1000, dia: i, bag: bagOf([{ u: 1, k: 'stone', n: i + 1 }]) }, p_rev: s.rev })), a = await get(u)
        ok(r.filter((x) => x.ok).length === 1 && r.filter((x) => x.conflict).length === 11 && a.data.gold === 10000 && a.data.dia === 50 && cnt(a.data, 'stone') === 50 && cnt(a.data, 'pot_r') === 30, '同時送 12 份內容不同的存檔：收一份、資產和原來相同', r.map((x) => x._err || !!x.ok))
    }
    { // 結算（扣藥水、加金幣）重送 5 次，同時有存檔
        const u = await mk({ gold: 0, bag: bagOf([{ u: 1, k: 'pot_r', n: 40 }]) }), st = await rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
        await q(`update public.runs set started_at = now() - interval '300 seconds' where id = ${lit(st.run)}`); const s = await get(u)
        const r = await many(8, (i) => (i < 5 ? rpc(u, 'run_settle', { p_run: st.run, p_rev: s.rev, p_t: 300, p_gold: 500, p_kills: 0, p_won: false, p_hp50: false, p_king: false, p_first: false, p_pots: { pot_r: 7 }, p_end: 'dead' }) : rpc(u, 'save_put', { p_data: s.data, p_rev: s.rev })))
        let a = await get(u); if (!r.slice(0, 5).some((x) => x.ok)) { await rpc(u, 'run_settle', { p_run: st.run, p_rev: a.rev, p_t: 300, p_gold: 500, p_kills: 0, p_won: false, p_hp50: false, p_king: false, p_first: false, p_pots: { pot_r: 7 }, p_end: 'dead' }); a = await get(u) }
        ok(r.filter((x) => x.ok).length === 1 && a.data.gold === 500 && cnt(a.data, 'pot_r') === 33, '結算重送 5 次加上 3 份存檔同時到：金幣與藥水只算一次', [r.map((x) => x.reason || x._err || (x.ok ? 'ok' : 'conflict')), a.data.gold, cnt(a.data, 'pot_r')])
    }
    { // 混合：隨機同時送洗點、使用道具、存檔，最後對帳
        const u = await mk({ gold: 3000, bag: bagOf([{ u: 1, k: 'purse', n: 60 }, { u: 2, k: 'stone', n: 77 }]), job: { knight: { lv: 10, xp: 0, n: {}, load: null, rs: 1, xv: 2 } } }); let use = 0, rst = 0, bad = []
        for (let k = 0; k < 12; k++) {
            await q(`update public.saves set data = jsonb_set(data, '{job,knight,n}', ${lit({ [root]: 1 })}), rev = rev + 1 where user_id = ${lit(u)}`)
            const s = await get(u), d = JSON.parse(JSON.stringify(s.data)); d.job.knight.n = { [root]: 1 }; d.gold = 1; d.bag[5] = d.bag[1]; d.bag[1] = null; d.bag[0].n = 99
            const r = await Promise.all([rpc(u, 'save_put', { p_data: d, p_rev: s.rev }), rpc(u, 'item_use', { p_u: 1, p_rev: s.rev }), rpc(u, 'job_reset', { p_cls: 'knight', p_rev: s.rev }), rpc(u, 'item_use', { p_u: 1, p_rev: s.rev }), rpc(u, 'save_put', { p_data: s.data, p_rev: s.rev })])
            if (r.filter((x) => x.ok).length !== 1 && !(r.filter((x) => x.ok).length === 0)) bad.push(r.map((x) => x.ok)); if (r.some((x) => x._err)) bad.push(r.map((x) => x._err)); use += (r[1].ok ? 1 : 0) + (r[3].ok ? 1 : 0); rst += r[2].ok ? 1 : 0
        }
        const a = await get(u); ok(!bad.length && a.data.gold === 3000 + use * 200 - rst * 300 && cnt(a.data, 'purse') === 60 - use && cnt(a.data, 'stone') === 77, `12 輪混合同時送出（使用 ${use} 次、洗點 ${rst} 次成功）：帳目完全相符、沒有死結`, [bad, a.data.gold, cnt(a.data, 'purse')])
    }
} catch (e) { fail++; console.log('✗ 測試中斷：' + e.message) } finally { stop(); try { fs.rmSync(DATA, { recursive: true, force: true }) } catch (_) { } }
console.log(fail ? `\n✗ ${fail} 項失敗` : '\n✓ 全部通過'); process.exit(fail ? 1 : 0)
