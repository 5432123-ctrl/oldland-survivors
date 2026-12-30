// 內測服＋Beta 條款同意更新檔（internal/12-terms.sql、13-terms-on.sql）的真實備份演練：套用 → 逐表比對 → 每個帳號登入、存檔、出征（打開前、打開後、復原後）。只在 restore.mjs 建好的隔離容器裡跑。
//   node tools/rehearse/drill-terms.mjs　　輸出只有筆數、雜湊與通過與否，不含玩家名稱、信箱或內容
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { split } from '../split-sql.mjs'
const SSH = ['-i', path.join(os.homedir(), '.ssh/oldland_ops'), '-o', 'BatchMode=yes', 'root@76.13.208.70'], root = new URL('../../', import.meta.url), T = Date.now()
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n'), el = () => ((Date.now() - T) / 1000).toFixed(0) + 's'
let n = 0, bad = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log(`${c ? '✓' : '✗'} [${el()}] ${m}`, c || x === undefined ? '' : String(typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 1500)) }
const sh = (cmd, input = '') => new Promise((res) => { const p = spawn('ssh', [...SSH, cmd]), o = [], e = []; p.stdout.on('data', (d) => o.push(d)); p.stderr.on('data', (d) => e.push(d)); p.on('close', (c) => res({ c, o: Buffer.concat(o).toString().trim(), e: Buffer.concat(e).toString().trim() })); p.stdin.on('error', () => {}); p.stdin.end(input) })
const sql = (db, s, opt = '') => sh(`docker exec -i olt-db psql -U postgres -d ${db} -X -q -At -v ON_ERROR_STOP=1 ${opt}`, s)
const must = async (db, s) => { const r = await sql(db, s); if (r.c) throw new Error(r.e.slice(0, 1500)); return r.o }
const rows = async (db, s) => (await must(db, s)).split('\n').filter(Boolean).map((l) => l.split('|')), num = async (db, s) => +(await must(db, s))
const copy = (a, b) => must('postgres', `drop database if exists ${b}; create database ${b} template ${a};`)
const run = async (db, name, text) => { const t = Date.now(), r = await sql(db, text, '-1'); ok(!r.c, `套用 ${name}（${((Date.now() - t) / 1000).toFixed(1)} 秒）`, r.e.split('\n').filter((l) => /ERROR|FATAL|DETAIL|CONTEXT/.test(l)).join(' | ')); if (r.c) throw new Error('停在 ' + name); return r.o } // -1：和 SQL Editor 一樣，一次執行是一個交易
const CHUNK = `coalesce((select md5(string_agg(h, '' order by h)) from (select md5(row(%s)::text) h from public.%I) z), '-')`
const HF = `create or replace function rh.h() returns table (t text, n bigint, h text) language plpgsql as $$ declare x record; begin for x in select * from rh.cols order by 1 loop t := x.t; execute format('select (select count(*) from public.%I), ${CHUNK.replaceAll("'", "''")}', x.t, x.cols, x.t) into n, h; return next; end loop; end $$;`
const HASH = `create schema if not exists rh; create table if not exists rh.cols as select c.relname::text t, string_agg(format('%I', a.attname), ',' order by a.attnum) cols from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' group by 1;\n` + HF
const hashes = async (db) => Object.fromEntries((await rows(db, 'select * from rh.h()')).map(([t, c, h]) => [t, c + ':' + h])), diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
await sh(`docker exec olt-db psql -U postgres -X -q -c "alter system set jit = off" -c "select pg_reload_conf()"`)
console.log('程式版本', execSync('git log -1 --format=%h -- supabase', { cwd: root }).toString().trim(), '備份內的站別', await must('real', `select coalesce((select v #>> '{}' from public.game_config where k = 'env_name'), '（沒有設定）')`))
const NU = await num('real', 'select count(*) from public.saves'), NB = await num('real', 'select count(*) from public.saves s join public.profiles p on p.id = s.user_id where p.banned')
const P10 = rd('supabase/launch/internal/10-x1230.sql'), PATCH = rd('supabase/launch/internal/12-terms.sql'), BACK = rd('supabase/launch/internal/12-terms-rollback.sql'), ON = rd('supabase/launch/internal/13-terms-on.sql')
const one = async (name, t) => { const t0 = Date.now(), r = await sql('up', t); ok(!r.c, `${name}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`, r.e.slice(0, 900)) }
const AS = `create schema if not exists rh; create or replace function rh.items(d jsonb) returns jsonb language sql as $$ select coalesce(jsonb_object_agg(id, n), '{}') from (select md5((i - 'n' - 'nb' - case when i ->> 'k' = any ('{pot_r,pot_o,pot_w,stone,bstone,shard,jobbook,jobreset,purse,purse2,tfscroll,ssch,sscn}') then 'u' else '' end)::text) id, sum(coalesce((i ->> 'n')::numeric, 1)) n from (
  select jsonb_array_elements(case when jsonb_typeof(d -> f) = 'array' then d -> f else '[]' end) i from unnest(array['bag', 'wh', 'box']) f union all select value from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}' end)) q where jsonb_typeof(i) = 'object' group by 1) z $$;`


