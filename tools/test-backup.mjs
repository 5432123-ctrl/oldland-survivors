// 資料庫外備份（T-B22）的資料庫部分：supabase/patch-backup.sql
//   node tools/test-backup.mjs
// 驗證：更新檔可以重複執行、玩家與 GM 都不能呼叫回報函式、成功與失敗的紀錄、失敗＝緊急事件、
//       逾時檢查（還沒開始備份不叫、超過 26 小時叫、同一件事合併）、完整性驗證失敗分開、
//       Telegram 通知（沒設定不送；送一次、6 小時內合併；沒送到重送；恢復正常通知與自動結案；成功不推播；測試函式）。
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
for (const fn of ['_backup_watch', '_ops_notify_push', '_backup_recover', '_ops_tg', '_ops_tg_send', '_ops_notify_test']) ok((await rpc(GM, fn, {})).status === 404, `內部函式 ${fn} 不開放給用戶端`)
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
await report({ ok: false, kind: 'daily', host: 'vps', step: 'live_counts', err: 'x' })
e = await ev('backup:fail')
ok(e.n === 2 && e.detail.step === 'live_counts', '同一件事合併（次數累加、內容更新）', { n: e.n })
await report({ ok: false, kind: 'daily', host: 'vps', step: 'verify_restore', err: '還原後的筆數不符：public.saves' })
e = await ev('backup:verify')
ok(e && e.sev === 4 && e.notify === 'urgent' && e.title.includes('完整性驗證失敗') && (await ev('backup:fail')).n === 2, '完整性驗證失敗 → 另一個緊急事件', e)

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

