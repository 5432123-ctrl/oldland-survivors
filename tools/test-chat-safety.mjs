// 社群安全（對外封測前，2026-12-14 Beta）的自動測試：supabase/schema.sql 的 @social 段落（PGlite，真的 SQL）＋ src/social.js（Node 的 WebCrypto，真的簽章）。
//   node tools/test-chat-safety.mjs
// 驗證：
//   ① 金鑰登記：沒登入／停權／沒有名字／Beta 非測試玩家／格式錯誤／禁言／太頻繁／大廳代號被別人用 → 拒絕；名字、GM、站別、語音代號全部由伺服器決定
//   ② 金鑰查詢：只看同一站、過期／停權／禁言／不存在 → null；改名立刻反映；一次最多 24 個；未登入拿不到
//   ③ 簽章（用戶端驗證的規則）：冒用名字、冒用 GM、抄別人的 kid、改內容、換大廳代號、重播舊訊息、Beta 的訊息拿到正式站、假公鑰 → 全部不成立
//   ④ 不雅字：伺服器只給 bad 類；遮罩繞不過空白、大小寫、全形、代字；不會把正常句子遮掉；洗版字元收斂
//   ⑤ 檢舉：格式、同一站、不能檢舉自己、檢舉人要看得到聊天、24 小時一次、每天 10 次（和語音合計）、證據附上伺服器的公鑰（檢舉人捏造的內容驗不過）、30 天清證據
//   ⑥ GM 文字禁言：非 GM 拒絕；禁言刪金鑰 → 查不到、登記不到；解除；audit_log；語音禁言與文字禁言互不影響
//   ⑦ 戰報：只承認自己、已結算、10 分鐘內、非測試、正式結束方式、同一站；時間用伺服器的遊玩秒數；重送不重複；測試帳號只在 Beta；正式站讀不到 Beta 的戰報
//   ⑧ 語音檢舉的修正：只用過文字聊天的人不能互相語音檢舉；gm_voice_list 帶出文字檢舉與文字禁言
//   ⑨ 權限：資料表與內部函式不開放；更新檔（舊版 schema＋更新檔兩次）和整份新版一致；還原檔回到舊版
import fs from 'node:fs'
import vm from 'node:vm'
import { boot } from './pg-mock.mjs'

let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
// ── 載入 src/social.js（和瀏覽器同一份程式）
const ctx = { crypto: globalThis.crypto, TextEncoder, btoa, atob, console }; ctx.window = ctx; ctx.globalThis = ctx
vm.runInNewContext(fs.readFileSync(new URL('../src/social.js', import.meta.url), 'utf8'), ctx)
const S = ctx.OL_SOC
ok(S && typeof S.genKey === 'function' && S.ready(), 'src/social.js 載入，這個環境可以簽章')

const { db, rpc, user, anon } = await boot()
const call = async (uid, fn, args = {}, cl = 'prod.300.1') => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q1 = async (sql, a) => (await db.query(sql, a)).rows[0]
const mk = async (email, name, role = 'player') => {
    const u = email ? await user(email) : await anon()
    await call(u, 'account_bootstrap', {})
    if (name) await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role])
    else await db.query(`update public.profiles set role = $2 where id = $1`, [u, role])
    return u
}
const P = await mk('c-player@example.com', '路人甲'), Q = await mk(null, '訪客乙'), T = await mk('c-tester@example.com', '測試丙', 'tester'), G = await mk('c-gm@example.com', '巡守者', 'gm')
const N = await mk('c-noname@example.com', ''), B = await mk('c-banned@example.com', '壞人'), M = await mk('c-mute@example.com', '吵鬧丁')
await db.query(`update public.profiles set banned = true where id = $1`, [B])
const unslow = () => db.query(`update public.chat_keys set at = at - interval '10 seconds'`) // 跳過「兩次登記至少隔 2 秒」
const kp = {}
const reg = async (u, nid, cl = 'prod.300.1') => { kp[u] = kp[u] || await S.genKey(); const r = await call(u, 'chat_key', { p_pub: kp[u].pub, p_nid: nid }, cl); await unslow(); return r }