const SAFE = ['game_config', 'config_log']
await copy('real', 'up'); if (!await num('up', `select count(*) from pg_proc where proname = 'cbtpet_pick'`)) await one('先補到線上現況：10-x1230', P10)
{ const r = await sql('up', ON); ok(r.c && /先套 12-terms/.test(r.e), '順序錯（先開才套）：停下來', r.e.slice(0, 200)) }
await must('up', HASH); const h0 = await hashes('up')
await one('套用 12-terms', PATCH); { const r = await sql('up', PATCH); ok(r.c && /已經套過/.test(r.e), '重複套用：停下來', r.e.slice(0, 200)) }
{ const d = diff(h0, await hashes('up')); ok(!d.filter((t) => !SAFE.includes(t)).length, `${Object.keys(h0).length} 張表逐列雜湊：只有設定與設定紀錄變動（${d.join('、')}）`, d) }
await must('up', AS)
await must('up', `create table rh.o (uid uuid, k text, v text, ms numeric); create or replace function rh.act(p uuid, v integer, ch text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p, 'role', 'authenticated', 'session_id', md5(p::text)::uuid)::text, false), set_config('request.jwt.claim.sub', p::text, false),
    set_config('request.headers', jsonb_build_object('x-ol-client', ch || '.' || v || '.' || (public._rs_now(ch) ->> 'gen'), 'x-ol-ctx', 'drilldev0001.drilltab0001.drillload001')::text, false); end $$; create or replace function rh.r(on_ boolean) returns void language sql as $$ select set_config('role', case when on_ then 'authenticated' else 'none' end, true) $$; grant usage on schema rh to authenticated; grant execute on all functions in schema rh to authenticated; grant insert, select on rh.o to authenticated;`)
const no = (x) => /^false(,停權)?$/.test(x), go = (x) => x !== '' && !/ops|terms/.test(x) // 沒有結果不能算通過

