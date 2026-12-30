// 內測服＋Beta 12/30 更新檔（internal/10-x1230.sql）的真實備份演練：套用 → 逐表比對 → 每個帳號登入與存檔（新舊頁面、竄改）→ 背包擴充與限定寵物禮包 → 復原 → 再套一次。只在 restore.mjs 建好的隔離容器裡跑。
//   node tools/rehearse/drill-x1230.mjs　　輸出只有筆數、雜湊與通過與否，不含玩家名稱、信箱或內容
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
const PATCH = rd('supabase/launch/internal/10-x1230.sql'), BACK = rd('supabase/launch/internal/10-x1230-rollback.sql'), one = async (name, t) => { const t0 = Date.now(), r = await sql('up', t); ok(!r.c, `${name}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`, r.e.slice(0, 900)) }
const AS = `create schema if not exists rh; create or replace function rh.items(d jsonb) returns jsonb language sql as $$ select coalesce(jsonb_object_agg(id, n), '{}') from (select md5((i - 'n' - 'nb' - case when i ->> 'k' = any ('{pot_r,pot_o,pot_w,stone,bstone,shard,jobbook,jobreset,purse,purse2,tfscroll,ssch,sscn}') then 'u' else '' end)::text) id, sum(coalesce((i ->> 'n')::numeric, 1)) n from (
  select jsonb_array_elements(case when jsonb_typeof(d -> f) = 'array' then d -> f else '[]' end) i from unnest(array['bag', 'wh', 'box']) f union all select value from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}' end)) q where jsonb_typeof(i) = 'object' group by 1) z $$;`

await must('real', HASH); await copy('real', 'up'); const h0 = await hashes('up')
await one('套用 10-x1230', PATCH); { const r = await sql('up', PATCH); ok(r.c && /已經套過/.test(r.e), '重複套用：停下來', r.e.slice(0, 200)) }
{ const d = diff(h0, await hashes('up')); ok(!d.filter((t) => !['game_config', 'config_log'].includes(t)).length, `${Object.keys(h0).length} 張表逐列雜湊：只有設定與設定紀錄變動（${d.join('、')}）`, d) }
await must('up', AS)
await must('up', `create table rh.o (uid uuid, k text, v text, ms numeric); create or replace function rh.act(p uuid, v integer, ch text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p, 'role', 'authenticated', 'session_id', md5(p::text)::uuid)::text, false), set_config('request.jwt.claim.sub', p::text, false),
    set_config('request.headers', jsonb_build_object('x-ol-client', ch || '.' || v || '.' || (public._rs_now(ch) ->> 'gen'), 'x-ol-ctx', 'drilldev0001.drilltab0001.drillload001')::text, false); end $$; create or replace function rh.r(on_ boolean) returns void language sql as $$ select set_config('role', case when on_ then 'authenticated' else 'none' end, true) $$; grant usage on schema rh to authenticated; grant execute on all functions in schema rh to authenticated;`)