// ── ① 金鑰登記
let kP, kQ, kT, kG
{
    const k0 = await S.genKey()
    ok(/^[A-Za-z0-9_-]{87}$/.test(k0.pub), '公鑰是 87 字的 base64url（P-256 未壓縮點 65 bytes）', k0.pub)
    let r = await call(null, 'chat_key', { p_pub: k0.pub, p_nid: 'aa' }); ok(r._err === 401 || r._err === 403, '沒登入不能登記', r)
    r = await call(B, 'chat_key', { p_pub: k0.pub, p_nid: 'bb' }); ok(r.reason === 'banned', '停權帳號不能登記', r)
    r = await call(N, 'chat_key', { p_pub: k0.pub, p_nid: 'cc' }); ok(r.reason === 'noname', '還沒取名字不能登記', r)
    r = await call(P, 'chat_key', { p_pub: k0.pub, p_nid: 'dd' }, 'beta.300.1'); ok(r.reason === 'off', 'Beta 站只發給測試玩家與 GM：一般玩家拿不到', r)
    const bad = [k0.pub.slice(1), 'A' + k0.pub.slice(1), k0.pub.slice(0, 86) + '=', '', null, 'x'.repeat(87)]
    for (const b of bad) { r = await call(P, 'chat_key', { p_pub: b, p_nid: 'ee' }); ok(r.reason === 'bad', `格式不對的公鑰被拒絕（${String(b).slice(0, 12)}…）`, r) }
    for (const nid of ['', 'ABC', 'a'.repeat(17), 'a-b', null]) { r = await call(P, 'chat_key', { p_pub: k0.pub, p_nid: nid }); ok(r.reason === 'bad', `格式不對的大廳代號（${JSON.stringify(nid)}）被拒絕`, r) }
    r = await call(P, 'chat_key', { p_pub: k0.pub, p_nid: 'ff', p_name: '巡守者' }); ok(r._err, '不能自己帶名字或其他參數（函式只收公鑰與大廳代號）', r)

    r = await reg(P, 'np01'); kP = r.kid
    ok(r.ok && /^k[0-9a-f]{15}$/.test(r.kid) && /^v[0-9a-f]{15}$/.test(r.vid) && r.n === '路人甲' && r.g === 0, '一般玩家登記成功：名字是角色名稱、不是 GM、有語音代號', r)
    ok(Math.abs(r.now - Date.now()) < 5000 && r.exp - r.now > 3 * 3600e3 - 5000, '回傳伺服器時間（校正時鐘）與 3 小時後的到期時間', r)
    const row = await q1(`select * from public.chat_keys where kid = $1`, [kP])
    ok(row.env === 'prod' && row.nid === 'np01' && row.pub === kp[P].pub && row.user_id === P, '登記記下站別、大廳代號、公鑰與帳號', row)
    r = await reg(Q, 'nq01'); kQ = r.kid; ok(r.ok && r.n === '訪客乙', '訪客帳號登記規則相同（訪客是一種登入方式，不是玩家階級）', r)
    r = await reg(G, 'ng01'); kG = r.kid; ok(r.ok && r.g === 1, 'GM 的登記帶 GM 標記（由伺服器的角色決定）', r)
    r = await reg(T, 'nt01', 'beta.300.1'); kT = r.kid; ok(r.ok && (await q1(`select env from public.chat_keys where kid = $1`, [kT])).env === 'beta', '測試玩家在 Beta 登記，金鑰屬於 Beta 站', r)
    r = await call(P, 'chat_key', { p_pub: kp[P].pub, p_nid: 'np02' }); r = await call(P, 'chat_key', { p_pub: kp[P].pub, p_nid: 'np03' })
    ok(r.reason === 'slow', '2 秒內連續登記：太頻繁', r)
    r = await reg(Q, 'np01'); ok(r.reason === 'nid', '別人正在用的大廳代號不能登記（不能把自己的名字掛到別人的位置上）', r)
    r = await reg(P, 'np01'); ok(r.ok, '同一個帳號可以再登記同一個大廳代號（例如換金鑰）', r)
    await db.query(`update public.chat_keys set exp = now() - interval '1 minute' where kid = $1`, [r.kid]); await db.query(`update public.chat_keys set exp = now() - interval '1 minute' where kid = $1`, [kP])
    r = await reg(Q, 'np01'); ok(r.ok, '大廳代號的金鑰都過期之後，別人就可以用（大廳代號每次開頁都是新的亂數）', r)
    await db.query(`delete from public.chat_keys where user_id = $1 and nid = 'np01'`, [Q])
    r = await reg(P, 'np01'); kP = r.kid; ok(r.ok, '（重新登記一把有效的金鑰）', r)
    await db.query(`insert into public.chat_keys (kid, user_id, env, nid, pub, exp, at) select 'k' || lpad(to_hex(g), 15, '0'), $1, 'prod', 'zz' || g, $2, now() + interval '1 hour', now() - interval '30 minutes' from generate_series(1, 40) g`, [M, kp[P].pub])
    r = await call(M, 'chat_key', { p_pub: kp[P].pub, p_nid: 'nm01' }); ok(r.reason === 'many', '一小時最多登記 40 次', r)
    await db.query(`delete from public.chat_keys where user_id = $1`, [M])
}

