// 帳號刪除 SQL 在真實備份的隔離容器裡驗證（先 restore.mjs）。只刪除當場建立的假帳號，不刪真實帳號的副本。輸出不含玩家名稱、信箱或內容。node tools/rehearse/drill-delete.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const SSH = ['-i', path.join(os.homedir(), '.ssh/oldland_ops'), '-o', 'BatchMode=yes', 'root@76.13.208.70'], rd = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
let n = 0, bad = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log(`${c ? '✓' : '✗'} ${m}`, c || x === undefined ? '' : String(typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 900)) }
const sql = (db, s) => new Promise((res) => { const p = spawn('ssh', [...SSH, `docker exec -i olt-db psql -U postgres -d ${db} -X -q -At -v ON_ERROR_STOP=1`]), o = [], e = []; p.stdout.on('data', (d) => o.push(d)); p.stderr.on('data', (d) => e.push(d)); p.on('close', (c) => res({ c, o: Buffer.concat(o).toString().trim(), e: Buffer.concat(e).toString() })); p.stdin.on('error', () => {}); p.stdin.end(s) })
const must = async (s, db = 'del') => { const r = await sql(db, s); if (r.c) throw new Error(r.e.slice(0, 900)); return r.o }
await must('drop database if exists del; create database del template real;', 'postgres')
for (const f of ['supabase/schema.sql', 'supabase/loot.sql']) { const r = await sql('del', rd(f)); ok(!r.c, '升級到開服版本：' + f, r.e.slice(0, 500)) }
const Z = '00000000-0000-0000-0000-000000000000', CHK = rd('supabase/ops/account-delete-1-check.sql'), EXE = rd('supabase/ops/account-delete-2-exec.sql')

