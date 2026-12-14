// 資料庫外備份（T-B22）的資料庫部分：supabase/patch-backup.sql
//   node tools/test-backup.mjs
// 驗證：更新檔可以重複執行、玩家與 GM 都不能呼叫回報函式、成功與失敗的紀錄、失敗＝緊急事件、
//       逾時檢查（還沒開始備份不叫、超過 26 小時叫、同一件事合併）、外部通知（沒設定管道不送；有設定送一次、6 小時內不重送）。
// VPS 上的備份程式本身與實際還原在 VPS 上演練（AI自我開發/災難復原/）。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
const PATCH = fs.readFileSync(new URL('../supabase/patch-backup.sql', import.meta.url), 'utf8')
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const one = async (q, p) => (await db.query(q, p)).rows[0]

await db.exec(PATCH); await db.exec(PATCH) // 正式服會在已經有 schema.sql 這一段的狀態再套一次
ok(true, '更新檔可以重複執行')
const P = await user('p@x'), GM = await user('gm@x')
await rpc(P, 'account_bootstrap', {}); await rpc(GM, 'account_bootstrap', {})
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])

// ── 權限
for (const u of [null, P, GM]) ok([403, 404].includes((await rpc(u, 'ops_backup_report', { p: { ok: true } })).status), `${u === null ? '未登入' : u === P ? '一般玩家' : 'GM'}不能呼叫 ops_backup_report`)
for (const fn of ['_backup_watch', '_ops_notify_push']) ok((await rpc(GM, fn, {})).status === 404, `內部函式 ${fn} 不開放給用戶端`)
const acl = await one(`select has_function_privilege('authenticated', 'public.ops_backup_report(jsonb)', 'execute') a, has_function_privilege('anon', 'public.ops_backup_report(jsonb)', 'execute') b`)
ok(!acl.a && !acl.b, 'anon／authenticated 沒有執行權限')
ok((await rpc(P, 'ops_backups', {})).status === 404, '紀錄表沒有開放的讀取函式')

// ── 逾時檢查：還沒有任何備份紀錄 → 不叫
const report = async (p) => (await one(`select public.ops_backup_report($1::jsonb) r`, [JSON.stringify(p)])).r
const watch = async () => (await one(`select public._backup_watch() r`)).r
const ev = async (k) => one(`select * from public.ops_events where dkey = $1`, [k])
ok((await watch()).late === false && !(await ev('backup:stale')), '還沒開始備份：逾時檢查不叫')

// ── 成功
const MAN = { ok: true, kind: 'daily', host: 'vps', bytes: 1234567, sha256: 'a'.repeat(64), total_s: 42.5, check: { tables: 120, rows: 5000, bad: [] } }
const r1 = await report(MAN)
ok(r1.ok && r1.id > 0, '成功的備份寫入紀錄', r1)
const row = await one(`select * from public.ops_backups where id = $1`, [r1.id])
ok(row.ok && row.kind === 'daily' && +row.bytes === 1234567 && row.sha256 === 'a'.repeat(64) && +row.total_s === 42.5 && row.detail.check.tables === 120, '紀錄的欄位正確', row)
ok(!(await ev('backup:fail')), '成功不產生事件')
ok((await watch()).late === false, '剛備份完：不逾時')
ok((await report({ ok: true, kind: 'weird', bytes: '1; drop table x', sha256: 'zz' })).ok, '格式不對的欄位不會讓回報失敗')
const w = await one(`select kind, bytes, sha256 from public.ops_backups order by id desc limit 1`)
ok(w.kind === 'manual' && w.bytes === null && w.sha256 === null, '不合格式的欄位存成空值、種類歸到 manual', w)
ok((await report('x'.repeat(10))).reason === 'bad', '參數不是物件 → bad')

// ── 失敗 → 緊急事件，同一件事合併
await report({ ok: false, kind: 'daily', host: 'vps', step: 'dump', err: 'pg_dump 失敗：connection refused' })
let e = await ev('backup:fail')
ok(e && e.sev === 4 && e.notify === 'urgent' && e.nstate === 'pending' && e.kind === 'backup' && e.detail.step === 'dump', '備份失敗 → 緊急事件（待送通知）', e)
await report({ ok: false, kind: 'daily', host: 'vps', step: 'verify_restore', err: 'x' })
e = await ev('backup:fail')
ok(e.n === 2 && e.detail.step === 'verify_restore', '同一件事合併（次數累加、內容更新）', { n: e.n })