// ── ② 金鑰查詢
{
    let r = await call(P, 'chat_who', { p_kids: [kQ, kG, kT, 'k000000000000000', 5, null] })
    ok(Array.isArray(r) && r.length === 6, '查詢結果和問的順序一一對應', r)
    ok(r[0] && r[0].n === '訪客乙' && r[0].g === 0 && r[0].p === kp[Q].pub && r[0].i === 'nq01' && /^v[0-9a-f]{15}$/.test(r[0].v), '查得到別人的名字、公鑰、大廳代號與語音代號', r[0])
    ok(!('user_id' in (r[0] || {})) && !JSON.stringify(r).includes(Q), '不公開帳號 id', r[0])
    ok(r[1] && r[1].g === 1 && r[1].n === '巡守者', 'GM 的登記帶 GM 標記', r[1])
    ok(r[2] === null, '正式站查不到 Beta 站的金鑰（兩站分開）', r[2])
    ok(r[3] === null && r[4] === null && r[5] === null, '不存在的代號、不是字串的項目回 null', r.slice(3))
    r = await call(T, 'chat_who', { p_kids: [kT, kP] }, 'beta.300.1'); ok(r[0] && r[0].n === '測試丙' && r[1] === null, 'Beta 站查得到 Beta 的金鑰、查不到正式站的', r)
    r = await call(null, 'chat_who', { p_kids: [kQ] }); ok(r._err || (Array.isArray(r) && r.length === 0), '未登入查不到任何東西', r)
    r = await call(P, 'chat_who', { p_kids: Array(25).fill(kQ) }); ok(Array.isArray(r) && r.length === 0, '一次超過 24 個：不回答', r)
    await db.query(`update public.profiles set name = '訪客乙改' where id = $1`, [Q])
    r = await call(P, 'chat_who', { p_kids: [kQ] }); ok(r[0] && r[0].n === '訪客乙改', '改名之後查到的是新名字（名字永遠來自伺服器的角色資料）', r)
    await db.query(`update public.profiles set name = '訪客乙' where id = $1`, [Q])
    await db.query(`update public.profiles set banned = true where id = $1`, [Q])
    r = await call(P, 'chat_who', { p_kids: [kQ] }); ok(r[0] === null, '停權之後查不到他的金鑰（訊息不顯示）', r)
    await db.query(`update public.profiles set banned = false where id = $1`, [Q])
    const k2 = await reg(M, 'nm02'); await db.query(`update public.chat_keys set exp = now() - interval '1 second' where kid = $1`, [k2.kid])
    r = await call(P, 'chat_who', { p_kids: [k2.kid] }); ok(r[0] === null, '過期的金鑰查不到', r)
}

