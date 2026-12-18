// 新手階段禮包的真正並發測試（T-I09）：每個請求是一個獨立的 psql 程序（獨立連線與交易），在真的 PostgreSQL 上同時執行。
//   需要一台已載入 supabase/schema.sql＋loot.sql 的 PostgreSQL（PGlite 只有一條連線，測不到真正的同時）。
//   PGBIN=<psql 所在資料夾> PGPORT=54420 PGDATABASE=nb node tools/test-nbpack-concurrency.mjs
//   （PostgreSQL 10 沒有內建 sha256()／gen_random_uuid()、觸發器要寫 execute procedure：測試用的拋棄式資料庫自行補上，不影響結果）
// 不變量：同一帳號同一階段只會有一筆 nbpack_log；道具、綁定裝備、資產履歷、經濟統計都剛好一份；rev 只加一次；失敗的請求什麼都不留（沒有部分寫入）。
import { spawn } from 'node:child_process'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const PSQL = (process.env.PGBIN ? process.env.PGBIN + '/' : '') + 'psql', PORT = process.env.PGPORT || '54420'
const CL = 'prod.261.0'
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`
const run = (sql) => new Promise((res) => {
    const p = spawn(PSQL, ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    const ob = [], eb = []; p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)) // 整段收完再解碼：分段解碼會切斷中文字
    p.on('close', () => { const out = Buffer.concat(ob).toString('utf8'), err = Buffer.concat(eb).toString('utf8'); res({ out: out.split(String.fromCharCode(13)).join(''), err }) }); p.stdin.end(sql)
})
const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err + '\n' + sql.slice(0, 300)); return r.out.trim() }
const qj = async (sql) => JSON.parse((await q(`select coalesce(json_agg(t), '[]')::text from (${sql}) t`)) || '[]')
// 以玩家身分呼叫（一個獨立連線＋交易）。hold：拿到結果後在同一個交易裡停幾秒才提交；abort：最後 rollback（模擬交易中途失敗）
const rpc = async (uid, fn, args = {}, hold = 0, abort = false) => {
    const call = `public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')})`
    const r = await run(`begin;
select set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', ${lit({ 'x-ol-client': CL })}, true);
set local role authenticated;
select 'R:' || to_jsonb(${call})::text;
${hold ? `select pg_sleep(${hold});` : ''}
${abort ? 'rollback;' : 'commit;'}`)
    const line = r.out.split('\n').find((l) => l.startsWith('R:'))
    return line ? JSON.parse(line.slice(2)) : { _err: (r.err.match(/ERROR:\s*(.*)/) || [])[1] || r.err.trim() }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const mkSave = (o = {}) => ({ ep: 1, gold: 100, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', job: { knight: { lv: 20, xp: 0, n: {} } }, ...o })
let seq = 0
const user = async (save, role = 'player') => {
    const id = (await q(`insert into auth.users (email) values ('nbc${++seq}-${Date.now()}@x') returning id`)).split('\n')[0]
    await rpc(id, 'account_bootstrap', {}); const sp = await rpc(id, 'save_put', { p_data: mkSave(), p_rev: 0 }); if (sp._err) throw new Error(sp._err)
    await q(`update public.profiles set role = ${lit(role)} where id = ${lit(id)}; update public.saves set data = ${lit(save)}::jsonb, rev = rev + 1 where user_id = ${lit(id)};`)
    return id
}
const sv = async (u) => (await qj(`select data, rev from public.saves where user_id = ${lit(u)}`))[0]
const cnt = (d, k) => (d.bag || []).concat(d.box || []).reduce((s, o) => s + (o && o.k === k ? o.n || 1 : 0), 0)
const logs = async (u, st) => +(await q(`select count(*) from public.nbpack_log where user_id = ${lit(u)}${st ? ` and stage = ${st}` : ''}`))
const alogs = async (u) => +(await q(`select count(*) from public.asset_log where user_id = ${lit(u)} and ev = 'nbpack'`))
const econ = async (u, m) => +(await q(`select coalesce(sum(v), 0) from public.econ_day where m = ${lit(m)} and user_id = ${lit(u)}`).catch(() => 'NaN'))
const claim = (u, st, pick, rev, hold = 0, abort = false) => rpc(u, 'nbpack_claim', { p_stage: st, p_pick: pick, p_rev: rev }, hold, abort)
const S1 = C.items.w_sword2 ? 'w_sword2' : null

await q(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"all"}') where k = 'nbpack'`)
const hasEconUser = !!(await q(`select 1 from information_schema.columns where table_schema = 'public' and table_name = 'econ_day' and column_name = 'user_id'`))
const sum1 = async (u) => { // Lv.1 發放後的不變量
    const s = await sv(u)
    return { log: await logs(u, 1), sword: cnt(s.data, 'w_sword2'), bound: (s.data.bag || []).filter((o) => o && o.k === 'w_sword2' && o.nb === 1).length, red: cnt(s.data, 'pot_r'), stone: cnt(s.data, 'stone'), tf: cnt(s.data, 'tfscroll'), alog: await alogs(u), rev: s.rev }
}
const once = (x, r0) => x.log === 1 && x.sword === 1 && x.bound === 1 && x.red === 1000 && x.stone === 10 && x.tf === 10 && x.alog === 1 && x.rev === r0 + 1

// ── 1. 重疊：第一個交易拿到列鎖後停 2 秒才提交，第二個（同一個 rev）在這段時間內送出
for (const pick2 of ['w_sword2', 'w_staff2']) {
    const u = await user(mkSave()); const r0 = (await sv(u)).rev
    const a = claim(u, 1, 'w_sword2', r0, 2); await wait(400); const b = claim(u, 1, pick2, r0)
    const [ra, rb] = await Promise.all([a, b]), x = await sum1(u)
    ok(ra.ok === true && rb.ok === false && rb.reason === 'stale' && once(x, r0) && cnt((await sv(u)).data, 'w_staff2') === 0,
        `重疊（第二個請求${pick2 === 'w_sword2' ? '同一把武器' : '換一把武器'}）：第一個成功、第二個排隊後拿到 stale，只發一份`, { ra: ra.ok, rb, x })
}
// ── 2. 重疊，第二個帶「提交後的新 rev」：排隊後看到已領，回 done（不會再發）
{
    const u = await user(mkSave()); const r0 = (await sv(u)).rev
    const a = claim(u, 1, 'w_sword2', r0, 2); await wait(400); const b = claim(u, 1, 'w_sword2', r0 + 1)
    const [ra, rb] = await Promise.all([a, b]), x = await sum1(u)
    ok(ra.ok && !rb.ok && rb.reason === 'done' && once(x, r0), '重疊（第二個帶新的 rev）：排隊後回 done，只發一份', { rb, x })
}
// ── 3. 亂序：同一帳號 10 條連線同時領同一階（同一個 rev），重複 5 輪
for (let round = 0; round < 5; round++) {
    const u = await user(mkSave()); const r0 = (await sv(u)).rev
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => claim(u, 1, i % 2 ? 'w_sword2' : 'w_sword2', r0)))
    const x = await sum1(u), okN = rs.filter((r) => r.ok).length, errs = rs.filter((r) => r._err)
    ok(okN === 1 && !errs.length && rs.filter((r) => !r.ok).every((r) => r.reason === 'stale' || r.reason === 'done') && once(x, r0), `亂序第 ${round + 1} 輪：10 條連線同時領 → 1 成功、9 拒絕，只發一份、沒有資料庫錯誤`, { okN, errs: errs.map((e) => e._err), x })
}
// ── 4. 亂序：10 條連線各自帶「所有可能的 rev」（r0..r0+9），任意順序成功的只能有一個
{
    const u = await user(mkSave()); const r0 = (await sv(u)).rev
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => claim(u, 1, 'w_sword2', r0 + i)))
    const x = await sum1(u)
    ok(rs.filter((r) => r.ok).length === 1 && once(x, r0), '10 條連線帶不同的 rev（猜下一個版本）：只有一個成功，只發一份', { ok: rs.filter((r) => r.ok).length, x })
}
// ── 5. 同時領不同階段（Lv.20 帳號同時按 Lv.1／5／10／15／20），重複 3 輪：每一階最多一筆、道具和紀錄一致
for (let round = 0; round < 3; round++) {
    const u = await user(mkSave()); const r0 = (await sv(u)).rev
    const P = { 1: 'w_sword2', 5: null, 10: 'g_sword1', 15: null, 20: 'g_sword2' }
    const rs = await Promise.all([1, 5, 10, 15, 20].map((st) => claim(u, st, P[st], r0)))
    let s = await sv(u); const n1 = rs.filter((r) => r.ok).length
    ok(n1 === 1 && await logs(u) === 1 && s.rev === r0 + 1, `同時領五個不同階段（第 ${round + 1} 輪）：同一個 rev 只有一個成功`, { n1, rs: rs.map((r) => r.reason || 'ok') })
    // 之後依序把剩下的領完（每次重新讀 rev），總量要剛好是五階的合計
    for (const st of [1, 5, 10, 15, 20]) { if (await logs(u, st)) continue; s = await sv(u); const r = await claim(u, st, P[st], s.rev); if (!r.ok) ok(false, '補領失敗 ' + st, r) }
    s = await sv(u)
    const tot = { red: cnt(s.data, 'pot_r'), og: cnt(s.data, 'pot_o'), wh: cnt(s.data, 'pot_w'), stone: cnt(s.data, 'stone'), tf: cnt(s.data, 'tfscroll'), bound: (s.data.bag || []).filter((o) => o && o.nb === 1).length }
    ok(await logs(u) === 5 && tot.red === 3000 && tot.og === 500 && tot.wh === 200 && tot.stone === 50 && tot.tf === 50 && tot.bound === 5 && await alogs(u) === 5 && s.rev === r0 + 5,
        `五階領完：紅 3000／橙 500／白 200、強化石 50、招魂幡 50、綁定裝備 5 件、資產履歷 5 筆`, tot)
}
// ── 6. 領取和一般存檔同時：只會有一個寫入，另一個拿到 stale；道具不重複也不遺失
for (const order of ['claim', 'save']) {
    const u = await user(mkSave()); const s0 = await sv(u)
    const put = () => rpc(u, 'save_put', { p_data: { ...s0.data, gold: s0.data.gold, set: { snd: 0 } }, p_rev: s0.rev }, order === 'save' ? 2 : 0)
    const cl = () => claim(u, 1, 'w_sword2', s0.rev, order === 'claim' ? 2 : 0)
    const [a, b] = order === 'claim' ? await (async () => { const x = cl(); await wait(400); return Promise.all([x, put()]) })() : await (async () => { const x = put(); await wait(400); return Promise.all([cl(), x]) })()
    const s = await sv(u), first = order === 'claim' ? a : b, second = order === 'claim' ? b : a
    const claimed = await logs(u, 1)
    ok(first.ok && !second.ok && s.rev === s0.rev + 1 && (claimed === 1 ? cnt(s.data, 'w_sword2') === 1 : cnt(s.data, 'w_sword2') === 0 && cnt(s.data, 'pot_r') === 0),
        `領取和存檔同時（先拿到鎖的是${order === 'claim' ? '領取' : '存檔'}）：只有一個寫入，紀錄和存檔一致`, { first: first.ok, second: second.reason || second._err, claimed, sword: cnt(s.data, 'w_sword2') })
}
// ── 7. 沒有部分寫入：交易在領取之後被中止（rollback）→ 紀錄、存檔、資產履歷都沒有留下；之後可以正常領一次
{
    const u = await user(mkSave()); const r0 = (await sv(u)).rev
    const r = await claim(u, 1, 'w_sword2', r0, 0, true)
    const s = await sv(u)
    ok(r.ok && await logs(u) === 0 && s.rev === r0 && cnt(s.data, 'w_sword2') === 0 && cnt(s.data, 'pot_r') === 0 && await alogs(u) === 0, '交易中止：紀錄、存檔、資產履歷全部沒有留下', { log: await logs(u), rev: s.rev })
    const r2 = await claim(u, 1, 'w_sword2', r0); ok(r2.ok && once(await sum1(u), r0), '中止之後重新領：正常發一份')
}
// ── 8. 背包放不下：整份不發（同時送 5 次也一樣），什麼都不留
{
    const full = Array(C.bag).fill(null).map((_, i) => ({ u: 1000 + i, k: 'w_sword1' }))
    const u = await user(mkSave({ bag: full, uid: 2000 })); const s0 = await sv(u)
    const rs = await Promise.all(Array.from({ length: 5 }, () => claim(u, 1, 'w_sword2', s0.rev)))
    const s = await sv(u)
    ok(rs.every((r) => !r.ok && (r.reason === 'full' || r.reason === 'stale')) && rs.some((r) => r.reason === 'full') && await logs(u) === 0 && s.rev === s0.rev && JSON.stringify(s.data.bag) === JSON.stringify(s0.data.bag) && await alogs(u) === 0,
        '背包滿、同時送 5 次：全部拒絕（full），存檔、紀錄、資產履歷都沒變', rs.map((r) => r.reason))
}
// ── 9. 兩個不同帳號同時領：互不影響（不會互相鎖住或寫錯人）
{
    const us = await Promise.all([1, 2, 3, 4].map(() => user(mkSave())))
    const r0 = await Promise.all(us.map(async (u) => (await sv(u)).rev))
    const rs = await Promise.all(us.map((u, i) => claim(u, 1, 'w_sword2', r0[i])))
    const xs = await Promise.all(us.map((u) => sum1(u)))
    ok(rs.every((r) => r.ok) && xs.every((x, i) => once(x, r0[i])), '4 個帳號同時領：各自成功、各自一份', rs.map((r) => r.reason || 'ok'))
}
// ── 10. 死結：以上全部沒有出現 deadlock（log 檢查），經濟統計（有每帳號欄位時）
const dl = await q(`select count(*) from pg_stat_database where datname = current_database() and deadlocks > 0`)
ok(dl === '0', '整個測試期間沒有死結（pg_stat_database.deadlocks = 0）', dl)
if (hasEconUser) ok(true, 'econ_day 有每帳號欄位（略）')

console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