// 假帳號：從真實資料複製「形狀」（每張有帳號欄位的表最多 3 筆），帳號代碼、名稱、信箱全部換掉
await must(`create schema if not exists fk; create or replace function fk.clone(src uuid, dst uuid, nm text, mail text) returns jsonb language plpgsql as $$
declare t record; r jsonb; o jsonb := '{}'; onm text := (select name from public.profiles where id = src); oml text := (select email from auth.users where id = src); s text; k integer; c record; good integer := 0; e text := ''; pass integer;
begin
  set local session_replication_role = origin;
  select to_jsonb(a) into r from auth.users a where a.id = src;
  r := r || jsonb_build_object('id', dst, 'email', mail, 'phone', null, 'confirmation_token', '', 'recovery_token', '', 'email_change_token_new', '', 'email_change_token_current', '', 'reauthentication_token', '') - 'confirmed_at';
  execute (select format('insert into auth.users (%s) select %s from jsonb_populate_record(null::auth.users, $1) z', string_agg(format('%I', attname), ','), string_agg(format('z.%I', attname), ',')) from pg_attribute where attrelid = 'auth.users'::regclass and attnum > 0 and not attisdropped and attgenerated = '') using r;
  for pass in 1..3 loop for t in select n.nspname sc, x.relname nm, x.oid from pg_class x join pg_namespace n on n.oid = x.relnamespace where x.relkind = 'r' and ((n.nspname = 'public') or (n.nspname = 'auth' and x.relname in ('identities', 'sessions'))) and not o ? x.relname and exists (select 1 from pg_attribute a where a.attrelid = x.oid and a.attnum > 0 and not a.attisdropped and a.atttypid = 'uuid'::regtype) order by 1, 2 loop
    k := 0;
    for r in execute format('select to_jsonb(z) from %I.%I z where strpos(z::text, $1) > 0 limit 3', t.sc, t.nm) using src::text loop
      s := replace(r::text, src::text, dst::text); if onm is not null and char_length(onm) > 1 then s := replace(s, onm, nm); end if; if coalesce(oml, '') <> '' then s := replace(replace(s, oml, mail), lower(oml), mail); end if; r := s::jsonb; if t.nm = 'pvp_ladder' then r := r || jsonb_build_object('rk', 100000 + floor(random() * 800000)::integer); end if; -- 名次不能重複
      for c in select a.attname, a.attidentity, a.atttypid from pg_attribute a join pg_index i on i.indrelid = a.attrelid and i.indisprimary and a.attnum = any (i.indkey) where a.attrelid = t.oid loop
        if r ->> c.attname = dst::text then null; elsif c.attidentity <> '' then r := r || jsonb_build_object(c.attname, 900000000000 + floor(random() * 1e9)::bigint); elsif c.atttypid = 'uuid'::regtype and not exists (select 1 from pg_constraint q where q.conrelid = t.oid and q.contype = 'f' and (select attnum from pg_attribute where attrelid = t.oid and attname = c.attname) = any (q.conkey)) then r := r || jsonb_build_object(c.attname, gen_random_uuid()); end if; end loop;
      begin execute (select format('insert into %I.%I (%s) overriding system value select %s from jsonb_populate_record(null::%I.%I, $1) z', t.sc, t.nm, string_agg(format('%I', attname), ','), string_agg(format('z.%I', attname), ','), t.sc, t.nm) from pg_attribute where attrelid = t.oid and attnum > 0 and not attisdropped and attgenerated = '') using r; k := k + 1; exception when others then e := t.nm || '：' || left(sqlerrm, 60); end;
    end loop; if k > 0 then o := o || jsonb_build_object(t.nm, k); end if; end loop; end loop;
  return jsonb_build_object('tables', (select count(*) from jsonb_object_keys(o)), 'list', o);
end $$;`)
const pick = async (g) => must(`select a.id from auth.users a join public.profiles p on p.id = a.id join public.saves s on s.user_id = a.id where p.role = 'player' and p.name is not null and ${g ? "coalesce(a.email, '') = ''" : "a.email like '%@%'"} order by (select count(*) from public.asset_log l where l.user_id = a.id) desc limit 1`)
const fakes = [['00000000-0000-4000-8000-00000000f001', '假帳號甲', 'fake-a@example.invalid', false], ['00000000-0000-4000-8000-00000000f002', '假帳號乙', '', true]]
const sum = () => must(`select md5(string_agg(x, '' order by x)) from (select md5(s::text) x from public.saves s where user_id::text not like '%f00_' union all select md5(p::text) from public.profiles p where id::text not like '%f00_' union all select md5(u.id::text) from auth.users u where u.id::text not like '%f00_') z`), h0 = await sum()
ok(await must(`select bool_and(confdeltype = 'c')::text || count(*) from pg_constraint where contype = 'f' and confrelid = 'auth.users'::regclass and conrelid::regclass::text in ('auth.identities', 'auth.sessions')`) === 'true2', 'identities、sessions 會跟著 auth.users 一起刪（資料庫限制）')
for (const [i, [id, nm, mail, guest]] of fakes.entries()) {
    const c = await sql('del', `select fk.clone('${await pick(guest)}', '${id}', '${nm}', ${mail ? `'${mail}'` : 'null'})`); ok(!c.c && JSON.parse(c.o).tables >= 20, `${guest ? '訪客' : 'Google'}假帳號：${c.c ? '' : JSON.parse(c.o).tables} 張表有資料`, c.e.slice(0, 600)); if (c.c) continue; if (!guest) console.log('   ', Object.keys(JSON.parse(c.o).list).join('、'))
    await must(`update public.stalls set closed_at = now(), close_why = coalesce(close_why, 'x') where closed_at is null and user_id = '${id}'; update public.trades set st = 'cancel' where st in ('ask', 'open') and '${id}' in (a, b); insert into public.audit_log (action, target, detail) values ('rename_item', '${id}', '{"from":"假帳號舊名","to":"${nm}"}')`)
    let r = await sql('del', CHK.replace(Z, id)); const L = r.o.split('\n').map((l) => l.split('|')).filter((l) => l.length === 3); ok(!r.c && L.some((l) => /假帳號舊名/.test(l[0])), `第一步：${L.length - 1} 項，其中 ${L.filter((l) => l[2] === '不會自動刪除').length} 項不會自動刪除，列出舊名稱`, r.e.slice(0, 500))
    const go = () => sql('del', EXE.replace(Z, id).replace('在這裡填角色名稱', nm).replace('在這裡填案件編號', 'DEL-20270105-0' + (i + 1))); await must(`update public.profiles set banned = false where id = '${id}'`); r = await go(); ok(r.c && /停權鎖住/.test(r.e), '還沒鎖住帳號：停下來', r.e.slice(0, 300)); await must(`update public.profiles set banned = true where id = '${id}'`)
    r = await go(); ok(!r.c, '刪除完成', r.e.slice(0, 700)); console.log('   ', r.o.split('\n').join('、')); ok(await must(`select (select count(*) from auth.users where id = '${id}') + (select count(*) from auth.identities where user_id = '${id}') + (select count(*) from auth.sessions where user_id = '${id}') + (select count(*) from public.saves where user_id = '${id}') + (select count(*) from public.profiles where id = '${id}')`) === '0', '登入帳號、Google 連結、登入階段、存檔、角色都沒有了')
}
const rk = await sql('del', `select public._rank_build(); select count(*) from public.rank_rec where user_id::text like '%f00_'`); ok(!rk.c && rk.o.split('\n').pop() === '0', '排行榜重建：不報錯，沒有把人加回來', rk.e.slice(0, 400))
ok(await sum() === h0, '所有真實帳號的存檔、角色、登入帳號完全不變')
await new Promise((res) => { const p = spawn('ssh', [...SSH, `docker exec olt-db sh -c "pg_restore -f - --schema-only /w/db.dump | grep -E '^GRANT .* ON TABLE auth.(users|identities|sessions) TO postgres' "`]); let o = ''; p.stdout.on('data', (d) => { o += d }); p.on('close', () => { console.log('   備份內 postgres 對登入資料表的權限：\n' + o.trim().replace(/^/gm, '      ')); ok(/GRANT (ALL|[^\n]*DELETE)[^\n]*auth\.users/.test(o), 'SQL Editor 用的 postgres 身分有刪除 auth.users 的權限'); res() }) })
console.log(`${n - bad}／${n} 通過`); process.exit(bad ? 1 : 0)