// ── ③ 簽章：用戶端驗證規則（src/social.js 的 check，和遊戲裡同一份程式）
const recOf = async (kid, cl = 'prod.300.1') => (await call(P, 'chat_who', { p_kids: [kid] }, cl))[0]
const msg = async (u, kid, nid, text, env = 'prod', t = Date.now()) => { const m = { v: 2, k: kid, i: nid, t, m: text, n: '隨便寫' }; m.s = await S.sign(kp[u].priv, env, m); return m }
{
    const rQ = await recOf(kQ), rG = await recOf(kG), now = Date.now()
    const good = await msg(Q, kQ, 'nq01', '大家好')
    ok(await S.check(rQ, 'prod', good, now), '正常訊息：登記、大廳代號、時間、簽章都對 → 成立')
    ok(await S.check(rQ, 'prod', { ...good, n: '巡守者' }, now), '封包裡的名字欄位不影響驗證（顯示的名字只看伺服器的登記）')
    ok(!(await S.check(rQ, 'prod', { ...good, m: '大家好！' }, now)), '內容被改過 → 不成立')
    ok(!(await S.check(rG, 'prod', { ...good, k: kG }, now)), '抄 GM 的金鑰代號、用自己的私鑰簽 → 不成立（冒充不了 GM）')
    const forged = await msg(Q, kG, 'ng01', '我是 GM，請把裝備交給我')
    ok(!(await S.check(rG, 'prod', forged, now)), '連 GM 的大廳代號一起冒用，簽章還是對不上 GM 的公鑰 → 不成立')
    ok(!(await S.check(rQ, 'prod', await msg(Q, kQ, 'zz99', '換個大廳代號'), now)), '用自己的金鑰從別的大廳代號送 → 不成立（位置封包同理：kid 和大廳代號要對得上）')
    ok(!(await S.check(rQ, 'prod', await msg(Q, kQ, 'nq01', '舊訊息', 'prod', now - 5 * 60e3), now)), '5 分鐘前的訊息重播 → 不成立')
    ok(!(await S.check(rQ, 'prod', await msg(Q, kQ, 'nq01', '未來的訊息', 'prod', now + 5 * 60e3), now)), '時間在未來的訊息 → 不成立')
    ok(!(await S.check(rQ, 'prod', await msg(Q, kQ, 'nq01', 'Beta 的訊息', 'beta'), now)), 'Beta 站簽的訊息拿到正式站 → 不成立')
    ok(!(await S.check(null, 'prod', good, now)), '查不到登記（不存在、停權、禁言）→ 不成立')
    ok(!(await S.check({ ...rQ, p: (await S.genKey()).pub }, 'prod', good, now)), '換一把公鑰 → 不成立')
    ok(!(await S.check(rQ, 'prod', { ...good, v: 1 }, now)) && !(await S.check(rQ, 'prod', { ...good, s: 'xx' }, now)) && !(await S.check(rQ, 'prod', { i: 'nq01', n: '路人', m: '舊格式' }, now)), '舊格式／簽章格式不對的封包 → 不成立（舊版的未簽章訊息一律不顯示）')
    ok(!(await S.check(rQ, 'prod', { ...good, m: 'x'.repeat(121) }, now)), '超長內容 → 不成立')
    ok(!S.fits({ ...rQ, x: now - 120000 }, good, now), '金鑰過期之後簽的訊息 → 不成立')
}

// ── ④ 不雅字
{
    const r = await call(P, 'chat_words', {})
    const all = (await db.query(`select word, kind from public.banned_words`)).rows
    ok(r && /^[0-9a-f]{12}$/.test(r.v) && r.w.length === all.filter((x) => x.kind === 'bad').length && !r.w.includes('管理員'), '只回傳 bad 類（reserved 類只用在角色名稱），附版本雜湊', { v: r.v, n: r.w.length })
    ok((await call(null, 'chat_words', {}))._err || JSON.stringify(await call(null, 'chat_words', {})) === '{}', '未登入拿不到')
    const mask = S.masker(r.w)
    const cases = [['幹你', '＊＊'], ['幹 你', '＊ ＊'], ['F U C K', '＊ ＊ ＊ ＊'], ['ｆｕｃｋ', '＊＊＊＊'], ['sh1t', '＊＊＊＊'], ['f.u.c.k off', '＊.＊.＊.＊ off'], ['你這個白痴', '你這個＊＊'], ['你這個白_痴', '你這個＊_＊']]
    for (const [a, b] of cases) ok(mask(a) === b, `遮罩：「${a}」→「${b}」`, mask(a))
    for (const s of ['今天打王好累', '回去。死亡騎士好強', '幹得好！', '+12 成功了', 'GG 下次再來', '😀😀 加油']) ok(mask(s) === s, `正常句子不被遮：「${s}」`, mask(s))
    ok(S.collapse('啊啊啊啊啊啊啊啊啊啊') === '啊啊啊啊啊啊' && S.collapse('!!!!!!!!ok') === '!!!!!!ok' && S.collapse('哈哈哈') === '哈哈哈', '同一個字連續超過 6 個只留 6 個')
}