// 每個帳號登入、存檔（v＝頁面版本；acc＝先同意）。物品與數值必須零增減
const walk = async (tag, v, acc) => { const r = await sql('up', `truncate rh.o; do $$ declare u uuid; b jsonb; w jsonb; a jsonb; d0 jsonb; k text; ch text; begin
  for u, ch in select s.user_id, c from public.saves s cross join unnest(array['prod', 'beta']) c order by 1, 2 loop
    begin perform rh.act(u, ${v}, ch); select data into d0 from public.saves where user_id = u; perform rh.r(true); b := public.account_bootstrap();
      insert into rh.o select u, ch || '：要求同意', case when (b ->> 'banned')::boolean then '停權' else (jsonb_typeof(b -> 'terms') is not distinct from 'object')::text end;
      if (b ->> 'banned')::boolean then perform rh.r(false); continue; end if;
      perform public.seat_claim(true); w := public.run_start('goblin', 0, 'knight'); insert into rh.o values (u, ch || '：出征', case when (w ->> 'ok')::boolean then 'true' else w ->> 'reason' end);
      w := public.save_put(b -> 'data', (b ->> 'rev')::integer); insert into rh.o values (u, ch || '：存檔', w ->> 'ok');
      if ${acc} and jsonb_typeof(b -> 'terms') = 'object' then
        w := public.terms_accept('2020-01-01', b #>> '{terms,v,r}', b #>> '{terms,v,p}', true); insert into rh.o values (u, ch || '：舊版本的同意', coalesce(w ->> 'reason', 'ok'));
        w := public.terms_accept(b #>> '{terms,v,t}', b #>> '{terms,v,r}', b #>> '{terms,v,p}', true); insert into rh.o values (u, ch || '：同意', w ->> 'ok');
        b := public.account_bootstrap(); insert into rh.o values (u, ch || '：同意後還要求', (jsonb_typeof(b -> 'terms') is not distinct from 'object')::text);
        w := public.run_start('goblin', 0, 'knight'); insert into rh.o values (u, ch || '：同意後出征', case when (w ->> 'ok')::boolean then 'true' else w ->> 'reason' end); end if;
      perform rh.r(false); select data into a from public.saves where user_id = u;
      if rh.items(d0) is distinct from rh.items(a) then insert into rh.o values (u, '物品增減'); end if;
      for k in select x from unnest(array['gold', 'dia', 'gift', 'meta', 'cls', 'skin', 'job', 'bagx']) x where coalesce(d0 -> x, '{}') is distinct from coalesce(a -> x, '{}') loop insert into rh.o values (u, '數值變動', k); end loop;
    exception when others then perform rh.r(false); insert into rh.o values (u, '錯誤', sqlerrm); end; commit; end loop; end $$;
  select k, v, count(*) from rh.o group by 1, 2 order by 1, 3 desc;`), L = r.o.split('\n').map((l) => l.split('|')), z = (k) => L.filter((l) => l[0] === k).map((l) => l[1]).sort().join()
  console.log(`   ${tag}\n` + (r.o || r.e.slice(0, 900)).replace(/^/gm, '      ')); ok(!r.c && !L.some((l) => /^(錯誤|物品增減|數值變動)$/.test(l[0])), `${tag}：沒有帳號出錯，物品與數值零增減`, r.e.slice(0, 500)); return z }
{ const z = await walk('套用後、還沒打開', 385, false); ok(no(z('prod：要求同意')) && no(z('beta：要求同意')) && z('prod：存檔') === 'true' && z('beta：存檔') === 'true' && go(z('prod：出征')) && go(z('beta：出征')), '還沒打開：現在的 385 頁面照常登入、存檔、出征') }
await one('打開 13-terms-on', ON); await one('重複打開', ON)
ok((await must('up', `select (select v -> 'minv' ->> 'prod' from public.game_config where k = 'seat') || (select v -> 'on' ->> 'beta' from public.game_config where k = 'terms')`)) === '386all', '最低頁面版本 386、兩站都打開')
{ const z = await walk('打開後', 386, true); ok(/^(true|true,停權)$/.test(z('beta：要求同意')) && z('beta：出征') === 'ops' && z('beta：存檔') === 'true', '既有帳號第一次登入：要求同意，沒同意不能出征，存檔照常（進度不會丟）')
  ok(z('beta：舊版本的同意') === 'ver' && z('beta：同意') === 'true' && z('beta：同意後還要求') === 'false' && go(z('beta：同意後出征')), '同意後可以出征；舊版本的同意不算', z('beta：同意後出征'))
  ok(no(z('prod：要求同意')) && !z('prod：同意') && go(z('prod：出征')), '同一個帳號換到另一站：不用再同意') }
ok(await num('up', 'select count(*) from public.terms_ok') === NU - NB, `同意紀錄 ${NU - NB} 筆，一個帳號一筆`)
ok((await must('up', `select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'terms_ok'`)) === 'user_id,t_v,r_v,p_v,age15,at', '紀錄只有六個欄位')
{ const kept = await must('up', 'select count(*) || md5(string_agg(t::text, \',\' order by user_id)) from public.terms_ok t'); await one('復原 12-terms', BACK)
  const z = await walk('復原後', 385, false); ok(no(z('prod：要求同意')) && no(z('beta：要求同意')) && go(z('prod：出征')) && go(z('beta：出征')), '復原後：不再要求同意，照常遊玩')
  ok(await must('up', 'select count(*) || md5(string_agg(t::text, \',\' order by user_id)) from public.terms_ok t') === kept, '復原後同意紀錄還在'); await one('復原後再套一次', PATCH) }
console.log(`${n - bad}／${n} 通過`, el()); process.exit(bad ? 1 : 0)
