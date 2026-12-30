// 備份與還原演練（v1.18.2）：在隔離的拋棄式 PostgreSQL 叢集上，用「人造」玩家資料演練事故處理的整個流程。
//   PGBIN=<psql 所在資料夾> PGPORT=54470 node tools/test-restore-drill.mjs
// 完全不連線正式服、不使用正式玩家資料（共通準則：不得用正式玩家資料做破壞性測試）。測完關閉並刪除叢集。
// 演練的就是正式服會用的那幾份檔案（原文執行，只替換參數那幾行）：
//   supabase/backup-v1182.sql（發布前備份：public 每張表複製到 bak_v1182）
//   supabase/restore-saves.sql（從 bak_ schema 或 save_backups 還原指定玩家的存檔）
// 驗證：
//   1. 備份：表數、筆數、存檔 md5 和線上一致；重跑不覆蓋第一次的快照
//   2. 模擬事故（錯誤的更新把兩位玩家的背包與金幣清空）後，預覽只列出差異、不改任何資料
//   3. 攤位上的物品不會被還原成兩份（那位玩家不還原）；之後領過的信件會列出來
//   4. 套用：存檔回到備份的內容、rev 加一、留下 restore_pre 備份與 audit_log
//   5. 還在線上的舊用戶端用舊 rev 存檔：收到 conflict 並拿到還原後的存檔（不會把還原蓋回去）
//   6. 撤銷還原（從 restore_pre）再重新還原；防呆（沒指定玩家、來源不對）
//   7. 資料庫外的備份：pg_dump 備份 schema → pg_restore 到另一個資料庫，內容一致（有正式服連線資訊時的離線備份做法）
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin'
const PORT = process.env.PGPORT || '54470', DATA = process.env.PGDATA_DIR || path.join(os.tmpdir(), 'ol-restore-drill')
const PROD = 'prod.225.0'
if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
let r0 = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' })
if (r0.status !== 0) throw new Error('initdb：' + r0.stderr)
r0 = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c allow_system_table_mods=on`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' })
if (r0.status !== 0) throw new Error('pg_ctl start 失敗（看 ' + path.join(DATA, 'log.txt') + '）')
const stop = () => { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' }); try { fs.rmSync(DATA, { recursive: true, force: true }) } catch (_) { } }
process.on('exit', () => stop())
const run = (sql, db = 'postgres') => new Promise((res) => {
    const p = spawn(BIN + '/psql', ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-d', db, '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    let out = '', err = ''; p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { err += d })
    p.on('close', () => res({ out: out.split(String.fromCharCode(13)).join(''), err })); p.stdin.on('error', () => { }); p.stdin.end(sql)
})
const q = async (sql, db) => { const r = await run(sql, db); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|\^|CONTEXT/.test(l)).join('\n').slice(0, 1500)); return r.out.trim() }
const qe = async (sql) => { const r = await run(sql); return (r.err.match(/ERROR:\s*(.*)/) || [])[1] || '' } // 預期會失敗：回傳錯誤訊息
const qj = async (sql, db) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`, db)) || '[]')
const S = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/execute function public\.(\w+)\(\)/g, 'execute procedure public.$1()').replace(/ as materialized \(/g, ' as (').replace(/language sql volatile set search_path = '' as \$\$ select set_config\((.*)\) \$\$;/g, (m, a) => `language plpgsql volatile set search_path = '' as $$ begin perform set_config(${a}); end $$;`)
const L = fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8')
const BACKUP = fs.readFileSync(new URL('../supabase/backup-v1182.sql', import.meta.url), 'utf8')
const RESTORE = fs.readFileSync(new URL('../supabase/restore-saves.sql', import.meta.url), 'utf8')
await q(`create extension if not exists pgcrypto;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select public.digest($1, 'sha256') $$;
create function pg_catalog.hashtextextended(text, bigint) returns bigint language sql immutable as $$ select ('x' || substr(md5($1 || $2), 1, 16))::bit(64)::bigint $$; -- PostgreSQL 10 沒有這個（11 起內建），只用來當鎖的編號
create role anon nologin; create role authenticated nologin; create role service_role nologin;
revoke create on schema public from public; -- 跟 PostgreSQL 15 以後與 Supabase 一樣：PUBLIC 不能在 public 建立物件
revoke execute on all functions in schema public from public; grant execute on all functions in schema public to anon, authenticated, service_role; -- 本機的 pgcrypto 裝在 public：比照 Supabase 不開放給 PUBLIC（營運數據接口的權限檢查要求 public 裡沒有對 PUBLIC 開放、能直接呼叫的函式）
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;`)
await q(S); await q(L)

let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const rpc = async (uid, fn, args = {}) => {
    const call = `public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}${v !== null && typeof v === 'object' ? '::jsonb' : ''}`).join(', ')})`
    const r = await run(`begin;