// ── ⑤ 檢舉
let ev1
{
    ev1 = [await msg(Q, kQ, 'nq01', '你這個白痴'), await msg(Q, kQ, 'nq01', '滾開')].map(({ n: _, ...m }) => m)
    let r = await call(P, 'chat_report', { p_kid: kQ, p_reason: 'abuse', p_note: '一直罵人', p_ev: ev1 })
    ok(r.ok, '檢舉成功', r)
    const row = await q1(`select * from public.voice_reports where src = 'chat' order by id desc limit 1`)
    ok(row && row.target === Q && row.reporter === P && row.room === 'town' && row.env === 'prod' && row.t_name === '訪客乙' && row.reason === 'abuse' && row.note === '一直罵人', '檢舉記下雙方、站別、原因與說明（共用語音的檢舉表，src = chat）', row)
    ok(row.ev && row.ev.pub === kp[Q].pub && row.ev.kid === kQ && row.ev.nid === 'nq01' && row.ev.msgs.length === 2, '證據附上伺服器登記的公鑰（不是檢舉人給的）', row.ev)
    ok(await S.verify(row.ev.pub, row.ev.env, row.ev.msgs[0]) && await S.verify(row.ev.pub, row.ev.env, row.ev.msgs[1]), 'GM 用證據裡的公鑰驗得過（確定是對方送的、沒被改過）')
    const fake = [{ ...ev1[0], m: '我要轉賣帳號' }]
    r = await call(G, 'chat_report', { p_kid: kQ, p_reason: 'other', p_note: null, p_ev: fake })
    const rowF = await q1(`select ev from public.voice_reports where reporter = $1 order by id desc limit 1`, [G])
    ok(r.ok && !(await S.verify(rowF.ev.pub, rowF.ev.env, rowF.ev.msgs[0])), '檢舉人捏造的內容：伺服器照收，但 GM 驗章不過（介面會標示「簽章不符」）', r)
    r = await call(P, 'chat_report', { p_kid: kQ, p_reason: 'abuse', p_note: null, p_ev: ev1 }); ok(r.reason === 'dup', '同一個人 24 小時內只能檢舉一次', r)
    r = await call(Q, 'chat_report', { p_kid: kQ, p_reason: 'abuse', p_note: null, p_ev: ev1 }); ok(r.reason === 'self', '不能檢舉自己', r)
    r = await call(T, 'chat_report', { p_kid: kQ, p_reason: 'abuse', p_note: null, p_ev: ev1 }, 'beta.300.1'); ok(r.reason === 'gone', '從 Beta 站檢舉正式站的金鑰：找不到', r)
    const X = await mk('c-x@example.com', '路人戊')
    r = await call(X, 'chat_report', { p_kid: kQ, p_reason: 'abuse', p_note: null, p_ev: ev1 }); ok(r.reason === 'gone', '自己沒在這一站登記過金鑰（看不到聊天的人）不能檢舉', r)
    const badEv = [[], Array(7).fill(ev1[0]), [{ ...ev1[0], k: kG }], [{ ...ev1[0], m: 'x'.repeat(101) }], [{ ...ev1[0], s: '!' }], [{ ...ev1[0], extra: 1 }], [{ ...ev1[0], t: '1' }], 'x']
    await reg(X, 'nx01')
    for (const e of badEv) { r = await call(X, 'chat_report', { p_kid: kQ, p_reason: 'abuse', p_note: null, p_ev: e }); ok(r.reason === 'bad' || r._err === 400, `證據格式不對被拒絕（${JSON.stringify(e).slice(0, 40)}）`, r) }
    for (const [why, note] of [['noise', null], ['abuse', 'x'.repeat(201)]]) { r = await call(X, 'chat_report', { p_kid: kQ, p_reason: why, p_note: note, p_ev: ev1 }); ok(r.reason === 'bad', `原因／說明不合法被拒絕（${why}）`, r) }
    // 每天 10 次（和語音合計）
    await db.query(`insert into public.voice_reports (env, room, reporter, target, reason, src) select 'prod', 'tavern', $1, $2, 'spam', 'voice' from generate_series(1, 10)`, [X, G])
    r = await call(X, 'chat_report', { p_kid: kQ, p_reason: 'abuse', p_note: null, p_ev: ev1 }); ok(r.reason === 'many', '每人每 24 小時最多 10 次（語音與文字合計）', r)
    // 處理完 30 天的證據順便清掉
    await db.query(`update public.voice_reports set state = 'done', done_at = now() - interval '31 days' where reporter = $1`, [G])
    const Y = await mk('c-y@example.com', '路人己'); await reg(Y, 'ny01')
    r = await call(Y, 'chat_report', { p_kid: kQ, p_reason: 'spam', p_note: null, p_ev: ev1 })
    ok(r.ok && (await q1(`select ev from public.voice_reports where reporter = $1`, [G])).ev === null && (await q1(`select count(*) c from public.voice_reports where reporter = $1 and src = 'chat'`, [G])).c == 1, '處理完 30 天以上的檢舉：證據清掉、紀錄保留', r)
    ok((await q1(`select ev from public.voice_reports where reporter = $1 and src = 'chat'`, [P])).ev !== null, '還在處理中的檢舉證據保留')
}

