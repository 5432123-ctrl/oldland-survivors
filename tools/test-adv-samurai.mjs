// 武士二轉（v1.15.0 起正式開放）伺服器規則的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql（正式開服的樣子：沒有 loot_beta，全部用一般玩家測）。
//   node tools/test-adv-samurai.mjs
// 驗證：一般玩家要武士滿級才能二轉出征、用勇者手記；不能從存檔自己加等級；兩個分支的經驗、等級、技能點各自獨立；
//       一轉武士的紀錄不受影響；存檔改不了二轉進度；節點規則（jobadv.js）＝伺服器節點表；二轉沿用武士的裝備；騎士、法師、弓手二轉不受影響。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import '../src/loot.js'
const { db, rpc, user } = await boot()
const cfg = async (k) => (await db.query(`select v from public.game_config where k = $1`, [k])).rows[0].v
const P = await cfg('loot'), T = P, J = T.job // 二轉正式開放後只有一份設定
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const age = (run, secs) => db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [run, String(secs)])
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const clone = (o) => JSON.parse(JSON.stringify(o))
const need1 = (l) => { const [a, b, c] = J.curve; return Math.round((a + b * (l - 1) + c * (l - 1) ** 2) / 10) * 10 }
const put = async (uid, data, rev) => { const r = await call(uid, 'save_put', { p_data: data, p_rev: rev }); if (r.ok && !r.data) r.data = (await getSave(uid)).data; return r }
const rec = (lv, o = {}) => ({ lv, xp: 0, n: {}, load: null, rs: 0, xv: 2, ...o })
const runXp = (d, mob, el, king, lord, won) => Math.floor(((Math.min(mob, J.cap[d]) * J.kill.mob + el * J.kill.elite + king * J.kill.king + lord * J.kill.lord) * J.df[d] + (won ? J.clear[d] : 0)) * J.rate)
const addXp = (lv, xp, v, nd, mx) => { if (lv < mx) { xp += v; while (lv < mx && xp >= nd(lv)) { xp -= nd(lv); lv++ } if (lv >= mx) xp = 0 } return { lv, xp } }
const MC = ['kensei', 'asura']

// ── 設定 ──
ok(MC.every((c) => P.job.adv[c] && P.job.nodes[c]) && !(await one(`select 1 from public.game_config where k = 'loot_beta'`)), '正式設定（loot）就有武士二轉的 job.adv 與節點表（不靠測試設定）')
ok(MC.every((c) => P.job.base[c] === 'swordsman') && P.job.base.paladin === 'knight' && P.job.base.archmage === 'mage' && P.job.base.cleric === 'mage' && P.job.base.sharpshooter === 'archer' && P.job.base.bloodarcher === 'archer', '正式設定有 job.base（武士二轉 → swordsman；騎士、法師、弓手二轉不變）')
ok(MC.every((c) => T.job.adv[c] && T.job.adv[c].base === 'swordsman' && T.job.adv[c].max === 70 && T.job.adv[c].mul === 5 && T.job.nodes[c]), '正式設定有兩個武士二轉的 adv 與節點表（上限 70、曲線 ×5）')
ok(T.job.adv.paladin && T.job.nodes.paladin && T.job.nodes.darkknight && T.job.adv.archmage && T.job.nodes.warlock && T.job.nodes.cleric && T.job.adv.sharpshooter && T.job.nodes.sharpshooter && T.job.nodes.bloodarcher, '騎士、法師、弓手二轉的設定照舊')
const need2 = (l) => need1(l) * J.adv.kensei.mul
for (const c of MC) {
    const jp = (await one(`select public._job_j($1::jsonb, $2) j`, [JSON.stringify(J), c])).j
    const sn = (await db.query(`select l, public._job_need($1::jsonb, l) as n from generate_series(1, 69) l`, [JSON.stringify(jp.curve)])).rows
    ok(jp.max === 70 && sn.reduce((a, x) => a + x.n, 0) === 1713050 && sn.every((x) => x.n === need2(x.l)), `${c}：1→70 共 1,713,050 經驗（和騎士二轉同一條曲線）`)
}

// ── 帳號：A、B 都是一般玩家（role = player）──
const A = await user('advs-a@example.com'), B = await user('advs-b@example.com')
await call(A, 'account_bootstrap', {}); await call(B, 'account_bootstrap', {})
ok((await db.query(`select role from public.profiles where id in ($1, $2)`, [A, B])).rows.every((x) => x.role === 'player'), '兩個帳號都是一般玩家')
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
await call(A, 'save_put', { p_data: mkSave(), p_rev: 0 }); await call(B, 'save_put', { p_data: mkSave(), p_rev: 0 })

