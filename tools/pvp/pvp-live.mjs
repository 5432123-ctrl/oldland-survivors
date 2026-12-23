// 競技場的真實環境驗證（Beta：真正的 Postgres、真正的驗證服務）。用專用的 QA 訪客帳號走玩家用的同一組 HTTPS 函式。
//   QA 帳號的登入憑證只存在這台電腦的 ~/.oldland/pvp-qa-<env>.json（不在專案資料夾、不會顯示在畫面上）。
//   node tools/pvp/pvp-live.mjs setup --n 7        建立 QA 訪客帳號（取名、建立存檔），並產生要貼到 SQL Editor 的設定檔（測試身分、職業與裝備）
//   node tools/pvp/pvp-live.mjs func               功能：狀態、排行榜、挑戰、交操作、等驗證、戰報、回放（解開後逐項檢查）
//   node tools/pvp/pvp-live.mjs race               同時挑戰同一位對手、同一場重複交、同時開好幾場
//   node tools/pvp/pvp-live.mjs load --rounds 2    所有帳號同時打，量「交出操作 → 伺服器結算」的時間
//   node tools/pvp/pvp-live.mjs pub                公開戰報：只有驗證通過的場次會公開；非參與者可以觀看與下載；下載檔的格式與竄改檢查
//   node tools/pvp/pvp-live.mjs titles             稱號：佩戴、憑證、別人核對、偽造與取下
//   node tools/pvp/pvp-live.mjs fight 甲 乙 [水準]  單場（進攻方、防守方的 QA 代號或角色名；水準 novice｜casual｜skilled｜expert｜still）
//   --cv 322 用戶端版本（預設讀 index.html 的 ?v=）　--site beta
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const S = await import(pathToFileURL(path.join(ROOT, 'tools/sim-pvp.mjs')).href)
const P = globalThis.OL_PVP, L = globalThis.OL_LOOT
const argv = process.argv.slice(2), cmd = argv[0]
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : argv[i + 1] === undefined || argv[i + 1].startsWith('--') ? true : argv[i + 1] }
const cfgSrc = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8')
const URL0 = arg('db') || cfgSrc.match(/supabaseUrl: '([^']*)'/)[1], KEY = arg('anon') || cfgSrc.match(/supabaseKey: '([^']*)'/)[1]
const CH = arg('site', 'beta'), CV = +arg('cv', (fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/pvp\.js\?v=(\d+)/) || [0, 0])[1])
const FILE = path.join(os.homedir(), '.oldland', `pvp-qa-${CH}.json`)
const NAMES = ['競測甲', '競測乙', '競測丙', '競測丁', '競測戊', '競測己', '競測庚', '競測辛', '競測壬', '競測癸']
// QA 帳號的職業與裝備階層（設定檔用）：同階為主，另外放低一階與高一階各一個，測「名次靠裝備還是靠操作」
const BUILDS = [['asura', 4], ['sharpshooter', 4], ['paladin', 4], ['cleric', 4], ['warlock', 4], ['kensei', 4], ['darkknight', 5], ['archmage', 3], ['bloodarcher', 4], ['knight', 3]]
const PILOTS = { novice: { react: 14, miss: 0.5, look: 0.2 }, casual: { react: 10, miss: 0.3, look: 0.25 }, skilled: { react: 6, miss: 0.1, look: 0.3 }, expert: { react: 4, miss: 0.04, look: 0.3 } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch (_) { return [] } }
const save = (a) => { fs.mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 }); fs.writeFileSync(FILE, JSON.stringify(a), { mode: 0o600 }) }
let ACC = load(), GEN = 0, pass = 0, fail = 0
const ok = (c, name, extra) => { if (c) pass++; else fail++; console.log((c ? '  ✓ ' : '  ✗ ') + name + (c || extra === undefined ? '' : '　' + JSON.stringify(extra).slice(0, 400))) }
const note = (s) => console.log('  · ' + s)

