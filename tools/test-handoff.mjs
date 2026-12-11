// 訪客跨瀏覽器接續（綁定 Google 用）的伺服器端自動測試：supabase/schema.sql 的 @handoff 段落。
//   node tools/test-handoff.mjs
// 驗證：只有訪客本人能產生接續單；一次性、5 分鐘過期、驗證碼錯 5 次作廢；只有第一個通過驗證的瀏覽器拿得到（同一個可重試）；
//       新瀏覽器換到憑證（確認訊息或 auth.refresh_tokens）才算移走，沒換到就還給原本的瀏覽器；不碰任何玩家資料；
//       資料表與內部函式不開放給用戶端；每一步有稽核紀錄；更新檔和 schema.sql 一致、可重複執行。
import fs from 'node:fs'
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon, link } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args, sid) => { const r = await rpc(uid, fn, args, undefined, sid); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
const mk = (pin = '4821') => { const code = crypto.randomBytes(32).toString('base64url'); return { code, pin, id: sha('id:' + code), pp: sha('pin:' + code + ':' + pin), who: sha(crypto.randomBytes(16).toString('hex')), ct: 'x'.repeat(120) } }
const age = (id, col, s) => db.query(`update public.handoffs set ${col} = ${col} - make_interval(secs => $2) where id = $1`, [id, s])
const snap = async () => (await q1(`select md5(coalesce((select string_agg(user_id::text || rev || data::text, '|' order by user_id) from public.saves), '')) || md5((select string_agg(id::text || role || coalesce(name, '') || banned::text, '|' order by id) from public.profiles)) as h`)).h

const G = await anon(), G2 = await anon(), P = await user('player@example.com')
const SG = crypto.randomUUID(), SG2 = crypto.randomUUID(), SP = crypto.randomUUID()
for (const u of [G, G2, P]) await call(u, 'account_bootstrap', {})
await call(G, 'claim_name', { p_name: '林內訪客' })
await call(G, 'save_put', { p_data: { ep: 1, gold: 1234, bag: [], eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {} }, p_rev: 0 })
const before = await snap()

// ── 產生
{
    const a = mk()
    let r = await call(null, 'handoff_new', { p_id: a.id, p_pin: a.pp, p_ct: a.ct }); ok(r._err, '沒登入不能產生接續單', r)
    r = await call(P, 'handoff_new', { p_id: a.id, p_pin: a.pp, p_ct: a.ct }, SP); ok(r.ok === false && r.reason === 'linked', 'Google 帳號不需要也不能產生接續單', r)
    r = await call(G, 'handoff_new', { p_id: 'abc', p_pin: a.pp, p_ct: a.ct }, SG); ok(r.ok === false && r.reason === 'bad', '格式不對被拒絕', r)
    r = await call(G, 'handoff_new', { p_id: a.id, p_pin: a.pp, p_ct: a.ct }); ok(r.ok === false && r.reason === 'bad', '沒有登入工作階段（session_id）被拒絕', r)
    r = await call(G, 'handoff_new', { p_id: a.id, p_pin: a.pp, p_ct: a.ct }, SG); ok(r.ok === true && r.ttl === 300, '訪客本人可以產生接續單（5 分鐘）', r)
    r = await call(null, 'handoff_state', { p_id: a.id }); ok(r.s === 'open' && r.left > 290 && r.linked === false, '狀態 open，剩餘時間正確', r)
    r = await call(null, 'handoff_state', { p_id: sha('nope') }); ok(r.s === 'dead', '不知道 id 查不到任何東西', r)
    // 驗證碼錯誤
    r = await call(null, 'handoff_claim', { p_id: a.id, p_pin: sha('pin:' + a.code + ':0000'), p_who: a.who }); ok(r.ok === false && r.reason === 'pin' && r.left === 4, '驗證碼錯誤：不給憑證，剩 4 次', r)
    r = await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: a.who }); ok(r.ok === true && r.ct === a.ct && r.use > 110 && r.use <= 120, '接續碼＋驗證碼正確：拿到加密的憑證，120 秒內要用掉', r && { ok: r.ok, use: r.use })
    r = await call(null, 'handoff_state', { p_id: a.id }); ok(r.s === 'wait', '被接走後原瀏覽器看到 wait', r)
    const other = sha('someone-else')
    r = await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: other }); ok(r.ok === false && r.reason === 'gone', '另一個瀏覽器（就算知道接續碼與驗證碼）不能再領', r)
    r = await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: a.who }); ok(r.ok === true && r.ct === a.ct, '同一個瀏覽器斷線重試可以再拿到同一份', r && r.ok)
    r = await call(G, 'handoff_cancel', { p_id: a.id }, SG); ok(r.ok === false && r.s === 'wait', '已被接走的不能取消', r)
    r = await call(G, 'handoff_new', { p_id: mk().id, p_pin: a.pp, p_ct: a.ct }, SG); ok(r.ok === false && r.reason === 'wait', '有一張正在被接續時不能再產生', r)
    r = await call(G2, 'handoff_ack', { p_id: a.id }, SG2); ok(r.ok === false, '別的帳號不能確認', r)
    r = await call(null, 'handoff_ack', { p_id: a.id }); ok(r._err, '沒登入不能確認', r)
    r = await call(G, 'handoff_ack', { p_id: a.id }, SG); ok(r.ok === true, '新瀏覽器以那個訪客的身分確認：完成', r)
    r = await call(null, 'handoff_state', { p_id: a.id }); ok(r.s === 'moved' && r.linked === false, '狀態 moved（原瀏覽器放掉登入）', r)
    const row = await q1(`select ct, state, why from public.handoffs where id = $1`, [a.id]); ok(row.ct === null && row.why === 'ack', '完成後資料庫不再留著加密憑證', row)
    r = await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: a.who }); ok(r.ok === false && r.reason === 'gone', '用過的接續單不能再用（一次性）', r)
}
// ── 確認訊息沒送到：伺服器從 auth.refresh_tokens 看出新瀏覽器已經換到憑證
{
    const a = mk(); await call(G, 'handoff_new', { p_id: a.id, p_pin: a.pp, p_ct: a.ct }, SG)
    await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: a.who })
    await db.query(`insert into auth.refresh_tokens (session_id, created_at) values ($1, now() + interval '1 second')`, [SG])
    const r = await call(null, 'handoff_state', { p_id: a.id }); ok(r.s === 'moved' && r.why === 'rotated', '沒收到確認也判定為已移走（憑證已被新瀏覽器換過）', r)
    await db.query(`delete from auth.refresh_tokens where session_id = $1`, [SG])
}
// ── 被接走但 180 秒內沒有換憑證：還給原本的瀏覽器
{
    const a = mk(); await call(G, 'handoff_new', { p_id: a.id, p_pin: a.pp, p_ct: a.ct }, SG)
    await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: a.who })
    await age(a.id, 'claimed_at', 130); let r = await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: a.who }); ok(r.ok === true && r.use === 0, '超過 120 秒：新瀏覽器被告知不能再使用憑證（use = 0）', r && r.use)
    r = await call(null, 'handoff_state', { p_id: a.id }); ok(r.s === 'wait', '120～180 秒之間原瀏覽器仍在等待（緩衝）', r)
    await age(a.id, 'claimed_at', 60); r = await call(null, 'handoff_state', { p_id: a.id }); ok(r.s === 'dead' && r.why === 'unused', '180 秒沒換憑證：作廢，原瀏覽器恢復使用', r)
    r = await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: a.who }); ok(r.ok === false && r.reason === 'gone', '作廢後新瀏覽器再也領不到', r)
}
// ── 過期、取消、取代、驗證碼鎖定
{
    const a = mk(); await call(G, 'handoff_new', { p_id: a.id, p_pin: a.pp, p_ct: a.ct }, SG)
    await age(a.id, 'at', 301); let r = await call(null, 'handoff_claim', { p_id: a.id, p_pin: a.pp, p_who: a.who }); ok(r.ok === false && r.reason === 'gone', '超過 5 分鐘的接續單不能用', r)
    r = await call(null, 'handoff_state', { p_id: a.id }); ok(r.s === 'dead' && r.why === 'expired', '過期 → dead（原訪客照常遊玩）', r)
    const b = mk(); await call(G, 'handoff_new', { p_id: b.id, p_pin: b.pp, p_ct: b.ct }, SG)
    r = await call(G2, 'handoff_cancel', { p_id: b.id }, SG2); ok(r.ok === false, '別人不能取消', r)
    r = await call(G, 'handoff_cancel', { p_id: b.id }, SG); ok(r.ok === true && r.s === 'dead', '本人可以取消', r)
    r = await call(null, 'handoff_claim', { p_id: b.id, p_pin: b.pp, p_who: b.who }); ok(r.ok === false && r.reason === 'gone', '取消後不能用', r)
    const c = mk(), d = mk(); await call(G, 'handoff_new', { p_id: c.id, p_pin: c.pp, p_ct: c.ct }, SG); await call(G, 'handoff_new', { p_id: d.id, p_pin: d.pp, p_ct: d.ct }, SG)
    r = await call(null, 'handoff_claim', { p_id: c.id, p_pin: c.pp, p_who: c.who }); ok(r.ok === false && r.reason === 'gone', '產生新的接續單後舊的立刻作廢（一次只有一張）', r)
    for (let i = 0; i < 4; i++) r = await call(null, 'handoff_claim', { p_id: d.id, p_pin: sha('pin:' + d.code + ':' + i), p_who: d.who })
    ok(r.reason === 'pin' && r.left === 1, '錯 4 次：剩 1 次', r)
    r = await call(null, 'handoff_claim', { p_id: d.id, p_pin: sha('x'), p_who: d.who }); ok(r.ok === false && r.reason === 'gone', '錯第 5 次：整張作廢', r)
    r = await call(null, 'handoff_claim', { p_id: d.id, p_pin: d.pp, p_who: d.who }); ok(r.ok === false && r.reason === 'gone', '作廢後就算輸入正確的驗證碼也沒用（猜不出來）', r)
    r = await call(null, 'handoff_state', { p_id: d.id }); ok(r.s === 'dead' && r.why === 'pin', '鎖定 → dead（原訪客照常遊玩）', r)
}
// ── 次數限制
{
    let r; const cnt = +(await q1(`select count(*) c from public.handoffs where user_id = $1 and at > now() - interval '1 hour'`, [G])).c
    for (let i = cnt; i < 8; i++) { const x = mk(); r = await call(G, 'handoff_new', { p_id: x.id, p_pin: x.pp, p_ct: x.ct }, SG) }
    const x = mk(); r = await call(G, 'handoff_new', { p_id: x.id, p_pin: x.pp, p_ct: x.ct }, SG); ok(r.ok === false && r.reason === 'busy', '一小時最多 8 張', r)
    const y = mk(); r = await call(G2, 'handoff_new', { p_id: y.id, p_pin: y.pp, p_ct: y.ct }, SG2); ok(r.ok === true, '限制是每個帳號各自計算', r)
    r = await call(G, 'handoff_cancel', { p_id: y.id }, SG); ok(r.ok === false, '不能取消別人的接續單', r)
    r = await call(G2, 'handoff_new', { p_id: y.id, p_pin: y.pp, p_ct: y.ct }, SG2); ok(r._err, '同一個 id 不能重複建立', r && r._err)
}
// ── 權限與資料
{
    const priv = async (role, what) => (await q1(`select ${what} as p`)).p
    ok(!(await priv('', `has_table_privilege('anon', 'public.handoffs', 'select')`)) && !(await priv('', `has_table_privilege('authenticated', 'public.handoffs', 'select')`)) && !(await priv('', `has_table_privilege('authenticated', 'public.handoffs', 'insert')`)), '用戶端不能直接讀寫 handoffs 資料表')
    ok((await q1(`select relrowsecurity r from pg_class where oid = 'public.handoffs'::regclass`)).r === true && +(await q1(`select count(*) c from pg_policies where tablename = 'handoffs'`)).c === 0, 'handoffs 開啟 RLS、沒有任何 policy')
    ok(!(await priv('', `has_function_privilege('anon', 'public._handoff_roll(text)', 'execute')`)) && !(await priv('', `has_function_privilege('authenticated', 'public._handoff_roll(text)', 'execute')`)), '內部函式不開放')
    ok(!(await priv('', `has_function_privilege('anon', 'public.handoff_new(text, text, text)', 'execute')`)) && !(await priv('', `has_function_privilege('anon', 'public.handoff_ack(text)', 'execute')`)) && !(await priv('', `has_function_privilege('anon', 'public.handoff_cancel(text)', 'execute')`)), '未登入不能呼叫產生／確認／取消')
    ok(await snap() === before, '整個流程沒有動到任何存檔與角色資料（saves／profiles 雜湊不變）')
    const acts = (await db.query(`select action, count(*)::int c from public.audit_log where action like 'handoff%' group by 1`)).rows.reduce((o, r) => (o[r.action] = r.c, o), {})
    ok(acts.handoff_new >= 8 && acts.handoff_claim >= 3 && acts.handoff_moved === 2 && acts.handoff_lock === 1, '產生、領取、完成、鎖定都有稽核紀錄', acts)
    ok(+(await q1(`select count(*) c from public.audit_log where action like 'handoff%' and (detail::text ~ '[0-9a-f]{64}' or detail::text like '%xxxx%')`)).c === 0, '稽核紀錄不含完整的接續單 id 或憑證')
    // 綁定之後：同一個帳號，資料不變
    const s0 = await q1(`select rev, data::text d from public.saves where user_id = $1`, [G]), p0 = await q1(`select name, role from public.profiles where id = $1`, [G])
    ok(await link(G, 'newgoogle@example.com'), '（模擬）在新瀏覽器完成 Google 綁定')
    const s1 = await q1(`select rev, data::text d from public.saves where user_id = $1`, [G]), p1 = await q1(`select name, role from public.profiles where id = $1`, [G])
    ok(s0.rev === s1.rev && s0.d === s1.d && p0.name === p1.name && p0.role === p1.role, '綁定後同一個 user id：存檔、角色名稱、身分完全不變')
    const b = await call(G, 'account_bootstrap', {}, SG); ok(b.guest === false && b.name === '林內訪客' && b.data && b.data.gold === 1234, '綁定後登入：不是訪客了，角色與金幣都在', b && { guest: b.guest, name: b.name })
    const x = mk(); const r = await call(G, 'handoff_new', { p_id: x.id, p_pin: x.pp, p_ct: x.ct }, SG); ok(r.ok === false && r.reason === 'linked', '綁定後不能再產生接續單（之後用 Google 登入）', r)
}
// ── 更新檔
{
    const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'), patch = fs.readFileSync(new URL('../supabase/patch-handoff.sql', import.meta.url), 'utf8')
    const sec = schema.slice(schema.indexOf('-- @handoff-begin'), schema.indexOf('-- @handoff-end') + 14)
    ok(patch.includes(sec), 'patch-handoff.sql 含 schema.sql 的接續段落')
    const defs = async () => (await q1(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.proname)) h, count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like '%handoff%'`))
    const all = async () => (await q1(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.proname, p.oid)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' and p.proname not like '%handoff%'`)).h
    const d0 = await defs(), a0 = await all(), rows0 = +(await q1(`select count(*) c from public.handoffs`)).c
    await db.exec(patch); await db.exec(patch)
    const d1 = await defs()
    ok(d0.h === d1.h && d1.c === 6 && +(await q1(`select count(*) c from public.handoffs`)).c === rows0, '更新檔可重複執行，6 個函式與 schema.sql 相同、資料不變', [d0, d1])
    ok(a0 === await all(), '更新檔不改動任何其他函式')
    await db.exec(fs.readFileSync(new URL('../supabase/patch-handoff-rollback.sql', import.meta.url), 'utf8'))
    ok(+(await q1(`select count(*) c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like '%handoff%'`)).c === 0 && (await q1(`select to_regclass('public.handoffs') r`)).r === null && a0 === await all() && await snap() !== null, '還原檔移除乾淨，其他函式與玩家資料不受影響')
}
console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