// ── 武士滿級：每個分支都能出征、能用勇者手記；存檔自己加的等級不承認 ──
await setSave(B, mkSave({ cls: 'swordsman', job: { swordsman: rec(50) }, bag: [{ u: 1, k: 'jobbook', n: 5 }, ...Array(47).fill(null)], uid: 1 }))
let revB = (await getSave(B)).rev, r
for (const c of MC) { r = await call(B, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: c }); ok(r.ok && r.run && (await one(`select cls from public.runs where id = $1`, [r.run])).cls === c, `一般玩家（武士 Lv50）以 ${c} 開場 → 可以，場次記的職業正確`, r) }
r = await call(B, 'use_jobbook', { p_cls: 'asura', p_rev: revB }); ok(r.ok && r.xp === J.book && r.data.job.asura.lv === addXp(1, 0, J.book, need2, 70).lv && r.data.bag[0].n === 4, '一般玩家對修羅使用勇者手記 → 照二轉曲線升級、扣 1 本', r); revB = r.rev
let s = (await getSave(B)).data, t = clone(s); t.cls = 'asura'; t.job.asura = rec(40, { n: { rsix: 1, rsix_m: 5 } })
r = await put(B, t, revB); revB = r.rev
const lvB = s.job.asura ? s.job.asura.lv : 1
ok(r.ok && r.fixed && r.data.job.asura.lv === lvB && !(r.data.job.asura.n || {})[Object.keys(t.job.asura.n)[1]], `在存檔裡把修羅寫成 Lv40、配好點 → 等級維持雲端的 Lv ${lvB}、配點退回`, r.data && r.data.job.asura)
r = await call(B, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'swordsman' }); ok(r.ok && r.run, '一般玩家的武士照常出征', r)

// ── 一般玩家：武士 Lv49 → 沒有資格 ──
await setSave(A, mkSave({ cls: 'swordsman', job: { swordsman: rec(49) } }))
for (const c of MC) { r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: c }); ok(r.ok === false && r.reason === 'cls', `一般玩家、武士 Lv49 → 不能以 ${c} 開場`, r) }
// 其他職業滿級不能拿來開武士二轉
await setSave(A, mkSave({ cls: 'archer', job: { archer: rec(50), swordsman: rec(10) } }))
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'kensei' }); ok(r.ok === false && r.reason === 'cls', '弓手滿級、武士 Lv10 → 不能以劍豪開場（資格看武士）', r)
await setSave(A, mkSave({ cls: 'knight', job: { knight: rec(50) } }))
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'asura' }); ok(r.ok === false && r.reason === 'cls', '騎士滿級（沒有武士紀錄）→ 不能以修羅開場', r)
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'paladin' }); ok(r.ok && r.run, '騎士滿級照常可以用聖騎士開場（騎士二轉不受影響）', r)

// ── 一般玩家：武士滿級 → 兩個分支都能出征，經驗各自獨立 ──
const MG = rec(50, { n: { wave: 1, thrust: 1, iai: 1, wave_m: 5, sp_blade: 3 }, load: ['wave', 'thrust', 'iai'] })
await setSave(A, mkSave({ cls: 'kensei', job: { swordsman: MG }, bag: [{ u: 1, k: 'jobbook', n: 9 }, ...Array(47).fill(null)], uid: 1 }))
let rev = (await getSave(A)).rev
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'kensei' }); let run = r.run
ok(r.ok && run, '一般玩家、武士 Lv50 → 可以用劍豪開場', r)
await age(run, 300); for (let i = 0; i < 4; i++) await call(A, 'run_drop', { p_run: run, p_src: 'goblin' })
await age(run, 650); await call(A, 'run_drop', { p_run: run, p_src: 'lord' })
let R = await one(`select elites, kings, lords from public.runs where id = $1`, [run])
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 644, p_gold: 100, p_kills: 3000 + R.elites + 1, p_won: true, p_hp50: false, p_king: false, p_first: true })
let want = runXp(0, 3000, R.elites, 0, 1, true), w = addXp(1, 0, want, need2, 70)
ok(r.ok && r.sum.job && r.sum.job.cls === 'kensei' && r.sum.job.xp === want, `劍豪通關普通：JOB 經驗 ${want}（同一套產出公式）`, r.sum && r.sum.job)
ok(r.data.job.kensei.lv === w.lv && r.data.job.kensei.xp === w.xp, `劍豪用 5 倍曲線：→ Lv ${w.lv}`, r.data.job.kensei)
const srt = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
ok(srt(r.data.job.swordsman.n) === srt(MG.n) && r.data.job.swordsman.lv === 50, '一轉武士的等級與配點完全沒動', r.data.job.swordsman)
rev = r.rev
for (const c of ['asura']) {
    r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: c }); run = r.run; await age(run, 300)
    r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 300, p_gold: 0, p_kills: 1000, p_won: false, p_hp50: false, p_king: false, p_first: false })
    ok(r.ok && r.sum.job.cls === c && r.data.job[c] && r.data.job.kensei.lv === w.lv && r.data.job.swordsman.lv === 50, `${c} 的經驗只進 ${c}（劍豪、武士不變）`, r.sum && r.sum.job); rev = r.rev
}
r = await call(A, 'use_jobbook', { p_cls: 'asura', p_rev: rev }); ok(r.ok && r.data.job.asura.xp + r.data.job.asura.lv > 1, '勇者手記可以用在修羅（照二轉曲線）', r.data && r.data.job.asura); rev = r.rev
r = await call(A, 'use_jobbook', { p_cls: 'swordsman', p_rev: rev }); ok(r.ok === false, '武士已滿級：勇者手記不能用在武士（維持原規則）', r)