async function auth(pathq, body) {
    const r = await fetch(URL0 + '/auth/v1/' + pathq, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await r.json().catch(() => null)
    if (!r.ok) throw new Error('auth ' + r.status + ' ' + ((j && (j.msg || j.error_description || j.error)) || ''))
    return j
}
async function token(a) {
    if (a.exp - 60 > Date.now() / 1000) return a.at
    const t = await auth('token?grant_type=refresh_token', { refresh_token: a.rt })
    a.at = t.access_token; a.rt = t.refresh_token; a.exp = t.expires_at || Math.floor(Date.now() / 1000) + (t.expires_in || 3600); save(ACC)
    return a.at
}
async function rpc(a, fn, args) {
    const h = { apikey: KEY, 'Content-Type': 'application/json', 'x-ol-client': `${CH}.${CV}.${GEN}` }
    if (a) { h.Authorization = 'Bearer ' + await token(a); h['x-ol-ctx'] = a.ctx }
    const r = await fetch(URL0 + '/rest/v1/rpc/' + fn, { method: 'POST', headers: h, body: JSON.stringify(args || {}) })
    const j = await r.json().catch(() => null)
    if (!r.ok) return { ok: false, reason: 'http', status: r.status, msg: j && (j.message || j.hint || j.code) }
    return j
}
async function boot() {
    const rs = await rpc(null, 'restart_state', { p_ch: CH }); GEN = (rs && rs.gen) || 0
    if (!CV) throw new Error('讀不到用戶端版本，請加 --cv')
    console.log(`環境 ${CH}　用戶端版本 ${CV}　世代 ${GEN}　核心版本 ${P.V}　QA 帳號 ${ACC.length} 個`)
}
const seat = (a) => rpc(a, 'seat_claim', { p_take: true })
const who = (x) => ACC.find((a) => a.name === x || a.name === '競測' + x) || null

// 一場戰鬥：開始 → 本機用 pilot 的水準操作（和玩家的用戶端一樣只產生「每格的方向與閃避」）→ 等到真實時間夠了 → 交出操作 → 等伺服器重演
async function battle(a, defName, pilot, opt) {
    opt = opt || {}
    const t0 = Date.now(), s = await rpc(a, 'pvp_start', { p_name: defName, p_key: opt.key || crypto.randomBytes(9).toString('base64url') })
    if (!s || !s.ok) return { start: s }
    if (opt.onStart) opt.onStart(s)
    const sim = new P.Sim(s.init, +s.seed, {}), mine = { a: (+s.seed % 2147483647) || 7 }
    const rnd = () => { mine.a = (mine.a * 48271) % 2147483647; return mine.a / 2147483647 } // 操作者自己的亂數（不能用到戰鬥的亂數，否則伺服器重演會對不起來）
    if (PILOTS[pilot]) sim.f[0].aip = Object.assign({}, sim.B.ai, PILOTS[pilot])
    const inp = []
    while (!sim.done) { let c = 0; if (PILOTS[pilot]) { const keep = sim.rai; sim.rai = rnd; c = sim.aiMove(sim.f[0], sim.f[1]); sim.rai = keep } inp.push(c); sim.step(c) }
    const res = sim.res, need = res.t / P.HZ * 1000 - (Date.now() - t0) + 400
    if (!opt.fast && need > 0) await wait(need)
    if (opt.hold) await opt.hold
    const tSub = Date.now(), body = { p_id: s.id, p_inp: opt.inp || P.encInp(inp), p_claim: opt.claim || { w: res.w, t: res.t, h: res.h } }
    const sub = await rpc(a, 'pvp_submit', body)
    if (!sub || !sub.ok) return { start: s, local: res, sub }
    let r = null
    for (let i = 0; i < 60; i++) { await wait(i < 6 ? 700 : 2000); r = await rpc(a, 'pvp_result', { p_id: s.id }); if (r && r.ok && r.st !== 'sub') break }
    return { start: s, local: res, sub, res: r, lat: Date.now() - tSub, id: s.id, inp: body.p_inp }
}
const line = (b) => b.res && b.res.ok ? `${b.res.win ? '勝' : '負'} ${(b.local.t / P.HZ).toFixed(1)}s　名次 #${b.res.ark}→#${b.res.ark1}${b.res.sw ? '（交換）' : ''}　結算 ${(b.lat / 1000).toFixed(1)}s` : JSON.stringify(b.sub || b.start || b.res).slice(0, 200)
function unpack(b64) { return JSON.parse(zlib.inflateRawSync(Buffer.from(b64, 'base64')).toString('utf8')) }

await boot()
if (cmd === 'setup') {
    const n = Math.min(NAMES.length, +arg('n', 7))
    for (let i = ACC.length; i < n; i++) {
        const t = await auth('signup', { data: {} })
        const a = { name: NAMES[i], uid: t.user.id, at: t.access_token, rt: t.refresh_token, exp: t.expires_at || Math.floor(Date.now() / 1000) + 3600, ctx: [1, 2, 3].map(() => crypto.randomBytes(5).toString('hex')).join('.') }
        ACC.push(a); save(ACC)
        const b = await rpc(a, 'account_bootstrap'), c = await rpc(a, 'claim_name', { p_name: a.name })
        if (!c || !c.ok) { console.log('取名失敗', a.name, JSON.stringify(c)); continue }
        await seat(a)
        const sv = await rpc(a, 'save_put', { p_data: { ep: (b && b.ep) || 2, gold: 0, cls: 'knight', bag: Array(48).fill(null), eq: {} }, p_rev: (b && b.save && b.save.rev) || 0 })
        console.log(`  建立 ${a.name}　存檔 ${sv && (sv.ok !== false) ? 'ok' : JSON.stringify(sv).slice(0, 120)}`)
        await wait(1200)
    }
    // 設定檔：只動這些 QA 帳號（條件：角色名相同、訪客、24 小時內建立）
    const rows = ACC.slice(0, n).map((a, i) => {
        const [cls, tier] = BUILDS[i % BUILDS.length], b = S.buildFor(cls, S.TIERS[tier - 1], i)
        let u = 0; const eq = {}; for (const s in b.eq) eq[s] = { u: ++u, k: b.eq[s][0], e: b.eq[s][1] }
        const xv = (L.CFG && L.CFG.job && L.CFG.job.xv) || 2, job = {}; for (const k in b.job) job[k] = Object.assign({ xv, xp: 0 }, b.job[k])
        return `('${a.uid}'::uuid, '${a.name}', '${JSON.stringify({ cls, eq, job, uid: u }).replace(/'/g, "''")}'::jsonb)`
    })
    const sql = `-- T-PVP Beta 競技場驗收用的 QA 訪客帳號（tools/pvp/pvp-live.mjs setup 產生）。只在內測服＋Beta 共用的 OLDLAND 專用專案執行。
-- 只改清單上的帳號：身分設成 tester（原本是 player 才改）、存檔寫入職業／裝備／技能。驗收結束後停權（見報告）。
begin;
select set_config('ol.reason', 'T-PVP Beta 競技場驗收 QA 帳號設定（pvp-live.mjs）', true);
create temp table _qa (id uuid, nm text, d jsonb) on commit drop;
insert into _qa values
${rows.join(',\n')};
do $$ begin
    if exists (select 1 from _qa q where not exists (select 1 from public.profiles p where p.id = q.id and p.name = q.nm and p.guest and p.role in ('player', 'tester') and p.created_at > now() - interval '24 hours')) then
        raise exception 'QA 帳號清單和資料庫對不起來（角色名、訪客、24 小時內建立）';
    end if;
    if exists (select 1 from _qa q where not exists (select 1 from public.saves s where s.user_id = q.id)) then raise exception '有 QA 帳號還沒有存檔'; end if;
end $$;
update public.profiles p set role = 'tester' from _qa q where p.id = q.id and p.role = 'player';
update public.saves s set data = s.data || q.d, rev = s.rev + 1 from _qa q where s.user_id = q.id;
select p.name, p.role, s.data ->> 'cls' as cls, (select count(*) from jsonb_object_keys(s.data -> 'eq')) as gear, s.rev from public.profiles p join public.saves s on s.user_id = p.id join _qa q on q.id = p.id order by p.name;
commit;
`
    const out = arg('out', path.join(os.tmpdir(), 'pvp-qa-setup.sql')); fs.writeFileSync(out, sql)
    console.log(`設定檔：${out}（${sql.length} 字元；貼到 SQL Editor 執行）`)
}
else if (!ACC.length) console.log('還沒有 QA 帳號：先跑 setup')
else if (cmd === 'fight') {
    const a = who(argv[1]); await seat(a)
    const b = await battle(a, (who(argv[2]) || { name: argv[2] }).name, argv[3] || 'skilled'); console.log(a.name, '→', argv[2], line(b))
}
else if (cmd === 'func') {
    const a = ACC[ACC.length - 1], other = ACC[0]; let r
    console.log('\n[1] 進入條件（真正的資料庫）')
    r = await rpc(null, 'pvp_state'); ok(r && r.ok === false, '沒登入：不能用', r)
    r = await rpc(a, 'seat_claim', { p_take: true }); ok(r && r.ok !== false, '取得操作權', r)
    for (const x of ACC) { await seat(x); r = await rpc(x, 'pvp_state'); if (!(r && r.ok && r.on && r.me)) ok(false, x.name + ' 進入排行榜', r) }
    r = await rpc(a, 'pvp_state'); ok(r.ok && r.on && r.me && r.me.rk > 0, `狀態：名次 #${r.me && r.me.rk}、今天剩 ${r.me && r.me.left} 次、可挑戰 ${(r.tg || []).length} 位`, r)
    const st = r
    { const h = { apikey: KEY, 'Content-Type': 'application/json', 'x-ol-client': `${CH}.${CV - 1}.${GEN}`, Authorization: 'Bearer ' + await token(a), 'x-ol-ctx': a.ctx }; const o = await (await fetch(URL0 + '/rest/v1/rpc/pvp_start', { method: 'POST', headers: h, body: JSON.stringify({ p_name: 'x', p_key: 'abcdefgh1' }) })).json(); note('舊版用戶端（?v=' + (CV - 1) + '）開始挑戰 → ' + JSON.stringify(o).slice(0, 80)) }
    console.log('\n[2] 排行榜與資料表保護')
    r = await rpc(a, 'pvp_board', { p_off: 0 }); ok(r.ok && Array.isArray(r.rows) && r.rows.length > 0, `排行榜 ${r.rows && r.rows.length} 列（共 ${r.total}）`, r)
    const rk = (r.rows || []).map((x) => x.rk); ok(rk.every((v, i) => v === i + 1), '名次連續、沒有重複', rk)
    ok(!JSON.stringify(r).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/), '排行榜不含帳號識別碼')
    for (const t of ['pvp_ladder', 'pvp_battles', 'pvp_replays', 'pvp_keys', 'title_owned', 'pvp_week_rw']) { const q = await fetch(`${URL0}/rest/v1/${t}?select=*&limit=1`, { headers: { apikey: KEY, Authorization: 'Bearer ' + await token(a) } }); const j = await q.json().catch(() => null); ok(!(Array.isArray(j) && j.length), `資料表 ${t} 不能直接讀`, j) }
    r = await rpc(a, 'pvp_svc', { p_op: 'next', p_args: {} }); ok(!r || r.ok === false || r.reason, '沒有服務金鑰不能呼叫驗證服務的函式', r)
    console.log('\n[3] 挑戰 → 交操作 → 伺服器重演')
    const tg = (st.tg || [])[0]
    if (!tg) ok(false, '沒有可以挑戰的對手（這個帳號已經是第一名？）')
    else {
        const b = await battle(a, tg.n, 'skilled')
        ok(b.sub && b.sub.ok, '交出操作', b.sub || b.start)
        ok(b.res && b.res.ok && b.res.st === 'done', `伺服器完成重演（${(b.lat / 1000).toFixed(1)} 秒）`, b.res)
        if (b.res && b.res.st === 'done') {
            ok(!!b.res.win === !!b.local.w, `伺服器的勝負和本機相同（${b.res.win ? '勝' : '負'}，${(b.local.t / P.HZ).toFixed(1)} 秒）`, b.res)
            ok(b.res.win ? (b.res.sw ? b.res.ark1 === tg.rk : true) : b.res.ark1 === b.res.ark, `名次 #${b.res.ark} → #${b.res.ark1}${b.res.sw ? '（和對手交換）' : ''}`, b.res)
            r = await rpc(a, 'pvp_submit', { p_id: b.id, p_inp: b.inp, p_claim: { w: 1 } }); ok(r && (r.st === 'done' || r.ok === false), '已結算的場次再交一次：不會重算', r)
            const mine = await rpc(a, 'pvp_list', { p_kind: 'atk' }); ok(mine.ok && (mine.rows || []).some((x) => x.id === b.id), '我的挑戰紀錄有這一場', mine)
            const d = who(tg.n); if (d) { const dl = await rpc(d, 'pvp_list', { p_kind: 'def' }); ok(dl.ok && (dl.rows || []).some((x) => x.id === b.id), '對手的防守紀錄有這一場', dl) }
            const pub = await rpc(other, 'pvp_list', { p_kind: 'pub' }); ok(pub.ok && (pub.rows || []).some((x) => x.id === b.id), '公開戰報有這一場（第三人看得到）', pub)
            ok(!JSON.stringify(pub).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) || JSON.stringify(pub).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g).every((u) => !ACC.some((x) => x.uid === u)), '公開戰報不含玩家的帳號識別碼')
            const rp = await rpc(other, 'pvp_replay', { p_id: b.id }); ok(rp.ok && typeof rp.data === 'string', `第三人可以取得回放（壓縮後 ${rp.data ? Math.round(rp.data.length * 0.75 / 1024 * 10) / 10 : 0} KB）`, rp)
            if (rp.ok && rp.data) {
                const rep = unpack(rp.data), bad = P.checkReplay(rep); ok(!bad, '回放通過格式檢查', bad)
                ok(rep.res.w === b.local.w && rep.res.t === b.local.t && rep.res.h === b.local.h, '回放記的勝負、長度、雜湊和本機逐格模擬完全相同', [rep.res, b.local])
                const x = P.run(b.start.init, +b.start.seed, P.decInp(b.inp, 99999), {}); ok(JSON.stringify(x.rep.fr) === JSON.stringify(rep.fr) && JSON.stringify(x.rep.ev) === JSON.stringify(rep.ev), `伺服器的回放和本機重演的每一格、每一個事件都相同（${rep.fr.length} 張畫面、${rep.ev.reduce((n, e) => n + e[1].length, 0)} 個事件）`)
            }
        }
    }
    console.log('\n[4] 竄改與例外')
    const st2 = await rpc(ACC[2], 'pvp_state'), t2 = (st2.tg || [])[0]
    if (t2) {
        let b = await battle(ACC[2], t2.n, 'still', { claim: { w: 1, t: 30, h: 'ffffffff' } })
        ok(b.res && b.res.st === 'done' && !b.res.win === !b.local.w, `謊報勝利（實際站著不動）：伺服器以重演為準 → ${b.res && b.res.win ? '勝' : '負'}`, b.res)
        b = await battle(ACC[2], t2.n, 'skilled', { fast: true })
        ok(b.res && b.res.st === 'done' && !b.res.win, '不等時間就交出整場操作（加速）：判負', b.res)
        b = await battle(ACC[2], t2.n, 'skilled', { inp: 'm1.2,3:d-4_5' })
        ok(b.res && b.res.st === 'done' && !b.res.win, '操作紀錄格式不對：判負、不會卡住', b.res || b.sub)
        r = await rpc(ACC[3], 'pvp_result', { p_id: b.start.id }); note('已結算的場次是公開戰報，第三人查得到（只有角色名、職業、名次）：' + (r && r.ok ? '是' : '否'))
    }
    console.log(`\n結果：通過 ${pass}、失敗 ${fail}`)
}
else if (cmd === 'race') {
    for (const x of ACC) { await seat(x); await rpc(x, 'pvp_state') }
    const board = async () => (await rpc(ACC[0], 'pvp_board', { p_off: 0 })).rows || []
    let rows = await board(); const rkOf = (n) => (rows.find((x) => x.n === n) || {}).rk
    console.log('\n[1] 兩個人同時挑戰同一位對手，同時交出勝利的操作')
    // 找「同一位對手」同時出現在兩個帳號的可挑戰名單裡
    const sts = []; for (const x of ACC) sts.push(await rpc(x, 'pvp_state'))
    let pick = null
    for (let i = 0; i < ACC.length && !pick; i++) for (let j = i + 1; j < ACC.length && !pick; j++) { const c = (sts[i].tg || []).map((t) => t.n).filter((n) => (sts[j].tg || []).some((t) => t.n === n)); if (c.length && sts[i].me.left > 0 && sts[j].me.left > 0) pick = [ACC[i], ACC[j], c[c.length - 1]] }
    if (!pick) ok(false, '找不到兩個帳號共同的對手')
    else {
        const [A, B, C] = pick, before = { a: rkOf(A.name), b: rkOf(B.name), c: rkOf(C) }
        note(`${A.name}(#${before.a}) 與 ${B.name}(#${before.b}) 同時挑戰 ${C}(#${before.c})`)
        let go; const gate = new Promise((r) => { go = r })
        const pa = battle(A, C, 'expert', { hold: gate }), pb = battle(B, C, 'expert', { hold: gate })
        await wait(63000); go()
        const [ba, bb] = await Promise.all([pa, pb]); console.log('    ' + A.name + '：' + line(ba)); console.log('    ' + B.name + '：' + line(bb))
        rows = await board(); const rk = rows.map((x) => x.rk)
        ok(rk.every((v, i) => v === i + 1) && new Set(rows.map((x) => x.n)).size === rows.length, '結算後排行榜名次仍然連續、沒有重複或消失的人', rk)
        const wins = [ba, bb].filter((b) => b.res && b.res.win), sw = [ba, bb].filter((b) => b.res && b.res.sw)
        ok(sw.length <= 1 || sw[0].res.ark1 !== sw[1].res.ark1, `兩場勝利不會換到同一個名次（勝 ${wins.length} 場、交換 ${sw.length} 場）`)
        note(`之後：${A.name} #${rkOf(A.name)}　${B.name} #${rkOf(B.name)}　${C} #${rkOf(C)}`)
    }
    console.log('\n[2] 同一場的結果同時交 6 次')
    { const a = ACC.find((x, i) => sts[i].me && sts[i].me.left > 1 && (sts[i].tg || []).length && (!pick || (x !== pick[0] && x !== pick[1]))) || ACC[0], st = await rpc(a, 'pvp_state'), tg = (st.tg || [])[0]
        if (tg) {
            const s = await rpc(a, 'pvp_start', { p_name: tg.n, p_key: 'race2' + crypto.randomBytes(5).toString('hex') }); ok(s.ok, '開始', s)
            const again = await Promise.all([1, 2, 3].map(() => rpc(a, 'pvp_start', { p_name: tg.n, p_key: 'x' + crypto.randomBytes(8).toString('hex') })))
            ok(again.every((r) => r.ok === false && r.reason === 'busy'), '還有一場沒打完時同時再開 3 場：全部被擋（busy）', again.map((r) => r.reason || r.ok))
            const st1 = await rpc(a, 'pvp_state'); ok(st1.me.left === st.me.left - 1, `只扣一次挑戰次數（${st.me.left} → ${st1.me.left}）`)
            const subs = await Promise.all([1, 2, 3, 4, 5, 6].map(() => rpc(a, 'pvp_submit', { p_id: s.id, p_inp: 'A', p_claim: null })))
            ok(subs.every((r) => r && r.ok), '6 個請求都得到回應、沒有錯誤', subs.map((r) => r.st || r.reason))
            let r; for (let i = 0; i < 30; i++) { await wait(1500); r = await rpc(a, 'pvp_result', { p_id: s.id }); if (r.st !== 'sub') break }
            const l = await rpc(a, 'pvp_list', { p_kind: 'atk' }); ok((l.rows || []).filter((x) => x.id === s.id).length === 1, '戰報裡這一場只有一筆', (l.rows || []).length)
            const st3 = await rpc(a, 'pvp_state'); ok(st3.me.l + st3.me.w === st.me.l + st.me.w + 1, `勝負只計一次（${st.me.w} 勝 ${st.me.l} 負 → ${st3.me.w} 勝 ${st3.me.l} 負）`, st3.me)
        }
    }
    console.log('\n[3] 同一把冪等金鑰同時開始 4 次')
    { const i = ACC.findIndex((x, k) => sts[k].me && sts[k].me.left > 1 && (sts[k].tg || []).length > 0 && (!pick || (x !== pick[0] && x !== pick[1]))), a = ACC[i < 0 ? 0 : i], st = await rpc(a, 'pvp_state'), tg = (st.tg || [])[0]
        if (tg && st.me.left > 0 && !st.open) {
            const key = 'idem' + crypto.randomBytes(6).toString('hex'), rs = await Promise.all([1, 2, 3, 4].map(() => rpc(a, 'pvp_start', { p_name: tg.n, p_key: key })))
            const ids = new Set(rs.filter((r) => r.ok).map((r) => r.id)); ok(rs.every((r) => r.ok) && ids.size === 1, '4 個請求得到同一場', rs.map((r) => r.id || r.reason))
            const st1 = await rpc(a, 'pvp_state'); ok(st1.me.left === st.me.left - 1, `只扣一次（${st.me.left} → ${st1.me.left}）`)
            await rpc(a, 'pvp_submit', { p_id: [...ids][0], p_inp: 'A', p_claim: null })
        } else note('這個帳號沒有可用的次數，略過')
    }
    console.log(`\n結果：通過 ${pass}、失敗 ${fail}`)
}
else if (cmd === 'load') {
    const rounds = +arg('rounds', 1), lat = []
    for (const x of ACC) { await seat(x); await rpc(x, 'pvp_state') }
    for (let k = 0; k < rounds; k++) {
        let go; const gate = new Promise((r) => { go = r }), ps = []
        for (const x of ACC) { const st = await rpc(x, 'pvp_state'), tg = (st.tg || [])[Math.floor(Math.random() * (st.tg || []).length)]; if (tg && st.me.left > 0 && !st.open) ps.push(battle(x, tg.n, ['casual', 'skilled', 'expert'][ps.length % 3], { hold: gate }).then((b) => ({ x, b }))) }
        await wait(63000); const t0 = Date.now(); go()
        const rs = await Promise.all(ps)
        for (const { x, b } of rs) { console.log('    ' + x.name + '：' + line(b)); if (b.res && b.res.st === 'done') { lat.push(b.lat); ok(!!b.res.win === !!b.local.w, x.name + ' 伺服器與本機勝負相同') } else ok(false, x.name + ' 沒有結算', b.res || b.sub || b.start) }
        console.log(`  第 ${k + 1} 輪：${rs.length} 場同時交出，全部結算花了 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`)
    }
    lat.sort((a, b) => a - b); if (lat.length) console.log(`  交出 → 結算：中位數 ${(lat[lat.length >> 1] / 1000).toFixed(1)} 秒、最慢 ${(lat[lat.length - 1] / 1000).toFixed(1)} 秒（${lat.length} 場）`)
    const rows = (await rpc(ACC[0], 'pvp_board', { p_off: 0 })).rows || []; ok(rows.map((x) => x.rk).every((v, i) => v === i + 1), '排行榜名次連續')
    console.log(`\n結果：通過 ${pass}、失敗 ${fail}`)
}
else if (cmd === 'titles') {
    // 稱號的多人同步：甲佩戴 → 取得展示憑證（放進大廳封包）→ 其他玩家把「角色名、稱號、憑證」交給伺服器核對
    const a = ACC[0], b = ACC[1], c = ACC[2]; for (const x of [a, b, c]) await seat(x)
    const chk = async (viewer, rows) => rpc(viewer, 'title_show_ok', { p_q: rows })
    let r = await rpc(a, 'title_list'); ok(r.ok && r.on, `甲的稱號收藏：${(r.own || []).map((x) => x.c + (x.exp && new Date(x.exp) < new Date() ? '（已過期）' : '')).join('、') || '沒有'}`, r)
    const live = (r.own || []).filter((x) => !x.exp || new Date(x.exp) > new Date()), dead = (r.own || []).filter((x) => x.exp && new Date(x.exp) <= new Date())
    if (!live.length) { note('甲沒有有效的稱號：先用 SQL Editor 發一個'); }
    else {
        const code = live[0].c
        r = await rpc(a, 'title_wear', { p_code: code }); ok(r.ok && r.wear === code, '甲佩戴「' + code + '」', r)
        const tk = await rpc(a, 'title_tok'); ok(tk.ok && tk.c === code && /^[0-9a-f]{16}$/.test(tk.tok || ''), '甲取得展示憑證（16 碼）')
        r = await chk(b, [[a.name, code, tk.tok]]); ok(Array.isArray(r) && r[0] === true, '乙核對甲的稱號：有效', r)
        r = await chk(c, [[a.name, code, tk.tok]]); ok(Array.isArray(r) && r[0] === true, '丙核對甲的稱號：有效（每個人看到的都一樣）', r)
        r = await chk(b, [[b.name, code, tk.tok]]); ok(r[0] === false, '把甲的憑證套在乙的名字上：無效', r)
        r = await chk(b, [[a.name, code, tk.tok.slice(0, 13) + (tk.tok.slice(13) === 'abc' ? 'abd' : 'abc')]]); ok(r[0] === false, '竄改憑證：無效', r)
        r = await chk(b, [[a.name, code === 'pvp1' ? 'pvp2' : 'pvp1', tk.tok]]); ok(r[0] === false, '同一張憑證換成別的稱號：無效', r)
        const tb0 = await rpc(b, 'title_list'), bc = ((tb0.own || []).find((x) => !x.exp || new Date(x.exp) > new Date()) || {}).c
        if (bc) { await rpc(b, 'title_wear', { p_code: bc }); const tb = await rpc(b, 'title_tok'); r = await chk(c, [[a.name, code, tk.tok], [b.name, bc, tb.tok], [a.name, bc, tb.tok], ['不存在的人', code, tk.tok]]); ok(JSON.stringify(r) === '[true,true,false,false]', '丙一次核對四筆（甲、乙、乙的憑證套在甲身上、不存在的人）：' + JSON.stringify(r)) }
        r = await rpc(a, 'title_wear', { p_code: 'pvp5' }); ok(r.ok === false && r.reason === 'none', '佩戴沒有的稱號：拒絕', r)
        if (dead.length) { r = await rpc(a, 'title_wear', { p_code: dead[0].c }); ok(r.ok === false && r.reason === 'exp', '佩戴已過期的稱號：拒絕（收藏裡仍然看得到）', r) }
        r = await rpc(a, 'title_wear', { p_code: null }); ok(r.ok && r.wear === null, '甲取下稱號', r)
        r = await chk(b, [[a.name, code, tk.tok]]); ok(r[0] === false, '甲取下後，乙再核對舊憑證：無效（別人不會繼續看到）', r)
        r = await rpc(null, 'title_show_ok', { p_q: [[a.name, code, tk.tok]] }); ok((Array.isArray(r) && r.length === 0) || (r && r.status === 401), '沒登入不能核對', r)
        await rpc(a, 'title_wear', { p_code: code })
        const st = await rpc(b, 'pvp_board', { p_off: 0 }); const row = (st.rows || []).find((x) => x.n === a.name); note('排行榜上甲的那一列：' + JSON.stringify(row).slice(0, 200))
    }
    console.log(`\n結果：通過 ${pass}、失敗 ${fail}`)
}
else if (cmd === 'pub') {
    // 公開戰報：進行中、等待驗證、驗證失敗（加速、格式不對）的場次都不能出現；通過驗證的才公開，非參與者可以取得回放。
    const a = who(argv[1]) || ACC[ACC.length - 1], viewer = ACC[0], viewer2 = ACC[1]; for (const x of ACC) await seat(x)
    const pubHas = async (v, id) => { const r = await rpc(v, 'pvp_list', { p_kind: 'pub' }); return !!(r.ok && (r.rows || []).some((x) => x.id === id)) }
    const st = await rpc(a, 'pvp_state'), tg = (st.tg || []).filter((x) => x.n !== viewer.name && x.n !== viewer2.name)[0] || (st.tg || [])[0]
    if (!tg) { console.log('沒有可挑戰的對手'); process.exit(1) }
    console.log(`\n[1] ${a.name} 挑戰 ${tg.n}；旁觀者：${viewer.name}、${viewer2.name}（都不是這一場的參與者：${viewer.name !== tg.n && viewer2.name !== tg.n}）`)
    // 一場正常的戰鬥，分段檢查：進行中 → 交出後（等待驗證）→ 驗證完成
    let seen = { open: null, sub: null, subSt: null }, rel
    const hold = new Promise((r) => { rel = r })
    let id = null
    const pb = battle(a, tg.n, 'skilled', { hold, onStart: (x) => { id = x.id } })
    for (let i = 0; i < 40 && !id; i++) await wait(250)
    ok(!!id, '開始一場挑戰')
    await wait(3000)
    seen.open = await pubHas(viewer, id); ok(seen.open === false, '進行中的場次：不在公開戰報')
    let r = await rpc(viewer, 'pvp_replay', { p_id: id }); ok(r.ok === false, '進行中的場次：旁觀者拿不到回放（' + r.reason + '）', r)
    rel(); 
    // 交出的瞬間到驗證服務處理之間：連續查，只要查到的時候還在等待驗證，就不能在公開戰報裡
    let subSeen = 0, leak = 0
    for (let i = 0; i < 400; i++) { const q = await rpc(a, 'pvp_result', { p_id: id }); if (q && q.st === 'sub') { const h = await pubHas(viewer, id), rr = await rpc(viewer, 'pvp_replay', { p_id: id }), q2 = await rpc(a, 'pvp_result', { p_id: id }); if (q2 && q2.st === 'sub') { subSeen++; if (h || rr.ok) leak++ } } /* 前後兩次都還在等待驗證，中間查到的才算數（否則是查的當下剛好結算完） */ else if (q && q.st === 'done') break; await wait(250) }
    const b = await pb
    ok(subSeen > 0, `等待驗證的期間查了 ${subSeen} 次`); ok(leak === 0, '等待驗證的場次：不在公開戰報、旁觀者拿不到回放')
    ok(b.res && b.res.st === 'done', '驗證完成：' + line(b), b.res)
    ok(await pubHas(viewer, id) && await pubHas(viewer2, id), '驗證完成後：兩位旁觀者的公開戰報都有這一場')
    const pl = await rpc(viewer, 'pvp_list', { p_kind: 'pub' }), row = (pl.rows || []).find((x) => x.id === id)
    ok(row && !/[0-9a-f]{8}-[0-9a-f]{4}-/.test(JSON.stringify(Object.assign({}, row, { id: '' }))), '公開戰報的那一列除了場次編號，沒有任何帳號識別碼', row)
    console.log('\n[2] 非參與者觀看與下載')
    const rp = await rpc(viewer, 'pvp_replay', { p_id: id }); ok(rp.ok && typeof rp.data === 'string', `旁觀者取得回放（${Math.round(rp.data.length * 0.75 / 102.4) / 10} KB）`, rp)
    const rp2 = await rpc(viewer2, 'pvp_replay', { p_id: id }); ok(rp2.ok && rp2.data === rp.data, '另一位旁觀者拿到的是同一份')
    ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(JSON.stringify(Object.assign({}, rp.meta, { id: '' }))), '回放的說明資料沒有帳號識別碼', rp.meta)
    // 下載檔＝用戶端 download() 寫出的內容；匯入＝用戶端 onFile() 的檢查（大小、JSON、olr 標記、解壓、版本、格式）
    const file = JSON.stringify({ olr: 1, id, at: rp.meta.at || null, data: rp.data })
    const imp = (txt) => { if (txt.length > 600000) return 'size'; let j; try { j = JSON.parse(txt) } catch (_) { return 'json' } if (!j || typeof j !== 'object' || j.olr !== 1 || typeof j.data !== 'string') return 'mark'; let o; try { o = unpack(j.data) } catch (_) { return 'pack' } if (!o || typeof o !== 'object') return 'pack'; const bad = P.checkReplay(o); return bad ? (bad === 'ver' ? 'ver' : 'fmt:' + bad) : o }
    const o = imp(file); ok(typeof o === 'object', `下載檔（${Math.round(file.length / 102.4) / 10} KB）可以匯入`, o)
    if (typeof o === 'object') {
        const loc = P.run(b.start.init, +b.start.seed, P.decInp(b.inp, 99999))
        ok(JSON.stringify(o.fr) === JSON.stringify(loc.rep.fr) && JSON.stringify(o.ev) === JSON.stringify(loc.rep.ev), `下載檔的每一格、每一個事件和實際戰鬥相同（${o.fr.length} 張畫面、${o.ev.length} 個事件）`)
        ok(o.res && !!o.res.w === !!b.res.win, '下載檔記的勝負和伺服器結算相同')
        ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/.test(JSON.stringify(o)) && !/eyJ|token|email|@/.test(JSON.stringify(o)), '回放內容沒有帳號識別碼、憑證或信箱')
        ok(Object.keys(o.a.eq || {}).length === 0 && Object.keys(o.d.eq || {}).length === 0 && !o.a.job && !o.d.job, '回放內容不帶裝備清單、強化等級與技能樹（只有出戰的技能名稱，畫面要用）', { a: o.a, d: o.d })
        // 竄改：改勝負、截斷、改版本、塞大檔、不是 JSON、不是回放
        const pack = (x) => zlib.deflateRawSync(Buffer.from(JSON.stringify(x)), { level: 9 }).toString('base64')
        const t1 = JSON.parse(JSON.stringify(o)); t1.res.w = t1.res.w ? 0 : 1
        note('把勝負改掉再匯入：' + (typeof imp(JSON.stringify({ olr: 1, data: pack(t1) })) === 'object' ? '可以播放，但只是本機播放（不上傳、不影響排名；畫面仍照事件演出）' : '拒絕'))
        const t2 = JSON.parse(JSON.stringify(o)); t2.core = 0; t2.v = 2; ok(imp(JSON.stringify({ olr: 1, data: pack(t2) })) === 'ver', '不同版本的回放：拒絕')
        const t3 = JSON.parse(JSON.stringify(o)); t3.fr = 'x'; ok(String(imp(JSON.stringify({ olr: 1, data: pack(t3) }))).startsWith('fmt'), '畫面資料被換掉：拒絕')
        const t4 = JSON.parse(JSON.stringify(o)); t4.ev.push([999999999, 99, '<img src=x onerror=alert(1)>']); ok(String(imp(JSON.stringify({ olr: 1, data: pack(t4) }))).startsWith('fmt'), '塞入不認得的事件與標記文字：拒絕')
        const t5 = JSON.parse(JSON.stringify(o)); t5.a.n = '<script>alert(1)</script>'.repeat(3); ok(String(imp(JSON.stringify({ olr: 1, data: pack(t5) }))).startsWith('fmt'), '角色名塞入過長的標記文字：拒絕')
        ok(imp(JSON.stringify({ olr: 1, data: rp.data.slice(0, rp.data.length >> 1) })) === 'pack', '截斷的檔案：拒絕')
        ok(imp(file.slice(0, -20)) === 'json', '不完整的 JSON：拒絕'); ok(imp('{"hello":1}') === 'mark', '不是回放的 JSON：拒絕'); ok(imp('x'.repeat(600001)) === 'size', '超過大小上限：拒絕')
    }
    console.log('\n[3] 驗證失敗的場次')
    for (const [nm, opt] of [['加速（不等時間就交出）', { fast: true }], ['操作紀錄格式不對', { inp: 'm1.2,3:d-4_5' }]]) {
        const s2 = await rpc(a, 'pvp_state'), t = (s2.tg || [])[0]; if (!t) { note('沒有對手，略過：' + nm); continue }
        const x = await battle(a, t.n, 'skilled', opt)
        ok(x.res && x.res.st === 'done' && !x.res.win, nm + '：判負', x.res || x.sub || x.start)
        ok(!(await pubHas(viewer, x.id)) && !(await pubHas(a, x.id)), nm + '：不在公開戰報（連本人也看不到它被公開）')
        r = await rpc(viewer, 'pvp_replay', { p_id: x.id }); ok(r.ok === false, nm + '：沒有回放可以觀看或下載（' + r.reason + '）', r)
        const ml = await rpc(a, 'pvp_list', { p_kind: 'atk' }); ok((ml.rows || []).some((y) => y.id === x.id), nm + '：本人的挑戰紀錄裡看得到這一場（落敗）')
        const dl = await rpc(ACC.find((y) => y.name === t.n) || viewer, 'pvp_list', { p_kind: 'def' }); note(nm + '：防守方的紀錄' + ((dl.rows || []).some((y) => y.id === x.id) ? '有這一場（防守成功）' : '沒有這一場'))
    }
    console.log(`\n結果：通過 ${pass}、失敗 ${fail}`)
}
else console.log('用法見檔案開頭')
