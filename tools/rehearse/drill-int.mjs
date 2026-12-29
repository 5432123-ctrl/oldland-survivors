// 內測服＋Beta 共用資料庫升級到候選版的真實備份演練：照正式要用的順序執行，逐帳號核對，再從同一份備份就地回復。只在 restore.mjs 建好的隔離容器裡跑。
//   node tools/rehearse/drill-int.mjs　　輸出只有筆數、雜湊與通過與否，不含玩家名稱、信箱或內容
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

// ── 一、照正式順序升級
await must('real', HASH); await copy('real', 'up'); const h0 = await hashes('up'), S = rd('supabase/schema.sql'), P = split(S)
ok(P.length === 5 && P[0][1] === 341181 && P.map(([a, b]) => S.slice(a, b)).join('') === S, `schema.sql 切成 ${P.length} 段、接起來等於原檔（第一段到 ${P[0][1]}）`)
await run('up', 'internal/1-maint.sql', rd('supabase/launch/internal/1-maint.sql'))
{ const r = await sql('up', rd('supabase/launch/internal/1-maint.sql')); ok(r.c && /已經在維護中/.test(r.e), '1-maint 不小心按兩次：第二次停下來', r.e.slice(0, 200)) }
for (const [i, [a, b]] of P.entries()) await run('up', `schema.sql 第 ${i + 1} 段`, S.slice(a, b))
await run('up', 'schema.sql 整份再一次', S); await run('up', 'loot.sql', rd('supabase/loot.sql'))
for (const x of ['a', 'b', 'c', 'd', 'e', 'n']) await run('up', `cfg-${x}.sql`, rd(`supabase/launch/cfg-${x}.sql`))
console.log('   2-open：\n' + (await run('up', 'internal/2-open.sql', rd('supabase/launch/internal/2-open.sql'))).replace(/^/gm, '      '))
{ const m = await must('up', `select string_agg(public._maint_now(ch) is not null || '', ',') from unnest(array['prod', 'beta']) ch`); ok(m === 'true,true', '到這一步為止兩站都還在維護', m) }
console.log('   3-end：\n' + (await run('up', 'internal/3-end.sql', rd('supabase/launch/internal/3-end.sql'))).replace(/^/gm, '      '))

// ── 二、逐帳號核對
const h1 = await hashes('up'), d1 = diff(h0, h1); console.log(`   ${Object.keys(h0).length} 張表逐列雜湊，有變動的：${d1.join('、')}`)
const known = ['game_config', 'config_log', 'saves', 'save_backups', 'asset_log', 'rank_board', 'rank_meta', 'rank_rec', 'restarts', 'audit_log', 'ops_events', 'mails', 'stalls']; ok(!d1.filter((t) => !known.includes(t)).length, '沒有預期以外的資料表變動', d1.filter((t) => !known.includes(t)))
// 可疊加的消耗品與材料：從竄改的存檔補回時會重新給識別碼，只比種類與數量；其他（所有裝備）連識別碼一起比
const AS = `create schema if not exists rh; create or replace function rh.items(d jsonb) returns jsonb language sql as $$ select coalesce(jsonb_object_agg(id, n), '{}') from (select md5((i - 'n' - 'nb' - case when i ->> 'k' = any ('{pot_r,pot_o,pot_w,stone,bstone,shard,jobbook,jobreset,purse,purse2,tfscroll,ssch,sscn}') then 'u' else '' end)::text) id, sum(coalesce((i ->> 'n')::numeric, 1)) n from (
  select jsonb_array_elements(case when jsonb_typeof(d -> f) = 'array' then d -> f else '[]' end) i from unnest(array['bag', 'wh', 'box']) f union all select value from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}' end)) q where jsonb_typeof(i) = 'object' group by 1) z $$;`
