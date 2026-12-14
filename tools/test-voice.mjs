// 遊戲內語音（冒險者酒館，LiveKit）的伺服器端自動測試：supabase/schema.sql 的 @voice 段落（PGlite，真的 SQL）。
//   node tools/test-voice.mjs
//   （選用）LK_SDK=<livekit-server-sdk 的 dist/index.js 路徑> 時，另外用 LiveKit 官方 SDK 的 TokenVerifier 驗證憑證
// 驗證：
//   ① 簽出來的憑證是合法的 HS256 JWT（和 Node crypto 逐位元相同），內容全部由伺服器決定：名字＝角色名稱、身分＝語音代號（不是帳號 id）、
//      房間＝站別＋設定裡的房間、只能發布麥克風（不能開鏡頭、分享螢幕、送資料、改自己的名字）、沒有任何管理權限、有效期限正確
//   ② 拿不到憑證：沒登入、停權、語音禁言、這一站沒開放、沒有角色名稱、房間不存在、太頻繁、客滿、伺服器還沒設定金鑰
//   ③ 人數與成員：用管理憑證向 LiveKit 查詢（假的 pg_net），解析回應、快取、節流、房間不存在＝0 人、錯誤不覆蓋快取、發現停權的人就移出
//   ④ 檢舉：只能檢舉同一個房間裡的人、不能檢舉自己、同一人 24 小時一次、每天 10 次
//   ⑤ GM：非 GM 全部拒絕；開放設定（含 config_log 原因）、禁言＋移出、解除、踢出、清空房間、檢舉處理、總覽；每一步有 audit_log
//   ⑥ 權限：資料表與內部函式不開放給用戶端；未登入不能呼叫；更新檔和 schema.sql 一致、可重複執行；還原檔移除乾淨
import fs from 'node:fs'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args, cl = 'beta.200.1') => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
const KEY = 'APIt3stK3y9', SECRET = 'Zx9' + crypto.randomBytes(30).toString('base64url')
const dec = (t) => { const [h, b, s] = t.split('.'); return { h: JSON.parse(Buffer.from(h, 'base64url')), b: JSON.parse(Buffer.from(b, 'base64url')), s, signed: h + '.' + b } }
const sig = (signed, secret = SECRET) => crypto.createHmac('sha256', secret).update(signed).digest('base64url')
const reqs = async () => (await db.query(`select id, url, body, headers from net.reqs order by id`)).rows
const lastReq = async () => (await db.query(`select id, url, body, headers, tmo from net.reqs order by id desc limit 1`)).rows[0]
const respond = (id, code, body) => db.query(`insert into net._http_response (id, status_code, content, timed_out, error_msg) values ($1, $2, $3, false, null)`, [id, code, typeof body === 'string' ? body : JSON.stringify(body)])
const ageTok = (u, s) => db.query(`update public.voice_ids set last_tok = last_tok - make_interval(secs => $2) where user_id = $1`, [u, s])

// ── 準備：一般玩家、測試玩家、GM、沒取名字的測試玩家、停權玩家
const P = await user('v-player@example.com'), T = await user('v-tester@example.com'), T2 = await user('v-tester2@example.com'), G = await user('v-gm@example.com'), N = await user('v-noname@example.com'), B = await user('v-banned@example.com')
for (const u of [P, T, T2, G, N, B]) await call(u, 'account_bootstrap', {})
for (const [u, nm] of [[P, '路人甲'], [T, '語音騎士'], [T2, '聆聽法師'], [G, '巡守者'], [B, '壞人']]) { const r = await call(u, 'claim_name', { p_name: nm }); if (!r || r.ok === false) console.log('claim_name', nm, r) }
await db.query(`update public.profiles set role = 'tester' where id = any($1)`, [[T, T2, N, B]])
await db.query(`update public.profiles set role = 'gm' where id = $1`, [G])

