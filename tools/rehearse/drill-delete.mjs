// 帳號刪除 SQL 在真實備份的隔離容器裡驗證（先 restore.mjs）。輸出不含玩家名稱、信箱或內容。node tools/rehearse/drill-delete.mjs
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
await must(`update public.stalls set closed_at = now(), close_why = coalesce(close_why, 'x') where closed_at is null`)
// 資料最多的三個 Google 帳號與兩個訪客
const ids = (await must(`(select a.id from auth.users a join public.profiles p on p.id = a.id join public.saves s on s.user_id = a.id where p.role = 'player' and p.name is not null and a.email like '%@%' order by (select count(*) from public.asset_log l where l.user_id = a.id) desc limit 3) union all (select a.id from auth.users a join public.profiles p on p.id = a.id join public.saves s on s.user_id = a.id where p.role = 'player' and p.name is not null and coalesce(a.email, '') = '' order by (select count(*) from public.asset_log l where l.user_id = a.id) desc limit 2)`)).split('\n').filter(Boolean)
ok(ids.length === 5, `挑 ${ids.length} 個真實帳號`)
const others = () => must(`select md5(string_agg(x, '' order by x)) from (select md5(s::text) x from public.saves s where user_id not in ('${ids.join("','")}') union all select md5(p::text) from public.profiles p where id not in ('${ids.join("','")}')) z`), h0 = await others()
for (const [i, id] of ids.entries()) {
    const nm = await must(`select name from public.profiles where id = '${id}'`), mail = await must(`select coalesce(lower(email), '') from auth.users where id = '${id}'`)
    let r = await sql('del', CHK.replace(Z, id)); const L = r.o.split('\n').map((l) => l.split('|')).filter((l) => l.length === 3), keep = L.filter((l) => l[2] === '不會自動刪除'); ok(!r.c && L.length > 3, `帳號 ${i + 1}：第一步列出 ${L.length - 1} 項，其中 ${keep.length} 項不會自動刪除`, r.e.slice(0, 500))
    const t = Date.now(); r = await sql('del', EXE.replace(Z, id).replace('在這裡填角色名稱', nm.replaceAll("'", "''")).replace('在這裡填案件編號', 'DEL-20270105-0' + (i + 1))); ok(!r.c, `帳號 ${i + 1}：刪除完成（${((Date.now() - t) / 1000).toFixed(1)} 秒）`, r.e.replaceAll(nm, '＊').slice(0, 700))
    console.log('   ', r.o.split('\n').join('、').replaceAll(nm, '＊')); ok(await must(`select (select count(*) from auth.users where id = '${id}') + (select count(*) from auth.identities where user_id = '${id}') + (select count(*) from public.saves where user_id = '${id}') + (select count(*) from public.profiles where id = '${id}')`) === '0', `帳號 ${i + 1}：登入帳號、Google 連結、存檔、角色都沒有了`)
}
ok(await others() === h0, '其他玩家的存檔與角色資料完全不變'); console.log(`${n - bad}／${n} 通過`); process.exit(bad ? 1 : 0)