// ── 逾時：最後一次成功是 27 小時前
await db.query(`update public.ops_backups set at = now() - interval '27 hours'`)
ok((await watch()).late === true, '超過 26 小時沒有成功的備份 → 逾時')
e = await ev('backup:stale')
ok(e && e.sev === 4 && e.notify === 'urgent' && e.actor_kind === 'system', '逾時 → 緊急事件', e)
await watch()
ok((await ev('backup:stale')).n === 2, '每小時檢查合併在同一個事件')
await db.query(`update public.ops_backups set at = now() - interval '27 hours' where kind <> 'drill'`)
await report({ ok: true, kind: 'drill', host: 'vps' })
ok((await watch()).late === true, '還原演練的紀錄不算每日備份')
await report({ ok: true, kind: 'pre', label: 'v1.19.0', host: 'vps' })
ok((await watch()).late === false, '版本更新前的備份算數')

// ── 外部通知：沒有 pg_net／沒有管道 → 不送，事件保持待送
ok((await one(`select public._ops_notify_push() r`)).r === 0, '沒有 pg_net：不送')
await db.exec(`create schema if not exists net;
create table net.sent (url text, body jsonb);
create function net.http_post(url text, body jsonb, params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000) returns bigint
language sql as $$ insert into net.sent values (url, body); select 1::bigint $$;
create schema if not exists vault;
create table vault.decrypted_secrets (name text, decrypted_secret text, created_at timestamptz default now());`)
ok((await one(`select public._ops_notify_push() r`)).r === 0 && (await ev('backup:fail')).nstate === 'pending', 'Vault 沒有通知管道：不送，事件保持待送')
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('ops_notify_discord', 'https://evil.example.com/hook')`)
ok((await one(`select public._ops_notify_push() r`)).r === 0, '不是 Discord 的網址不送')
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('ops_notify_discord', 'https://discord.com/api/webhooks/123/abc')`)
const sent = (await one(`select public._ops_notify_push() r`)).r
ok(sent === 2, '有設定 Discord：待送的備份事件送出（失敗＋逾時兩件）', sent)
const msgs = (await db.query(`select body ->> 'content' c from net.sent`)).rows.map((x) => x.c)
ok(msgs.length === 2 && msgs.every((m) => m.startsWith('[OLDLAND 營運]') && m.includes('事件中心')), '通知內容', msgs)
ok((await ev('backup:fail')).nstate === 'sent' && (await ev('backup:stale')).nstate === 'sent', '送出後標成已送')
ok((await one(`select public._ops_notify_push() r`)).r === 0, '已送的不重送')
await report({ ok: false, kind: 'daily', host: 'vps', step: 'dump', err: 'again' })
ok((await ev('backup:fail')).nstate === 'sent', '6 小時內再失敗：合併，不重送通知')
await db.query(`update public.ops_events set nsent_at = now() - interval '7 hours' where dkey = 'backup:fail'`)
await report({ ok: false, kind: 'daily', host: 'vps', step: 'dump', err: 'again2' })
ok((await ev('backup:fail')).nstate === 'sent' && (await one(`select count(*)::int c from net.sent`)).c === 3, '超過 6 小時後再失敗：重送一次')
await db.exec(`insert into public.ops_events (kind, sev, title, notify, nstate, dkey) values ('emergency', 4, '其他緊急事件', 'urgent', 'pending', 'x:other')`)
await one(`select public._ops_notify_push() r`)
ok((await ev('x:other')).nstate === 'pending', '其他種類的事件不經過這個管道（由經營者決定要不要接）')
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('ops_notify_telegram', '123456:ABCDEFGHIJKLMNOPQRSTUVWX|-100200')`)
await db.query(`update public.ops_events set nstate = 'pending' where dkey = 'backup:stale'`)
await one(`select public._ops_notify_push() r`)
const tg = await one(`select url, body from net.sent where url like 'https://api.telegram.org/%' order by 1 limit 1`)
ok(tg && tg.url.endsWith('/sendMessage') && tg.body.chat_id === '-100200', 'Telegram 管道', tg)

// ── 舊資料清理
await db.query(`update public.ops_backups set at = now() - interval '401 days' where id = $1`, [r1.id])
await report({ ok: true, kind: 'daily' })
ok(!(await one(`select 1 x from public.ops_backups where id = $1`, [r1.id])), '超過 400 天的紀錄自動清掉')

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