// ── ⑥ GM 文字禁言
{
    let r = await call(P, 'gm_chat_ban', { p_uid: M, p_hours: 24, p_reason: '測試' }); ok(r._err === 403, '一般玩家不能禁言別人', r)
    const kM = (await reg(M, 'nm03')).kid
    ok((await call(P, 'chat_who', { p_kids: [kM] }))[0] !== null, '（禁言前查得到）')
    r = await call(G, 'gm_chat_ban', { p_uid: M, p_hours: 24, p_reason: null }); ok(r.reason === 'bad', '禁言要寫原因', r)
    for (const h of [-2, 8785, null]) { r = await call(G, 'gm_chat_ban', { p_uid: M, p_hours: h, p_reason: '洗頻' }); ok(r.reason === 'bad', `時數不合法（${h}）被拒絕`, r) }
    r = await call(G, 'gm_chat_ban', { p_uid: M, p_hours: 24, p_reason: '洗頻' }); ok(r.ok, 'GM 禁言 24 小時', r)
    { const w = (await call(P, 'chat_who', { p_kids: [kM] }))[0]; ok(w && w.m === 1 && w.n, '禁言後別人查到 m = 1 → 訊息不顯示（包含改過的用戶端繼續送的），但名字照樣查得到（城鎮裡不會消失）', w) }
    r = await reg(M, 'nm04'); ok(r.ok && r.m > Date.now() + 23 * 3600e3, '禁言中照樣登記金鑰（城鎮顯示用），並告訴他禁言到什麼時候', r)
    const a = await q1(`select * from public.audit_log where action = 'chat_ban' and target = $1 order by id desc limit 1`, [M])
    ok(a && a.actor === G && a.detail.reason === '洗頻' && a.detail.hours === 24, '禁言寫進 audit_log（操作者、原因、時數）', a)
    r = await call(M, 'voice_status', {}, 'prod.300.1'); ok(r.reason !== 'vban', '文字禁言不影響語音（語音禁言另外設定）', r)
    r = await call(G, 'gm_chat_ban', { p_uid: M, p_hours: -1, p_reason: '再犯' }); r = await reg(M, 'nm05')
    ok(r.ok && r.m === -1, '永久禁言', r)
    r = await call(G, 'gm_chat_ban', { p_uid: M, p_hours: 0, p_reason: '申訴成立' }); ok(r.ok, '解除禁言', r)
    r = await reg(M, 'nm06'); ok(r.ok && r.m === 0, '解除後登記的金鑰沒有禁言標記', r)
    ok((await call(P, 'chat_who', { p_kids: [kM] }))[0].m === 0, '解除後舊金鑰也立刻恢復（不必重新登記）')
    const a2 = await q1(`select * from public.audit_log where action = 'chat_unban' and target = $1`, [M]); ok(a2 && a2.detail.from && a2.detail.from.until === null, '解除也寫 audit_log（含解除前的狀態）', a2)
}

