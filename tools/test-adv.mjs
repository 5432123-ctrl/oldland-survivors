// 二轉（進階職業，v1.15.0 起正式開放）伺服器規則的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql（正式開服的樣子：沒有 loot_beta，全部用一般玩家測）。
//   node tools/test-adv.mjs
// 驗證：一般玩家一轉滿級才能二轉出征、用勇者手記；不能從存檔自己加等級；二轉的經驗、等級上限、曲線、
//       技能點由伺服器算；一轉的紀錄不受影響；存檔改不了二轉進度；勇者手記與回溯沙漏照二轉的曲線；二轉沿用一轉的裝備。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const { db, rpc, user } = await boot()
const cfg = async (k) => (await db.query(`select v from public.game_config where k = $1`, [k])).rows[0].v
const P = await cfg('loot'), T = P, J = T.job, jobCfg = globalThis.OL_LOOT.CFG.job // 二轉正式開放後只有一份設定
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const age = (run, secs) => db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [run, String(secs)])
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const clone = (o) => JSON.parse(JSON.stringify(o))
const keyed = (x) => JSON.stringify(x && typeof x === 'object' && !Array.isArray(x) ? Object.entries(x).sort() : x) // 資料庫會重排物件的鍵
const need1 = (l) => { const [a, b, c] = J.curve; return Math.round((a + b * (l - 1) + c * (l - 1) ** 2) / 10) * 10 }
const need2 = (l) => need1(l) * J.adv.paladin.mul
const runXp = (d, mob, el, king, lord, won) => Math.floor(((Math.min(mob, J.cap[d]) * J.kill.mob + el * J.kill.elite + king * J.kill.king + lord * J.kill.lord) * J.df[d] + (won ? J.clear[d] : 0)) * J.rate)
const addXp = (lv, xp, v, nd, mx) => { if (lv < mx) { xp += v; while (lv < mx && xp >= nd(lv)) { xp -= nd(lv); lv++ } if (lv >= mx) xp = 0 } return { lv, xp } }
const put = async (uid, data, rev) => { const r = await call(uid, 'save_put', { p_data: data, p_rev: rev }); if (r.ok && !r.data) r.data = (await getSave(uid)).data; return r }
const rec = (lv, o = {}) => ({ lv, xp: 0, n: {}, load: null, rs: 0, xv: 2, ...o })

// ── 設定：正式設定就有二轉 ──
ok(Object.keys(P.job.adv).length === 9 && Object.keys(P.job.adv).every((c) => P.job.nodes[c]) && !(await one(`select 1 from public.game_config where k = 'loot_beta'`)), '正式設定（loot）就有 9 個二轉職業的 job.adv 與節點表（不靠測試設定）', Object.keys(P.job.adv || {}))
ok(P.job.base && P.job.base.paladin === 'knight' && P.job.base.darkknight === 'knight', '正式設定有 job.base（只用來判斷裝備穿戴）')
ok(T.job.adv.paladin.max === 70 && T.job.adv.paladin.mul === 5 && T.job.nodes.paladin && T.job.nodes.darkknight, '騎士二轉：上限 70、曲線 ×5、兩個分支都有節點表')
ok(P.job.max === 50 && jobCfg.max === P.job.max && ['curve', 'rate', 'kill', 'clear', 'df', 'cap', 'book'].every((k) => keyed(P.job[k]) === keyed(jobCfg[k])), '一轉上限 50；JOB 經驗曲線與產出參數和用戶端 src/loot.js 相同')

// ── 曲線 ──
const jp = (await one(`select public._job_j($1::jsonb, 'paladin') j`, [JSON.stringify(J)])).j
const sn = (await db.query(`select l, public._job_need($1::jsonb, l) as n from generate_series(1, 69) l`, [JSON.stringify(jp.curve)])).rows
ok(jp.max === 70 && sn.every((x) => x.n === need2(x.l)), '二轉每一級的需求 = 一轉同等級 × 5（1–69 級，伺服器與用戶端一致）', sn.filter((x) => x.n !== need2(x.l)).slice(0, 3))
const t50 = sn.filter((x) => x.l < 50).reduce((a, x) => a + x.n, 0), t70 = sn.reduce((a, x) => a + x.n, 0)
ok(t50 === 804300, `二轉 1→50 共 ${t50}（規格 804,300）`)
console.log(`  二轉 50→70 共 ${t70 - t50}，1→70 共 ${t70}；技能點 Lv70 = ${(await one('select public._job_sp(70) s')).s}`)
const jk = (await one(`select public._job_j($1::jsonb, 'knight') j`, [JSON.stringify(J)])).j
ok(jk.max === 50 && (await one(`select public._job_need($1::jsonb, 10) n`, [JSON.stringify(jk.curve)])).n === need1(10), '一轉職業的上限與曲線不受影響')

