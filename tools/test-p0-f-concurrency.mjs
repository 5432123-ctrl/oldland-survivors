// 每週活躍度與村莊小瑪莉的並發測試：真的 PostgreSQL、多個連線同時送出（PGlite 只有一個連線，測不到鎖）
//   node tools/test-p0-f-concurrency.mjs　　（PGBIN＝PostgreSQL 的 bin 資料夾，PGPORT 預設 54459；自己建立暫存資料庫，結束時停掉並刪除）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin', PORT = process.env.PGPORT || '54459', DATA = path.join(os.tmpdir(), 'ol-p0f-pg')
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' }); if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=80 -c deadlock_timeout=200ms -c allow_system_table_mods=on`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' }); if (r0.status !== 0) throw new Error('pg_ctl start 失敗')
const stop = () => { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' }); try { fs.rmSync(DATA, { recursive: true, force: true }) } catch (_) { } }
const run = (sql) => new Promise((res) => {
    const p = spawn(BIN + '/psql', ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }), ob = [], eb = []
    p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)); p.stdin.on('error', () => { }); p.on('close', () => res({ out: Buffer.concat(ob).toString('utf8').replace(/\r/g, ''), err: Buffer.concat(eb).toString('utf8') })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
const qj = async (sql) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`)) || '[]')
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) } else console.log('✓ ' + m) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'${typeof v === 'object' ? '::jsonb' : ''}`
const rpc = async (u, fn, a = {}, hold) => {
    const r = await run(`begin; select set_config('request.jwt.sub', ${lit(u)}, true), set_config('request.headers', '{"x-ol-client":"prod.377.1"}', true); set local role authenticated;
select 'R:' || to_jsonb(public.${fn}(${Object.entries(a).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')}))::text; ${hold ? `select pg_sleep(${hold});` : ''} commit;`)
    const l = r.out.split('\n').find((x) => x.startsWith('R:')); return l ? JSON.parse(l.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), many = (k, f) => Promise.all(Array.from({ length: k }, (_, i) => f(i)))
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
    const clock = (t) => q(`create or replace function public._act_now() returns timestamptz language sql stable set search_path = '' as $$ select timestamptz '${t}' $$;`)
    let sq = 0; const save = (o = {}) => ({ ep: 1, gold: 1000000, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {}, cls: 'knight', name: 'x', ...o })
    const mk = async () => { const no = ++sq, u = (await q(`insert into auth.users (email) values ('c${no}@x') returning id`)).split('\n')[0]; await rpc(u, 'account_bootstrap'); await rpc(u, 'save_put', { p_data: save(), p_rev: 0 }); await q(`update public.saves set data = ${lit(save())}, rev = rev + 1 where user_id = ${lit(u)}; update public.profiles set name = 'c${no}' where id = ${lit(u)};`); return u }
    const sv = async (u) => (await qj(`select data, rev from public.saves where user_id = ${lit(u)}`))[0], week = async (u, w) => (await qj(`select * from public.act_week where user_id = ${lit(u)} and wk = '${w}'`))[0]
    const act = (u, ref, ev = 'raid', at = { win: true, part: true, n: 4 }) => run(`select public._act(${lit(u)}, 'prod', '${ev}', '${ref}', ${lit(at)});`)
    await q(`update public.game_config set v = v || '{"on":{"prod":"all"}}' where k = 'act'; update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k in ('raid', 'hunt');
update public.game_config set v = v || '{"on":{"prod":"all"},"pool":[{"k":"dia","n":40,"p":0.1},{"k":"gear","q":2,"n":1,"p":0.5},{"k":"gear","q":4,"n":1,"p":0.4}]}' where k = 'vwheel';`)
    await clock('2027-01-04 12:00+08')
    let r
    { const U = await mk(); r = await many(12, () => rpc(U, 'act_sync')); ok(r.reduce((a, x) => a + (x.sg || 0), 0) === 5 && r.every((x) => x.ok) && (await week(U, '2027-01-04')).pts === 5, '12 個連線同時進村莊：只簽到一次', r.map((x) => x.sg ?? x._err))
      await many(10, () => act(U, 'same')); await many(3, (i) => act(U, 'x' + i)); let w = await week(U, '2027-01-04'); ok(w.pts === 30 && +(await q(`select count(*) from public.act_log where user_id = ${lit(U)}`)) === 2, '同一場同時計點 10 次、再加 3 場：只有 25 點', w)
      const s = await sv(U); r = await many(12, () => rpc(U, 'act_claim', { p_rev: s.rev })); ok(r.filter((x) => x.ok && x.n === 200).length === 1 && r.filter((x) => x.reason === 'stale').length === 11 && (await sv(U)).data.dia === 200, '12 個連線同時領取：只發一次', r.map((x) => x.n ?? x.reason ?? x._err)) }
    { // 領取和週末關帳同時發生
      for (const first of ['claim', 'tick']) {
        const U = await mk(); await clock('2027-01-04 12:00+08'); await act(U, 'k'); const s = await sv(U); let a, b
        if (first === 'claim') { a = rpc(U, 'act_claim', { p_rev: s.rev }, 1.5); await wait(700); await clock('2027-01-11 00:06+08'); b = many(3, () => run('select public._act_tick();')); await b; await a; await run('select public._act_tick();') }
        else { await clock('2027-01-11 00:06+08'); const t = run('begin; select public._act_tick(); select pg_sleep(1.5); commit;'); await wait(600); a = many(3, () => rpc(U, 'act_sync')); await t; await a; await many(3, () => run('select public._act_tick();')) }
        const w = await week(U, '2027-01-04'), ml = await qj(`select items from public.mails where user_id = ${lit(U)}`), got = ((await sv(U)).data.dia || 0) + ml.reduce((x, m) => x + m.items[0].n, 0)
        ok(got === 200 && w.closed_at && w.dia === 200, first === 'claim' ? '領到一半時遇到週末關帳：總共只發 200' : '關帳到一半時玩家進村莊、排程重複跑：總共只發 200', { got, w }) } }
    { // 大家同時關帳：多個排程同時跑
      await clock('2027-01-11 12:00+08'); const us = []; for (let i = 0; i < 30; i++) us.push(await mk()); await many(30, (i) => act(us[i], 'z')); await clock('2027-01-18 00:10+08'); await many(6, () => run('select public._act_tick(10);')); await run('select public._act_tick();')
      const c = await qj(`select user_id, count(*)::int c from public.mails where user_id in (${us.map(lit).join()}) group by 1`); ok(c.length === 30 && c.every((x) => x.c === 1), '30 人、6 個排程同時關帳：每人剛好一封', c.length) }
    { // 真的團本：四人同時結算
      await clock('2027-01-18 12:00+08'); const us = await Promise.all([1, 2, 3, 4].map(() => mk())), id = (await q('select gen_random_uuid()')).trim()
      await q(`insert into public.raid_rooms (id, env, boss, code, leader, state, key, n, started_at) values ('${id}', 'prod', 'gobking', 'ABCDEF', ${lit(us[0])}, 'run', 'k', 4, now() - interval '300 seconds'); ${us.map((u, i) => `insert into public.raid_members (room, user_id, env, name, slot, ready, rw) values ('${id}', ${lit(u)}, 'prod', 'm${i}', ${i}, true, 'free');`).join('')}`)
      const go = async (u) => rpc(u, 'raid_end', { p_room: id, p_res: 'win', p_t: 200, p_act: [0, 1, 2, 3], p_rev: (await sv(u)).rev }); const e = []; for (let k = 0; k < 3; k++) e.push(...await Promise.all([...us, ...us].map(go)))
      const p = []; for (const u of us) p.push((await week(u, '2027-01-18'))?.pts); ok(p.join() === '25,25,25,25' && !e.some((x) => x._err), '四人團本同時結算、各自重送：每人 25 點，沒有死結', [p, e.filter((x) => x._err)]) }
    { // 同一場副本：多次結算與補領同時
      await q(`update public.game_config set v = v || '{"eff":{"t":0,"el":0,"a":0}}' where k = 'act'`) // 這裡只看並發：誰先結算（正常結算或補領）都要算到
      await q(`update public.game_config set v = jsonb_set(v, '{tasks}', (select jsonb_agg(case when e ->> 'k' in ('clear', 'enh') then e || '{"on":true}' else e end) from jsonb_array_elements(v -> 'tasks') e)) where k = 'act'`)
      const U = await mk(), st = await rpc(U, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); await q(`update public.runs set started_at = now() - interval '400 seconds', lords = 1 where id = '${st.run}'`); const s = await sv(U), a = { p_run: st.run, p_rev: s.rev, p_t: 390, p_gold: 10, p_kills: 50, p_won: true, p_hp50: false, p_king: false, p_first: false }
      r = await Promise.all([...Array(5)].flatMap(() => [rpc(U, 'run_settle', a), rpc(U, 'run_claim', { p_rev: s.rev }), rpc(U, 'act_sync')])); const w = await week(U, '2027-01-18'); ok(w.pt.clear === 2 && w.pt.sign === 5 && !r.some((x) => x._err), '同一場的結算 ×5、補領 ×5、進村莊 ×5 同時：通關只算一次，沒有死結', [w, r.filter((x) => x._err)]) }
    { // 村莊小瑪莉
      const U = await mk(), s = await sv(U), k = 'same-key-0001'; r = await many(12, () => rpc(U, 'vw_spin', { p_n: 10, p_rev: s.rev, p_key: k })); const t = await sv(U), good = r.filter((x) => x.ok)
      ok(good.length === 12 && good.filter((x) => !x.dup).length === 1 && new Set(good.map((x) => JSON.stringify(x.res))).size === 1 && t.data.gold === 900000 && t.data.dia === good[0].dia, '同一個轉動請求同時送 12 次：只扣一次 10 萬、每個都拿到同樣的結果', [t.data.gold, t.data.dia, r.map((x) => x.dup ?? x.reason ?? x._err)])
      r = await many(12, (i) => rpc(U, 'vw_spin', { p_n: 1, p_rev: t.rev, p_key: 'diff-key-' + i })); ok(r.filter((x) => x.ok).length === 1 && (await sv(U)).data.gold === 890000, '不同請求、同一個存檔版本（兩台裝置）：只有一個成功', r.map((x) => x.reason ?? x._err ?? 'ok'))
      const V = await Promise.all([...Array(10)].map(() => mk())); r = await Promise.all(V.flatMap((v) => [1, 2, 3].map(async (i) => rpc(v, 'vw_spin', { p_n: 10, p_rev: (await sv(v)).rev, p_key: 'multi-' + i + '-xx' })))); ok(!r.some((x) => x._err), '10 人各 3 個請求同時轉：沒有死結', r.filter((x) => x._err))
      const b = await qj(`select s.user_id from public.saves s join (select user_id, sum(cost) c, sum(gold) g, sum(dia) d from public.vw_ops group by 1) o using (user_id) where (s.data ->> 'gold')::numeric <> 1000000 - o.c + o.g or (s.data ->> 'dia')::numeric <> o.d`); ok(b.length === 0, '所有人帳面平衡', b)
      const it = await qj(`select o.user_id, o.n::int n, (select count(*)::int from (select x ->> 'u' u from public.saves s, jsonb_array_elements(s.data -> 'bag') x where s.user_id = o.user_id and jsonb_typeof(x) = 'object' union select x ->> 'u' from public.mails m, jsonb_array_elements(m.items) x where m.user_id = o.user_id and x ? 'u') z) c from (select user_id, sum(e.value::numeric) n from public.vw_ops, jsonb_each_text(items) e group by 1) o`); ok(it.length >= 10 && it.every((x) => x.n === x.c), '抽到的裝備一件不多、一件不少，識別碼都不同', it.filter((x) => x.n !== x.c)) }
    { const U = await mk(); await act(U, 'mix'); const s = await sv(U); await q(`insert into public.mails (user_id, sender, title, items) values (${lit(U)}, 'x', 't', '[{"k":"dia","n":1000}]')`); const m = +(await q(`select id from public.mails where user_id = ${lit(U)} and title = 't'`))
      r = await Promise.all([...Array(4)].flatMap((_, i) => [rpc(U, 'act_claim', { p_rev: s.rev }), rpc(U, 'vw_spin', { p_n: 1, p_rev: s.rev, p_key: 'mix-key-0' + i }), rpc(U, 'act_sync'), run(`select 1`)])); void m
      ok(!r.some((x) => x._err) && r.filter((x) => x.ok && x.data).length === 1, '領取與轉動同時：同一個版本只有一個成功，沒有死結', r.map((x) => x._err ?? x.reason)) }
    ok(+(await q(`select count(*) from public.asset_flags where kind = 'act_err'`)) === 0, '整個過程沒有計點錯誤', await qj(`select detail from public.asset_flags where kind = 'act_err' limit 3`))
} catch (e) { fails++; console.log('✗ 中斷：' + e.stack) } finally { stop() }
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