// ── ② 金鑰還沒設定
{
    let r = await call(T, 'voice_status', {}); ok(r.ok === false && r.reason === 'nokey', '還沒設定 LiveKit 金鑰：狀態回 nokey（不會出錯）', r)
    r = await call(T, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'nokey', '還沒設定金鑰：拿不到憑證', r)
    ok(+(await q1(`select count(*) c from public.voice_ids`)).c === 0, '拿不到憑證時不建立語音代號')
}
// 假的 Vault 與 pg_net（正式環境是 Supabase 內建的；函式用動態 SQL 呼叫，所以建完就能用）
await db.exec(`
    create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text, created_at timestamptz not null default now());
    create schema net;
    create table net.reqs (id bigint generated always as identity primary key, url text, body jsonb, headers jsonb, tmo integer);
    create table net._http_response (id bigint primary key, status_code integer, content text, timed_out boolean, error_msg text, created timestamptz not null default now());
    create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000) returns bigint
        language sql as $$ insert into net.reqs (url, body, headers, tmo) values (url, body, headers, timeout_milliseconds) returning id $$;
`)
await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('livekit_keys', $1)`, [`  ${KEY}: "${SECRET}"\n`])
ok((await q1(`select (public._voice_key())[1] k, (public._voice_key())[2] s`)).k === KEY && (await q1(`select (public._voice_key())[2] s`)).s === SECRET, '讀得懂 livekit.yaml 的 keys 那一行（前後空白、引號不影響）')

// ── ② 開放與資格
{
    let r = await call(null, 'voice_status', {}); ok(r._err, '沒登入不能查語音狀態', r)
    r = await call(null, 'voice_token', { p_room: 'tavern' }); ok(r._err, '沒登入拿不到憑證', r)
    r = await call(P, 'voice_status', {}); ok(r.ok === false && r.reason === 'off', 'Beta 只開放測試玩家：一般玩家看到 off', r)
    r = await call(P, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'off', '一般玩家拿不到 Beta 的憑證', r)
    r = await call(T, 'voice_token', { p_room: 'tavern' }, 'prod.200.1'); ok(r.ok === false && r.reason === 'off', '正式站預設關閉：測試玩家在正式站也拿不到', r)
    r = await call(T, 'voice_token', { p_room: 'tavern' }, null); ok(r.ok === false && r.reason === 'off', '沒有用戶端標頭＝正式站（關閉）', r)
    r = await call(N, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'noname', '還沒取角色名稱不能進語音', r)
    for (const room of ['raid', '../tavern', 'Tavern', '', null]) { r = await call(T, 'voice_token', { p_room: room }); ok(r.ok === false && r.reason === 'room', `不存在／格式不對的房間（${JSON.stringify(room)}）被拒絕`, r) }
    r = await call(T, 'voice_token', { p_room: 'tavern', p_name: '冒充GM' }); ok(r._err || (r.ok === false), '不能自己帶名字或其他參數（函式只收房間代號）', r)
    await db.query(`update public.profiles set banned = true where id = $1`, [B])
    r = await call(B, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'banned', '帳號停權拿不到憑證', r)
    r = await call(B, 'voice_status', {}); ok(r.ok === false && r.reason === 'banned', '帳號停權看不到語音狀態', r)
}
// ── ① 憑證
let tokT, vidT
{
    const t0 = Math.floor(Date.now() / 1000)
    const r = await call(T, 'voice_token', { p_room: 'tavern' })
    ok(r.ok === true && r.url === 'wss://voice.oldland.tw' && r.room === 'beta-tavern' && /^v[0-9a-f]{15}$/.test(r.vid) && r.name === '語音騎士' && r.ttl === 180, '測試玩家在 Beta 拿到憑證：房間 beta-tavern、名字是角色名稱', r && { ...r, token: undefined })
    tokT = r.token; vidT = r.vid
    const j = dec(tokT)
    ok(j.h.alg === 'HS256' && j.h.typ === 'JWT', 'JWT 標頭 HS256')
    ok(j.s === sig(j.signed), 'HMAC-SHA256 簽章和 Node crypto 逐位元相同（LiveKit 驗得過）')
    ok(j.s !== sig(j.signed, SECRET + 'x'), '換一個密鑰簽章就不一樣')
    const b = j.b, v = b.video || {}
    ok(b.iss === KEY && b.sub === r.vid && b.name === '語音騎士' && b.sub !== T && !JSON.stringify(b).includes(T), '身分是語音代號（不含帳號 id），iss 是 API 金鑰', b)
    ok(b.exp - b.nbf === 190 && Math.abs(b.nbf + 10 - t0) <= 5, '有效期限 180 秒（nbf 提前 10 秒容許時鐘誤差）', [b.nbf, b.exp, t0])
    ok(v.room === 'beta-tavern' && v.roomJoin === true && v.canPublish === true && v.canSubscribe === true, '只能進 beta-tavern，可以說話、收聽', v)
    ok(v.canPublishData === false && JSON.stringify(v.canPublishSources) === '["microphone"]' && v.canUpdateOwnMetadata === false, '只能發布麥克風：不能開鏡頭、分享螢幕、送資料訊息、改自己的名字', v)
    ok(!v.roomAdmin && !v.roomCreate && !v.roomList && !v.roomRecord && !v.ingressAdmin && !v.hidden && !v.recorder, '沒有任何管理、錄音或隱身權限', v)
    ok(JSON.parse(b.metadata).g === 0, 'metadata 只有「是不是 GM」（0）', b.metadata)
    if (process.env.LK_SDK) {
        const { TokenVerifier } = await import(pathToFileURL(process.env.LK_SDK).href)
        const g = await new TokenVerifier(KEY, SECRET).verify(tokT)
        ok(g.sub === r.vid && g.name === '語音騎士' && g.video.room === 'beta-tavern' && g.video.canPublishSources.join() === 'microphone', 'LiveKit 官方 SDK（TokenVerifier）驗證通過，權限讀起來一樣', g)
        let bad = false; try { await new TokenVerifier(KEY, SECRET + 'x').verify(tokT) } catch (_) { bad = true }
        ok(bad, 'LiveKit 官方 SDK 用錯的密鑰驗證會失敗')
    }
    const g = await call(G, 'voice_token', { p_room: 'tavern' }); ok(g.ok === true && JSON.parse(dec(g.token).b.metadata).g === 1 && g.room === 'beta-tavern', 'GM 的憑證 metadata g = 1（GM 標記由伺服器決定）', g && g.room)
    const vid2 = (await q1(`select vid from public.voice_ids where user_id = $1`, [T])).vid
    await ageTok(T, 5); const r2 = await call(T, 'voice_token', { p_room: 'tavern' }); ok(r2.ok === true && r2.vid === vid2 && r2.vid === vidT, '同一個帳號每次拿到同一個語音代號（重複連線時 LiveKit 會擠掉舊的）', r2 && r2.vid)
}
// ── ② 限速
{
    let r = await call(T, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'slow' && r.sec >= 1 && r.sec <= 3, '3 秒內再要一次：slow，告訴用戶端幾秒後再試', r)
    await db.query(`update public.voice_ids set hr_at = now() - interval '10 minutes', hr_n = 40 where user_id = $1`, [T]); await ageTok(T, 5)
    r = await call(T, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'many', '一小時最多 40 次：many', r)
    await db.query(`update public.voice_ids set hr_at = now() - interval '61 minutes' where user_id = $1`, [T])
    r = await call(T, 'voice_token', { p_room: 'tavern' }); ok(r.ok === true, '過了一小時重新計算', r && r.ok)
    ok((await q1(`select hr_n from public.voice_ids where user_id = $1`, [T])).hr_n === 1, '新的一小時從 1 開始算')
}
// ── ② 語音禁言（GM）
{
    let r = await call(T, 'gm_voice_ban', { p_uid: T2, p_hours: 2, p_reason: 'x' }); ok(r._err === 403, '非 GM 不能禁言', r)
    const before = (await reqs()).length
    r = await call(G, 'gm_voice_ban', { p_uid: T2, p_hours: 2, p_reason: '語音辱罵' }); ok(r.ok === true, 'GM 禁言 2 小時', r)
    const rq = (await reqs()).slice(before)
    ok(rq.length === 0 && r.kick === 0, '對方從來沒進過語音（沒有語音代號）：不必送移出請求', rq.map((x) => x.body))
    r = await call(T2, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'vban' && r.until > Date.now() + 7000e3, '禁言中拿不到憑證，回傳到期時間', r)
    r = await call(T2, 'voice_status', {}); ok(r.ok === true && r.ban > Date.now(), '禁言中仍看得到人數，狀態裡有禁言到期時間', r && r.ban)
    r = await call(G, 'gm_voice_ban', { p_uid: T2, p_hours: -1, p_reason: '屢犯' }); r = await call(T2, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'vban' && r.until === -1, '永久禁言：until = -1', r)
    r = await call(G, 'gm_voice_ban', { p_uid: T2, p_hours: 0, p_reason: '申訴成立' }); ok(r.ok === true, 'GM 解除禁言', r)
    r = await call(T2, 'voice_token', { p_room: 'tavern' }); ok(r.ok === true, '解除後可以進房', r && r.reason)
    await db.query(`insert into public.voice_bans (user_id, until, reason) values ($1, now() - interval '1 minute', 'old') on conflict (user_id) do update set until = excluded.until`, [P])
    ok((await q1(`select public._voice_ban($1) b`, [P])).b === null, '過期的禁言不算')
    for (const [h, rs] of [[2, ''], [9000, 'x'], [-2, 'x'], [2, null]]) { r = await call(G, 'gm_voice_ban', { p_uid: T2, p_hours: h, p_reason: rs }); ok(r.ok === false && r.reason === 'bad', `禁言參數不對（${h}、${JSON.stringify(rs)}）被拒絕`, r) }
    const al = (await db.query(`select action, detail from public.audit_log where action in ('voice_ban', 'voice_unban') order by id`)).rows
    ok(al.length === 3 && al[0].detail.reason === '語音辱罵' && al[2].action === 'voice_unban' && al[2].detail.from.until === null, '禁言、改永久、解除都有 audit_log（含原因與先前狀態）', al.map((a) => a.action))
}
// ── ③ 人數與成员
{
    await db.query(`delete from net.reqs where id > 0`); await db.query(`delete from public.voice_rooms where env <> ''`)
    let r = await call(T, 'voice_status', {})
    ok(r.ok === true && r.url === 'wss://voice.oldland.tw' && r.rooms.length === 1 && r.rooms[0].k === 'tavern' && r.rooms[0].name === '冒險者酒館' && r.rooms[0].max === 20 && r.rooms[0].n === 0 && r.rooms[0].rq === true, '第一次查詢：回傳快取（0 人）並送出查詢（rq）', r)
    let q = await lastReq()
    ok(q && q.url === 'https://voice.oldland.tw/twirp/livekit.RoomService/ListParticipants' && q.body.room === 'beta-tavern' && q.tmo === 4000, '向 LiveKit 查詢 beta-tavern 的成員（4 秒逾時）', q && { url: q.url, body: q.body, tmo: q.tmo })
    const aj = dec(q.headers.Authorization.replace('Bearer ', ''))
    ok(aj.s === sig(aj.signed) && JSON.stringify(aj.b.video) === JSON.stringify({ room: 'beta-tavern', roomAdmin: true }) && aj.b.exp - aj.b.nbf === 70 && aj.b.exp - Math.floor(Date.now() / 1000) <= 61 && q.headers['Content-Type'] === 'application/json', '查名單的管理憑證：簽章正確、只有 beta-tavern 的 roomAdmin（沒有 roomList／roomCreate）、60 秒到期', aj.b)
    r = await call(T, 'voice_status', {}); ok((await reqs()).length === 1 && r.rooms[0].rq === true, '回應還沒到：不重複送查詢', r.rooms[0])
    const vT2 = (await q1(`select vid from public.voice_ids where user_id = $1`, [T2])).vid, vG = (await q1(`select vid from public.voice_ids where user_id = $1`, [G])).vid
    await db.query(`update public.profiles set banned = false where id = $1`, [B]); await ageTok(B, 0)
    const rb = await call(B, 'voice_token', { p_room: 'tavern' }); const vB = rb.vid
    await db.query(`update public.profiles set banned = true where id = $1`, [B])
    await respond(q.id, 200, { participants: [
        { sid: 'PA_1', identity: vidT, name: '語音騎士', state: 'ACTIVE', tracks: [{ sid: 'TR_1', type: 'AUDIO', source: 'MICROPHONE', muted: false }] },
        { sid: 'PA_2', identity: vT2, name: '聆聽法師', state: 'ACTIVE', tracks: [{ sid: 'TR_2', source: 'MICROPHONE', muted: true }] },
        { sid: 'PA_3', identity: vG, name: '巡守者', state: 'ACTIVE' },
        { sid: 'PA_4', identity: vB, name: '壞人', state: 'ACTIVE', tracks: [{ sid: 'TR_4', source: 'MICROPHONE' }] },
    ] })
    r = await call(T, 'voice_status', { p_fresh: true })
    ok(!(await q1(`select 1 x from net._http_response where id = $1`, [q.id])), 'LiveKit 的回應（房內名單）讀完就從 pg_net 刪掉，不留 6 小時')
    const room = r.rooms[0]
    ok(room.n === 3 && room.ps.length === 3, '回應到了：3 人（停權的人不算）', room)
    ok(JSON.stringify(room.ps) === JSON.stringify([['語音騎士', 0, 1], ['聆聽法師', 0, 0], ['巡守者', 1, 0]]), '成員：名字、GM 標記、麥克風（開／靜音／沒有麥克風）正確，不含語音代號', room.ps)
    const kick = (await reqs()).find((x) => /RemoveParticipant/.test(x.url) && x.body.identity === vB)
    ok(kick && kick.body.room === 'beta-tavern', '發現停權的人還在房間：請 LiveKit 移出', kick && kick.body)
    const kj = dec(kick.headers.Authorization.replace('Bearer ', '')).b
    ok(JSON.stringify(kj.video) === JSON.stringify({ room: 'beta-tavern', roomAdmin: true }) && kj.exp - kj.nbf === 70, '移出用的管理憑證：只管這一個房間、60 秒', kj)
    const n0 = (await reqs()).length
    r = await call(T, 'voice_status', {}); ok((await reqs()).length === n0, '10 秒內再查：用快取，不送新的查詢（節流）')
    await db.query(`update public.voice_rooms set at = at - interval '3 seconds' where env = 'beta'`)
    r = await call(T, 'voice_status', {}); ok((await reqs()).length === n0, '一般查詢：快取 3 秒還不舊')
    r = await call(T, 'voice_status', { p_fresh: true }); ok((await reqs()).length === n0 + 1, '收到「有人進出」的提示（fresh）：超過 2 秒就重新查詢')
    q = await lastReq(); await respond(q.id, 500, '{"code":"internal","msg":"boom"}')
    r = await call(T, 'voice_status', {}); ok(r.rooms[0].n === 3, 'LiveKit 回錯誤：保留原本的快取', r.rooms[0])
    ok(/^500 /.test((await q1(`select err from public.voice_rooms where env = 'beta' and room = 'tavern'`)).err), '錯誤原因記在 voice_rooms.err（GM 看得到）')
    { const nE = (await reqs()).length; await db.query(`update public.voice_rooms set at = at - interval '1 minute' where env = 'beta'`)
      for (let i = 0; i < 5; i++) await call(T, 'voice_status', { p_fresh: true })
      ok((await reqs()).length === nE, '上一次查詢失敗：30 秒內不再向語音伺服器查詢（異常時不會被玩家的查詢灌爆）', (await reqs()).length - nE)
      await db.query(`update public.voice_rooms set rq_at = now() - interval '31 seconds' where env = 'beta'`); await call(T, 'voice_status', {})
      ok((await reqs()).length === nE + 1, '失敗 30 秒後再試一次') }
    await db.query(`update public.voice_rooms set at = at - interval '1 minute' where env = 'beta'`)
    r = await call(T, 'voice_status', {}); q = await lastReq(); await respond(q.id, 404, '{"code":"not_found","msg":"requested room does not exist"}')
    r = await call(T, 'voice_status', {}); ok(r.rooms[0].n === 0 && r.rooms[0].ps.length === 0, 'LiveKit 說房間不存在：0 人', r.rooms[0])
    // 正式站和 Beta 的快取分開
    ok(!(await q1(`select 1 x from public.voice_rooms where env = 'prod' and room = 'tavern' and n > 0`)), '正式站的快取不受 Beta 影響')
    // 等待太久（8 秒）沒回應：重新送
    await db.query(`update public.voice_rooms set at = now() - interval '1 minute' where env = 'beta'`); r = await call(T, 'voice_status', {}); const n1 = (await reqs()).length
    await db.query(`update public.voice_rooms set rq_at = now() - interval '9 seconds' where env = 'beta'`); r = await call(T, 'voice_status', {}); ok((await reqs()).length === n1 + 1, '請求 8 秒沒有回應：重新送一次')
}
// ── ② 客滿
{
    const full = Array.from({ length: 20 }, (_, i) => [`v${String(i).padStart(15, '0')}`, '玩家' + i, 0, 0])
    await db.query(`update public.voice_rooms set n = 20, ps = $1, at = now(), rq = null where env = 'beta' and room = 'tavern'`, [JSON.stringify(full)])
    await ageTok(T2, 10); let r = await call(T2, 'voice_token', { p_room: 'tavern' }); ok(r.ok === false && r.reason === 'full' && r.max === 20, '20 人客滿：拿不到憑證', r)
    full[0][0] = (await q1(`select vid from public.voice_ids where user_id = $1`, [T2])).vid
    await db.query(`update public.voice_rooms set ps = $1 where env = 'beta' and room = 'tavern'`, [JSON.stringify(full)])
    r = await call(T2, 'voice_token', { p_room: 'tavern' }); ok(r.ok === true, '自己已經在房間裡（斷線重連）：客滿也拿得到', r && r.reason)
    await db.query(`update public.voice_rooms set at = now() - interval '31 seconds' where env = 'beta' and room = 'tavern'`); await ageTok(G, 10)
    r = await call(G, 'voice_token', { p_room: 'tavern' }); ok(r.ok === true, '客滿資訊超過 30 秒：不擋（交給 LiveKit 的房間上限）', r && r.reason)
    await db.query(`update public.voice_rooms set n = 0, ps = '[]', at = now() where env = 'beta' and room = 'tavern'`)
}
// ── ④ 檢舉
{
    const vT2 = (await q1(`select vid from public.voice_ids where user_id = $1`, [T2])).vid, vG = (await q1(`select vid from public.voice_ids where user_id = $1`, [G])).vid
    let r = await call(null, 'voice_report', { p_vid: vT2, p_reason: 'abuse', p_note: '' }); ok(r._err, '沒登入不能檢舉', r)
    r = await call(T, 'voice_report', { p_vid: vT2, p_reason: 'hack', p_note: '' }); ok(r.ok === false && r.reason === 'bad', '原因不在清單內被拒絕', r)
    r = await call(T, 'voice_report', { p_vid: vT2, p_reason: 'abuse', p_note: 'x'.repeat(201) }); ok(r.ok === false && r.reason === 'bad', '說明超過 200 字被拒絕', r)
    r = await call(T, 'voice_report', { p_vid: vidT, p_reason: 'abuse', p_note: '' }); ok(r.ok === false && r.reason === 'self', '不能檢舉自己', r)
    r = await call(T, 'voice_report', { p_vid: 'v000000000000999', p_reason: 'abuse', p_note: '' }); ok(r.ok === false && r.reason === 'gone', '不存在的代號：gone', r)
    r = await call(P, 'voice_report', { p_vid: vT2, p_reason: 'abuse', p_note: '' }); ok(r.ok === false && r.reason === 'gone', '沒進過語音的人不能檢舉（不在同一個房間）', r)
    await db.query(`update public.voice_ids set room = 'prod-tavern' where user_id = $1`, [G])
    r = await call(T, 'voice_report', { p_vid: vG, p_reason: 'abuse', p_note: '' }); ok(r.ok === false && r.reason === 'gone', '不在同一個房間的人不能檢舉', r)
    await db.query(`update public.voice_ids set room = 'beta-tavern' where user_id = $1`, [G])
    r = await call(T, 'voice_report', { p_vid: vT2, p_reason: 'harass', p_note: '  一直  罵人 ' }); ok(r.ok === true, '檢舉同一個房間裡的人', r)
    const rep = await q1(`select * from public.voice_reports order by id desc limit 1`)
    ok(rep.reporter === T && rep.target === T2 && rep.r_name === '語音騎士' && rep.t_name === '聆聽法師' && rep.note === '一直 罵人' && rep.env === 'beta' && rep.room === 'beta-tavern' && rep.state === 'open', '檢舉紀錄：雙方、名字、站別、房間、原因、整理過空白的說明', rep)
    r = await call(T, 'voice_report', { p_vid: vT2, p_reason: 'spam', p_note: '' }); ok(r.ok === false && r.reason === 'dup', '同一個人 24 小時內只能檢舉一次', r)
    await db.query(`update public.voice_ids set last_tok = now() - interval '3 hours' where user_id = $1`, [G])
    r = await call(T, 'voice_report', { p_vid: vG, p_reason: 'abuse', p_note: '' }); ok(r.ok === false && r.reason === 'gone', '對方 2 小時內沒進過語音：不能檢舉', r)
    await db.query(`update public.voice_ids set last_tok = now() where user_id = $1`, [G])
    // 每天 10 次
    const others = []; for (let i = 0; i < 10; i++) { const u = await user(`v-x${i}@example.com`); await call(u, 'account_bootstrap', {}); await db.query(`update public.profiles set name = $2 where id = $1`, [u, '路人' + i]); await db.query(`insert into public.voice_ids (user_id, vid, last_tok, room) values ($1, $2, now(), 'beta-tavern')`, [u, 'v' + crypto.randomBytes(8).toString('hex').slice(0, 15)]); others.push(u) }
    const vids = (await db.query(`select vid from public.voice_ids where user_id = any($1)`, [others])).rows.map((x) => x.vid)
    for (let i = 0; i < 9; i++) r = await call(T, 'voice_report', { p_vid: vids[i], p_reason: 'noise', p_note: '' })
    ok(r.ok === true, '第 10 次檢舉成功', r)
    r = await call(T, 'voice_report', { p_vid: vids[9], p_reason: 'noise', p_note: '' }); ok(r.ok === false && r.reason === 'many', '每天最多 10 次', r)
}
// ── ⑤ GM 其他
{
    for (const [fn, a] of [['gm_voice_list', {}], ['gm_voice_kick', { p_uid: T2, p_reason: 'x' }], ['gm_voice_close', { p_env: 'beta', p_room: 'tavern', p_reason: 'x' }], ['gm_voice_set', { p_site: 'prod', p_mode: 'all', p_reason: 'x' }], ['gm_voice_report_set', { p_id: 1, p_state: 'done', p_note: '' }]]) {
        const r = await call(T, fn, a); ok(r._err === 403, `測試玩家不能呼叫 ${fn}`, r)
    }
    let r = await call(G, 'gm_voice_list', {})
    ok(r.ok === true && r.key === true && r.net === true && r.on.prod === 'off' && r.on.beta === 'tester' && r.rooms.length === 2 && r.reports.length >= 10 && Array.isArray(r.bans), 'GM 總覽：金鑰／pg_net 就緒、開放設定、兩站房間、檢舉、禁言名單', r && { key: r.key, net: r.net, on: r.on, rooms: r.rooms.length, reports: r.reports.length })
    ok(!JSON.stringify(r).includes(SECRET) && !JSON.stringify(r).includes(KEY), 'GM 總覽不含任何金鑰內容')
    const rp = r.reports.find((x) => x.target === T2); ok(rp && rp.n7 === 1 && rp.r_name === '語音騎士', '檢舉附上對方 7 天內被檢舉次數', rp)
    r = await call(G, 'gm_voice_report_set', { p_id: rp.id, p_state: 'done', p_note: '已口頭警告' }); ok(r.ok === true, 'GM 處理檢舉', r)
    ok((await q1(`select state, gm_note, by_uid from public.voice_reports where id = $1`, [rp.id])).state === 'done', '檢舉狀態改為已處理')
    r = await call(G, 'gm_voice_report_set', { p_id: 999999, p_state: 'done', p_note: '' }); ok(r.ok === false && r.reason === 'gone', '不存在的檢舉', r)
    const n0 = (await reqs()).length
    r = await call(G, 'gm_voice_kick', { p_uid: T2, p_reason: '掛機開麥' }); ok(r.ok === true && r.n === 2, 'GM 踢出：兩站房間各送一次移出', r)
    r = await call(G, 'gm_voice_close', { p_env: 'beta', p_room: 'tavern', p_reason: '' }); ok(r.ok === false && r.reason === 'bad', '清空房間必填原因', r)
    r = await call(G, 'gm_voice_close', { p_env: 'beta', p_room: 'tavern', p_reason: '緊急停用測試' }); ok(r.ok === true, 'GM 清空房間', r)
    const q = await lastReq(); ok(/DeleteRoom$/.test(q.url) && q.body.room === 'beta-tavern' && (await reqs()).length === n0 + 3, '送出 DeleteRoom（beta-tavern）', q)
    const dj = dec(q.headers.Authorization.replace('Bearer ', '')).b
    ok(JSON.stringify(dj.video) === JSON.stringify({ roomCreate: true }) && dj.exp - dj.nbf === 70, '關房用的管理憑證：只有 roomCreate（LiveKit 的 DeleteRoom 規定）、60 秒', dj)
    ok(await q1(`select public._voice_api('ListRooms', 'beta-tavern', '{}'::jsonb) is null as x`).then((x) => x.x) && await q1(`select public._voice_api('ListParticipants', 'other-room', '{}'::jsonb) is null as x`).then((x) => x.x), '管理請求只允許三種呼叫（查名單／移出／關房）與本遊戲的房名')
    r = await call(G, 'gm_voice_set', { p_site: 'prod', p_mode: 'everyone', p_reason: 'x' }); ok(r.ok === false && r.reason === 'bad', '開放設定只能 off／tester／all', r)
    r = await call(G, 'gm_voice_set', { p_site: 'beta', p_mode: 'all', p_reason: '' }); ok(r.ok === false && r.reason === 'bad', '開放設定必填原因', r)
    r = await call(G, 'gm_voice_set', { p_site: 'beta', p_mode: 'all', p_reason: '開放 Beta 全體測試' }); ok(r.ok === true && r.on.beta === 'all' && r.on.prod === 'off', 'GM 把 Beta 改成全體開放（正式站不變）', r)
    r = await call(P, 'voice_status', {}); ok(r.ok === true, '一般玩家在 Beta 看得到語音了', r && r.reason)
    r = await call(P, 'voice_status', {}, 'prod.200.1'); ok(r.ok === false && r.reason === 'off', '一般玩家在正式站仍然關閉', r)
    const cl = await q1(`select * from public.config_log where k = 'voice' order by id desc limit 1`)
    ok(cl && cl.reason === '開放 Beta 全體測試' && cl.actor_kind === 'gm' && cl.actor === G && cl.site === 'beta', '設定變更記在 config_log（原因、操作者類別）', cl)
    r = await call(G, 'gm_voice_set', { p_site: 'beta', p_mode: 'tester', p_reason: '恢復' })
    const acts = (await db.query(`select action, count(*)::int c from public.audit_log where action like '%voice%' group by 1`)).rows.reduce((o, x) => (o[x.action] = x.c, o), {})
    ok(acts.voice_kick === 1 && acts.voice_close === 1 && acts.gm_voice_set === 2 && acts.voice_report_set === 1 && acts.voice_ban === 2 && acts.voice_unban === 1, 'GM 每個操作都有 audit_log', acts)
}
// ── 禁言守門（正式環境由 pg_cron 每 15 秒呼叫；不靠玩家觸發）
{
    ok((await q1(`select to_regprocedure('public.gm_voice_test_tokens(text, integer)') is null as x`)).x, '壓測用的 GM 測試憑證函式已移除')
    await db.query(`delete from public.audit_log where action in ('voice_ban', 'set_banned')`)
    await db.query(`update public.voice_rooms set rq = null, rq_at = null, err = null, at = now() - interval '1 minute'`)
    let n0 = (await reqs()).length
    ok((await q1(`select public._voice_guard() as n`)).n === 0 && (await reqs()).length === n0, '沒有最近的禁言或停權：守門不做事，也不向 LiveKit 送請求')
    const v2 = (await q1(`select vid from public.voice_ids where user_id = $1`, [T2])).vid
    await db.query(`insert into public.voice_bans (user_id, until, reason, by_uid, at) values ($1, now() + interval '1 hour', '守門測試', $2, now()) on conflict (user_id) do update set until = excluded.until`, [T2, G])
    await db.query(`insert into public.audit_log (actor, action, target, detail) values ($1, 'voice_ban', $2, '{}')`, [G, T2])
    ok((await q1(`select public._voice_guard() as n`)).n === 2, '最近有禁言：兩站的房間各查一次名單')
    const lq = (await reqs()).slice(n0).filter((q) => /ListParticipants$/.test(q.url)); ok(lq.length === 2, '送出兩個 ListParticipants', lq.length)
    const bq = lq.find((q) => q.body.room === 'beta-tavern')
    await respond(bq.id, 200, { participants: [{ identity: v2, name: '語音騎士', tracks: [] }] })
    await db.query(`update public.voice_rooms set rq_at = now() - interval '20 seconds' where rq is not null`) // 下一次（15 秒後）
    n0 = (await reqs()).length; await q1(`select public._voice_guard() as n`)
    const rm = (await reqs()).slice(n0).find((q) => /RemoveParticipant$/.test(q.url))
    ok(rm && rm.body.identity === v2 && rm.body.room === 'beta-tavern', '用禁言前的憑證連回來的人，下一次守門就被移出', rm && rm.body)
    await db.query(`update public.audit_log set at = now() - interval '9 minutes' where action = 'voice_ban'`)
    ok((await q1(`select public._voice_guard() as n`)).n === 2, '禁言 9 分鐘後仍在守門（LiveKit 換發的憑證有 10 分鐘）')
    await db.query(`update public.audit_log set at = now() - interval '12 minutes' where action = 'voice_ban'`)
    n0 = (await reqs()).length
    ok((await q1(`select public._voice_guard() as n`)).n === 0 && (await reqs()).length === n0, '禁言超過 11 分鐘：舊憑證（含 LiveKit 換發的）都失效了，守門停止')
    await db.query(`insert into public.audit_log (actor, action, target, detail) values ($1, 'set_banned', $2, '{"banned": false}')`, [G, T2])
    ok((await q1(`select public._voice_guard() as n`)).n === 0, '解除帳號停權不會啟動守門')
    await db.query(`insert into public.audit_log (actor, action, target, detail) values ($1, 'set_banned', $2, '{"banned": true}')`, [G, T2])
    ok((await q1(`select public._voice_guard() as n`)).n === 2, '帳號停權後也會查名單（停權的人一併移出語音）')
    await db.query(`delete from public.voice_bans where user_id = $1`, [T2]); await db.query(`delete from public.audit_log where action = 'set_banned'`)
}
// ── 金鑰格式不對、Vault 換掉
{
    await db.query(`update vault.decrypted_secrets set decrypted_secret = 'not a key' where name = 'livekit_keys'`)
    let r = await call(T, 'voice_status', {}); ok(r.ok === false && r.reason === 'nokey', '金鑰格式不對：當成沒設定（nokey），不會簽出壞憑證', r)
    await db.query(`update vault.decrypted_secrets set decrypted_secret = $1 where name = 'livekit_keys'`, [`${KEY}: ${SECRET}`])
    r = await call(T, 'voice_status', {}); ok(r.ok === true, '金鑰修正後恢復', r && r.reason)
    // 另一種存法：livekit_keys 只放密鑰、livekit_api_key 放 API 金鑰
    await db.query(`update vault.decrypted_secrets set decrypted_secret = $1 where name = 'livekit_keys'`, [SECRET + '\n'])
    r = await call(T, 'voice_status', {}); ok(r.ok === false && r.reason === 'nokey', '只放密鑰、沒有 API 金鑰：nokey', r)
    await db.query(`insert into vault.decrypted_secrets (name, decrypted_secret) values ('livekit_api_key', $1)`, [` ${KEY} `])
    const kk = await q1(`select (public._voice_key())[1] k, (public._voice_key())[2] s`)
    ok(kk.k === KEY && kk.s === SECRET, '密鑰＋另外的 livekit_api_key：讀得懂')
    r = await call(T, 'voice_status', {}); ok(r.ok === true, '分開存也能用', r && r.reason)
    await db.query(`delete from vault.decrypted_secrets where name = 'livekit_api_key'`)
    await db.query(`update vault.decrypted_secrets set decrypted_secret = $1 where name = 'livekit_keys'`, [`${KEY}: ${SECRET}`])
}
// ── ⑥ 權限
{
    const p = async (sql) => (await q1(`select ${sql} as p`)).p
    for (const t of ['voice_ids', 'voice_bans', 'voice_reports', 'voice_rooms']) {
        ok(!(await p(`has_table_privilege('anon', 'public.${t}', 'select')`)) && !(await p(`has_table_privilege('authenticated', 'public.${t}', 'select')`)) && !(await p(`has_table_privilege('authenticated', 'public.${t}', 'insert')`)) && !(await p(`has_table_privilege('authenticated', 'public.${t}', 'update')`)), `用戶端不能直接讀寫 ${t}`)
        ok((await q1(`select relrowsecurity r from pg_class where oid = 'public.${t}'::regclass`)).r === true, `${t} 開啟 RLS`)
    }
    const internal = ['_b64u(bytea)', '_hmac256(bytea, bytea)', '_jwt_hs256(jsonb, text)', '_voice_key()', '_voice_cfg()', '_voice_env()', '_voice_on(text, jsonb)', '_voice_can(uuid, text, jsonb)', '_voice_ban(uuid)', '_voice_api(text, text, jsonb)', '_voice_kick(uuid)', '_voice_guard()', '_voice_sync(text, text, numeric)']
    const open = []; for (const f of internal) for (const role of ['anon', 'authenticated']) if (await p(`has_function_privilege('${role}', 'public.${f}', 'execute')`)) open.push(role + ':' + f)
    ok(!open.length, `${internal.length} 個內部函式（含讀金鑰、簽章、對 LiveKit 送管理請求）都不開放給用戶端`, open)
    const pub = ['voice_status(boolean)', 'voice_token(text)', 'voice_report(text, text, text)', 'gm_voice_list()', 'gm_voice_ban(uuid, integer, text)', 'gm_voice_kick(uuid, text)', 'gm_voice_close(text, text, text)', 'gm_voice_set(text, text, text)', 'gm_voice_report_set(bigint, text, text)']
    const anonOpen = []; for (const f of pub) if (await p(`has_function_privilege('anon', 'public.${f}', 'execute')`)) anonOpen.push(f)
    ok(!anonOpen.length, '未登入（anon）不能呼叫任何語音函式', anonOpen)
    const r = await rpc(T, '_voice_key', {}, 'beta.200.1'); ok(r.status === 404, '用戶端呼叫不到讀金鑰的函式', r.status)
    const defs = (await db.query(`select p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like '%voice%' or p.proname in ('_b64u', '_hmac256', '_jwt_hs256'))`)).rows
    ok(defs.length === 22 && defs.every((d) => (d.proconfig || []).some((c) => c === 'search_path=""' || c === 'search_path=')), '22 個函式都固定 search_path（security definer 的安全設定）', defs.filter((d) => !(d.proconfig || []).length).map((d) => d.proname))
}
// ── ⑥ 更新檔與還原檔
{
    const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'), patch0 = fs.readFileSync(new URL('../supabase/patch-voice.sql', import.meta.url), 'utf8')
    // 2026-12-14：社群安全（patch-social.sql）改了語音段落裡的 voice_report、gm_voice_list，並新增 voice_reports 的欄位——
    //   正式資料庫的順序是 patch-voice.sql → patch-social.sql，所以「更新檔」＝兩個依序執行（social 引用語音的資料表，必須在語音之後）
    //   2026-12-14 v1.18.2：停機維護（patch-maint.sql）改了 voice_status、voice_token（語音暫停）——接在最後
    const social = fs.readFileSync(new URL('../supabase/patch-social.sql', import.meta.url), 'utf8'), maint = fs.readFileSync(new URL('../supabase/patch-maint.sql', import.meta.url), 'utf8'), sec1183 = fs.readFileSync(new URL('../supabase/patch-1183.sql', import.meta.url), 'utf8'), patchOld = patch0 + '\n' + social + '\n' + maint + '\n' + sec1183, patch = patchOld + '\n' + fs.readFileSync(new URL('../supabase/patch-opsdata.sql', import.meta.url), 'utf8') // v1.18.3 安全稽核改了 spec_join 等函式，也接在最後；營運數據接口 v1（patch-opsdata.sql）改了 account_bootstrap，再接在後面（只用在現在的資料庫；下面「舊版資料庫」是截掉語音段落以後的人造版本，沒有備份段落，維持原本的更新檔順序）
    const sec = schema.slice(schema.indexOf('-- @voice-begin'), schema.indexOf('-- @voice-end') + 13)
    const blocks = sec.split(/(?=\ncreate or replace function )/).map((b) => (b.startsWith('\ncreate') && b.includes('\nend $$;') ? b.slice(0, b.indexOf('\nend $$;') + 8) : b))
    ok(blocks.length > 20 && blocks.every((b) => patch0.includes(b) || social.includes(b.replace(/^\n/, '')) || maint.includes(b.replace(/^\n/, ''))), 'schema.sql 的語音段落：每一段都原樣出現在 patch-voice.sql 或之後的 patch-social.sql／patch-maint.sql（產生後沒有手改）', blocks.filter((b) => !patch0.includes(b) && !social.includes(b.replace(/^\n/, '')) && !maint.includes(b.replace(/^\n/, ''))).map((b) => b.slice(0, 80)))
    const defs = async () => (await q1(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.proname)) h, count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like '%voice%' or p.proname in ('_b64u', '_hmac256', '_jwt_hs256'))`))
    const all = async () => (await q1(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.proname, p.oid)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' and not (p.proname like '%voice%' or p.proname in ('_b64u', '_hmac256', '_jwt_hs256'))`)).h
    const rows = async () => (await q1(`select (select count(*) from public.voice_ids)::int + (select count(*) from public.voice_reports)::int * 1000 c, (select v::text from public.game_config where k = 'voice') v`))
    const d0 = await defs(), a0 = await all(), r0 = await rows()
    await db.exec(patch); await db.exec(patch)
    const d1 = await defs(), r1 = await rows()
    ok(d0.h === d1.h && d1.c === 22 && r0.c === r1.c && r0.v === r1.v, '更新檔可重複執行：22 個函式與 schema.sql 相同，資料與設定不變（不覆蓋 GM 改過的設定）', [d0, d1, r0.c, r1.c])
    ok(a0 === await all(), '更新檔不改動任何其他函式')
    // 舊版資料庫（沒有語音段落）＋更新檔 ＝ 新版
    const old = schema.slice(0, schema.indexOf('-- @voice-begin'))
    const { db: db2 } = await boot({ sql: [old, fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8')] })
    await db2.exec(patchOld); await db2.exec(patchOld)
    const d2 = (await db2.query(`select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.proname)) h, count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like '%voice%' or p.proname in ('_b64u', '_hmac256', '_jwt_hs256'))`)).rows[0]
    const cfg2 = (await db2.query(`select v from public.game_config where k = 'voice'`)).rows[0]
    ok(d2.h === d0.h && cfg2 && cfg2.v.on.prod === 'off' && cfg2.v.on.beta === 'tester', '舊版資料庫套兩次更新檔 ＝ 新版（正式站關閉、Beta 只開放測試玩家）', d2)
    const sav0 = (await q1(`select md5(coalesce((select string_agg(user_id::text || rev || data::text, '|' order by user_id) from public.saves), '')) h`)).h
    await db.exec(fs.readFileSync(new URL('../supabase/patch-voice-rollback.sql', import.meta.url), 'utf8'))
    ok((await defs()).c === 0 && (await q1(`select to_regclass('public.voice_ids') a, to_regclass('public.voice_rooms') b`)).a === null && !(await q1(`select 1 x from public.game_config where k = 'voice'`)) && a0 === await all(), '還原檔移除乾淨，其他函式不受影響')
    ok((await q1(`select md5(coalesce((select string_agg(user_id::text || rev || data::text, '|' order by user_id) from public.saves), '')) h`)).h === sav0, '還原不動任何玩家存檔')
    await db.exec(patch); ok((await defs()).c === 22, '還原後可以再套一次更新檔')
}
console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