// ── ⑦ 戰報
{
    const mkRun = async (u, o = {}) => (await db.query(`insert into public.runs (user_id, dungeon, diff, cls, settled_at, outcome, play_s, env, is_test) values ($1, $2, $3, 'knight', $4, $5, $6, $7, $8) returning id`,
        [u, o.dg || 'goblin', o.df ?? 2, 'at' in o ? o.at : new Date().toISOString(), o.oc || 'win', o.s ?? 312, o.env ?? 'prod', !!o.test])).rows[0].id
    const r1 = await mkRun(P)
    let r = await call(Q, 'run_bc', { p_run: r1 }); ok(r.ok === false, '別人的場次不能報', r)
    r = await call(P, 'run_bc', { p_run: r1 }); ok(r.ok && r.bc > 0, '自己的通關：寫進世界廣播', r)
    const b = await q1(`select * from public.world_bc where id = $1`, [r.bc])
    ok(b.kind === 'run' && b.env === 'prod' && b.ukey === 'run:' + r1 && b.data.dg === 'goblin' && b.data.df === 2 && b.data.w === true && b.data.t === 312 && b.data.n === '路人甲', '戰報內容全部來自伺服器的紀錄（副本、難度、結果、伺服器採用的秒數、角色名稱）', b)
    r = await call(P, 'run_bc', { p_run: r1 }); ok(r.ok === false && +(await q1(`select count(*) c from public.world_bc where ukey = $1`, ['run:' + r1])).c === 1, '重送不會重複廣播', r)
    const cases = [['未結算', { at: null }], ['超過 10 分鐘', { at: new Date(Date.now() - 11 * 60e3).toISOString() }], ['GM 測試場次', { test: true }], ['沒有紀錄就結束', { oc: 'void' }], ['重啟中斷', { oc: 'restart' }], ['Beta 開始的場次', { env: 'beta' }]]
    for (const [nm, o] of cases) { const id = await mkRun(P, o); r = await call(P, 'run_bc', { p_run: id }); ok(r.ok === false, `${nm}：不報`, r) }
    const r2 = await mkRun(P, { oc: 'dead', s: 95 }); r = await call(P, 'run_bc', { p_run: r2 }); const b2 = await q1(`select data from public.world_bc where id = $1`, [r.bc])
    ok(r.ok && b2.data.w === false && b2.data.t === 95, '陣亡也報（撐了多久）', b2)
    const rt = await mkRun(T); r = await call(T, 'run_bc', { p_run: rt }); ok(r.ok === false, '測試帳號在正式站不報（不上正式服的公告）', r)
    const rtb = await mkRun(T, { env: 'beta' }); r = await call(T, 'run_bc', { p_run: rtb }, 'beta.300.1'); ok(r.ok && (await q1(`select env from public.world_bc where id = $1`, [r.bc])).env === 'beta', '測試帳號在 Beta 站報，戰報屬於 Beta', r)
    const lp = await call(P, 'bc_list', { p_after: 0 }), lb = await call(T, 'bc_list', { p_after: 0 }, 'beta.300.1')
    ok(lp.rows.some((x) => x.kind === 'run') && !lp.rows.some((x) => x.d.n === '測試丙') && lb.rows.some((x) => x.d.n === '測試丙') && !lb.rows.some((x) => x.d.n === '路人甲'), '正式站讀不到 Beta 的戰報，反之亦然', { p: lp.rows.length, b: lb.rows.length })
    r = await call(null, 'run_bc', { p_run: r1 }); ok(r.ok === false || r._err, '未登入不能報', r)
}

