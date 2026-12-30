// 正式開服的完整演練（真實備份）：升級 → 和全新安裝比對 → 所有真實存檔走一次登入與存檔 → 重置 → 開服設定 → 回復。只在 restore.mjs 建好的隔離容器裡跑。
//   node tools/rehearse/drill.mjs　　輸出只有筆數、雜湊與通過與否，不含玩家名稱、信箱或內容
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const SSH = ['-i', path.join(os.homedir(), '.ssh/oldland_ops'), '-o', 'BatchMode=yes', 'root@76.13.208.70'], root = new URL('../../', import.meta.url), T = Date.now()
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n'), el = () => ((Date.now() - T) / 1000).toFixed(0) + 's'
let n = 0, bad = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log(`${c ? '✓' : '✗'} [${el()}] ${m}`, c || x === undefined ? '' : String(typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 1800)) }
const sh = (cmd, input = '') => new Promise((res) => { const p = spawn('ssh', [...SSH, cmd]), o = [], e = []; p.stdout.on('data', (d) => o.push(d)); p.stderr.on('data', (d) => e.push(d)); p.on('close', (c) => res({ c, o: Buffer.concat(o).toString().trim(), e: Buffer.concat(e).toString().trim() })); p.stdin.on('error', () => {}); p.stdin.end(input) })
const sql = (db, s, opt = '') => sh(`docker exec -i olt-db psql -U postgres -d ${db} -X -q -At -v ON_ERROR_STOP=1 ${opt}`, s)
const must = async (db, s) => { const r = await sql(db, s); if (r.c) throw new Error(r.e.slice(0, 1500)); return r.o }
const copy = (a, b) => must('postgres', `drop database if exists ${b}; create database ${b} template ${a};`)
const file = async (db, f) => { const t = Date.now(), r = await sql(db, rd(f)); return { err: r.c ? r.e.split('\n').filter((l) => /ERROR|FATAL|DETAIL|CONTEXT/.test(l)).join(' | ').slice(0, 900) : '', s: ((Date.now() - t) / 1000).toFixed(1), o: r.o } }
const CHUNK = `coalesce((select md5(string_agg(h, '' order by h)) from (select md5(row(%s)::text) h from public.%I) z), '-')`
const HASH = `create schema if not exists rh; create table if not exists rh.cols as select c.relname::text t, string_agg(format('%I', a.attname), ',' order by a.attnum) cols from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' group by 1;
create or replace function rh.h(p text[] default null) returns table (t text, n bigint, h text) language plpgsql as $$ declare x record; begin for x in select * from rh.cols where p is null or cols.t = any (p) order by 1 loop t := x.t; execute format('select (select count(*) from public.%I), ${CHUNK.replaceAll("'", "''")}', x.t, x.cols, x.t) into n, h; return next; end loop; end $$;`
const hashes = async (db) => Object.fromEntries((await must(db, 'select * from rh.h()')).split('\n').filter(Boolean).map((l) => { const [t, c, h] = l.split('|'); return [t, c + ':' + h] }))
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
await sh(`docker exec olt-db psql -U postgres -X -q -c "alter system set jit = off" -c "select pg_reload_conf()"`) // Supabase 的設定；開著 JIT 時竄改存檔要 10 秒（2026-12-29 實測）
console.log('程式版本', execSync('git log -1 --format=%h', { cwd: root }).toString().trim())

