// 戰友（2026-12-14 Beta）的自動測試：supabase/schema.sql 的 @friend 段落（PGlite，真的 SQL）。
//   node tools/test-friend.mjs
// 驗證：
//   ① 開放範圍：沒登入／停權／沒有名字 → 拒絕；正式站預設關閉；Beta 只給測試員與 GM；正式站設定成 all 之後訪客與 Google 帳號規則相同
//   ② 邀請：找不到／停權／不能用的人、自己、重送不重複、雙方互邀直接成立、名字不分大小寫
//   ③ 防騷擾：對方封鎖我 → nope；我封鎖對方 → blocked；拒絕與解除後 cool 小時內不能再邀；每天上限；送出、收到、戰友人數上限；過期
//   ④ 回覆：接受、拒絕、解除（兩邊都消失）、收回；格式錯誤；沒有這份邀請；接受時對方已經封鎖我
//   ⑤ 名單：不回傳帳號 id；改名立刻反映；停權的人消失；封鎖的人的邀請不顯示；職業與 JOB 等級；最後上線
//   ⑥ 站別隔離：Beta 的關係與邀請在正式站不存在，反之亦然
//   ⑦ 權限：資料表與內部函式不開放；更新檔（舊版 schema＋更新檔兩次）和整份新版一致；還原檔回到舊版
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'

let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }

const { db, rpc, user, anon } = await boot()
const PROD = 'prod.300.1', BETA = 'beta.300.1'
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
const mk = async (email, name, role = 'player') => {
    const u = email ? await user(email) : await anon()
    await call(u, 'account_bootstrap', {})
    await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role])
    await db.query(`insert into public.saves (user_id, data) values ($1, '{"name": "x"}'::jsonb) on conflict (user_id) do nothing`, [u])
    return u
}
const vid = async (u) => (await q1(`select vid from public.voice_ids where user_id = $1`, [u]) || {}).vid
const req = (u, name, cl) => call(u, 'friend_req', { p_name: name }, cl)
const act = (u, v, op, cl) => call(u, 'friend_act', { p_vid: v, p_op: op }, cl)
const list = (u, cl) => call(u, 'friend_list', {}, cl)
const setCfg = (o) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'friend'`, [JSON.stringify(o)])
const blk = (u, vids) => db.query(`update public.saves set data = jsonb_set(data, '{set}', coalesce(data -> 'set', '{}'::jsonb) || jsonb_build_object('blk', $2::jsonb)) where user_id = $1`, [u, JSON.stringify(vids.map((v) => [v, 'x']))])
const reset = async () => { await db.query(`delete from public.friends where true`); await db.query(`delete from public.friend_reqs where true`); await db.query(`delete from public.friend_rl where true`) }

// 測試帳號（Beta 站用測試員；正式站另外開 all 時再用一般玩家）
const A = await mk('f-a@example.com', '亞瑟', 'tester'), B = await mk(null, '貝拉', 'tester'), C = await mk('f-c@example.com', '卡爾', 'tester')
const D = await mk('f-d@example.com', '黛安', 'tester'), Gm = await mk('f-gm@example.com', '巡守者', 'gm')
const P = await mk('f-p@example.com', '路人甲'), Q = await mk(null, '訪客乙')
const X = await mk('f-x@example.com', '壞人', 'tester'); await db.query(`update public.profiles set banned = true where id = $1`, [X])
const N = await mk('f-n@example.com', '', 'tester')
for (const u of [A, B, C, D, Gm, P, Q]) await db.query(`update public.saves set data = data || '{"cls":"mage","job":{"mage":{"lv":37,"xp":0,"xv":2}}}'::jsonb where user_id = $1`, [u])

// ── ① 開放範圍
{
    let r = await call(null, 'friend_list', {}); ok(r._err === 401 || r._err === 403, '沒登入不能用', r)
    r = await list(X); ok(r.reason === 'banned', '停權帳號不能用', r)
    r = await list(N); ok(r.reason === 'noname', '沒有名字不能用', r)
    r = await list(A, PROD); ok(r.reason === 'off', '正式站預設關閉（測試員在正式站也不能用）', r)
    r = await list(P, BETA); ok(r.reason === 'off', 'Beta 站只開放給測試員：一般玩家不能用', r)
    r = await list(A); ok(r.ok && Array.isArray(r.fr) && r.fr.length === 0 && r.max === 50 && /^v[0-9a-f]{15}$/.test(r.me || 'v000000000000000'), 'Beta 測試員可以用，名單是空的', r)
    r = await list(Gm); ok(r.ok, 'GM 在 Beta 可以用', r)
    r = await req(A, '路人甲'); ok(r.reason === 'gone', 'Beta 站邀請不到不能用 Beta 的一般玩家（不洩漏帳號存不存在）', r)
    r = await call(A, 'friend_req', { p_name: '貝拉', p_x: 1 }); ok(r._err, '不能多帶參數', r)
}

// ── ② 邀請
let vA, vB, vC, vD
{
    let r = await req(A, '不存在的人'); ok(r.reason === 'gone', '找不到的名字 → gone', r)
    r = await req(A, '壞人'); ok(r.reason === 'gone', '停權的人 → gone', r)
    r = await req(A, ''); ok(r.reason === 'gone', '空名字 → gone', r)
    r = await req(A, 'x'.repeat(21)); ok(r.reason === 'gone', '太長的名字 → gone', r)
    r = await req(A, '亞瑟'); ok(r.reason === 'self', '不能邀請自己', r)
    r = await req(A, '貝拉'); vB = await vid(B); vA = await vid(A)
    ok(r.ok && r.st === 'sent' && r.v === vB && r.n === '貝拉', '送出邀請：回傳對方的語音代號與名字', r)
    ok(/^v[0-9a-f]{15}$/.test(vA) && /^v[0-9a-f]{15}$/.test(vB), '雙方都有語音代號（沒有的會補上）')
    r = await req(A, '貝拉'); ok(r.ok && r.st === 'sent', '重送：仍是已送出', r)
    ok((await q1(`select n from public.friend_rl where user_id = $1`, [A])).n === 1, '重送不重複計算每天的次數')
    r = await list(A); ok(r.out.length === 1 && r.out[0][0] === vB && r.out[0][1] === '貝拉' && r.inc.length === 0, '我的名單：送出的邀請', r)
    r = await list(B); ok(r.inc.length === 1 && r.inc[0][0] === vA && r.inc[0][1] === '亞瑟' && r.inc[0][2] === 'mage' && r.inc[0][3] === 37, '對方的名單：收到的邀請（名字、職業、JOB 等級）', r)
    r = await req(B, '亞瑟'); ok(r.ok && r.st === 'friend', '對方也邀請我：直接成為戰友', r)
    r = await list(A); ok(r.fr.length === 1 && r.fr[0][0] === vB && r.out.length === 0 && r.inc.length === 0, '成為戰友後邀請都清掉', r)
    r = await list(B); ok(r.fr.length === 1 && r.fr[0][0] === vA, '雙向：兩邊的名單都有對方', r)
    r = await req(A, '貝拉'); ok(r.ok && r.st === 'friend', '已經是戰友：回傳 friend，不建立新邀請', r)
    r = await req(C, 'ＡＢＣ'); ok(r.reason === 'gone', '（全形名字找不到）', r)
    r = await req(C, '亞瑟'); ok(r.ok && r.st === 'sent', '其他人可以邀請', r)
    await db.query(`update public.profiles set name = 'Arthur' where id = $1`, [A])
    r = await req(D, 'arthur'); ok(r.ok && r.st === 'sent', '名字不分大小寫', r)
    await db.query(`update public.profiles set name = '亞瑟' where id = $1`, [A])
    vC = await vid(C); vD = await vid(D)
}

// ── ③ 防騷擾
{
    await reset()
    await blk(B, [vA])
    let r = await req(A, '貝拉'); ok(r.reason === 'nope', '對方封鎖了我：送不出去', r)
    await blk(B, []); await blk(A, [vB])
    r = await req(A, '貝拉'); ok(r.reason === 'blocked', '我封鎖了對方：要先解除封鎖', r)
    await blk(A, [])
    // 封鎖的人送來的邀請不顯示
    r = await req(C, '亞瑟'); await blk(A, [vC]); r = await list(A); ok(r.inc.length === 0, '我封鎖的人送來的邀請不顯示', r)
    await blk(A, []); r = await list(A); ok(r.inc.length === 1, '解除封鎖後邀請又看得到（還沒過期）', r)
    // 拒絕 → 冷卻
    r = await act(A, vC, 'no'); ok(r.ok && r.inc.length === 0, '拒絕：邀請消失', r)
    r = await req(C, '亞瑟'); ok(r.reason === 'wait', '被拒絕後 72 小時內不能再邀請同一人', r)
    r = await list(C); ok(r.out.length === 0, '被拒絕的一方：送出的邀請從名單消失（不顯示「被拒絕」）', r)
    r = await req(A, '卡爾'); ok(r.ok && r.st === 'sent', '拒絕的一方自己可以邀請對方', r)
    await act(A, vC, 'cancel')
    await db.query(`update public.friend_reqs set at = now() - interval '73 hours' where st = 'x'`)
    r = await req(C, '亞瑟'); ok(r.ok && r.st === 'sent', '冷卻過後可以再邀請', r)
    // 解除 → 被解除的一方冷卻
    await act(A, vC, 'yes')
    r = await act(C, vA, 'del'); ok(r.ok && r.fr.length === 0 && r.st === 'none', '解除戰友', r)
    r = await list(A); ok(r.fr.length === 0, '解除是雙向的：對方名單也沒有了', r)
    r = await req(A, '卡爾'); ok(r.reason === 'wait', '被解除的一方 72 小時內不能再邀請', r)
    r = await req(C, '亞瑟'); ok(r.ok && r.st === 'sent', '解除的一方可以重新邀請', r)
    // 每天上限
    await reset(); await setCfg({ day: 3 })
    const extra = []
    for (let i = 0; i < 5; i++) extra.push(await mk(`f-e${i}@example.com`, '勇者E' + i, 'tester'))
    for (let i = 0; i < 3; i++) { r = await req(A, '勇者E' + i); ok(r.ok, `每天第 ${i + 1} 次`, r) }
    r = await req(A, '勇者E3'); ok(r.reason === 'many', '超過每天上限：many', r)
    ok((await q1(`select n from public.friend_rl where user_id = $1`, [A])).n === 3, '沒送出的不算進次數')
    await db.query(`update public.friend_rl set d = current_date - 1 where user_id = $1`, [A])
    r = await req(A, '勇者E3'); ok(r.ok, '隔天重新計算', r)
    await setCfg({ day: 30 })
    // 送出上限
    await reset(); await setCfg({ out: 2 })
    await req(A, '勇者E0'); await req(A, '勇者E1'); r = await req(A, '勇者E2'); ok(r.reason === 'outfull', '送出、還沒被回覆的邀請太多：outfull', r)
    await setCfg({ out: 20 })
    // 收到上限
    await reset(); await setCfg({ inc: 2 })
    await req(extra[0], '亞瑟'); await req(extra[1], '亞瑟'); r = await req(extra[2], '亞瑟'); ok(r.reason === 'tfull', '對方收到的邀請滿了：tfull', r)
    await setCfg({ inc: 30 })
    // 戰友人數上限
    await reset(); await setCfg({ max: 2 })
    await req(A, '勇者E0'); await act(extra[0], vA, 'yes'); await req(A, '勇者E1'); await act(extra[1], vA, 'yes')
    r = await req(A, '勇者E2'); ok(r.reason === 'full', '我的戰友滿了：full', r)
    r = await req(extra[2], '亞瑟'); ok(r.reason === 'tfull', '對方的戰友滿了：tfull', r)
    await setCfg({ max: 3 }); r = await req(extra[2], '亞瑟'); await setCfg({ max: 2 })
    r = await act(A, await vid(extra[2]), 'yes'); ok(r.reason === 'full', '接受時自己的戰友已滿：full（邀請保留）', r)
    r = await list(A); ok(r.inc.length === 1 && r.fr.length === 2, '（邀請還在、戰友仍是 2 位）', r)
    await setCfg({ max: 50 })
    // 過期
    await reset(); await req(A, '勇者E0'); await db.query(`update public.friend_reqs set at = now() - interval '15 days'`)
    r = await list(extra[0]); ok(r.inc.length === 0, '14 天沒回覆的邀請失效', r)
    r = await act(extra[0], vA, 'yes'); ok(r.reason === 'gone', '失效的邀請不能接受', r)
    r = await req(A, '勇者E0'); ok(r.ok && r.st === 'sent', '過期後可以重新邀請', r)
}

// ── ④ 回覆
{
    await reset()
    let r = await act(A, 'v123', 'yes'); ok(r.reason === 'bad', '語音代號格式錯誤：bad', r)
    r = await act(A, vB, 'hug'); ok(r.reason === 'bad', '不認得的操作：bad', r)
    r = await act(A, 'v000000000000000', 'del'); ok(r.reason === 'gone', '不存在的語音代號：gone', r)
    r = await act(A, vA, 'del'); ok(r.reason === 'gone', '不能對自己操作', r)
    r = await act(A, vB, 'yes'); ok(r.reason === 'gone', '沒有邀請不能接受', r)
    await req(B, '亞瑟'); await blk(B, [vA])
    r = await act(A, vB, 'yes'); ok(r.reason === 'gone', '對方送出邀請後封鎖了我：不能接受', r)
    await blk(B, [])
    r = await act(A, vB, 'yes'); ok(r.ok && r.st === 'friend' && r.fr.length === 1 && r.fr[0][1] === '貝拉', '接受：回傳最新名單', r)
    r = await act(A, vB, 'yes'); ok(r.ok && r.st === 'friend', '重複接受：仍是戰友（不出錯）', r)
    ok((await q1(`select count(*)::int c from public.friends`)).c === 2, '一段關係兩列（雙向）')
    await req(A, '卡爾'); r = await act(A, vC, 'cancel'); ok(r.ok && r.out.length === 0, '收回送出的邀請', r)
    r = await list(C); ok(r.inc.length === 0, '收回後對方看不到', r)
    r = await req(A, '卡爾'); ok(r.ok && r.st === 'sent', '收回後可以重新送（不算被拒絕）', r)
    r = await act(C, vA, 'no'); r = await act(C, vA, 'no'); ok(r.ok, '重複拒絕不出錯', r)
}

// ── ⑤ 名單內容
{
    await reset(); await req(A, '貝拉'); await act(B, vA, 'yes'); await req(A, '卡爾'); await req(D, '亞瑟')
    let r = await list(A), s = JSON.stringify(r)
    ok(![A, B, C, D].some((u) => s.includes(u)), '名單不含任何帳號 id', s.slice(0, 200))
    ok(r.fr[0].length === 5 && r.fr[0][2] === 'mage' && r.fr[0][3] === 37 && Math.abs(r.fr[0][4] - Date.now()) < 120000, '戰友：語音代號、名字、職業、JOB 等級、最後上線', r.fr)
    ok(r.inc.length === 1 && r.inc[0][0] === vD && r.out.length === 1 && r.out[0][0] === vC, '收到與送出的邀請分開', r)
    await db.query(`update public.profiles set name = '貝拉二世' where id = $1`, [B])
    r = await list(A); ok(r.fr[0][1] === '貝拉二世', '改名立刻反映（名單只存帳號，名字即時查）', r.fr)
    await db.query(`update public.profiles set name = '貝拉' where id = $1`, [B])
    await db.query(`update public.profiles set banned = true where id = $1`, [B]); r = await list(A); ok(r.fr.length === 0, '停權的人不出現在名單', r.fr)
    await db.query(`update public.profiles set banned = false where id = $1`, [B]); r = await list(A); ok(r.fr.length === 1, '解除停權後回來', r.fr)
    await db.query(`update public.saves set data = data - 'cls' - 'job' where user_id = $1`, [B]); r = await list(A); ok(r.fr[0][2] === 'knight' && r.fr[0][3] === 1, '存檔沒有職業資料時用預設（騎士 Lv 1）', r.fr)
    const big = []; for (let i = 0; i < 40; i++) big.push(await mk(`f-big${i}@example.com`, '大名單' + i, 'tester'))
    for (const u of big) { await req(u, '亞瑟'); await act(A, await vid(u), 'yes') }
    const t0 = performance.now(); r = await list(A); const ms = performance.now() - t0
    ok(r.fr.length === 41, '41 位戰友的名單', r.fr.length)
    console.log(`   （PGlite 單機：41 位戰友的 friend_list 約 ${ms.toFixed(1)} ms、回應 ${JSON.stringify(r).length} bytes）`)
}

// ── ⑥ 站別隔離
{
    await reset(); await setCfg({ on: { prod: 'all', beta: 'tester' } })
    let r = await req(A, '貝拉', BETA); await act(B, vA, 'yes', BETA)
    r = await list(A, PROD); ok(r.ok && r.fr.length === 0, 'Beta 的戰友在正式站不存在', r)
    r = await req(P, '訪客乙', PROD); ok(r.ok && r.st === 'sent', '正式站開放後：Google 帳號邀請訪客', r)
    r = await act(Q, await vid(P), 'yes', PROD); ok(r.ok && r.st === 'friend', '訪客接受（訪客是一種登入方式，規則相同）', r)
    r = await list(P, BETA); ok(r.reason === 'off', '一般玩家仍然不能用 Beta', r)
    r = await list(A, BETA); ok(r.fr.length === 1 && r.fr[0][0] === vB, 'Beta 的名單不受正式站影響', r)
    r = await req(A, '路人甲', PROD); ok(r.ok, '測試員在正式站（開放後）照一般規則邀請', r)
    r = await list(P, PROD); ok(r.inc.length === 1 && r.fr.length === 1, '正式站名單只有正式站的關係與邀請', r)
    r = await act(A, vB, 'del', PROD); ok(r.ok, '在正式站解除（正式站本來就沒有這段關係）', r)
    r = await list(A, BETA); ok(r.fr.length === 1, 'Beta 的關係不受正式站的解除影響', r)
    await setCfg({ on: { prod: 'off', beta: 'tester' } })
    r = await list(P, PROD); ok(r.reason === 'off', '正式站改回 off：立刻不能用（資料保留）', r)
}

// ── ⑦ 權限、更新檔與還原檔
{
    for (const t of ['friends', 'friend_reqs', 'friend_rl']) {
        const r = await db.query(`select has_table_privilege('authenticated', 'public.${t}', 'select') s, has_table_privilege('authenticated', 'public.${t}', 'insert') i, has_table_privilege('anon', 'public.${t}', 'select') a`)
        ok(!r.rows[0].s && !r.rows[0].i && !r.rows[0].a, `資料表 ${t} 不開放給用戶端讀寫`)
        const rl = await q1(`select relrowsecurity r from pg_class where oid = 'public.${t}'::regclass`); ok(rl.r, `資料表 ${t} 開了 RLS`)
    }
    for (const f of ['_fr_cfg()', '_fr_on(text, jsonb, text)', '_fr_num(jsonb, text, integer)', '_fr_vid(uuid)', '_fr_blk(uuid, text)', '_fr_gate(uuid)', '_fr_lock(uuid, uuid)', '_fr_make(uuid, uuid, text, jsonb)']) {
        const r = await db.query(`select has_function_privilege('authenticated', 'public.${f}', 'execute') x, has_function_privilege('anon', 'public.${f}', 'execute') y`); ok(!r.rows[0].x && !r.rows[0].y, `內部函式 ${f} 用戶端不能呼叫`)
    }
    for (const f of ['friend_list()', 'friend_req(text)', 'friend_act(text, text)']) {
        const r = await db.query(`select has_function_privilege('anon', 'public.${f}', 'execute') a, has_function_privilege('authenticated', 'public.${f}', 'execute') u`)
        ok(!r.rows[0].a && r.rows[0].u, `${f}：只有登入的玩家能呼叫`)
    }
    // 舊版（目前的 main）＋更新檔兩次 == 整份新版（工作目錄）；還原 == 舊版
    const { execSync } = await import('node:child_process')
    const at = (c, f) => execSync(`git show ${c}:${f}`, { encoding: 'utf8', maxBuffer: 64 << 20 })
    const BASE = 'f8c4c06'
    const oldSchema = at(BASE, 'supabase/schema.sql'), loot = at(BASE, 'supabase/loot.sql')
    const patch = fs.readFileSync(new URL('../supabase/patch-friend.sql', import.meta.url), 'utf8')
    const rollback = fs.readFileSync(new URL('../supabase/patch-friend-rollback.sql', import.meta.url), 'utf8')
    const O0 = await boot({ sql: [oldSchema, loot] })
    const ua = await O0.user('old@example.com'); await O0.rpc(ua, 'account_bootstrap', {}, PROD)
    const sv0 = (await O0.db.query(`select md5(data::text) m from public.saves`)).rows.map((r) => r.m).join()
    await O0.db.exec(patch.replace(/notify pgrst[^;]*;/, '')); await O0.db.exec(patch.replace(/notify pgrst[^;]*;/, ''))
    const fdef = async (D) => (await D.db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' f, md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows.map((r) => r.f + ':' + r.h)
    const cols = async (D) => (await D.db.query(`select table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') c from information_schema.columns where table_schema = 'public' order by 1`)).rows.map((r) => r.c)
    const NW = await boot({ sql: [fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'), fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8')] })
    const fa = await fdef(O0), fb = await fdef(NW), ca = await cols(O0), cb = await cols(NW)
    const dif = (x, y) => x.filter((v) => !y.includes(v))
    ok(dif(fa, fb).length === 0 && dif(fb, fa).length === 0, '舊版＋更新檔（執行兩次）的函式和整份新版完全相同', { only_patch: dif(fa, fb).slice(0, 5), only_new: dif(fb, fa).slice(0, 5) })
    ok(dif(ca, cb).length === 0 && dif(cb, ca).length === 0, '舊版＋更新檔的資料表欄位和整份新版完全相同', { a: dif(ca, cb).slice(0, 5), b: dif(cb, ca).slice(0, 5) })
    ok((await O0.db.query(`select md5(data::text) m from public.saves`)).rows.map((r) => r.m).join() === sv0, '更新檔不改存檔')
    const cfg = await O0.db.query(`select v from public.game_config where k = 'friend'`); ok(cfg.rows[0] && cfg.rows[0].v.on.prod === 'off' && cfg.rows[0].v.on.beta === 'tester', '更新檔寫入設定：正式站 off、Beta 測試員', cfg.rows[0])
    await O0.db.query(`update public.game_config set v = jsonb_set(v, '{max}', '77') where k = 'friend'`); await O0.db.exec(patch.replace(/notify pgrst[^;]*;/, ''))
    ok((await O0.db.query(`select v from public.game_config where k = 'friend'`)).rows[0].v.max === 77, '重跑更新檔不覆蓋營運改過的設定')
    await O0.db.exec(rollback.replace(/notify pgrst[^;]*;/, ''))
    const O1 = await boot({ sql: [oldSchema, loot] })
    const fr = await fdef(O0), fo = await fdef(O1), cr = await cols(O0), co = await cols(O1)
    ok(dif(fr, fo).length === 0 && dif(fo, fr).length === 0 && dif(cr, co).length === 0 && dif(co, cr).length === 0, '還原檔執行後，函式與資料表回到舊版', { a: dif(fr, fo).slice(0, 5), b: dif(fo, fr).slice(0, 5), c: dif(cr, co).slice(0, 5), d: dif(co, cr).slice(0, 5) })
    ok(!(await O0.db.query(`select 1 from public.game_config where k = 'friend'`)).rows.length, '還原後沒有戰友設定')
    ok((await O0.db.query(`select md5(data::text) m from public.saves`)).rows.map((r) => r.m).join() === sv0, '還原不改存檔')
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