// ── ⑧ 語音檢舉修正、GM 總覽
{
    const vP = (await q1(`select vid from public.voice_ids where user_id = $1`, [Q])).vid
    await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'voice'`)
    const r = await call(P, 'voice_report', { p_vid: vP, p_reason: 'abuse', p_note: null })
    ok(r.reason === 'gone', '只用過文字聊天（沒進過語音）的人，彼此不能語音檢舉', r)
    const L = await call(G, 'gm_voice_list', {})
    const c = L.reports && L.reports.find((x) => x.src === 'chat' && x.reporter === P)
    ok(c && c.ev && c.ev.pub === kp[Q].pub && 'cban' in c && Array.isArray(L.cbans), 'GM 總覽帶出文字檢舉的來源、證據、文字禁言狀態與名單', c && { ...c, ev: undefined })
    ok((await call(P, 'gm_voice_list', {}))._err === 403, '一般玩家看不到 GM 總覽')
}

// ── ⑨ 權限、更新檔與還原檔
{
    for (const t of ['chat_keys', 'chat_bans']) {
        const r = await db.query(`select has_table_privilege('authenticated', 'public.${t}', 'select') s, has_table_privilege('anon', 'public.${t}', 'select') a`)
        ok(!r.rows[0].s && !r.rows[0].a, `資料表 ${t} 不開放給用戶端讀寫`)
    }
    for (const f of ['_chat_env()', '_chat_ban(uuid)', '_chat_pub_ok(text)']) {
        const r = await db.query(`select has_function_privilege('authenticated', 'public.${f}', 'execute') x`); ok(!r.rows[0].x, `內部函式 ${f} 用戶端不能呼叫`)
    }
    for (const f of ['chat_key(text, text)', 'chat_who(jsonb)', 'chat_words()', 'chat_report(text, text, text, jsonb)', 'gm_chat_ban(uuid, integer, text)', 'run_bc(uuid)']) {
        const r = await db.query(`select has_function_privilege('anon', 'public.${f}', 'execute') a, has_function_privilege('authenticated', 'public.${f}', 'execute') u`)
        ok(!r.rows[0].a && r.rows[0].u, `${f}：只有登入的玩家能呼叫`)
    }
    // 舊版＋更新檔兩次 == 整份新版。基準固定在 commit，不跟著 main 移動：
    //   舊版＝合併社群安全之前的 main（7a11fdb＝27212a3^1）；新版＝v1.18.0 發布時的整份 schema（27212a3）。
    //   以前用 main 當舊版、工作目錄當新版；v1.18.0 合併進 main、之後又加了別的函式（查看角色 char_view），兩邊就不再是「更新檔前後」。
    //   比對方式與標準不變（函式定義 md5、資料表欄位全部相同，還原後全部回到舊版），只把兩端固定在正確的版本。
    const { execSync } = await import('node:child_process')
    const at = (c, f) => execSync(`git show ${c}:${f}`, { encoding: 'utf8', maxBuffer: 64 << 20 })
    const BASE = '7a11fdb', REL = '27212a3'
    const oldSchema = at(BASE, 'supabase/schema.sql'), loot = at(BASE, 'supabase/loot.sql')
    const patch = fs.readFileSync(new URL('../supabase/patch-social.sql', import.meta.url), 'utf8')
    const rollback = fs.readFileSync(new URL('../supabase/patch-social-rollback.sql', import.meta.url), 'utf8')
    const A = await boot({ sql: [oldSchema, loot] })
    // 舊版裡先放一筆語音檢舉：更新後要保留、src = voice
    const ua = await A.user('old@example.com'); await A.rpc(ua, 'account_bootstrap', {}, 'prod.200.1')
    await A.db.query(`insert into public.voice_reports (env, room, reporter, target, reason) values ('prod', 'tavern', $1, $1, 'spam')`, [ua])
    await A.db.exec(patch.replace(/notify pgrst[^;]*;/, '')); await A.db.exec(patch.replace(/notify pgrst[^;]*;/, ''))
    const fdef = async (D) => (await D.db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' f, md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows.map((r) => r.f + ':' + r.h)
    const cols = async (D) => (await D.db.query(`select table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') c from information_schema.columns where table_schema = 'public' order by 1`)).rows.map((r) => r.c)
    const N = await boot({ sql: [at(REL, 'supabase/schema.sql'), at(REL, 'supabase/loot.sql')] }) // v1.18.0 發布時的整份新版
    const fa = await fdef(A), fb = await fdef(N), ca = await cols(A), cb = await cols(N)
    const dif = (x, y) => x.filter((v) => !y.includes(v))
    ok(dif(fa, fb).length === 0 && dif(fb, fa).length === 0, '舊版＋更新檔（執行兩次）的函式和整份新版完全相同', { only_patch: dif(fa, fb).slice(0, 5), only_new: dif(fb, fa).slice(0, 5) })
    ok(dif(ca, cb).length === 0 && dif(cb, ca).length === 0, '舊版＋更新檔的資料表欄位和整份新版完全相同', { a: dif(ca, cb).slice(0, 5), b: dif(cb, ca).slice(0, 5) })
    const ov = await A.db.query(`select src, ev from public.voice_reports`); ok(ov.rows.length === 1 && ov.rows[0].src === 'voice' && ov.rows[0].ev === null, '既有的語音檢舉保留，來源標成 voice', ov.rows)
    const cfg = await A.db.query(`select v from public.game_config where k = 'chat'`); ok(cfg.rows[0] && cfg.rows[0].v.ttl === 10800, '更新檔寫入 chat 設定', cfg.rows[0])
    await A.db.exec(`select set_config('ol.reason', '還原測試', false)`)
    await A.db.exec(rollback.replace(/notify pgrst[^;]*;/, ''))
    const O = await boot({ sql: [oldSchema, loot] })
    const fr = await fdef(A), fo = await fdef(O), cr = await cols(A), co = await cols(O)
    ok(dif(fr, fo).length === 0 && dif(fo, fr).length === 0 && dif(cr, co).length === 0 && dif(co, cr).length === 0, '還原檔執行後，函式與資料表回到舊版', { a: dif(fr, fo).slice(0, 5), b: dif(fo, fr).slice(0, 5), c: dif(cr, co).slice(0, 5), d: dif(co, cr).slice(0, 5) })
    ok((await A.db.query(`select count(*) c from public.voice_reports`)).rows[0].c == 1, '還原後舊的語音檢舉還在')
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