select set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', ${lit({ 'x-ol-client': PROD })}, true);
set local role authenticated;
select 'R:' || to_jsonb(${call})::text;
commit;`)
    const line = r.out.split('\n').find((l) => l.startsWith('R:'))
    return line ? JSON.parse(line.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
}
// 人造玩家：背包裡有幾件裝備（u 是存檔內的實體編號）、金幣
const GEAR = Object.keys(C.items).filter((k) => C.items[k].sell && !C.items[k].c).slice(0, 4)
const mkSave = (gold, name) => { const bag = Array(C.bag).fill(null); GEAR.forEach((k, i) => { bag[i] = { u: 101 + i, k } }); return { ep: 1, gold, bag, eq: {}, box: [], wh: [], uid: 120, gift: {}, meta: {}, name } }
let seq = 0
const user = async (name, gold) => {
    const id = (await q(`insert into auth.users (email) values ('drill${++seq}@example.test') returning id`)).split('\n')[0]
    await rpc(id, 'account_bootstrap', {}); const sp = await rpc(id, 'save_put', { p_data: mkSave(0, name), p_rev: 0 }); if (sp._err) throw new Error(sp._err)
    await q(`update public.profiles set name = ${lit(name)} where id = ${lit(id)}; update public.saves set data = ${lit(mkSave(gold, name))}::jsonb, rev = rev + 1 where user_id = ${lit(id)};`)
    return id
}
const sv = async (u) => (await qj(`select data, rev, md5(data::text) as m from public.saves where user_id = ${lit(u)}`))[0]
const allMd5 = () => q(`select md5(string_agg(user_id::text || md5(data::text), ',' order by user_id)) from public.saves`)
const restore = (src, uids, apply, before = null) => {
    const sql = RESTORE
        .replace(/'bak_v1182'::text  as src,/, `${lit(src)}::text as src,`)
        .replace(/null::timestamptz  as before,/, `${before ? lit(before) : 'null'}::timestamptz as before,`)
        .replace(/'\{\}'::uuid\[\]       as uids,/, `${lit('{' + uids.join(',') + '}')}::uuid[] as uids,`)
        .replace(/false              as apply;/, `${apply} as apply;`)
    if (sql === RESTORE) throw new Error('restore-saves.sql 的參數行對不上（檔案改過格式？）')
    return run(sql).then((r) => {
        if (r.err.includes('ERROR')) return { err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] }
        const cols = ['user_id', 'name', 'live_rev', 'src_rev', 'src_at', 'stall_hold', 'mails_after', 'runs_after', 'note', 'done', 'apply']
        return { rows: r.out.split('\n').filter((l) => l.split('|').length === cols.length).map((l) => Object.fromEntries(l.split('|').map((v, i) => [cols[i], v]))) }
    })
}

// ── 準備：四位人造玩家
const A = await user('演練甲', 5000), B = await user('演練乙', 8000), Cc = await user('演練丙', 3000), D = await user('演練丁', 1000)
const before = { A: await sv(A), B: await sv(B), C: await sv(Cc), D: await sv(D) }

// 1. 發布前備份（原文執行 backup-v1182.sql）
let r = await qj(`select 1`) // 暖身
const bk = await q(BACKUP)
const [tables, savesBak, savesLive, md5Bak, md5Live] = bk.split('\n').pop().split('|')
const pubTables = +(await q(`select count(*) from pg_tables where schemaname = 'public'`))
ok(+tables === pubTables && +savesBak === +savesLive && md5Bak === md5Live && md5Bak.length === 32, `備份：${tables} 張表、存檔 ${savesBak} 筆、md5 一致`, { tables, pubTables, savesBak, savesLive })
ok((await q(`select count(*) from information_schema.role_table_grants where table_schema = 'bak_v1182' and grantee in ('anon', 'authenticated')`)) === '0', '備份 schema 對 anon／authenticated 沒有任何權限')
await q(`update public.saves set data = jsonb_set(data, '{gold}', '1') where user_id = ${lit(D)}`)
const bk2 = await q(BACKUP)
ok(bk2.split('\n').pop().split('|')[3] === md5Bak, '重跑備份不覆蓋第一次的快照')
await q(`update public.saves set data = ${lit(before.D.data)}::jsonb where user_id = ${lit(D)}`)

// 2. 模擬事故：錯誤的更新把甲、乙的背包與金幣清空（rev 照常加一）
await q(`update public.saves set data = jsonb_set(jsonb_set(data, '{gold}', '0'), '{bag}', ${lit(Array(C.bag).fill(null))}::jsonb), rev = rev + 1 where user_id in (${lit(A)}, ${lit(B)})`)
// 丙：備份之後把 u=101 的裝備掛上攤位（存檔裡移除、攤位上有一件）
const stall = (await q(`insert into public.stalls (env, user_id, name, x, y, left_n, expires_at) values ('prod', ${lit(Cc)}, '演練攤', 10, 10, 1, now() + interval '1 day') returning id`).catch(async () => {
    const cols = await qj(`select column_name, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'stalls'`)
    throw new Error('stalls 欄位：' + JSON.stringify(cols))
})).split('\n')[0]
await q(`insert into public.stall_items (stall_id, env, seller, k, u, price) values (${stall}, 'prod', ${lit(Cc)}, ${lit(GEAR[0])}, 101, 100);
update public.saves set data = jsonb_set(data, '{bag,0}', 'null'), rev = rev + 1 where user_id = ${lit(Cc)};`)
// 丁：備份之後領了一封信（存檔沒變）
await q(`insert into public.mails (user_id, sender, title, items, claimed_at) values (${lit(D)}, '營運團隊', '演練補償', '[{"k":"gold","n":10}]', now() + interval '1 second')`)
const hurt = { A: await sv(A), B: await sv(B), C: await sv(Cc) }
ok(hurt.A.data.gold === 0 && hurt.A.data.bag.every((x) => x === null), '事故：甲的背包與金幣被清空')

// 3. 預覽：只列差異、不改資料
const m0 = await allMd5(), a0 = +(await q(`select count(*) from public.audit_log`)), b0 = +(await q(`select count(*) from public.save_backups`))
let p = await restore('bak_v1182', [A, B, Cc, D], false)
const row = (res, u) => (res.rows || []).find((x) => x.user_id === u) || {}
ok(!p.err && p.rows.length === 4, '預覽：四位玩家都列出來', p)
ok(row(p, A).note === '可以還原' && row(p, B).note === '可以還原', '預覽：甲、乙可以還原', [row(p, A), row(p, B)])
ok(row(p, Cc).note.includes('攤位') && row(p, Cc).stall_hold === '1', '預覽：丙的裝備在攤位上 → 不還原（避免同一件裝備變成兩件）', row(p, Cc))
ok(row(p, D).note.includes('相同') && row(p, D).mails_after === '1', '預覽：丁和備份相同，列出備份之後領過 1 封信', row(p, D))
ok(row(p, A).done === 'f' && row(p, A).apply === 'f', '預覽不標成已還原')
ok(await allMd5() === m0 && +(await q(`select count(*) from public.audit_log`)) === a0 && +(await q(`select count(*) from public.save_backups`)) === b0, '預覽沒有改任何資料（存檔、備份紀錄、稽核紀錄都不變）')

// 4. 套用
p = await restore('bak_v1182', [A, B, Cc, D], true)
const now = { A: await sv(A), B: await sv(B), C: await sv(Cc), D: await sv(D) }
ok(row(p, A).done === 't' && row(p, B).done === 't' && row(p, Cc).done === 'f' && row(p, D).done === 'f', '套用：只還原甲、乙', p.rows && p.rows.map((x) => [x.name, x.done, x.note]))
ok(now.A.m === before.A.m && now.B.m === before.B.m, '甲、乙的存檔回到備份的內容（md5 相同）')
ok(now.A.rev === hurt.A.rev + 1 && now.B.rev === hurt.B.rev + 1, 'rev 比事故後再加一（線上的舊用戶端會收到 conflict）')
ok(now.C.m === hurt.C.m && now.D.m === before.D.m, '丙、丁的存檔沒有動')
const pre = await qj(`select user_id, md5(data::text) as m from public.save_backups where reason = 'restore_pre' order by user_id`)
ok(pre.length === 2 && pre.find((x) => x.user_id === A).m === hurt.A.m, '還原前的存檔留在 save_backups（reason restore_pre）', pre)
const au = await qj(`select target, detail from public.audit_log where action = 'save_restore'`)
ok(au.length === 2 && au.every((x) => x.detail.src === 'bak_v1182' && x.detail.old_md5 && x.detail.new_md5), 'audit_log 留下兩筆 save_restore', au)

// 5. 甲還開著遊戲（記憶體裡是事故後的存檔）：用舊 rev 存檔 → conflict，拿到還原後的存檔
const st = await rpc(A, 'save_put', { p_data: hurt.A.data, p_rev: hurt.A.rev })
ok(st.conflict === true && st.rev === now.A.rev && (await sv(A)).m === before.A.m, '舊用戶端用舊 rev 存檔：收到 conflict、還原沒有被蓋掉', { conflict: st.conflict, rev: st.rev })

// 6. 撤銷還原（從 restore_pre）再重新還原
p = await restore('save_backups', [A], true)
ok(row(p, A).done === 't' && (await sv(A)).m === hurt.A.m, '撤銷：從 save_backups 最新一份（restore_pre）回到還原前', row(p, A))
p = await restore('bak_v1182', [A], true)
ok(row(p, A).done === 't' && (await sv(A)).m === before.A.m, '再還原一次：回到備份內容')
const t1 = await q(`select now()`)
p = await restore('save_backups', [B], false, t1)
ok(row(p, B).note === '可以還原' && row(p, B).src_rev === String(hurt.B.rev), 'before 時間點：取那個時間之前最後一份（乙的 restore_pre）', row(p, B))
// 防呆
ok(/指定要還原的玩家/.test((await restore('bak_v1182', [], false)).err || ''), '防呆：沒指定玩家 → 拒絕')
ok(/找不到來源/.test((await restore('public', [A], false)).err || ''), '防呆：來源不是 bak_ schema → 拒絕（不能拿 public 當來源）')
ok(/找不到來源/.test((await restore('bak_nothing', [A], false)).err || ''), '防呆：備份 schema 不存在 → 拒絕')
ok(/找不到來源/.test((await restore("bak_v1182.saves; drop table public.saves; --", [A], false)).err || ''), '防呆：來源名稱只接受 bak_ 加英數字（不會被拼進 SQL）')
ok(/最多 200/.test((await restore('bak_v1182', Array.from({ length: 201 }, (_, i) => '00000000-0000-0000-0000-' + String(i).padStart(12, '0')), false)).err || ''), '防呆：一次最多 200 位')
const u404 = '00000000-0000-0000-0000-000000000404'
p = await restore('bak_v1182', [u404], true)
ok(row(p, u404).note.includes('來源裡沒有') && row(p, u404).done === 'f', '來源裡沒有的玩家：列出來、不還原')

// 7. 資料庫外的備份：pg_dump → pg_restore 到另一個資料庫
const dump = path.join(DATA, 'bak_v1182.dump')
r0 = spawnSync(BIN + '/pg_dump', ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-d', 'postgres', '-n', 'bak_v1182', '-Fc', '-f', dump], { encoding: 'utf8' })
ok(r0.status === 0 && fs.statSync(dump).size > 0, `pg_dump 備份 schema 成檔案（${fs.existsSync(dump) ? fs.statSync(dump).size : 0} bytes）`, r0.stderr)
await q(`create database drill_restore`)
r0 = spawnSync(BIN + '/pg_restore', ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-d', 'drill_restore', '--no-owner', '--no-privileges', dump], { encoding: 'utf8' })
ok(r0.status === 0, 'pg_restore 到隔離的資料庫', r0.stderr)
const md5Re = await q(`select md5(string_agg(user_id::text || md5(data::text), ',' order by user_id)) from bak_v1182.saves`, 'drill_restore')
const nRe = await q(`select count(*) from pg_tables where schemaname = 'bak_v1182'`, 'drill_restore')
ok(md5Re === md5Bak && +nRe === pubTables, '離線備份還原後：表數與存檔 md5 和備份當下一致', { md5Re, md5Bak, nRe })

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