const NU = +(await must('real', 'select count(*) from public.saves')) // 這份備份裡有幾個帳號
const PART = process.argv[2] || 'all' // up＝升級與比對；play＝真實存檔；reset＝重置與回復（後兩段要先跑過 up）
if (PART !== 'play' && PART !== 'reset') {
// ── 一、升級
await copy('real', 'up'); await must('up', HASH); const h0 = await hashes('up')
for (const f of ['supabase/schema.sql', 'supabase/schema.sql', 'supabase/loot.sql']) { const r = await file('up', f); ok(!r.err, `升級：套用 ${f}（${r.s} 秒）`, r.err) }
const h1 = await hashes('up'), d1 = diff(h0, h1), known = ['game_config', 'config_log', 'saves', 'save_backups', 'asset_log', 'rank_board', 'rank_meta', 'rank_rec']
ok(!d1.filter((t) => !known.includes(t)).length, `升級不動其他資料：${Object.keys(h0).length} 張表逐列雜湊，有變動的 ${d1.join('、')}`, d1)
// 舊資料的一次性轉換（schema.sql 裡「可重複執行」的那幾段）：每一筆變動都要說得出原因。升級前的內容從另一個資料庫（real）倒出來比對
if (d1.includes('saves') || d1.includes('asset_log')) { const pull = `select user_id::text || '~' || md5((data - 'gold' - 'meta')::text) || '~' || coalesce(data ->> 'gold', '0') || '~' || %s || '~' || rev from public.saves order by 1`
    const a = Object.fromEntries((await must('real', pull.replace('%s', `(select coalesce(sum(20 * l * (l + 1)), 0) from (select least(greatest(case when jsonb_typeof(m.v) = 'number' then floor((m.v #>> '{}')::numeric) else 0 end, 0), 5) l from jsonb_each(case when jsonb_typeof(data -> 'meta') = 'object' then data -> 'meta' else '{}' end) m(k, v)) q)::text`))).trim().split('\n').map((l) => l.split('~')).map((l) => [l[0], l])), b = (await must('up', pull.replace('%s', "'0'"))).trim().split('\n').map((l) => l.split('~'))
    const ch = b.filter((l) => a[l[0]].slice(1, 3).join() !== l.slice(1, 3).join() || a[l[0]][4] !== l[4]), wrong = b.filter((l) => a[l[0]][1] !== l[1] || +l[2] !== +a[l[0]][2] + +a[l[0]][3])
    // 持有未開放品質（qmax 以上，金裝）的帳號：loot.sql 的 _qlock 會換成金幣。真的有玩家持有時一定要先人工確認
    const lk = Object.fromEntries((await must('real', `select s.user_id::text || '~' || p.role || '~' || p.banned || '~' || count(*) from public.saves s join public.profiles p on p.id = s.user_id, public.game_config c, lateral public._inv_all(s.data) t(x) where c.k = 'loot' and (c.v -> 'items' -> (t.x ->> 'k') ->> 'q')::integer > (c.v ->> 'qmax')::integer group by s.user_id, p.role, p.banned`)).trim().split('\n').filter(Boolean).map((l) => l.split('~')).map((l) => [l[0], l.slice(1)]))
    ok(!Object.values(lk).some((l) => l[0] === 'player' && l[1] === 'false'), `沒有一般玩家持有未開放的金裝（測試或停權帳號 ${Object.keys(lk).length} 個，會換成金幣）`, Object.values(lk))
    ok(b.length === Object.keys(a).length && !wrong.some((l) => !lk[l[0]]), `存檔變動 ${ch.length} 份，都有原因：金裝換成金幣 ${ch.filter((l) => lk[l[0]]).length} 份、舊「王國強化」退回金幣 ${ch.filter((l) => !lk[l[0]]).length} 份（金額逐份相符）`, wrong.map((l) => l.slice(1)))
    const cnt = async (d) => (await must(d, `select count(*) || '|' || count(*) filter (where ev <> 'legacy') || '|' || coalesce(md5(string_agg(t::text, '' order by id) filter (where ev <> 'legacy')), '') || '|' || count(distinct id) from public.asset_log t`)).trim().split('|'), x = await cnt('real'), y = await cnt('up')
    ok(x[1] === y[1] && x[2] === y[2] && +y[0] >= +x[0], `裝備履歷只多了 ${y[0] - x[0]} 筆「舊資產基準」，原有的 ${x[1]} 筆不變`, [x, y]) }
for (const x of ['a', 'b', 'c', 'd', 'e', 'n']) for (let i = 1; i < 3; i++) { const r = await file('up', `supabase/launch/cfg-${x}.sql`); ok(!r.err, `套用 cfg-${x}.sql 第 ${i} 次`, r.err) }
{ const e = await file('up', 'supabase/launch/cfg-z-open.sql'); ok(/還沒有重置|不是公開測試服/.test(e.err), '重置前執行總開關會被擋下', e.err) }
const h2 = await hashes('up'), d2 = diff(h1, h2); ok(!d2.filter((t) => !['game_config', 'config_log', 'audit_log'].includes(t)).length, '各線設定不動玩家資料', d2)

// ── 二、和全新安裝比對（同一套預設權限）
await copy('real', 'fresh'); await must('fresh', 'drop schema public cascade; drop schema backup cascade; create schema public; grant usage on schema public to anon, authenticated, service_role;')
const da = await sh(`docker exec -i olt-db sh -c "pg_restore --list /w/db.dump | grep 'DEFAULT ACL public' > /w/da.txt; pg_restore -U postgres -d fresh -L /w/da.txt /w/db.dump; wc -l < /w/da.txt"`); if (da.e) console.log('   預設權限：', da.e.slice(0, 200))
for (const f of ['supabase/schema.sql', 'supabase/loot.sql']) { const r = await file('fresh', f); ok(!r.err, `全新安裝：${f}`, r.err) }
const CAT = {
    '函式內容與權限': `select p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid)) || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(p.proacl) x), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`,
    '欄位': `select table_name || '.' || column_name, data_type || is_nullable || coalesce(column_default, '') from information_schema.columns where table_schema = 'public'`,
    '索引': `select indexname, indexdef from pg_indexes where schemaname = 'public'`, '限制條件': `select conrelid::regclass || '.' || conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace`,
    '觸發器': `select tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) from pg_trigger t where not tgisinternal and (select relnamespace from pg_class where oid = tgrelid) = 'public'::regnamespace`,
    '資料表權限與 RLS': `select relname, relrowsecurity || coalesce((select string_agg(x::text, ',' order by x::text) from unnest(relacl) x), '') from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`,
    'RLS 規則': `select tablename || '.' || policyname, coalesce(qual, '') || coalesce(with_check, '') || cmd || roles::text from pg_policies where schemaname = 'public'` }
for (const [m, q] of Object.entries(CAT)) { const g = async (d) => Object.fromEntries((await must(d, `select replace(a, '~', ' ') || '~' || md5(b) from (${q}) z(a, b)`)).split('\n').filter(Boolean).map((l) => l.split('~'))), a = await g('fresh'), b = await g('up'), k = diff(a, b), only = k.filter((x) => !(x in a)), miss = k.filter((x) => !(x in b)), chg = k.filter((x) => x in a && x in b)
    console.log(`${k.length ? '△' : '✓'} 升級後與全新安裝：${m}　新版 ${Object.keys(a).length}、只在線上 ${only.length}、缺少 ${miss.length}、不同 ${chg.length}`, k.length ? JSON.stringify({ 只在線上: only.slice(0, 40), 缺少: miss.slice(0, 20), 不同: chg.slice(0, 40) }) : ''); ok(!miss.length, `升級後沒有缺少：${m}`, miss) }
}