const NOW = new Date().toISOString()
for (const d of ['real', 'up']) { await must(d, AS); await must(d, `create table rh.acc as select s.user_id, s.rev, coalesce((s.data ->> 'gold')::numeric, 0) gold, coalesce((s.data ->> 'dia')::numeric, 0) dia, md5(rh.items(s.data)::text) it, md5((s.data - 'gold' - 'dia' - 'bag' - 'wh' - 'box' - 'eq' - 'meta')::text) rest,
    (select coalesce(sum(20 * l * (l + 1)), 0) from (select least(greatest(case when jsonb_typeof(m.v) = 'number' then floor((m.v #>> '{}')::numeric) else 0 end, 0), 5) l from jsonb_each(case when jsonb_typeof(s.data -> 'meta') = 'object' then s.data -> 'meta' else '{}' end) m(k, v)) q) meta,
    (select md5(coalesce(string_agg(concat_ws('~', m.id, m.title, m.items::text, m.claimed_at::text), ',' order by m.id), '')) from public.mails m where m.user_id = s.user_id) mail from public.saves s`) }
{ const g = async (d) => Object.fromEntries((await rows(d, `select user_id, rev, gold, dia, it, rest, meta, mail from rh.acc order by 1`)).map((r) => [r[0], r])), a = await g('real'), b = await g('up'), who = Object.fromEntries((await rows('real', 'select id, role, banned from public.profiles')).map((r) => [r[0], r[1] + (r[2] === 't' ? '・停權' : '')])), ids = Object.keys(a)
  const F = ['', '版本', '金幣', '鑽石', '物品', '其他欄位', '', '信件'], ch = ids.map((i) => ({ i, f: [2, 3, 4, 5, 7].filter((k) => (k === 2 || k === 3 ? +a[i][k] !== +b[i][k] : a[i][k] !== b[i][k])) })).filter((x) => x.f.length)
  ok(ids.length === NU && Object.keys(b).length === NU, `${NU} 個帳號都在`); const gold = (d) => Object.values(d).reduce((s, r) => s + +r[2], 0), dia = (d) => Object.values(d).reduce((s, r) => s + +r[3], 0)
  console.log(`   金幣總額 ${gold(a)} → ${gold(b)}；鑽石總額 ${dia(a)} → ${dia(b)}；有變動的帳號 ${ch.length} 個`); for (const x of ch) console.log(`   ・${who[x.i]}：${x.f.map((k) => F[k] + (k < 4 ? ` ${+b[x.i][k] - +a[x.i][k] >= 0 ? '+' : ''}${+b[x.i][k] - +a[x.i][k]}` : '')).join('、')}；王國強化應退 ${a[x.i][6]} 金幣`)
  const lk = new Set((await rows('real', `select distinct s.user_id from public.saves s, public.game_config c, lateral public._inv_all(s.data) t(x) where c.k = 'loot' and (c.v -> 'items' -> (t.x ->> 'k') ->> 'q')::integer > (c.v ->> 'qmax')::integer`)).map((r) => r[0]))
  const bug = ch.filter((x) => !(lk.has(x.i) && who[x.i] !== 'player') && !(x.f.join() === '2' && +b[x.i][2] - +a[x.i][2] === +a[x.i][6])); ok(!bug.length, '變動的帳號都有原因（停權或測試帳號的金裝換成金幣、王國強化退費）；其他帳號的金幣、鑽石、裝備、其他欄位、信件零增減', bug.map((x) => [who[x.i], x.f.map((k) => F[k])])) }
{ const c = `select count(*), md5(coalesce(string_agg(%s, ',' order by id), '')) from public.%t`; for (const [t, k, m] of [['mails', "concat_ws('~', id, user_id, title, items::text, claimed_at::text)", '信件（不含期限）'], ['stalls', "concat_ws('~', id, user_id, closed_at::text)", '攤位（不含期限）'], ['stall_items', 'to_jsonb(t)::text', '']]) { if (!m) continue; const q = c.replace('%s', k).replace('%t', t), x = [await must('real', q), await must('up', q)]; ok(x[0] === x[1], `${m}：${x[0].split('|')[0]} 筆逐列相同`, x) }
  const e = await must('real', `select count(*) from public.mails where claimed_at is null`), q = async (d) => rows(d, `select 'x', count(*) from public.asset_log where ev <> 'legacy' union all select 'l', count(*) from public.asset_log where ev = 'legacy' order by 1`), x = await q('real'), y = await q('up'); console.log(`   未領信件 ${e} 封；裝備履歷：原有 ${x[1][1]} 筆 → ${y[1][1]} 筆，舊資產基準 ${x[0][1]} → ${y[0][1]}`); ok(x[1][1] === y[1][1], '原有裝備履歷沒有增減') }