// ── 存檔改不了二轉進度 ──
s = (await getSave(A)).data; t = clone(s); t.job.kensei.lv = 70
r = await put(A, t, rev); ok(r.ok && r.fixed && r.data.job.kensei.lv === s.job.kensei.lv, '把劍豪改成 Lv70 → 換回雲端的等級', r.data && r.data.job.kensei); rev = r.rev
t = clone((await getSave(A)).data); t.job.asura.n = { rroar_m: 5, rsix: 1, rsix_m: 5, rfield: 1, rfield_m: 5, rdemon: 1, rdemon_m: 5, as_vit: 5, as_will: 5 }
r = await put(A, t, rev); ok(r.ok && r.fixed && !r.data.job.asura.n.rsix_m, '低等級的修羅配了 38 點 → 全部退回', r.data && r.data.job.asura); rev = r.rev
t = clone((await getSave(A)).data); t.job.kensei.n = { kflow: 1, kflow_m: 1 }; t.job.kensei.load = ['kflow', 'wave', 'thrust', 'iai']
r = await put(A, t, rev); ok(r.ok && r.data.job.kensei.n.kflow_m === 1 && JSON.stringify(r.data.job.kensei.load) === JSON.stringify(['kflow', 'wave', 'thrust', 'iai']), '合法配點與「二轉一招＋一轉三招」的攜帶設定照常保存', r.data && r.data.job.kensei); rev = r.rev

// ── 裝備：武士二轉沿用武士的裝備（刀）與借穿的騎士防具；不能穿騎士武器 ──
const kw = Object.keys(T.items).find((k) => T.items[k].c === 'knight' && T.items[k].w), mw = Object.keys(T.items).find((k) => T.items[k].c === 'swordsman' && T.items[k].w), ma = Object.keys(T.items).find((k) => T.items[k].c === 'knight' && !T.items[k].w)
const wk = async (item, cls, c) => (await one(`select public._wear_ok($1, $2, $3::jsonb) o`, [item, cls, JSON.stringify(c)])).o
for (const c of MC) ok((await wk(mw, c, T)) === true && (await wk(mw, c, P)) === true && (await wk(kw, c, T)) === false && (!ma || (await wk(ma, c, P)) === true), `${c}：可以穿刀（${mw}，正式設定也一樣）與借穿的騎士防具（${ma}）、不能穿騎士武器`)
ok((await wk(mw, 'swordsman', P)) === true && (await wk(kw, 'paladin', P)) === true, '一轉武士與騎士二轉的穿戴規則沒變')