await copy('up', 'pn')
{ const r = await sql('pn', `do $$ declare u uuid; b jsonb; w jsonb; a jsonb; d0 jsonb; k text; v integer; mode text; t timestamptz; begin
  for u in select user_id from public.saves order by 1 loop foreach v in array array[383, 382] loop foreach mode in array array['原樣', '竄改'] loop
    begin perform rh.act(u, v, 'prod'); select data into d0 from public.saves where user_id = u; perform rh.r(true); t := clock_timestamp();
      b := public.account_bootstrap(); perform public.seat_claim(true);
      w := public.save_put(case mode when '原樣' then b -> 'data' else (b -> 'data') || jsonb_build_object('gold', 99999999, 'dia', 999999, 'bagx', 8, 'bag', '[]'::jsonb, 'wh', '[]'::jsonb) end, (b ->> 'rev')::integer);
      perform rh.r(false); select data into a from public.saves where user_id = u;
      insert into rh.o values (u, v || mode || '：存檔結果', case when (w ->> 'ok')::boolean then 'true' when (w ->> 'banned')::boolean then '停權' else '拒絕 ' || left((w - 'data')::text, 80) end, extract(epoch from clock_timestamp() - t) * 1000);
      if rh.items(d0) is distinct from rh.items(a) then insert into rh.o values (u, v || mode || '：物品增減'); end if;
      for k in select x from unnest(array['gold', 'dia', 'gift', 'meta', 'q', 'cls', 'skin', 'job', 'bagx']) x where coalesce(d0 -> x, '{}') is distinct from coalesce(a -> x, '{}') loop insert into rh.o values (u, v || mode || '：數值變動', k); end loop;
    exception when others then perform rh.r(false); insert into rh.o values (u, v || mode || '：錯誤', sqlerrm); end;
    commit; end loop; end loop; end loop; end $$;
select k, v, count(*), round(percentile_cont(0.5) within group (order by ms)::numeric), round(percentile_cont(0.99) within group (order by ms)::numeric) from rh.o group by 1, 2 order by 1, 3 desc;`), L = r.o.split('\n').map((l) => l.split('|'))
  console.log('   登入與存檔：項目｜內容｜次數｜中位毫秒｜99% 毫秒\n' + (r.o || r.e.slice(0, 900)).replace(/^/gm, '      ')); ok(!r.c && !L.some((l) => /錯誤|增減|變動/.test(l[0])), '新舊頁面、原樣與竄改：沒有帳號出錯，物品與數值零增減', L.filter((l) => /錯誤|增減|變動/.test(l[0])).concat(r.e.slice(0, 500)))
  const acc = L.filter((l) => /存檔結果/.test(l[0]) && l[1] === 'true').reduce((a, l) => a + +l[2], 0); ok(acc === (NU - NB) * 4, `${acc} 次存檔都被接受；停權的 ${NB} 個帳號照規則被拒`) }
{ // 背包擴充：每個可用帳號各給 9,500 鑽石，連買 9 次；買完東西一件不少，鑽石剛好少 8,000，舊頁面再存一次也不變
  const r = await sql('pn', `truncate rh.o; do $$ declare u uuid; w jsonb; d0 jsonb; a jsonb; i integer; rv integer; b jsonb; begin
  for u in select s.user_id from public.saves s join public.profiles p on p.id = s.user_id where not p.banned order by 1 loop begin
      update public.saves set data = jsonb_set(data, '{dia}', '9500') where user_id = u; select data into d0 from public.saves where user_id = u; perform rh.act(u, 383, 'prod'); perform rh.r(true); perform public.seat_claim(true); perform rh.r(false);
      for j in 1..9 loop i := j; select rev into rv from public.saves where user_id = u; perform rh.r(true); w := public.shop_buy('bagx', rv, i); if i = 3 then w := public.shop_buy('bagx', rv, 3); end if; perform rh.r(false); insert into rh.o values (u, '第 ' || i || ' 次', coalesce(w ->> 'reason', w ->> 'ok')); end loop;
      select data into a from public.saves where user_id = u; insert into rh.o values (u, '結果', concat_ws('／', a ->> 'bagx', (d0 ->> 'dia')::numeric - (a ->> 'dia')::numeric, rh.items(d0) = rh.items(a), jsonb_array_length(a -> 'bag')));
      perform rh.act(u, 382, 'prod'); perform rh.r(true); b := public.account_bootstrap(); perform public.seat_claim(true); w := public.save_put((b -> 'data') - 'bagx' || jsonb_build_object('bag', (select coalesce(jsonb_agg(q.x order by q.ord), '[]') from jsonb_array_elements(b -> 'data' -> 'bag') with ordinality q(x, ord) where q.ord <= 48)), (b ->> 'rev')::integer); perform rh.r(false);
      insert into rh.o select u, '舊頁面再存一次', concat_ws('／', w ->> 'ok', s.data ->> 'bagx', rh.items(s.data) = rh.items(a)) from public.saves s where s.user_id = u;
    exception when others then perform rh.r(false); insert into rh.o values (u, '錯誤', sqlerrm); end; commit; end loop; end $$; select k, v, count(*) from rh.o group by 1, 2 order by 1, 3 desc;`), L = r.o.split('\n').map((l) => l.split('|')), z = (k) => L.filter((l) => l[0] === k).map((l) => l[1]).join()
  console.log('   背包擴充\n' + (r.o || r.e.slice(0, 900)).replace(/^/gm, '      ')); ok(!r.c && z('結果') === '8／8000／t／144' && z('舊頁面再存一次') === 'true／8／t' && !z('錯誤'), '真實帳號連買到 144 格：只扣 8,000 鑽石、物品零增減，舊頁面存檔不影響', r.e.slice(0, 500)) }
{ // 限定寵物禮包：用 11-cbtpack 發給沒有停權的角色，兩隻輪流選；重送、改選、重複發放
  const NM = (await must('pn', `select string_agg(quote_literal(p.name), ',') from public.profiles p join public.saves s on s.user_id = p.id where not p.banned and p.name is not null and btrim(p.name) = p.name`)), G = rd('supabase/launch/internal/11-cbtpack.sql').replace("'在這裡填角色名稱'", NM), cnt = NM.split("','").length
  const p0 = await must('pn', `select count(*) || md5(string_agg(t::text, ',' order by t::text)) from public.pets t`); let e = await sql('pn', G); ok(!e.c, `11-cbtpack：發給 ${cnt} 個角色`, e.e.slice(0, 400)); e = await sql('pn', G); ok(!e.c && await num('pn', `select count(*) from public.cbt_packs`) === cnt, '重複執行不會再發', e.e.slice(0, 300)); ok(await must('pn', `select count(*) || md5(string_agg(t::text, ',' order by t::text)) from public.pets t`) === p0, '發禮包不動現有的寵物')
  const r = await sql('pn', `truncate rh.o; do $$ declare x record; w jsonb; i integer := 0; m text; a text; b text; begin for x in select user_id u from public.cbt_packs order by 1 loop i := i + 1; a := case when i % 2 = 0 then 'cp_dog' else 'cp_cat' end; b := case when i % 2 = 0 then 'cp_cat' else 'cp_dog' end; begin
      select md5(data::text) || rev into m from public.saves where user_id = x.u; perform rh.act(x.u, 383, 'prod'); perform rh.r(true); perform public.seat_claim(true); w := public.cbtrw_sync(); perform rh.r(false); insert into rh.o values (x.u, '進城看得到禮包', coalesce(jsonb_array_length(w -> 'list'), 0)::text || (w::text like '%cp_dog%')); perform rh.r(true);
      w := public.cbtpet_pick(a); perform rh.r(false); insert into rh.o values (x.u, '選一隻', w ->> 'ok'); perform rh.r(true); w := public.cbtpet_pick(a); perform rh.r(false); insert into rh.o values (x.u, '重送', concat_ws('／', w ->> 'ok', w ->> 'again')); perform rh.r(true); w := public.cbtpet_pick(b); perform rh.r(false); insert into rh.o values (x.u, '改選另一隻', w ->> 'reason');
      insert into rh.o select x.u, '存檔', (m = (select md5(data::text) || rev from public.saves where user_id = x.u))::text; insert into rh.o select x.u, '限定寵物數', count(*)::text from public.pets where user_id = x.u and k in ('cp_dog', 'cp_cat');
    exception when others then perform rh.r(false); insert into rh.o values (x.u, '錯誤', sqlerrm); end; commit; end loop; end $$; select k, v, count(*) from rh.o group by 1, 2 order by 1, 3 desc;`), L = r.o.split('\n').map((l) => l.split('|')), z = (k) => L.filter((l) => l[0] === k).map((l) => l[1]).join()
  console.log('   限定寵物禮包\n' + (r.o || r.e.slice(0, 900)).replace(/^/gm, '      ')); ok(!r.c && z('選一隻') === 'true' && z('重送') === 'true／true' && z('改選另一隻') === 'picked' && z('存檔') === 'true' && z('限定寵物數') === '1' && !z('錯誤'), '每個人只選到一隻，重送不多發、改選被拒、存檔不變', r.e.slice(0, 400)) }
await one('復原 10-x1230', BACK); { const d = diff(h0, await hashes('up')); ok(!d.filter((t) => !['game_config', 'config_log'].includes(t)).length, '復原後玩家資料逐表相同', d) }
await one('復原後再套一次', PATCH)
console.log(`${n - bad}／${n} 通過`, el()); process.exit(bad ? 1 : 0)
