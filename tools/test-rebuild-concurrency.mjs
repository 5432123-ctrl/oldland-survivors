// 晨曦城全民重建（T-REBUILD）的真正並發測試：每個請求是一個獨立的 psql 程序（獨立連線＋交易），在真的 PostgreSQL 上同時執行。
//   node tools/test-rebuild-concurrency.mjs      ← 自建拋棄式叢集（埠 54448），測完關閉。ROUNDS=<輪數> 預設 4。完全不連任何線上服務。
// 驗證任意交錯下的不變量：工程點數不超過需求（超過的部分不扣資源）、扣掉的資源＝紀錄＝個人貢獻＝工程進度、同一個代號只算一次、
//   同一個人同時送多筆不會多扣、GM 暫停與捐獻同時發生時不扣資源、最後一項完工時只結算一次、稱號只發一次、沒有死鎖。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin'
const PSQL = BIN + '/psql', PORT = process.env.PGPORT || '54448', DATA = path.join(os.tmpdir(), 'ol-rebuild-pg-' + PORT), CL = 'prod.421.0', ROUNDS = +(process.env.ROUNDS || 6)
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' })
if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=80 -c allow_system_table_mods=on -c deadlock_timeout=300ms`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' })
if (r0.status !== 0) throw new Error('pg_ctl start 失敗（看 ' + path.join(DATA, 'log.txt') + '）')
const stop = () => { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' }); try { fs.rmSync(DATA, { recursive: true, force: true }) } catch {} }
process.on('uncaughtException', (e) => { console.error(e); stop(); process.exit(1) })
const run = (sql) => new Promise((res) => {
    const p = spawn(PSQL, ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    const ob = [], eb = []; p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)); p.stdin.on('error', () => {})
    p.on('close', () => res({ out: Buffer.concat(ob).toString('utf8').replace(/\r/g, ''), err: Buffer.concat(eb).toString('utf8') })); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
const qj = async (sql) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`)) || '[]')
// PostgreSQL 10：觸發器要寫 execute procedure；回傳 void 的 sql 函式不能以 select 結尾（_dia_ref）
const fix10 = (s) => s.replace(/execute function /g, 'execute procedure ').replace(/ as materialized \(/g, ' as (').replace(/language sql volatile set search_path = '' as \$\$ select set_config\((.*)\) \$\$;/g, (m, a) => `language plpgsql volatile set search_path = '' as $$ begin perform set_config(${a}); end $$;`)
await q(`create schema ext; create extension if not exists pgcrypto schema ext;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select ext.digest($1, 'sha256') $$;
create function pg_catalog.hashtextextended(text, bigint) returns bigint language sql immutable as $$ select ('x' || substr(md5($1 || $2), 1, 16))::bit(64)::bigint $$; -- PostgreSQL 10 沒有這個（11 起內建），只用來當鎖的編號
create function pg_catalog.gen_random_uuid() returns uuid language sql volatile as $$ select ext.gen_random_uuid() $$;
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;`)
const S = fix10(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
await q(S); await q(S); console.log('✓ schema.sql 在 PostgreSQL 10 上重複執行兩次')
await q(fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8'))
await q(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}'::jsonb) where k = 'rebuild'; update public.game_config set v = '"all"'::jsonb where k = 'loot_strict';`)

let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const arg = (k, v) => (k === 'p_us' || k === 'p_ids') && Array.isArray(v) && (!v.length || typeof v[0] === 'number') ? `'{${v.join(',')}}'::integer[]` : lit(v) + (v !== null && typeof v === 'object' ? '::jsonb' : '')
const rpc = async (uid, fn, args = {}, hold = 0) => {
    const r = await run(`begin;
select set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', ${lit({ 'x-ol-client': CL })}, true);
set local role authenticated;
select 'R:' || to_jsonb(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${arg(k, v)}`).join(', ')}))::text;
${hold ? `select pg_sleep(${hold});` : ''}
commit;`)
    const l = r.out.split('\n').find((x) => x.startsWith('R:'))
    return l && !r.err.includes('ERROR') ? JSON.parse(l.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const mkSave = (o = {}) => ({ ep: 1, gold: 5000, dia: 1000, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let seq = 0
const user = async (o = {}, role = 'player') => {
    const no = ++seq, id = (await q(`insert into auth.users (email, is_anonymous) values ('p${no}@x', ${no % 2 === 0}) returning id`)).split('\n')[0] // 一半是訪客帳號
    await rpc(id, 'account_bootstrap'); const sp = await rpc(id, 'save_put', { p_data: mkSave(), p_rev: 0 }); if (sp._err) throw new Error(sp._err)
    await q(`update public.profiles set name = ${lit('勇者' + no)}, role = ${lit(role)} where id = ${lit(id)}; update public.saves set data = ${lit(mkSave(o))}::jsonb, rev = rev + 1 where user_id = ${lit(id)};
        insert into public.rb_acct (user_id, env, wood, stone, iron, got) values (${lit(id)}, 'prod', ${o.w || 0}, ${o.s || 0}, ${o.i || 0}, ${(o.w || 0) + (o.s || 0) + (o.i || 0)});`)
    return { id, name: '勇者' + no }
}
const sv = async (u) => (await qj(`select data, rev from public.saves where user_id = ${lit(u.id)}`))[0]
const ac = async (u) => (await qj(`select * from public.rb_acct where user_id = ${lit(u.id)} and env = 'prod'`))[0]
const pj = async (id) => (await qj(`select * from public.rb_proj where env = 'prod' and id = ${lit(id)}`))[0]
let kn = 0
const key = () => 'k' + String(++kn).padStart(10, '0')
const give = (u, id, o, rev, k = key(), hold = 0) => rpc(u.id, 'rb_donate', { p_proj: id, p_wood: o.w || 0, p_stone: o.s || 0, p_iron: o.i || 0, p_gold: o.g || 0, p_dia: o.d || 0, p_rev: rev, p_key: k }, hold)
const GM = await user({}, 'gm')
const gm = (act, id, need = null, hold = 0) => rpc(GM.id, 'gm_rb_proj', { p_env: 'prod', p_id: id, p_act: act, p_need: need, p_reason: '並發測試用的操作' }, hold)
const PT = (await qj(`select v -> 'pt' as pt from public.game_config where k = 'rebuild'`))[0].pt
const IDS = ['bridge', 'base', 'guild', 'market', 'casino', 'castle']
await rpc(GM.id, 'gm_rb_state')
// 不變量：每個人 扣掉的＝紀錄；工程進度＝紀錄合計；不超過需求
const invariants = async (tag) => {
    const a = (await qj(`select (select coalesce(sum(pts), 0) from public.rb_log where env = 'prod') lg, (select coalesce(sum(pts), 0) from public.rb_acct where env = 'prod') ac, (select coalesce(sum(pts), 0) from public.rb_proj where env = 'prod') pj,
        (select count(*) from public.rb_proj where env = 'prod' and pts > need + ${Math.max(PT.iron, PT.dia)}) ov,
        (select count(*) from (select user_id, key from public.rb_log group by 1, 2 having count(*) > 1) z) dk,
        (select count(*) from public.rb_acct a where a.env = 'prod' and a.pts <> (select coalesce(sum(l.pts), 0) from public.rb_log l where l.user_id = a.user_id and l.env = 'prod')) bad,
        (select count(*) from public.rb_acct a where a.env = 'prod' and a.d_mat + a.wood + a.stone + a.iron <> a.got) mat`))[0]
    ok(+a.lg === +a.ac && +a.lg === +a.pj && +a.ov === 0 && +a.dk === 0 && +a.bad === 0 && +a.mat === 0, `${tag} 不變量：紀錄合計＝個人貢獻合計＝工程進度合計；沒有超額、沒有重複代號、材料守恆`, a)
}
const ROUNDS2 = +(process.env.ROUNDS || 4)
for (let round = 1; round <= ROUNDS2; round++) {
    const id = IDS[round - 1]
    await gm('open', id); await gm('need', id, 1000)
    // ── A. 12 個人同時各捐 200 點的金幣（需求 1000）→ 只收 1000 點，沒收到的人一毛不扣
    const us = []; for (let i = 0; i < 12; i++) us.push(await user({ gold: 100000, dia: 100 }))
    const revs = await Promise.all(us.map((u) => sv(u)))
    let R = await Promise.all(us.map((u, i) => give(u, id, { g: 200 * PT.gold }, revs[i].rev, key(), i % 3 ? 0 : 0.05)))
    const after = await Promise.all(us.map((u) => sv(u)))
    const spent = after.reduce((a, s) => a + (100000 - s.data.gold), 0), P = await pj(id)
    ok(R.filter((x) => x.ok).length === 5 && +P.pts === 1000 && P.st === 'done' && spent === 1000 * PT.gold, `[${round}] 12 人同時捐、需求只有 5 人份：剛好 5 人成功，工程 1000／1000，總共只扣 ${1000 * PT.gold} 金幣`, { ok: R.filter((x) => x.ok).length, pts: P.pts, spent })
    ok(R.every((x) => x.ok || x.reason === 'done') && us.every((u, i) => R[i].ok || after[i].data.gold === 100000), `[${round}] 來不及的人：回覆「已完工」，金幣完全沒扣（沒有例外、沒有死鎖）`, R.filter((x) => !x.ok).map((x) => x.reason || x._err))
    ok(R.filter((x) => x.done).length === 1, `[${round}] 只有補上最後一筆的那個人收到完工`)
    await invariants(`[${round}]A`)
}
// ── B. 同一個人：同一個代號同時送 8 次 → 只扣一次
{
    await gm('open', 'casino'); await gm('need', 'casino', 100000)
    const U = await user({ gold: 100000, dia: 500, w: 300, s: 300, i: 300 }); let s = await sv(U)
    const k = key()
    let R = await Promise.all(Array.from({ length: 8 }, (_, j) => give(U, 'casino', { w: 10, g: 1000, d: 2 }, s.rev, k, j % 2 ? 0.04 : 0)))
    let s2 = await sv(U), a = await ac(U)
    const one = 10 * PT.wood + Math.floor(1000 / PT.gold) + 2 * PT.dia
    ok(R.every((x) => x.ok) && R.filter((x) => !x.dup).length === 1 && +a.pts === one && a.wood === 290 && s2.data.gold === 99000 && s2.data.dia === 498 && s2.rev === s.rev + 1, '同一個代號同時送 8 次：只扣一次，其餘原樣回覆', R.map((x) => x.ok ? (x.dup ? 'dup' : 'ok') : x.reason || x._err))
    // 不同代號、同一個存檔版本同時送 6 筆 → 只過一筆（其餘版本不符）
    s = await sv(U)
    R = await Promise.all(Array.from({ length: 6 }, (_, j) => give(U, 'casino', { w: 10 }, s.rev, key(), j % 2 ? 0.04 : 0)))
    a = await ac(U)
    ok(R.filter((x) => x.ok).length === 1 && R.every((x) => x.ok || x.reason === 'stale') && a.wood === 280, '同一個人不同代號同時送 6 筆：一次只過一筆，其餘要重讀（不會多扣）', R.map((x) => x.ok ? 'ok' : x.reason || x._err))
    // 捐獻和存檔（舊版本的整份存檔）同時送：金幣不會被舊存檔加回來
    s = await sv(U)
    R = await Promise.all([give(U, 'casino', { g: 50000 }, s.rev, key(), 0.03), rpc(U.id, 'save_put', { p_data: s.data, p_rev: s.rev }), rpc(U.id, 'save_put', { p_data: s.data, p_rev: s.rev }, 0.03)])
    s2 = await sv(U)
    const lg = +(await qj(`select coalesce(sum(gold), 0) g from public.rb_log where user_id = ${lit(U.id)}`))[0].g
    ok(s2.data.gold === 100000 - lg, '捐獻＋舊存檔同時送：存檔的金幣＝原本的減掉紀錄裡捐出去的（不會被加回來）', { gold: s2.data.gold, lg, r: R.map((x) => x.ok ? 'ok' : x.reason || x._err) })
    if (R[0].ok) { await rpc(U.id, 'save_put', { p_data: s.data, p_rev: s.rev }); ok((await sv(U)).data.gold === 100000 - lg, '捐獻後再送舊存檔：捐出去的金幣不會回來') }
    await invariants('B')
}
// ── C. GM 暫停和玩家捐獻同時發生：暫停之後進來的不扣
{
    const us = []; for (let i = 0; i < 10; i++) us.push(await user({ gold: 100000 }))
    const revs = await Promise.all(us.map((u) => sv(u)))
    const [, ...R] = await Promise.all([gm('pause', 'casino', null, 0.02), ...us.map((u, i) => give(u, 'casino', { g: 1000 }, revs[i].rev, key(), i % 2 ? 0.03 : 0))])
    const after = await Promise.all(us.map((u) => sv(u)))
    ok(R.every((x) => x.ok || x.reason === 'paused') && us.every((u, i) => (after[i].data.gold === 99000) === !!R[i].ok), 'GM 暫停與 10 筆捐獻同時送：成功的才扣，被暫停擋下的一毛不扣', R.map((x) => x.ok ? 'ok' : x.reason || x._err))
    ok((await pj('casino')).st === 'paused', '工程停在暫停')
    await invariants('C')
    await gm('open', 'casino')
}
// ── D. 最後一項工程：很多人同時補最後一筆 → 只結算一次、稱號只發一次
{
    const rich = []; for (let i = 0; i < 40; i++) rich.push(await user({ gold: 10000000 }))
    for (const id of ['casino', 'castle']) { await gm('open', id) }
    await gm('need', 'casino', (+(await pj('casino')).pts) + 50); await gm('need', 'castle', 4000)
    // 先讓 40 個人各捐不同的金額到城堡（留 100 點）
    for (let i = 0; i < 39; i++) { const s = await sv(rich[i]); const x = await give(rich[i], 'castle', { g: (100 - i) * PT.gold }, s.rev); if (!x.ok) ok(false, 'D 準備', x) }
    let s = await sv(rich[39]); await give(rich[39], 'casino', { g: 50 * PT.gold }, s.rev)
    ok((await pj('casino')).st === 'done' && (await qj(`select final_at from public.rb_state where env = 'prod'`))[0].final_at === null, '倒數第二項完工：還沒結算')
    const left = 4000 - +(await pj('castle')).pts
    const revs = await Promise.all(rich.map((u) => sv(u)))
    const R = await Promise.all(rich.map((u, i) => give(u, 'castle', { g: left * PT.gold }, revs[i].rev, key(), i % 4 ? 0 : 0.03)))
    const st = (await qj(`select final_at, ver from public.rb_state where env = 'prod'`))[0]
    const fin = await qj(`select r, title, pts from public.rb_final where env = 'prod' and r > 0 order by r`)
    const tl = await qj(`select code, count(*) n from public.title_owned where env = 'prod' and code like 'rb%' group by 1 order by 1`)
    const tg = await qj(`select user_id, count(*) n from public.title_log where src = '晨曦城重建' group by 1 having count(*) > 1`)
    ok(R.filter((x) => x.ok).length === 1 && R.filter((x) => x.fin).length === 1 && st.final_at && R.every((x) => x.ok || x.reason === 'done'), '40 人同時補最後一筆：只有一筆成功並觸發結算，其餘回覆已完工', R.filter((x) => !x.ok).map((x) => x.reason || x._err).slice(0, 5))
    ok(JSON.stringify(tl.map((x) => [x.code, +x.n])) === JSON.stringify([['rb1', 1], ['rb2', 1], ['rb3', 1], ['rb4', 7], ['rb5', 10], ['rb6', 10]]) && tg.length === 0, '稱號：1／1／1／7／10／10 人，沒有人重複領', tl)
    ok(fin.length >= 30 && fin.every((x, i) => x.r === i + 1 && (i === 0 || +fin[i - 1].pts >= +x.pts)), '最終名次連續、依累計排序')
    ok(+(await qj(`select count(*) n from public.rb_rank_hist where env = 'prod' and kind = 'final'`))[0].n === 1 && +(await qj(`select count(*) n from public.world_bc where kind = 'rebuild'`))[0].n === 6, '最終快照一份、六項工程各廣播一次')
    const again = await Promise.all(rich.slice(0, 6).map(async (u) => give(u, 'castle', { g: 1000 }, (await sv(u)).rev)))
    ok(again.every((x) => !x.ok && x.reason === 'done'), '結算後同時再捐：全部拒絕')
    await invariants('D')
    const dl = (fs.existsSync(path.join(DATA, 'log.txt')) ? fs.readFileSync(path.join(DATA, 'log.txt'), 'utf8') : '').split('\n').filter((l) => /deadlock/i.test(l))
    ok(dl.length === 0, '整個測試過程資料庫沒有記錄到死鎖', dl.slice(0, 3))
}
console.log(`\n${n - fails}/${n} 通過${fails ? `，${fails} 失敗` : ''}`)
stop(); process.exit(fails ? 1 : 0)