// ── 三、每一個真實帳號用新版登入、存檔（交易最後整個復原）
// 逐件清點：背包、倉庫、暫存箱、身上的每一件（去掉識別碼與新取得標記），同種類數量加總
const AS = `create schema if not exists rh; create or replace function rh.items(d jsonb) returns jsonb language sql as $$ select coalesce(jsonb_object_agg(id, n), '{}') from (select md5((i - 'u' - 'n' - 'nb')::text) id, sum(coalesce((i ->> 'n')::numeric, 1)) n from (
  select jsonb_array_elements(case when jsonb_typeof(d -> f) = 'array' then d -> f else '[]' end) i from unnest(array['bag', 'wh', 'box']) f union all select value from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}' end)) q where jsonb_typeof(i) = 'object' group by 1) z $$;
create or replace function rh.act(p uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p, 'role', 'authenticated', 'session_id', md5(p::text)::uuid)::text, false), set_config('request.jwt.claim.sub', p::text, false),
    set_config('request.headers', '{"x-ol-client":"prod.379.' || (public._rs_now('prod') ->> 'gen') || '","x-ol-ctx":"drilldev0001.drilltab0001.drillload001"}', false); end $$;`
if (PART !== 'up' && PART !== 'reset') {
    const play = async (src, db) => { await copy(src, db); await must(db, AS + ' create table rh.o (uid uuid, k text, v text, ms numeric)'); await must(db, `update public.restarts set ended_at = now() where ch = 'prod' and ended_at is null and cancelled_at is null`)
        return sql(db, `do $$ declare u uuid; b jsonb; w jsonb; a jsonb; d0 jsonb; k text; mode text; t timestamptz; begin
  for u in select user_id from public.saves order by 1 loop foreach mode in array array['原樣', '竄改'] loop
    begin perform rh.act(u); select data into d0 from public.saves where user_id = u; perform set_config('role', 'authenticated', true); t := clock_timestamp();
      b := public.account_bootstrap(); perform public.seat_claim(true);
      w := public.save_put(case mode when '原樣' then b -> 'data' else (b -> 'data') || jsonb_build_object('gold', coalesce((b -> 'data' ->> 'gold')::numeric, 0) + 1000000, 'dia', 999999, 'bag', '[]'::jsonb, 'wh', '[]'::jsonb) end, (b ->> 'rev')::integer);
      perform set_config('role', 'none', true); select data into a from public.saves where user_id = u;
      insert into rh.o values (u, mode || '：存檔結果', case when (w ->> 'ok')::boolean then 'true' when (w ->> 'banned')::boolean then '停權' when (w ->> 'epoch')::boolean then '舊世代' else '拒絕 ' || left((w - 'data')::text, 80) end, extract(epoch from clock_timestamp() - t) * 1000);
      if rh.items(d0) is distinct from rh.items(a) then insert into rh.o values (u, mode || '：物品增減'); end if;
      for k in select x from unnest(array['gold', 'dia', 'gift', 'meta', 'q', 'cls', 'skin']) x where d0 -> x is distinct from a -> x loop insert into rh.o values (u, mode || '：數值變動', k); end loop;
      if d0 ? 'job' and d0 -> 'job' is distinct from a -> 'job' then insert into rh.o values (u, mode || '：職業進度變動'); end if;
    exception when others then perform set_config('role', 'none', true); insert into rh.o values (u, mode || '：錯誤', sqlerrm); end;
    commit; end loop; end loop; end $$;
select k, v, count(*), round(percentile_cont(0.5) within group (order by ms)::numeric), round(percentile_cont(0.99) within group (order by ms)::numeric) from rh.o group by 1, 2 order by 1, 3 desc;`) }
    const [r, r0] = await Promise.all([play('up', 'pn'), process.argv.includes('--old') ? play('real', 'po') : { o: '（沒有執行；加 --old）', e: '' }]), L = r.o.split('\n').map((l) => l.split('|'))
    console.log(`[${el()}] ${NU} 個真實帳號登入與存檔（新版）：項目｜內容｜次數｜中位毫秒｜99% 毫秒\n${r.o || r.e}\n　對照（現行版）\n${r0.o || r0.e}`)
    ok(!r.c && !L.some((l) => /錯誤/.test(l[0])), '沒有任何帳號出錯', L.filter((l) => /錯誤/.test(l[0]))); const NB = +(await must('pn', 'select count(*) from public.saves s join public.profiles p on p.id = s.user_id where p.banned')), acc = L.filter((l) => /存檔結果/.test(l[0]) && l[1] === 'true').reduce((a, l) => a + +l[2], 0); ok(acc === (NU - NB) * 2, `${acc} 次存檔被接受；停權的 ${NB} 個帳號照規則被拒`, L.filter((l) => /存檔結果/.test(l[0])))
    const ms = L.filter((l) => /存檔結果/.test(l[0])).reduce((a, l) => Math.max(a, +l[4]), 0); ok(!r.c && ms > 0 && ms < 1000, `同一條連線連續 ${NU * 2} 次登入與存檔，99% 在 ${ms} 毫秒內`)
    ok(!r.c && !L.some((l) => /增減|變動/.test(l[0])), '逐件清點：物品、金幣、鑽石、職業進度零增減（原樣存檔與竄改存檔）', L.filter((l) => /增減|變動/.test(l[0])))
}