// ── 帳號：A、B 都是一般玩家（role = player）──
const A = await user('adv-a@example.com'), B = await user('adv-b@example.com')
await call(A, 'account_bootstrap', {}); await call(B, 'account_bootstrap', {})
ok((await db.query(`select role from public.profiles where id in ($1, $2)`, [A, B])).rows.every((x) => x.role === 'player'), '兩個帳號都是一般玩家')
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`) // 和正式站一樣：所有帳號的 JOB 進度都由伺服器把關
await call(A, 'save_put', { p_data: mkSave(), p_rev: 0 }); await call(B, 'save_put', { p_data: mkSave(), p_rev: 0 })

// ── 一轉滿級：可以二轉出征、用勇者手記；存檔自己加的等級不承認 ──
await setSave(B, mkSave({ cls: 'knight', job: { knight: rec(50) }, bag: [{ u: 1, k: 'jobbook', n: 5 }, ...Array(47).fill(null)], uid: 1 }))
let revB = (await getSave(B)).rev
let r = await call(B, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'paladin' })
ok(r.ok && r.run && (await one(`select cls from public.runs where id = $1`, [r.run])).cls === 'paladin', '一般玩家（一轉 Lv50）以聖騎士開場 → 可以，場次記的職業正確', r)
r = await call(B, 'use_jobbook', { p_cls: 'paladin', p_rev: revB })
ok(r.ok && r.xp === J.book && r.data.job.paladin.lv === addXp(1, 0, J.book, need2, 70).lv && r.data.bag[0].n === 4, '一般玩家對聖騎士使用勇者手記 → 照二轉曲線升級、扣 1 本', r); revB = r.rev
let s = (await getSave(B)).data, t = clone(s); t.cls = 'paladin'; t.job.paladin = rec(30, { n: { hsword: 1, hsword_m: 5 } })
r = await put(B, t, revB); revB = r.rev
const lvB = s.job.paladin.lv
ok(r.ok && r.fixed && r.data.job.paladin.lv === lvB && !(r.data.job.paladin.n || {}).hsword_m, `在存檔裡把聖騎士寫成 Lv30、配好點 → 等級維持雲端的 Lv ${lvB}、配點退回`, r.data && r.data.job.paladin)
r = await call(B, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
ok(r.ok && r.run, '一般玩家的騎士照常出征', r)

// ── 一般玩家：一轉沒滿級 → 沒有資格 ──
await setSave(A, mkSave({ cls: 'knight', job: { knight: rec(49) } }))
let rev = (await getSave(A)).rev
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'paladin' })
ok(r.ok === false && r.reason === 'cls', '一般玩家、騎士 Lv49 → 不能以聖騎士開場', r)
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'darkknight' })
ok(r.ok === false && r.reason === 'cls', '一般玩家、騎士 Lv49 → 不能以闇騎士開場', r)
s = (await getSave(A)).data; t = clone(s); t.job.paladin = rec(1, { n: { hsword: 1, hsword_m: 1 } })
r = await put(A, t, rev); rev = r.rev
ok(r.ok && !Object.keys((r.data.job.paladin || {}).n || {}).filter((k) => k !== 'hsword').length, '沒有資格時在二轉技能樹配點 → 退回', r.data && r.data.job.paladin)

// ── 一般玩家：一轉滿級 → 可以二轉，經驗進二轉、不影響一轉 ──
const KN = rec(50, { n: { flame: 1, kice: 1, guard: 1, flame_m: 5, kp_hp: 3 }, load: ['flame', 'kice', 'guard'] })
await setSave(A, mkSave({ cls: 'paladin', job: { knight: KN }, bag: [{ u: 1, k: 'jobbook', n: 9 }, ...Array(47).fill(null)], uid: 1 }))
rev = (await getSave(A)).rev
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'paladin' }); let run = r.run
ok(r.ok && run, '一般玩家、騎士 Lv50 → 可以用聖騎士開場', r)
await age(run, 300); for (let i = 0; i < 4; i++) await call(A, 'run_drop', { p_run: run, p_src: 'goblin' })
await age(run, 650); await call(A, 'run_drop', { p_run: run, p_src: 'lord' })
let R = await one(`select elites, kings, lords from public.runs where id = $1`, [run])
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 644, p_gold: 100, p_kills: 3000 + R.elites + 1, p_won: true, p_hp50: false, p_king: false, p_first: true })
let want = runXp(0, 3000, R.elites, 0, 1, true)
let w = addXp(1, 0, want, need2, 70)
ok(r.ok && r.sum.job && r.sum.job.cls === 'paladin' && r.sum.job.xp === want, `聖騎士通關普通：JOB 經驗 ${want}（和一轉同一套產出公式，沒有加成）`, r.sum && r.sum.job)
ok(r.data.job.paladin.lv === w.lv && r.data.job.paladin.xp === w.xp, `二轉用 5 倍曲線：${want} 經驗 → Lv ${w.lv}（一轉同樣經驗會到 Lv ${addXp(1, 0, want, need1, 50).lv}）`, r.data.job.paladin)
const srt = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
ok(srt(r.data.job.knight.n) === srt(KN.n) && r.data.job.knight.lv === 50, '一轉騎士的等級與配點完全沒動', r.data.job.knight)
rev = r.rev

// ── 勇者手記：照二轉曲線 ──
const p0 = r.data.job.paladin
r = await call(A, 'use_jobbook', { p_cls: 'paladin', p_rev: rev })
const w3 = addXp(p0.lv, p0.xp, J.book, need2, 70)
ok(r.ok && r.data.job.paladin.lv === w3.lv && r.data.job.paladin.xp === w3.xp, `勇者手記 +${J.book} 進聖騎士（照二轉曲線）`, r.data && r.data.job.paladin); rev = r.rev
r = await call(A, 'use_jobbook', { p_cls: 'knight', p_rev: rev })
ok(r.ok === false, '騎士已滿級：勇者手記不能用在騎士（維持原規則）', r)

// ── 存檔改不了二轉進度；配點超過等級可得的點數 → 退回 ──
s = (await getSave(A)).data; t = clone(s); t.job.paladin.lv = 70
r = await put(A, t, rev); ok(r.ok && r.fixed && r.data.job.paladin.lv === s.job.paladin.lv, '把聖騎士改成 Lv70 → 換回雲端的等級', r.data && r.data.job.paladin); rev = r.rev
t = clone(s); t.job.darkknight = rec(40)
r = await put(A, t, rev); ok(r.ok && r.data.job.darkknight.lv === 1, '憑空多一個 Lv40 的闇騎士 → 變回 Lv 1', r.data && r.data.job.darkknight); rev = r.rev
t = clone((await getSave(A)).data); t.job.paladin.n = { hsword: 1, hsword_m: 5, aegis: 1, aegis_m: 5, sanct: 1, sanct_m: 5, lance: 1, lance_m: 5, pp_vit: 5, pp_faith: 5 }
r = await put(A, t, rev); ok(r.ok && r.fixed && !r.data.job.paladin.n.hsword_m, `Lv ${s.job.paladin.lv} 的聖騎士配了 33 點 → 全部退回`, r.data && r.data.job.paladin); rev = r.rev
t = clone((await getSave(A)).data); t.job.paladin.n = { hsword: 1, hsword_m: 1 }; t.job.paladin.load = ['hsword', 'flame', 'kice', 'guard']
r = await put(A, t, rev); ok(r.ok && r.data.job.paladin.n.hsword_m === 1 && JSON.stringify(r.data.job.paladin.load) === JSON.stringify(['hsword', 'flame', 'kice', 'guard']), '合法配點與「二轉＋一轉」混搭的出征技能 → 原樣保存', r.data && r.data.job.paladin); rev = r.rev

// ── 等級上限 70 ──
s = (await getSave(A)).data; s.job.paladin = rec(69, { xp: need2(69) - 10 }); await setSave(A, s); rev = (await getSave(A)).rev
r = await call(A, 'use_jobbook', { p_cls: 'paladin', p_rev: rev })
ok(r.ok && r.data.job.paladin.lv === 70 && r.data.job.paladin.xp === 0, '聖騎士 Lv69 → 70 後封頂（經驗歸 0）', r.data && r.data.job.paladin); rev = r.rev
r = await call(A, 'use_jobbook', { p_cls: 'paladin', p_rev: rev }); ok(r.ok === false, 'Lv70 之後勇者手記不能再用', r)

// ── 兩個分支各自獨立 ──
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'darkknight' }); run = r.run; await age(run, 300)
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 300, p_gold: 0, p_kills: 1000, p_won: false, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && r.sum.job.cls === 'darkknight' && r.data.job.darkknight.xp + (r.data.job.darkknight.lv > 1 ? 1 : 0) > 0 && r.data.job.paladin.lv === 70 && r.data.job.knight.lv === 50, '闇騎士的經驗進闇騎士；聖騎士 Lv70 與騎士 Lv50 不受影響', r.data && r.data.job); rev = r.rev

// ── 裝備：二轉沿用一轉職業的裝備 ──
const kw = Object.keys(T.items).find((k) => T.items[k].c === 'knight' && T.items[k].w), mw = Object.keys(T.items).find((k) => T.items[k].c === 'mage' && T.items[k].w)
const wk = async (item, cls, c) => (await one(`select public._wear_ok($1, $2, $3::jsonb) o`, [item, cls, JSON.stringify(c)])).o
ok(kw && (await wk(kw, 'paladin', T)) === true && (await wk(kw, 'darkknight', T)) === true, `二轉可以穿騎士武器（${kw}）`)
ok((await wk(kw, 'paladin', P)) === true, '正式設定下也一樣（job.base）：舊資料或 Beta 存檔回到正式站不會被卸裝')
ok(mw && (await wk(mw, 'paladin', T)) === false, `二轉不能穿法師武器（${mw}）`)
ok((await wk(kw, 'knight', P)) === true && (await wk(mw, 'knight', P)) === false, '一轉的穿戴規則沒變')

// ── 回溯沙漏預覽：二轉的累積經驗照二轉曲線算 ──
r = await call(A, 'jobreset_preview', {})
if (r && r.ok !== undefined) {
    const sum = (await one(`select public._job_sum($1::jsonb, $2::jsonb) s`, [JSON.stringify((await getSave(A)).data), JSON.stringify(T)])).s.total
    const exp = t70 + Array.from({ length: 49 }, (_, i) => need1(i + 1)).reduce((a, b) => a + b, 0)
    ok(Number(sum) >= exp, `回溯沙漏的累積經驗含二轉（聖騎士 Lv70 = ${t70}；合計 ≥ ${exp}，實際 ${sum}）`, sum)
} else console.log('  （jobreset_preview 不在這個環境，略過）', r)

// ── 一轉被回溯（等級掉回 1）之後：二轉配點失效、不能開場 ──
s = (await getSave(A)).data; s.job.paladin.n = { hsword: 1, hsword_m: 5, pp_vit: 5 }; await setSave(A, s); rev = (await getSave(A)).rev
t = clone(s); t.job.knight = rec(50); r = await put(A, t, rev); rev = r.rev
ok(r.ok && r.data.job.paladin.n.hsword_m === 5, '有資格時二轉配點保留', r.data && r.data.job.paladin)
s = (await getSave(A)).data; s.job.knight = rec(20); await setSave(A, s); rev = (await getSave(A)).rev
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'paladin' })
ok(r.ok === false && r.reason === 'cls', '騎士掉回 Lv20（例如回溯沙漏之後）→ 聖騎士不能開場，直到重新達到 Lv50', r)
ok((await getSave(A)).data.job.paladin.lv === 70, '二轉的等級紀錄仍保留（重新取得資格後接著用）')


// ── 二轉技能樹的深化（v1.15.0）：節點規則（src/jobadv.js）＝伺服器節點表；等級門檻、前置、互斥分歧、被動投入點數由伺服器檢查 ──
{
    const fs = await import('node:fs')
    new Function(fs.readFileSync(new URL('../src/jobadv.js', import.meta.url), 'utf8'))()
    const canon = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
    const JA = globalThis.OL_JOBADV, sp70 = (await one('select public._job_sp(70) s')).s
    for (const cls of ['paladin', 'darkknight']) {
        ok(canon(T.job.nodes[cls]) === canon(JA.rules(cls)), `${cls}：伺服器節點表和 jobadv.js 的規則一致（${Object.keys(JA.rules(cls)).length} 個節點）`)
        const mx = JA.maxSpend(cls)
        ok(mx > sp70 * 1.6 && mx < sp70 * 2.6, `${cls}：整棵樹同時學得起的上限 ${mx} 點，滿級只有 ${sp70} 點（${Math.round(sp70 / mx * 100)}%）——點不滿，要取捨`)
        // 用和用戶端相同的規則貪婪配點：一定花得完（不會剩下一大把點數）
        const N = JA.build(cls), n = {}; let left = sp70
        const lvl = (id) => n[id] || 0, pas = () => Object.keys(n).reduce((a, id) => a + (N[id].kind === 'p' ? n[id] * N[id].cost : 0), 0)
        const can = (id, L) => { const d = N[id]; return lvl(id) < d.max && !(d.ex && lvl(d.ex)) && L >= d.lv && d.req.every(([q, v]) => lvl(q) >= v) && (!d.any || !d.any.length || d.any.some(([q, v]) => lvl(q) >= v)) && pas() >= (d.pts || 0) && left >= d.cost }
        for (let i = 0; i < 999; i++) { const id = Object.keys(N).find((q) => can(q, 70)); if (!id) break; n[id] = lvl(id) + 1; left -= N[id].cost }
        ok(left <= 2, `${cls}：Lv70 照順序配點可以把 ${sp70} 點花完（剩 ${left}）`)
        const zs = Object.keys(n).filter((id) => N[id].kind === 'z').length
        ok(zs >= 2 && zs < 6, `${cls}：滿級練得成 ${zs} 個終極奧義（共 6 個，不能全拿）`)
        s = (await getSave(A)).data; s.job.knight = rec(50); s.job[cls] = rec(70, { n }); await setSave(A, s); rev = (await getSave(A)).rev
        r = await put(A, clone(s), rev); rev = r.rev
        ok(r.ok && canon(r.data.job[cls].n) === canon(n), `${cls}：合法的滿級配點原樣保存`, r.data && r.data.job[cls])
        const B = JA.T[cls].basic, bad = async (nn, lv, msg) => {
            const d = (await getSave(A)).data; d.job[cls] = rec(lv); await setSave(A, d); const t2 = clone(d); t2.job[cls].n = nn
            const q = await put(A, t2, (await getSave(A)).rev); ok(q.ok && q.fixed && Object.keys(q.data.job[cls].n || {}).length === 0 && q.data.job[cls].lv === lv, `${cls}：${msg} → 配點退回，等級不變`, q.data && q.data.job[cls])
        }
        await bad({ [B + '_m']: 2, [B + '_a']: 1, [B + '_b']: 1 }, 70, '互斥的分歧兩邊都學')
        await bad({ [B + '_m']: 5, [B + '_a']: 3, [B + '_d']: 1 }, 70, '選了分歧 A 卻學分歧 B 的專精')
        await bad({ [B + '_z']: 1 }, 70, '沒有前置就學終極奧義')
        await bad({ [B + '_m']: 5, [B + '_n']: 3, [B + '_a']: 3, [B + '_c']: 3, [B + '_z']: 1 }, 40, 'JOB Lv 40 學 Lv 50 的終極奧義')
        await bad({ [B + '_m']: 1, [B + '_n']: 1 }, 70, '精通沒滿就學極意')
        await bad({ [JA.T[cls].pas[4][0]]: 1 }, 70, '沒有先投入 10 點被動就學第三層被動')
        await bad({ [JA.T[cls].skills[3] + '_m']: 1 }, 70, '沒學會技能就學它的精通')
    }
    // 一轉的技能樹不受新檢查影響（節點只有兩個欄位）
    s = (await getSave(A)).data; s.job.knight = rec(50, { n: { flame_m: 5, flame_a: 3, flame_x: 1, kp_vit: 5 } }); await setSave(A, s)
    r = await put(A, clone(s), (await getSave(A)).rev)
    ok(r.ok && r.data.job.knight.n.flame_x === 1 && r.data.job.knight.n.kp_vit === 5, '一轉騎士的配點照舊保存（新的結構檢查只對二轉）', r.data && r.data.job.knight)
    ok(T.job.nodes.knight.flame_m.length === 2 && Object.values(T.job.nodes.paladin).some((x) => x.length > 2), '一轉節點表仍是 [最高等級, 每級點數]；二轉節點另外帶門檻條件')
}

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
