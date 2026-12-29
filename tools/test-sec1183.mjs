// v1.18.3 安全修正的回歸測試（PGlite，本機）：node tools/test-sec1183.mjs
//   1. 存檔被拒收時不能寄出「代為保管的強化材料」（祝福強化石／破碎精華無限複製）
//   2. 存檔確定寫入、放不回背包的強化材料仍然寄信，總數守恆
//   3. 道具識別碼計數器（uid）不能調低（強化等級複製）
//   4. 內部函式不能被玩家呼叫（_backup_save、_enh_clamp、_bl_owe、_sec_event）
//   5. 安全事件（_sec_event）：寫進事件中心、同一帳號同一天合併、Beta 測試帳號不推播
import { boot } from './pg-mock.mjs'
await import('../src/loot.js')
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
const PROD = 'prod.300.0'
let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('✗', m) } }
const call = async (uid, fn, args = {}, cl = PROD) => { const r = await rpc(uid, fn, args, cl); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: { novice: 1 }, meta: {}, name: 'x', ...o })
const count = (d, k) => [...(d.bag || []), ...(d.box || []), ...Object.values(d.eq || {})].filter((x) => x && x.k === k).reduce((a, x) => a + (x.n || 1), 0)
const mails = async (uid) => (await db.query(`select id, items from public.mails where user_id = $1 and claimed_at is null`, [uid])).rows
const owned = async (uid, k) => count((await getSave(uid)).data, k) + (await mails(uid)).reduce((a, m) => a + m.items.filter((x) => x.k === k).reduce((b, x) => b + x.n, 0), 0)
await db.query(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'bless'`)
const gear = (q) => Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].c)
const mk = async (email, name) => {
    const u = await user(email)
    await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`update public.profiles set name = $2 where id = $1`, [u, name])
    return u
}

// ── 1. 拒收的存檔不寄信 ──
{
    const A = await mk('a@x', 'Alice1')
    const bag = Array(C.bag).fill(null); bag[0] = { u: 10, k: gear(0) }; bag[1] = { u: 11, k: 'bstone', n: 50 }; bag[2] = { u: 12, k: 'shard', n: 300 }
    await setSave(A, mkSave({ uid: 20, bag }))
    for (let i = 0; i < 3; i++) {
        const s = await getSave(A)
        const forged = { ...s.data, bag: Array(C.bag).fill(0).map(() => ({ k: 'stone', n: 1 })), box: Array(60).fill(0).map(() => ({ k: 'stone', n: 1 })) }
        const r = await call(A, 'save_put', { p_data: forged, p_rev: s.rev })
        ok(r.ok && r.fixed && r.data.bag.some((o) => o && o.u === 10) && await owned(A, 'stone') === 0, '1: 用多出來的道具塞滿背包：多的拿掉、裝備放回（P0-14 起不必拒收）', r)
    }
    ok((await mails(A)).length === 0, '1: 沒有寄出強化材料（都還在存檔裡）')
    ok(await owned(A, 'bstone') === 50 && await owned(A, 'shard') === 300, '1: 祝福強化石／破碎精華總數不變')
}
// ── 2. 寫入的存檔：放不回去的寄信，總數守恆 ──
{
    const B = await mk('b@x', 'Bobby1')
    const bag = Array(C.bag).fill(null); bag[1] = { u: 11, k: 'bstone', n: 50 }; bag[2] = { u: 12, k: 'shard', n: 300 }
    await setSave(B, mkSave({ uid: 20, bag }))
    const s = await getSave(B)
    const forged = { ...s.data, bag: Array(C.bag).fill(0).map(() => ({ k: 'stone', n: 1 })), box: Array(60).fill(0).map(() => ({ k: 'stone', n: 1 })) }
    const r = await call(B, 'save_put', { p_data: forged, p_rev: s.rev })
    ok(r.ok === true, '2: 沒有裝備問題的存檔照常寫入')
    ok(!(await mails(B)).length && await owned(B, 'stone') === 0, '2: 強化材料放回背包、不必寄信')
    ok(await owned(B, 'bstone') === 50 && await owned(B, 'shard') === 300, `2: 總數守恆（bstone ${await owned(B, 'bstone')} shard ${await owned(B, 'shard')}）`)
    // 再送一次同樣的存檔（新的 rev）：已經寄過的不能再寄
    const s2 = await getSave(B)
    await call(B, 'save_put', { p_data: { ...s2.data }, p_rev: s2.rev })
    ok(await owned(B, 'bstone') === 50 && await owned(B, 'shard') === 300, '2: 重送存檔不會重複寄信')
    // 一般存檔（沒少）不寄
    const n0 = (await mails(B)).length
    const s3 = await getSave(B)
    await call(B, 'save_put', { p_data: s3.data, p_rev: s3.rev })
    ok((await mails(B)).length === n0, '2: 一般存檔不寄信')
}
// ── 3. uid 計數器不能調低 ──
{
    const A = await mk('c@x', 'Carol1'), B = await mk('d@x', 'Davey1')
    const X = gear(4)
    const bagA = Array(C.bag).fill(null); bagA[0] = { u: 200, k: X, e: 9 }; bagA[5] = { u: 150, k: gear(0) }
    await setSave(A, mkSave({ gold: 100000, dia: 100000, uid: 250, bag: bagA }))
    const bagB = Array(C.bag).fill(null); bagB[0] = { u: 50, k: X }
    await setSave(B, mkSave({ gold: 1000, uid: 60, bag: bagB }))
    let s = await getSave(A)
    await call(A, 'save_put', { p_data: { ...s.data, uid: 199 }, p_rev: s.rev })
    ok((await getSave(A)).data.uid === 250, '3: 計數器不能比雲端小')
    s = await getSave(A)
    await call(A, 'save_put', { p_data: { ...s.data, uid: 10 }, p_rev: s.rev })
    ok((await getSave(A)).data.uid >= 250, '3: 計數器不能比任何道具的識別碼小')
    s = await getSave(B)
    await call(B, 'stall_open', { p_name: 'shop1', p_x: 1104, p_y: 872, p_tint: 1, p_items: [{ u: 50, price: 1000 }], p_rev: s.rev, p_cur: 'dia' })
    const item = (await db.query(`select id from public.stall_items order by id desc limit 1`)).rows[0]?.id
    s = await getSave(A)
    const r = await call(A, 'stall_buy', { p_item: item, p_price: 1000, p_rev: s.rev, p_cur: 'dia' })
    ok(r.ok && r.u > 250, `3: 買到的裝備拿到新的識別碼（${r.u}）`)
    s = await getSave(A)
    const sent = JSON.parse(JSON.stringify(s.data)); sent.bag[5] = null
    await call(A, 'save_put', { p_data: sent, p_rev: s.rev })
    const xs = (await getSave(A)).data.bag.filter((x) => x && x.k === X)
    ok(xs.length === 2 && xs.filter((x) => (x.e || 0) === 9).length === 1, '3: 強化等級不會被複製到新裝備')
    // 計數器較大的用戶端照常
    s = await getSave(A)
    await call(A, 'save_put', { p_data: { ...s.data, uid: 900 }, p_rev: s.rev })
    ok((await getSave(A)).data.uid === 900, '3: 用戶端的計數器較大時照用')
}
// ── 4. 內部函式 ──
{
    const P = await mk('e@x', 'Erinn1')
    for (const [fn, args] of [['_backup_save', { p_user: P, p_reason: 'x' }], ['_enh_clamp', { p_new: {}, p_old: {} }], ['_bl_owe', { p_uid: P, p_new: {}, p_old: {} }],
        ['_sec_event', { p_type: 'x', p_uid: P, p_title: 'x', p_detail: {} }], ['_staff', {}]]) {
        let denied = false
        try { await db.query(`set role authenticated`); await db.query(`select public.${fn}(${Object.keys(args).map((k, i) => `${k} => $${i + 1}`).join(', ')})`, Object.values(args).map((v) => typeof v === 'object' ? JSON.stringify(v) : v)) } catch (e) { denied = /permission denied/.test(e.message) }
        await db.query(`reset role`)
        ok(denied, `4: 玩家不能呼叫 ${fn}`)
    }
}
// ── 5. 安全事件 ──
{
    const P = await mk('f@x', 'Frank1')
    const ev = async () => (await db.query(`select * from public.ops_events where kind = 'security' order by id`)).rows
    await db.query(`select public._sec_event('test', $1, '測試異常', '{"msg":"a"}'::jsonb)`, [P])
    await db.query(`select public._sec_event('test', $1, '測試異常', '{"msg":"b"}'::jsonb)`, [P])
    let e = await ev()
    ok(e.length === 1 && e[0].n >= 2, `5: 同一帳號同一天合併（${e.length} 筆, n=${e[0]?.n}）`)
    ok(e[0].notify === 'urgent' && e[0].site === 'prod', '5: 正式服的安全事件要推播')
    await db.query(`update public.profiles set role = 'tester' where id = $1`, [P])
    await db.query(`select set_config('request.headers', '{"x-ol-client":"beta.300.0"}', false), set_config('request.jwt.sub', $1, false)`, [P])
    await db.query(`select public._sec_event('test2', $1, '測試異常', '{}'::jsonb)`, [P])
    await db.query(`select set_config('request.headers', '', false), set_config('request.jwt.sub', '', false)`)
    e = await ev()
    const t = e.find((x) => x.dkey.startsWith('sec:test2:'))
    ok(t && t.notify === 'digest' && t.site === 'beta', '5: Beta 測試帳號的事件只記錄、不即時推播')
}

// ── 6. 同一帳號同時開好幾場副本：只有最新的一場能擲掉落；舊場次的時間只算到被取代為止 ──
{
    const P = await mk('g@x', 'Gina11')
    const age = (run, secs) => db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [run, String(secs)])
    const r1 = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
    await age(r1.run, 400)
    const d1 = await call(P, 'run_drop', { p_run: r1.run, p_src: 'king' })
    ok(d1.ok === true, `6: 一場在進行時照常擲掉落（${JSON.stringify(d1).slice(0, 80)}）`)
    const r2 = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
    ok(r2.ok === true, '6: 開新的一場照常')
    const sup = (await db.query(`select sup from public.runs where id = $1`, [r1.run])).rows[0].sup
    ok(sup !== null, '6: 舊場次記下被取代的時間')
    for (let i = 0; i < 3; i++) {
        const d = await call(P, 'run_drop', { p_run: r1.run, p_src: i ? 'slime' : 'lord' })
        ok(d.ok === false && d.reason === 'sup', '6: 被取代的舊場次不能再擲掉落')
    }
    const f = (await db.query(`select n from public.asset_flags where user_id = $1 and kind = 'run_sup'`, [P])).rows[0]
    ok(f && f.n === 3, '6: 記下異常 run_sup')
    ok((await db.query(`select count(*)::int n from public.ops_events where kind = 'security' and dkey like 'sec:run_sup:%'`)).rows[0].n === 1, '6: 一天 3 次以上通知營運（事件中心）')
    // 舊場次晚一點結算：金幣上限只算到被取代為止（400 秒），不會因為拖到後面才結算而變多
    await db.query(`update public.runs set started_at = started_at - interval '3000 seconds', sup = sup - interval '3000 seconds' where id = $1`, [r1.run])
    const s = (await getSave(P))
    const st = await call(P, 'run_settle', { p_run: r1.run, p_rev: s.rev, p_t: 7200, p_gold: 10000000, p_kills: 10, p_won: false, p_hp50: false, p_king: false, p_first: false })
    const cap = +(await db.query(`select public._gold_cap(g.v -> 'dg' -> 'goblin' || coalesce(g.v -> 'dg' -> 'goblin' -> 'p2', '{}'::jsonb), 0, 416, 416, 0, 1, g.v) n from public.game_config g where g.k = 'loot'`)).rows[0].n
    const got = (await getSave(P)).data.gold - s.data.gold
    ok(st.ok === true && got <= cap + 1, `6: 舊場次的金幣上限只算到被取代為止（拿到 ${got}，上限 ${cap}）`)
    // 新的一場不受影響
    await age(r2.run, 400)
    const d2 = await call(P, 'run_drop', { p_run: r2.run, p_src: 'king' })
    ok(d2.ok === true, '6: 最新的一場照常擲掉落')
}

// ── 7. 一般玩家送 beta 標頭：正式站的最低版本與停止入場照樣適用（測試帳號不受影響） ──
{
    const P = await mk('h@x', 'Hana1'), T = await mk('ht@x', 'Hanat1')
    await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
    const GM = await user('hgm@x'); await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
    await db.query(`insert into public.restarts (ch, at, min_v, created_by) values ('prod', now() - interval '1 minute', 300, $1)`, [GM])
    const st = (await call(null, 'restart_state', { p_ch: 'prod' })), sb = (await call(null, 'restart_state', { p_ch: 'beta' }))
    const run = (uid, cl) => call(uid, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, cl)
    let r = await run(P, `prod.299.${st.gen}`); ok(r.reason === 'restart', '7: 正式站舊版（299 < 300）被要求更新：' + JSON.stringify(r).slice(0, 80))
    r = await run(P, `beta.299.${sb.gen}`); ok(r.reason === 'restart', '7: 一般玩家改送 beta 標頭也一樣被要求更新：' + JSON.stringify(r).slice(0, 80))
    r = await run(T, `beta.299.${sb.gen}`); ok(r.ok, '7: 測試帳號在 Beta 不受正式站最低版本影響：' + JSON.stringify(r).slice(0, 80))
    r = await run(P, `prod.300.${st.gen}`); ok(r.ok, '7: 正式站新版照常：' + JSON.stringify(r).slice(0, 80))
    await db.query(`insert into public.restarts (ch, at, min_v, lock_s, created_by) values ('prod', now() + interval '5 minutes', 300, 600, $1)`, [GM])
    r = await run(P, `beta.300.${sb.gen}`); ok(r.reason === 'rslock', '7: 一般玩家送 beta 標頭也照正式站的停止入場：' + JSON.stringify(r).slice(0, 80))
    r = await run(T, `beta.300.${sb.gen}`); ok(r.ok, '7: 測試帳號在 Beta 不受正式站停止入場影響：' + JSON.stringify(r).slice(0, 80))
}
console.log(`${pass} 通過, ${fail} 失敗`)
process.exit(fail ? 1 : 0)