// ── 三之二、活躍任務與小瑪莉（P0-11L／M／N）：真實帳號在升級後的資料庫走一次。只在拷貝上打開
if (PART !== 'up' && PART !== 'reset') {
    await copy('up', 'ac'); await must('ac', AS + ` create table rh.o (uid uuid, k text, v text); update public.restarts set ended_at = now() where ch = 'prod' and ended_at is null and cancelled_at is null;
update public.game_config set v = v || jsonb_build_object('on', '{"prod":"all","beta":"tester"}'::jsonb, 'from', '{"prod":"2026-12-28","beta":"2026-12-28"}'::jsonb) where k = 'act'; update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'vwheel'`)
    const r = await sql('ac', `do $$ declare u uuid; b jsonb; w jsonb; a jsonb; g0 numeric; d0 numeric; begin
  for u in select s.user_id from public.saves s join public.profiles p on p.id = s.user_id where p.role = 'player' and not p.banned order by 1 loop begin
      perform rh.act(u); perform set_config('role', 'authenticated', true); b := public.account_bootstrap(); perform public.seat_claim(true); w := public.act_sync();
      perform set_config('role', 'none', true); insert into rh.o values (u, '簽到', (w ->> 'pts') || ' 點、門檻 ' || (w ->> 'gate')), (u, '指定挑戰', (select (t -> 'tgt' ->> 'dg') || '@' || (t -> 'tgt' ->> 'df') from jsonb_array_elements(w -> 'tasks') t where t ->> 'k' = 'week'));
      update public.act_week set pts = 25 where user_id = u; perform set_config('role', 'authenticated', true); a := public.act_claim((select (public.account_bootstrap() ->> 'rev')::integer)); perform set_config('role', 'none', true); insert into rh.o values (u, '只簽到領獎', coalesce(a ->> 'n', a ->> 'reason'));
      select (data ->> 'gold')::numeric, coalesce((data ->> 'dia')::numeric, 0) into g0, d0 from public.saves where user_id = u;
      if g0 >= 100000 then perform set_config('role', 'authenticated', true); b := public.account_bootstrap(); w := public.vw_spin(10, (b ->> 'rev')::integer, 'drill' || replace(u::text, '-', '')); perform set_config('role', 'none', true);
        insert into rh.o select u, '轉 10 次', case when (w ->> 'ok')::boolean and (s.data ->> 'gold')::numeric = g0 - 100000 + (w ->> 'gold')::numeric and (s.data ->> 'dia')::numeric = d0 + (w ->> 'dia')::numeric then '帳目相符' else '不符 ' || left(w::text, 200) end from public.saves s where s.user_id = u; end if;
    exception when others then perform set_config('role', 'none', true); insert into rh.o values (u, '錯誤', sqlerrm); end; commit; end loop; end $$;
select k, v, count(*) from rh.o group by 1, 2 order by 1, 3 desc;`)
    console.log('活躍與小瑪莉（真實帳號）\n' + (r.o || r.e.slice(0, 1500))); ok(!r.c && !/^錯誤/m.test(r.o) && !/不符/.test(r.o), '真實帳號簽到、指定挑戰、轉輪沒有錯誤，金幣與鑽石逐人相符'); ok(!r.c && (r.o.match(/^只簽到領獎\|(\d+)\|(\d+)$/m) || [])[1] === '0', 'P0-11N：只簽到滿 25 點也領不到')
}