// ── 節點規則（src/jobadv.js）＝伺服器節點表；滿級點不滿，要取捨 ──
{
    new Function(fs.readFileSync(new URL('../src/jobadv.js', import.meta.url), 'utf8'))()
    const canon = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
    const JA = globalThis.OL_JOBADV, sp70 = (await one('select public._job_sp(70) s')).s
    for (const cls of MC) {
        ok(canon(T.job.nodes[cls]) === canon(JA.rules(cls)), `${cls}：伺服器節點表和 jobadv.js 的規則一致（${Object.keys(JA.rules(cls)).length} 個節點）`)
        const mx = JA.maxSpend(cls)
        ok(mx > sp70 * 1.6 && mx < sp70 * 2.6, `${cls}：整棵樹同時學得起的上限 ${mx} 點，滿級只有 ${sp70} 點（${Math.round(sp70 / mx * 100)}%）`)
        const N = JA.build(cls), nn = {}; let left = sp70
        const lvl = (id) => nn[id] || 0
        const can = (id, L) => { const d = N[id]; return lvl(id) < d.max && !(d.ex && lvl(d.ex)) && L >= d.lv && d.req.every(([q, v]) => lvl(q) >= v) && (!d.any || !d.any.length || d.any.some(([q, v]) => lvl(q) >= v)) && (d.kind !== 'p' || Object.keys(nn).reduce((a, q) => a + (N[q].kind === 'p' ? nn[q] * N[q].cost : 0), 0) >= (d.pts || 0)) && left >= d.cost }
        for (let i = 0; i < 999; i++) { const id = Object.keys(N).find((q) => can(q, 70)); if (!id) break; nn[id] = lvl(id) + 1; left -= N[id].cost }
        ok(left <= 2, `${cls}：Lv70 照順序配點可以把 ${sp70} 點花完（剩 ${left}）`)
        const zs = Object.keys(nn).filter((id) => N[id].kind === 'z').length
        ok(zs >= 2 && zs < 6, `${cls}：滿級練得成 ${zs} 個終極奧義（共 6 個，不能全拿）`)
        s = (await getSave(A)).data; s.job.swordsman = rec(50); s.job[cls] = rec(70, { n: nn }); await setSave(A, s); rev = (await getSave(A)).rev
        r = await put(A, clone(s), rev); rev = r.rev
        ok(r.ok && canon(r.data.job[cls].n) === canon(nn), `${cls}：合法的滿級配點原樣保存`, r.data && r.data.job[cls])
        const Bk = JA.T[cls].basic, bad = async (q, lv, msg) => {
            const d = (await getSave(A)).data; d.job[cls] = rec(lv); await setSave(A, d); const t2 = clone(d); t2.job[cls].n = q
            const z = await put(A, t2, (await getSave(A)).rev); ok(z.ok && z.fixed && Object.keys(z.data.job[cls].n || {}).length === 0 && z.data.job[cls].lv === lv, `${cls}：${msg} → 配點退回`, z.data && z.data.job[cls])
        }
        await bad({ [Bk + '_m']: 2, [Bk + '_a']: 1, [Bk + '_b']: 1 }, 70, '互斥的分歧兩邊都學')
        await bad({ [Bk + '_z']: 1 }, 70, '沒有前置就學終極奧義')
        await bad({ [Bk + '_m']: 5, [Bk + '_n']: 3, [Bk + '_a']: 3, [Bk + '_c']: 3, [Bk + '_z']: 1 }, 40, 'JOB Lv 40 學 Lv 50 的終極奧義')
        await bad({ [JA.T[cls].pas[4][0]]: 1 }, 70, '沒有先投入 10 點被動就學第三層被動')
        await bad({ [JA.T[cls].skills[3] + '_m']: 1 }, 70, '沒學會技能就學它的精通')
    }
    // 節點 id 不和任何職業重複（一轉、騎士二轉）
    const seen = {}; let dup = []
    for (const c in T.job.nodes) for (const id in T.job.nodes[c]) { if (seen[id] && seen[id] !== c) dup.push(id + ':' + seen[id] + '/' + c); seen[id] = c }
    ok(!dup.length, '所有職業的節點 id 都不重複', dup)
    // 一轉武士的配點不受新檢查影響
    s = (await getSave(A)).data; s.job.swordsman = rec(50, { n: { wave: 1, wave_m: 5, wave_a: 3, wave_x: 1, sp_blade: 3 } }); await setSave(A, s)
    r = await put(A, clone(s), (await getSave(A)).rev)
    ok(r.ok && r.data.job.swordsman.n.wave_x === 1 && r.data.job.swordsman.n.sp_blade === 3, '一轉武士的配點照舊保存', r.data && r.data.job.swordsman)
}

// ── 排行榜：不列入二轉 ──
const rk = await db.query(`select * from public.job_rank limit 50`).catch(() => null)
if (rk) ok(!rk.rows.some((x) => MC.includes(x.cls)), '職業排行榜裡沒有武士二轉', rk.rows.slice(0, 3))

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