ok(await must('real', 'select md5(string_agg(row(user_id, secs)::text, chr(44) order by row(user_id, secs)::text)) from public.clear_records') === await must('up', 'select md5(string_agg(row(user_id, secs)::text, chr(44) order by row(user_id, secs)::text)) from public.clear_records'), '通關紀錄的帳號與秒數不變')

// ── 三、升級後每個帳號登入、存檔（頁面版本 378；3-end 已經結束維護，不另外動狀態）
await copy('up', 'pn'); await must('pn', `create table rh.o (uid uuid, k text, v text, ms numeric); create or replace function rh.act(p uuid, v integer, ch text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p, 'role', 'authenticated', 'session_id', md5(p::text)::uuid)::text, false), set_config('request.jwt.claim.sub', p::text, false),
    set_config('request.headers', jsonb_build_object('x-ol-client', ch || '.' || v || '.' || (public._rs_now(ch) ->> 'gen'), 'x-ol-ctx', 'drilldev0001.drilltab0001.drillload001')::text, false); end $$;`)
{ const r = await sql('pn', `do $$ declare u uuid; b jsonb; w jsonb; a jsonb; d0 jsonb; k text; mode text; t timestamptz; begin
  for u in select user_id from public.saves order by 1 loop foreach mode in array array['原樣', '竄改'] loop
    begin perform rh.act(u, 378, 'prod'); select data into d0 from public.saves where user_id = u; perform set_config('role', 'authenticated', true); t := clock_timestamp();
      b := public.account_bootstrap(); perform public.seat_claim(true);
      w := public.save_put(case mode when '原樣' then b -> 'data' else (b -> 'data') || jsonb_build_object('gold', coalesce((b -> 'data' ->> 'gold')::numeric, 0) + 1000000, 'dia', 999999, 'bag', '[]'::jsonb, 'wh', '[]'::jsonb) end, (b ->> 'rev')::integer);
      perform set_config('role', 'none', true); select data into a from public.saves where user_id = u;
      insert into rh.o values (u, mode || '：存檔結果', case when (w ->> 'ok')::boolean then 'true' when (w ->> 'banned')::boolean then '停權' else '拒絕 ' || left((w - 'data')::text, 80) end, extract(epoch from clock_timestamp() - t) * 1000);
      if (select jsonb_object_agg(x - 'u', 1) from (select md5((i - 'n' - 'nb' - 'u')::text) x from jsonb_array_elements('[]') i) z) is not null then null; end if;
      if rh.items(d0) is distinct from rh.items(a) then insert into rh.o values (u, mode || '：物品增減'); end if;
      for k in select x from unnest(array['gold', 'dia', 'gift', 'meta', 'q', 'cls', 'skin', 'job']) x where d0 ? x and d0 -> x is distinct from a -> x loop insert into rh.o values (u, mode || '：數值變動', k); end loop;
    exception when others then perform set_config('role', 'none', true); insert into rh.o values (u, mode || '：錯誤', sqlerrm); end;
    commit; end loop;
    begin perform rh.act(u, 377, 'prod'); perform set_config('role', 'authenticated', true); w := public.run_start('goblin', 0, 'knight'); perform set_config('role', 'none', true); insert into rh.o values (u, '舊頁面 377 出征', coalesce(w ->> 'reason', w ->> 'ok'));
      perform rh.act(u, 378, 'prod'); perform set_config('role', 'authenticated', true); w := public.run_start('goblin', 0, coalesce(d0 ->> 'cls', 'knight')); perform set_config('role', 'none', true); insert into rh.o values (u, '新頁面 378 出征', coalesce(w ->> 'reason', w ->> 'ok'));
    exception when others then perform set_config('role', 'none', true); insert into rh.o values (u, '出征：錯誤', sqlerrm); end; commit;
  end loop; end $$;
select k, v, count(*), round(percentile_cont(0.5) within group (order by ms)::numeric), round(percentile_cont(0.99) within group (order by ms)::numeric) from rh.o group by 1, 2 order by 1, 3 desc;`.replace(/ {6}if \(select jsonb_object_agg.*\n/, '')), L = r.o.split('\n').map((l) => l.split('|')), by = (k) => L.filter((l) => l[0] === k)
  console.log('   升級後登入、存檔、出征：項目｜內容｜次數｜中位毫秒｜99% 毫秒\n' + (r.o || r.e.slice(0, 900)).replace(/^/gm, '      ')); ok(!r.c && !L.some((l) => /錯誤/.test(l[0])), '沒有任何帳號出錯', L.filter((l) => /錯誤/.test(l[0])))
  const acc = L.filter((l) => /存檔結果/.test(l[0]) && l[1] === 'true').reduce((a, l) => a + +l[2], 0); ok(acc === (NU - NB) * 2, `${acc} 次存檔全部被接受；停權的 ${NB} 個帳號照規則被拒`); ok(!r.c && !L.some((l) => /增減|變動/.test(l[0])), '逐件清點（含識別碼與強化等級）：登入與存檔前後零增減，竄改的存檔沒有生效', L.filter((l) => /增減|變動/.test(l[0])))
  ok(by('舊頁面 377 出征').every((l) => ['restart', 'banned'].includes(l[1])), '舊頁面 377 全部被要求更新', by('舊頁面 377 出征')); ok(by('新頁面 378 出征').some((l) => l[1] === 'true'), '新頁面 378 可以出征') }

// ── 四、從同一份備份就地回復：在升級後的資料庫上清掉遊戲的 schema，用備份還原，逐列比對升級前
await copy('up', 'rb'); { const t = Date.now(), sc = (await must('rb', `select string_agg(quote_ident(nspname), ',') from pg_namespace where nspname in ('public', 'backup') or nspname like 'bak\\_%'`))
  await must('rb', `drop schema ${sc} cascade; create schema public; grant usage on schema public to anon, authenticated, service_role;`)
  const r = await sh(`docker exec olt-db sh -c "grep -vE ' (TABLE|TABLE DATA|CONSTRAINT|INDEX|SEQUENCE|SEQUENCE SET|SEQUENCE OWNED BY|DEFAULT|FUNCTION|ACL|TYPE|FK CONSTRAINT|ROW SECURITY|POLICY) auth |SCHEMA - public ' /w/l.txt > /w/l2.txt; pg_restore -U postgres -d rb --no-owner -L /w/l2.txt /w/db.dump 2>&1 | grep ERROR | cut -c1-200 | sort | uniq -c | head -8"`)
  const cols = await must('real', `select string_agg(format('(%L,%L)', t, cols), ',') from rh.cols`); await must('rb', `drop table if exists rh.cols; create table rh.cols (t text, cols text); insert into rh.cols values ${cols};` + HF); const h9 = diff(h0, await hashes('rb')); ok(!h9.length, `就地回復：${Object.keys(h0).length} 張表逐列雜湊與升級前完全相同（${((Date.now() - t) / 1000).toFixed(0)} 秒）`, h9); console.log('   還原訊息：', r.o || '沒有錯誤')
  const q = `select count(*) || '|' || md5(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x), ''), '' order by p.oid::regprocedure::text)) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`, x = [await must('real', q), await must('rb', q)]; ok(x[0] === x[1], `就地回復：${x[0].split('|')[0]} 個函式的內容與權限回到升級前`, x)
  const g = `select count(*) || '|' || md5(string_agg(d, ',' order by d)) from (select pg_get_triggerdef(t.oid) d from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal and c.relnamespace::regnamespace::text in ('public', 'auth') union all select schemaname || tablename || policyname || coalesce(qual, '') || coalesce(with_check, '') || cmd || roles::text from pg_policies where schemaname = 'public' union all select 'T' || relname || relrowsecurity || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(relacl) x), '') from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r') z`, y = [await must('real', g), await must('rb', g)]; ok(y[0] === y[1], `就地回復：觸發器、資料列規則、資料表權限共 ${y[0].split('|')[0]} 項回到升級前`, y) }
console.log(`   帳號表 ${await must('rb', 'select count(*) from auth.users')} 筆（回復不動登入帳號）`); console.log(`${n - bad}／${n} 通過`, el()); process.exit(bad ? 1 : 0)