// ── 四、備份 → 重置 → 開服設定 → 重新登入 → 從備份回復
if (PART !== 'up' && PART !== 'play') {
    await copy('up', 'rs'); await must('rs', AS); const before = await hashes('rs')
    const t = Date.now(), d = await sh(`docker exec olt-db sh -c "pg_dump -U postgres -Fc -n public -n auth -n backup rs > /w/pre.dump && ls -l /w/pre.dump | awk '{print \\$5}'"`); ok(!d.c, `重置前備份：${d.o} 位元組，${((Date.now() - t) / 1000).toFixed(1)} 秒`, d.e)
    let r = await sql('rs', `select public._season_reset('RESET EPOCH 2')`); ok(r.c && /確認字串不符/.test(r.e), '確認字串錯：拒絕', r.e.slice(0, 200))
    const t2 = Date.now(); r = await sql('rs', `select public._season_reset('RESET EPOCH 1')`); const z = r.c ? {} : JSON.parse(r.o); ok(z.ok && z.to === 2, `重置完成（${((Date.now() - t2) / 1000).toFixed(1)} 秒），清空後殘留 ${JSON.stringify(z.left)}`, r.e.slice(0, 900))
    const af = await hashes('rs'), sc = JSON.parse(await must('rs', 'select public._season_scope()')); const left = sc.wipe.filter((x) => af[x] && !af[x].startsWith('0:')); ok(!left.length, `該清的 ${sc.wipe.length} 張表都是空的`, left)
    const kp = sc.keep.filter((x) => before[x] && before[x] !== af[x]); ok(!kp.filter((x) => !['profiles', 'game_config', 'config_log', 'audit_log'].includes(x)).length, `該留的 ${sc.keep.length} 張表內容不變（角色名稱、世代與紀錄除外）`, kp)
    const cn = await must('rs', `select count(*), count(*) filter (where name is null), (select count(*) from auth.users) from public.profiles`); ok(cn === `${NU}|${NU}|${NU}`, '帳號都在、角色名稱清空', cn)
    const snap = Object.fromEntries((await must('rs', `select tbl, count(*) from backup.season_snapshot where snap = ${+z.snap} group by 1`)).split('\n').map((l) => l.split('|'))), sb = sc.wipe.filter((x) => before[x] && (snap[x] || '0') !== before[x].split(':')[0]); ok(!sb.length, `資料庫內的重置快照筆數相同（${Object.keys(snap).length} 張表）`, sb)
    for (const x of ['g', 'a', 'b', 'd', 'e', 'n', 't', 't']) { const e = await file('rs', `supabase/launch/cfg-${x}.sql`); ok(!e.err, `重置後套用 cfg-${x}.sql`, e.err) }
    r = await sql('rs', rd('supabase/launch/cfg-g-check.sql')); const ck = r.o.split('\n').filter((l) => /^\d+\|/.test(l)).map((l) => l.split('|')); ok(!r.c && ck.length > 12 && !ck.some((x) => x[2] === 'f'), `開服檢查 ${ck.filter((x) => x[2] === 't').length} 項全過`, ck.filter((x) => x[2] === 'f').concat(r.e.slice(0, 500))); for (const x of ck.filter((x) => +x[0] > 90)) console.log('   ' + x[1] + '：' + x[3])
    for (let i = 1; i < 3; i++) { const e = await file('rs', 'supabase/launch/cfg-z-open.sql'); ok(!e.err, `重置後打開總開關 cfg-z-open.sql 第 ${i} 次`, e.err) }
    r = await sql('rs', rd('supabase/launch/cfg-z-check.sql')); const cz = r.o.split('\n').filter((l) => /^\d+\|/.test(l)).map((l) => l.split('|')), nz = cz.filter((x) => !x.includes('t') || x.includes('f')); ok(!r.c && cz.length > 30 && nz.map((x) => x[0]).sort().join() === '41,42', `總核對 ${cz.length} 項：只剩要等團本服務上線的第 41、42 項`, nz.concat(r.e.slice(0, 500)))
    r = await sql('rs', rd('supabase/launch/cfg-z-numbers.sql')); const zn = r.o.split('\n').filter((l) => /^\d+\|/.test(l)).map((l) => l.split('|')), zb = zn.filter((x) => !x.includes('t')); ok(!r.c && zn.length > 28 && !zb.length, `已裁定數值 ${zn.length} 項全部相符`, zb.concat(r.e.slice(0, 500)))
    const tab = async (f) => { const q = await sql('rs', rd('supabase/launch/' + f)); return { q, L: q.o.split('\n').filter((l) => /^\d+\|/.test(l)).map((l) => l.split('|')) } }, zm = await tab('cfg-z-numbers.sql'), nn = zm.L.filter((x) => x[2] !== 't'); ok(!zm.q.c && zm.L.length >= 31 && !nn.length, `數值核對 cfg-z-numbers：${zm.L.length} 項全部為真`, nn.concat(zm.q.e.slice(0, 500)))
    { const f = rd('supabase/launch/cfg-z-raid.sql'), g = f.replace('rv constant integer := 0;', 'rv constant integer := 379;'); let e = await sql('rs', g); ok(e.c && /沒有在線上/.test(e.e), '團本服務沒上線時，cfg-z-raid 會停下來', e.e.slice(0, 300)); e = await sql('rs', f); ok(e.c && /rv/.test(e.e), 'cfg-z-raid 沒填版本會停下來', e.e.slice(0, 300))
      await must('rs', `insert into public.raid_keys (label, hash, env, last_at, st) values ('drill', sha256('drill'), 'prod', now(), '{"max":20,"n":0,"v":"drill"}')`); e = await sql('rs', g); ok(!e.c, '模擬團本服務在線：cfg-z-raid 套用成功', e.e.slice(0, 500))
      const z2 = await tab('cfg-z-check.sql'), bad2 = z2.L.filter((x) => x[2] !== 't'); ok(!z2.q.c && z2.L.length === cz.length && !bad2.length, `總核對 cfg-z-check：${z2.L.length} 項全部為真（團本服務是模擬的）`, bad2.concat(z2.q.e.slice(0, 300))); const z3 = await tab('cfg-z-numbers.sql'); ok(z3.L.length === zm.L.length && z3.L.every((x) => x[2] === 't'), '團本開啟後再核對一次數值：全部為真', z3.L.filter((x) => x[2] !== 't')) }
    r = await sql('rs', `select rh.act((select user_id from public.cbt_roster r join public.profiles p on p.id = r.user_id where p.role = 'player' order by 1 limit 1)); set role authenticated; select public.account_bootstrap() is not null; select public.claim_name('提早進場')`); ok(/"reason": "ops"/.test(r.o), '還在停機維護：一般玩家不能建立角色', r.o + r.e.slice(0, 200))
    r = await sql('rs', `select rh.act((select id from public.profiles where role = 'gm' limit 1)); select set_config('request.headers', '{"x-ol-client":"prod.379.' || (public._rs_now('prod') ->> 'gen') || '","x-ol-ctx":"drilldev0001.drilltab0001.drillload001"}', false); set role authenticated; select public.seat_claim(true); select public.gm_maint_end((public.gm_restart_list() -> 'rows' -> 0 ->> 'id')::bigint, '演練：正式開服', 379);`); console.log('   結束維護：', (r.o.split('\n').pop() + r.e).slice(0, 300))
    if (!/"ok": true/.test(r.o.split('\n').pop())) r = await sql('rs', `select rh.act((select id from public.profiles where role = 'gm' limit 1)); set role authenticated; select public.gm_restart_list();`), console.log('   ', (r.o + r.e).slice(0, 900))
    r = await sql('rs', `create table rh.o (uid uuid, k text, v text); grant usage on schema rh to authenticated; do $$ declare x record; b jsonb; w jsonb; i integer := 0; begin
  for x in select r.user_id u from public.cbt_roster r order by 1 loop i := i + 1;
    begin perform rh.act(x.u), set_config('role', 'authenticated', true); b := public.account_bootstrap(); perform public.seat_claim(true);
      w := public.claim_name('未同意' || i); perform set_config('role', 'none', true); insert into rh.o values (x.u, '同意條款前先取名', coalesce(w ->> 'ok', '') || coalesce(w ->> 'reason', '')); perform set_config('role', 'authenticated', true);
      w := public.terms_accept(b #>> '{terms,v,t}', b #>> '{terms,v,r}', b #>> '{terms,v,p}', true); b := public.account_bootstrap(); perform set_config('role', 'none', true); insert into rh.o values (x.u, '同意條款', coalesce(w ->> 'ok', w::text) || '／之後還要求＝' || coalesce(b ->> 'terms', '否')); perform set_config('role', 'authenticated', true);
      w := public.save_put('{"ep":1,"gold":5000000,"bag":[],"eq":{},"box":[],"uid":0,"gift":{},"meta":{}}', 0); perform set_config('role', 'none', true); insert into rh.o values (x.u, '重置前的舊存檔', coalesce(w ->> 'epoch', w ->> 'ok')); perform set_config('role', 'authenticated', true);
      w := public.claim_name('演練勇者' || i); perform set_config('role', 'none', true); insert into rh.o values (x.u, '取名', coalesce(w ->> 'ok', '') || coalesce(w ->> 'reason', '')); perform set_config('role', 'authenticated', true);
      w := public.save_put('{"ep":2,"gold":0,"bag":[],"eq":{},"box":[],"uid":0,"gift":{},"meta":{}}', 0); perform set_config('role', 'none', true); insert into rh.o values (x.u, '建立新角色', coalesce(w ->> 'ok', '') || coalesce(w ->> 'reason', '')); perform set_config('role', 'authenticated', true);
      w := public.cbtrw_sync(); w := public.cbtrw_sync(); perform set_config('role', 'none', true); insert into rh.o values (x.u, '封測獎勵通知', coalesce(jsonb_array_length(w -> 'list')::text, w::text));
    exception when others then perform set_config('role', 'none', true); insert into rh.o values (x.u, '錯誤', sqlerrm); end; end loop; end $$;
select k, v, count(*) from rh.o group by 1, 2 order by 1, 3 desc;`); console.log(`[${el()}] 重置後 ${NU} 個帳號重新建立角色\n` + (r.o || r.e.slice(0, 900))); ok(!r.c && !/^錯誤/m.test(r.o), '重置後沒有任何帳號出錯')
    // P0-12H：新角色領新手禮包 → 強化石綁定；竄改存檔、合成、擺攤、交易都不能解除綁定
    r = await sql('rs', `truncate rh.o; do $$ declare x record; b jsonb; w jsonb; d jsonb; q integer; st record; cf jsonb := (select v from public.game_config where k = 'nbpack'); n0 integer; r0 integer; h text; i integer := 0; begin
  for x in select r.user_id u, p.name nm from public.cbt_roster r join public.profiles p on p.id = r.user_id join public.saves s on s.user_id = r.user_id where not p.banned and p.role = 'player' order by 1 loop i := i + 1; begin
      update public.saves set data = data || '{"gold":100000,"job":{"knight":{"lv":20,"xp":0}},"cls":"knight"}' || jsonb_build_object('bag', '[{"u":1,"k":"stone","n":7},{"u":2,"k":"shard","n":100}]'::jsonb, 'uid', 10) where user_id = x.u;
      perform rh.act(x.u), set_config('role', 'authenticated', true); perform public.seat_claim(true); perform set_config('role', 'none', true);
      for st in select e.key::integer s, e.value v from jsonb_each(cf -> 'st') e order by 1 loop select rev into r0 from public.saves where user_id = x.u; perform set_config('role', 'authenticated', true); w := public.nbpack_claim(st.s, st.v -> 'pick' ->> 0, r0); perform set_config('role', 'none', true); insert into rh.o values (x.u, '領新手禮包', coalesce(w ->> 'reason', w ->> 'ok')); end loop;
      select data, rev into d, r0 from public.saves where user_id = x.u; insert into rh.o values (x.u, '領完後：強化石／綁定', public._mat_n(d, 'stone') || '／' || coalesce(d -> 'mb' ->> 'stone', '0'));
      perform set_config('role', 'authenticated', true); w := public.save_put(d - 'mb', r0); perform set_config('role', 'none', true); select data, rev into d, r0 from public.saves where user_id = x.u; insert into rh.o values (x.u, '存檔拿掉綁定欄位後', coalesce(w ->> 'ok', w::text) || '：' || public._mat_n(d, 'stone') || '／' || coalesce(d -> 'mb' ->> 'stone', '0'));
      perform set_config('role', 'authenticated', true); w := public.save_put(d || '{"mb":{"stone":0,"bstone":0}}', r0); perform set_config('role', 'none', true); select data, rev into d, r0 from public.saves where user_id = x.u; insert into rh.o values (x.u, '存檔把綁定改成 0 後', coalesce(w ->> 'ok', w::text) || '：' || public._mat_n(d, 'stone') || '／' || coalesce(d -> 'mb' ->> 'stone', '0'));
      perform set_config('role', 'authenticated', true); w := public.stall_open('演練攤', 1104, 872, 0, '[{"k":"stone","n":8,"price":100}]', r0, 'dia'); perform set_config('role', 'none', true); insert into rh.o values (x.u, '擺攤 8 顆（只有 7 顆沒綁定）', coalesce(w ->> 'reason', w ->> 'ok') || '／可賣 ' || coalesce(w ->> 'free', '-'));
      perform set_config('role', 'authenticated', true); w := public.bless_craft(2, r0); perform set_config('role', 'none', true); select data, rev into d, r0 from public.saves where user_id = x.u; insert into rh.o values (x.u, '製作 2 顆祝福強化石', coalesce(w ->> 'reason', w ->> 'ok') || '：強化石 ' || public._mat_n(d, 'stone') || '／' || coalesce(d -> 'mb' ->> 'stone', '0') || '、祝福 ' || public._mat_n(d, 'bstone') || '／' || coalesce(d -> 'mb' ->> 'bstone', '0') || '、金幣 ' || (d ->> 'gold'));
      perform set_config('role', 'authenticated', true); w := public.stall_open('演練攤', 1104, 872, 0, '[{"k":"bstone","n":1,"price":100}]', r0, 'dia'); perform set_config('role', 'none', true); insert into rh.o values (x.u, '擺攤 1 顆綁定的祝福強化石', coalesce(w ->> 'reason', w ->> 'ok'));
      perform set_config('role', 'authenticated', true); b := public.account_bootstrap(); perform public.seat_claim(true); w := public.save_put(b -> 'data', (b ->> 'rev')::integer); perform set_config('role', 'none', true);
      insert into rh.o select x.u, '再登入存檔：零增減', (rh.items(s.data) = rh.items(d) and s.data -> 'mb' is not distinct from d -> 'mb' and s.data -> 'gold' = d -> 'gold' and s.data -> 'dia' is not distinct from d -> 'dia')::text from public.saves s where s.user_id = x.u;
    exception when others then perform set_config('role', 'none', true); insert into rh.o values (x.u, '錯誤', sqlerrm); end; end loop; end $$;
select k, v, count(*), count(distinct uid) from rh.o group by 1, 2 order by 1, 3 desc;`); { const L = r.o.split('\n').map((l) => l.split('|')), one = (k, v) => { const z = L.filter((l) => l[0] === k); return z.length === 1 && v.test(z[0][1]) }; console.log('   綁定材料（重置後的真實帳號）\n' + (r.o || r.e.slice(0, 900)).replace(/^/gm, '      '))
      ok(!r.c && !L.some((l) => l[0] === '錯誤') && one('領新手禮包', /^true$/) && one('領完後：強化石／綁定', /^57／50$/), 'P0-12H：五階禮包都領得到，50 顆強化石全部綁定、原有 7 顆不綁定'); ok(one('存檔拿掉綁定欄位後', /^true：57／50$/) && one('存檔把綁定改成 0 後', /^true：57／50$/), 'P0-12H：改存檔不能解除綁定')
      ok(one('擺攤 8 顆（只有 7 顆沒綁定）', /^mbound／可賣 7$/) && one('製作 2 顆祝福強化石', /^true：強化石 47／40、祝福 2／2、金幣 98000$/) && one('擺攤 1 顆綁定的祝福強化石', /^mbound$/), 'P0-12H：超過可賣數量不能擺攤；用綁定材料製作的祝福強化石也綁定；費用 1,000 正確'); ok(one('再登入存檔：零增減', /^true$/), 'P0-12H：再登入存檔零增減') }
    console.log('   名單與發放：', (await must('rs', `select 'roster ' || count(*) || '、標記不發 ' || count(*) filter (where skip is not null) || '、已發 ' || count(*) filter (where cbt_at is not null) from public.cbt_roster; select '獎勵 ' || count(*) || ' 筆、' || count(distinct user_id) || ' 人' from public.cbt_rw; select '寵物 ' || count(*) || ' 隻、' || count(distinct user_id) || ' 人、重複 ' || (select count(*) from (select 1 from public.pets group by user_id, env, k having count(*) > 1) q) from public.pets; select (public._cbt_roster_stat())::text`)).replace(/\n/g, '；'))
    // 封測限定寵物禮包（旺財、黑喵二選一）：名單上有資格的人各一份；兩隻輪流選，重送與改選都不多發；聖誕寵物照舊
    r = await sql('rs', `truncate rh.o; do $$ declare x record; w jsonb; i integer := 0; a text; b text; n0 integer; begin for x in select q.user_id u from public.cbt_packs q order by 1 loop i := i + 1; a := case when i % 2 = 0 then 'cp_dog' else 'cp_cat' end; b := case when i % 2 = 0 then 'cp_cat' else 'cp_dog' end; begin
      select count(*) into n0 from public.pets where user_id = x.u; perform rh.act(x.u), set_config('role', 'authenticated', true); perform public.seat_claim(true); w := public.cbtpet_pick(a); perform set_config('role', 'none', true); insert into rh.o values (x.u, '選一隻', coalesce(w ->> 'reason', w ->> 'ok')); perform set_config('role', 'authenticated', true);
      w := public.cbtpet_pick(a); perform set_config('role', 'none', true); insert into rh.o values (x.u, '重送', concat_ws('／', w ->> 'ok', w ->> 'again')); perform set_config('role', 'authenticated', true); w := public.cbtpet_pick(b); perform public.cbtrw_sync(); perform set_config('role', 'none', true); insert into rh.o values (x.u, '改選', w ->> 'reason'); insert into rh.o select x.u, '寵物增加', (count(*) - n0)::text from public.pets where user_id = x.u;
    exception when others then perform set_config('role', 'none', true); insert into rh.o values (x.u, '錯誤', sqlerrm); end; end loop; end $$; select k, v, count(*) from rh.o group by 1, 2 order by 1, 3 desc;`)
    { const L = r.o.split('\n').map((l) => l.split('|')), z = (k) => L.filter((l) => l[0] === k), q = +(await must('rs', `select count(*) from public.cbt_roster where google and skip is null and days > 0`)); console.log('   限定寵物禮包\n' + (r.o || r.e.slice(0, 900)).replace(/^/gm, '      '))
      ok(!r.c && !z('錯誤').length && [['選一隻', 'true'], ['重送', 'true／true'], ['改選', 'picked'], ['寵物增加', '1']].every(([k, v]) => z(k).length === 1 && z(k)[0][1] === v && +z(k)[0][2] === q), `限定寵物禮包：有資格的 ${q} 人各一份、各選到一隻，重送與改選都不多發`, r.e.slice(0, 500)) }
    const t3 = Date.now(); await must('postgres', 'drop database if exists bk; create database bk;'); await must('bk', `create schema extensions; create extension pgcrypto with schema extensions; create extension "uuid-ossp" with schema extensions;`)
    d.r = await sh(`docker exec olt-db sh -c "pg_restore -U postgres -d bk /w/pre.dump 2>&1 | grep -c ERROR; true"`); await must('bk', HASH.replace(/create table if not exists rh.cols as .*?;\n/s, '')).catch(() => {}); const cols = await must('rs', `select string_agg(format('(%L,%L)', t, cols), ',') from rh.cols`); await must('bk', `create schema if not exists rh; create table if not exists rh.cols (t text, cols text); truncate rh.cols; insert into rh.cols values ${cols};` + HASH.split('\n').slice(1).join('\n'))
    const h9 = diff(before, await hashes('bk')); ok(!h9.length, `從重置前的備份回復：${Object.keys(before).length} 張表逐列雜湊完全相同（${((Date.now() - t3) / 1000).toFixed(0)} 秒，還原錯誤 ${d.r.o}）`, h9)
}
console.log(`${n - bad}／${n} 通過`, el()); process.exit(bad ? 1 : 0)