// ── Telegram 通知：沒有 pg_net／沒有設定 → 不送，事件保持待送
const push = async () => (await one(`select public._ops_notify_push() r`)).r
ok((await ev('backup:fail')).state === 'closed' && (await ev('backup:stale')).state === 'closed', '版本前備份成功＝恢復：失敗與逾時事件自動結案（沒有通知管道，不推播）')
// 重新製造三件待送的事：一般失敗、完整性驗證失敗、逾時
await report({ ok: false, kind: 'daily', host: 'vps', step: 'dump', err: 'pg_dump 失敗' })
await report({ ok: false, kind: 'daily', host: 'vps', step: 'verify_restore', err: '還原後的筆數不符' })
await db.query(`update public.ops_backups set at = now() - interval '27 hours'`)
await watch()
ok(['backup:fail', 'backup:verify', 'backup:stale'].every(Boolean) && (await ev('backup:fail')).state === 'open' && (await ev('backup:stale')).state === 'open', '結案後再發生：事件重新打開')
ok((await push()) === 0, '沒有 pg_net：不送')
await db.exec(`create schema if not exists net;
create table net.sent (id bigserial primary key, url text, body jsonb);
create table net._http_response (id bigint primary key, status_code integer, content text, error_msg text, timed_out boolean);
create function net.http_post(url text, body jsonb, params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000) returns bigint
language sql as $$ insert into net.sent (url, body) values (url, body) returning id $$;
create schema if not exists vault;
create table vault.decrypted_secrets (name text, decrypted_secret text, created_at timestamptz default now());`)
ok((await push()) === 0 && (await ev('backup:fail')).nstate === 'pending', 'Vault 沒有 Telegram 設定：不送，事件保持待送')
ok((await one(`select public._ops_notify_test() r`)).r.ok === false, '測試函式：沒設定時說明原因')
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('ops_notify_discord', 'https://discord.com/api/webhooks/123/abc')`)
ok((await push()) === 0, 'Discord 已取消：有 Discord 設定也不送')
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret, created_at) values ('ops_notify_telegram', 'not-a-token', now() - interval '1 minute')`)
ok((await push()) === 0, 'Telegram 設定格式不對：不送')
const TOK = '123456789:' + 'A'.repeat(35)
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('ops_notify_telegram', $1)`, [TOK + '|987654321'])
const sent = await push()
ok(sent === 3, '設定好 Telegram：待送的備份事件送出（失敗、驗證失敗、逾時三件）', sent)
const msgs = (await db.query(`select id, url, body from net.sent order by id`)).rows
ok(msgs.length === 3 && msgs.every((m) => m.url === `https://api.telegram.org/bot${TOK}/sendMessage` && m.body.chat_id === '987654321'), '送到 Bot API 的 sendMessage、私訊 chat id', msgs.map((m) => m.body.chat_id))
ok(msgs.every((m) => m.body.text.startsWith('🔴 OLDLAND') || m.body.text.startsWith('🟠 OLDLAND')) && msgs.some((m) => m.body.text.includes('完整性驗證失敗')) && msgs.some((m) => m.body.text.includes('26 小時')), '訊息內容（失敗／驗證失敗紅色、逾時橘色）', msgs.map((m) => m.body.text))
ok(msgs.every((m) => !m.body.text.includes(TOK)), '訊息內容不含 token')
e = await ev('backup:fail')
ok(e.nstate === 'sent' && e.nreq > 0, '送出後標成已送、記下請求編號', e)
ok((await push()) === 0, '已送的不重送')
// Telegram 回 401（token 錯）→ 下一輪標 failed 並重送
await db.query(`insert into net._http_response (id, status_code, content) values ($1, 401, '{"ok":false}')`, [e.nreq])
for (const m of msgs) if (m.id !== +e.nreq) await db.query(`insert into net._http_response (id, status_code, content) values ($1, 200, '{"ok":true}')`, [m.id])
ok((await push()) === 1 && (await ev('backup:fail')).ntries === 2, 'Telegram 沒收下（HTTP 401）→ 下一輪重送', await ev('backup:fail'))
ok((await ev('backup:verify')).nstate === 'sent', '有收下的不重送')
await db.query(`insert into net._http_response (id, status_code) values ($1, 200)`, [(await ev('backup:fail')).nreq])
await report({ ok: false, kind: 'daily', host: 'vps', step: 'dump', err: 'again' })
ok((await ev('backup:fail')).nstate === 'sent' && (await one(`select count(*)::int c from net.sent`)).c === 4, '6 小時內再失敗：合併，不重送通知')
await db.query(`update public.ops_events set nsent_at = now() - interval '7 hours' where dkey = 'backup:fail'`)
await report({ ok: false, kind: 'daily', host: 'vps', step: 'dump', err: 'again2' })
ok((await one(`select count(*)::int c from net.sent`)).c === 5, '超過 6 小時後再失敗：重送一次')
// 成功不推播；失敗之後第一次成功 → 恢復通知＋自動結案
const before = (await one(`select count(*)::int c from net.sent`)).c
await report({ ok: true, kind: 'drill', host: 'vps' })
ok((await one(`select count(*)::int c from net.sent`)).c === before && (await ev('backup:fail')).state === 'open', '還原演練成功：不算恢復、不推播')
await report({ ok: true, kind: 'daily', host: 'vps', bytes: 1 })
const rec = (await db.query(`select * from net.sent order by id desc limit 1`)).rows[0]
ok((await one(`select count(*)::int c from net.sent`)).c === before + 1 && rec.body.text.startsWith('🟢 OLDLAND 資料庫外備份恢復正常') && rec.body.text.includes('完整性驗證失敗'), '恢復正常：送一則綠色通知、列出結案的事件', rec.body.text)
const closed = (await db.query(`select dkey, state, note, nstate from public.ops_events where dkey in ('backup:fail', 'backup:verify', 'backup:stale')`)).rows
ok(closed.length === 3 && closed.every((x) => x.state === 'closed' && x.note.includes('自動結案') && x.nstate === 'none'), '失敗／驗證失敗／逾時事件自動結案，紀錄與註記留在事件中心', closed)
const okev = await one(`select * from public.ops_events where dkey like 'backup:ok:%'`)
ok(okev && okev.state === 'closed' && okev.sev === 1 && okev.nstate === 'sent', '恢復事件本身也留紀錄（已結案、已送）', okev)
await report({ ok: true, kind: 'daily', host: 'vps' })
ok((await one(`select count(*)::int c from net.sent`)).c === before + 1, '正常的成功備份不推播')
await report({ ok: false, kind: 'daily', host: 'vps', step: 'dump', err: 'new incident' })
e = await ev('backup:fail')
ok(e.state === 'open' && e.nstate === 'sent' && (await one(`select count(*)::int c from net.sent`)).c === before + 2, '恢復之後再失敗：事件重新打開、立刻通知（不被 6 小時合併擋住）', e)
// 沒推播過的失敗，恢復也不推播
await db.query(`delete from vault.decrypted_secrets where name = 'ops_notify_telegram'`)
await db.query(`update public.ops_events set state = 'closed', nstate = 'none' where kind = 'backup'`)
await report({ ok: false, kind: 'daily', host: 'vps', step: 'dump', err: 'quiet' })
await db.query(`update public.ops_events set nsent_at = null where dkey = 'backup:fail'`)
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('ops_notify_telegram', $1)`, [TOK + '|987654321'])
await db.query(`update public.ops_events set nstate = 'none' where dkey = 'backup:fail'`)
const c0 = (await one(`select count(*)::int c from net.sent`)).c
await report({ ok: true, kind: 'pre', label: 'v1.19.0', host: 'vps' })
ok((await one(`select count(*)::int c from net.sent`)).c === c0 && (await ev('backup:fail')).state === 'closed', '沒推播過的失敗：恢復時只結案、不推播')
// 其他種類的事件不經過這個管道
await db.exec(`insert into public.ops_events (kind, sev, title, notify, nstate, dkey) values ('emergency', 4, '其他緊急事件', 'urgent', 'pending', 'x:other')`)
await push()
ok((await ev('x:other')).nstate === 'pending', '其他種類的事件不經過這個管道（本次不擴大範圍）')
const t = (await one(`select public._ops_notify_test() r`)).r
const tm = (await db.query(`select body from net.sent where id = $1`, [t.req])).rows[0]
ok(t.ok && tm && tm.body.text.includes('營運通知測試') && !(await one(`select 1 x from public.ops_events where title like '%測試%'`)), '測試函式：送一則測試私訊、不留事件', t)

// ── 舊資料清理
await db.query(`update public.ops_backups set at = now() - interval '401 days' where id = $1`, [r1.id])
await report({ ok: true, kind: 'daily' })
ok(!(await one(`select 1 x from public.ops_backups where id = $1`, [r1.id])), '超過 400 天的紀錄自動清掉')

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
