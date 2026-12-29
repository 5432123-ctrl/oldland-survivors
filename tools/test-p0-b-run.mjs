// P0-14／P0-16 單場結算（schema.sql 的 _run_drop、_run_finish、_clear_put、submit_clear、_pot_take）：node tools/test-p0-b-run.mjs
//   精英掉落的開放秒數和出怪時間軸一致、喝掉的藥水扣除正確（中途存檔、重送都一樣）、撿取金幣上限與異常標記、通關秒數只看伺服器
import '../src/loot.js'
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot(), CFG = globalThis.OL_LOOT.CFG, CL = 'prod.400.0'
await db.exec(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
let fail = 0, sq = 0
const ok = (c, m, x) => { if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const call = async (u, f, a = {}) => { const r = await rpc(u, f, a, CL); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const bagOf = (l) => { const b = Array(CFG.bag).fill(null); l.forEach((o, i) => { b[i] = o }); return b }
const sv = (u) => one('select data, rev from public.saves where user_id = $1', [u])
const mk = async (o = {}) => {
    const u = await user(`run${++sq}@x`); await call(u, 'account_bootstrap')
    const d = { ep: 1, cls: 'knight', gold: 0, bag: bagOf([]), eq: {}, box: [], wh: [], uid: 900, gift: {}, meta: {}, job: {}, ...o }
    await call(u, 'save_put', { p_data: d, p_rev: 0 }); await db.query('update public.saves set data = $2::jsonb, rev = rev + 1 where user_id = $1', [u, JSON.stringify(d)])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) select $1, d, f from unnest(array['goblin','crypt','castle','forge']) d, generate_series(0, 2) f on conflict do nothing`, [u]); return u
}
const start = async (u, dg = 'goblin', df = 0) => { const r = await call(u, 'run_start', { p_dungeon: dg, p_diff: df, p_cls: 'knight' }); if (!r.ok) throw new Error(JSON.stringify(r)); return r.run }
const back = (id, s) => db.query(`update public.runs set started_at = now() - make_interval(secs => $2) where id = $1`, [id, s])
const settle = async (u, run, o = {}) => call(u, 'run_settle', { p_run: run, p_rev: o.rev ?? (await sv(u)).rev, p_t: o.t ?? 300, p_gold: o.gold ?? 0, p_kills: 0, p_won: !!o.won, p_hp50: false, p_king: false, p_first: false, p_end: o.won ? 'win' : 'dead', ...(o.pots ? { p_pots: o.pots } : {}) })
const flag = async (u, k) => +(await one('select coalesce(sum(n), 0)::int n from public.asset_flags where user_id = $1 and kind = $2', [u, k])).n
const count = (d, k) => [...d.bag, ...d.box, ...d.wh].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)

// ── 1. 精英掉落的開放時間：出怪規則最早 45 秒（es）→ 35 秒起可以要求（預留 10 秒的網路誤差）
for (const [dg, df] of [['goblin', 1], ['crypt', 2], ['castle', 2], ['forge', 1]]) {
    const u = await mk(), run = await start(u, dg, df), src = Object.keys(CFG.dg[dg].mobs)[0], es = CFG.dg[dg].p2.es, res = []
    for (const s of [es - 11, es, 54, 60, 75]) { await back(run, s); const r = await call(u, 'run_drop', { p_run: run, p_src: src }); res.push(r.ok) }
    ok(res[0] === false && res.slice(1, 4).every(Boolean), `${dg}@${df}：精英出現後（${es} 秒起）掉落都收，出現之前不收`, res)
}
{ const u = await mk(), run = await start(u, 'goblin', 2); await back(run, 60); let n = 0; for (let i = 0; i < 40; i++) if ((await call(u, 'run_drop', { p_run: run, p_src: Object.keys(CFG.dg.goblin.mobs)[0] })).ok) n++
    ok(n === +(await one(`select public._elite_cap((c -> 'dg' -> 'goblin') || (c -> 'dg' -> 'goblin' -> 'p2'), 2, 60) n from (select public._cfg() c) z`)).n, `開場 60 秒最多 ${n} 次精英掉落（次數上限照舊隨時間增加）`) }

// ── 2. 藥水：戰鬥中不碰存檔，結算時一次扣
{
    const P = (n, u0 = 1) => ({ u: u0, k: 'pot_r', n })
    let u = await mk({ bag: bagOf([P(50), { u: 2, k: 'pot_o', n: 5 }]) }), run = await start(u); await back(run, 300)
    // 戰鬥中存檔：不管送來的藥水變少還是變多，雲端都不變
    for (const n of [30, 80]) { const s = await sv(u), d = JSON.parse(JSON.stringify(s.data)); d.bag[0].n = n; const r = await call(u, 'save_put', { p_data: d, p_rev: s.rev }); ok(r.ok && r.fixed && count((await sv(u)).data, 'pot_r') === 50, `戰鬥中存檔寫藥水 ${n} 瓶：雲端仍是 50`, r) }
    const rev = (await sv(u)).rev; let r = await settle(u, run, { rev, pots: { pot_r: 12, pot_o: 1 } })
    ok(r.ok && count(r.data, 'pot_r') === 38 && count(r.data, 'pot_o') === 4, '結算扣掉喝掉的 12＋1 瓶', r.sum && r.sum.pots)
    r = await settle(u, run, { rev, pots: { pot_r: 12, pot_o: 1 } }); ok(!r.ok && count((await sv(u)).data, 'pot_r') === 38, '斷線重送結算：不會再扣一次', r.reason)
    // 戰鬥中把藥水移到暫存箱、倉庫：照樣扣得到
    u = await mk({ bag: bagOf([P(3)]), box: [P(4, 5)], wh: [P(20, 6)] }); run = await start(u); await back(run, 300); r = await settle(u, run, { pots: { pot_r: 15 } })
    ok(r.ok && count(r.data, 'pot_r') === 12 && await flag(u, 'pot_short') === 0, '背包不夠時從暫存箱、倉庫扣', r.sum && r.sum.pots)
    u = await mk({ bag: bagOf([P(3)]) }); run = await start(u); await back(run, 300); r = await settle(u, run, { pots: { pot_r: 9 } })
    ok(r.ok && count(r.data, 'pot_r') === 0 && await flag(u, 'pot_short') === 1, '帳號裡沒有那麼多：扣到 0、照常結算、記一筆低風險異常')
    for (const bad of [{ pot_r: -5 }, { pot_r: 'x' }, { stone: 3 }, { pot_r: null }]) { u = await mk({ bag: bagOf([P(9), { u: 3, k: 'stone', n: 9 }]) }); run = await start(u); await back(run, 300); r = await settle(u, run, { pots: bad }); const d = (await sv(u)).data; ok(count(d, 'pot_r') === 9 && count(d, 'stone') === 9, '不合理的藥水數量不影響存檔 ' + JSON.stringify(bad)) }
}

// ── 3. 撿取金幣：正常全額入帳；超過上限裁到上限並標記；接近上限只標記
{
    const cap = async (dg, df, t, g = 1) => +(await one(`select public._gold_cap((c -> 'dg' -> $1) || (c -> 'dg' -> $1 -> 'p2'), $2, $3, $3, 0, $4, c) n from (select public._cfg() c) z`, [dg, df, t, g])).n
    for (const [dg, df] of [['goblin', 0], ['goblin', 2], ['castle', 2], ['forge', 2]]) {
        const real = { goblin0: 2.5, goblin2: 20, castle2: 18.5, forge2: 21.6 }[dg + df] * ((CFG.dg[dg].gr || [])[df] ?? 1)
        const u = await mk(), run = await start(u, dg, df); await back(run, 300); const g = Math.floor(real * 300), r = await settle(u, run, { t: 300, gold: g })
        ok(r.ok && r.sum.gold === g && !r.sum.cut && !await flag(u, 'gold_cap') && !await flag(u, 'gold_hi'), `${dg}@${df}：一般收入 ${g} 全額入帳、沒有異常`, r.sum)
        const v = await mk(), run2 = await start(v, dg, df); await back(run2, 300); const r2 = await settle(v, run2, { t: 300, gold: 9999999 }), c = await cap(dg, df, r2.sum.secs)
        ok(r2.ok && r2.sum.cut && r2.sum.gold <= c * 1.03 && r2.sum.gold >= c * 0.97 && await flag(v, 'gold_cap') === 1 && r2.data.gold === r2.sum.gold, `${dg}@${df}：超過上限只給到上限（${r2.sum.gold}），記 gold_cap`, r2.sum)
        const w = await mk(), run3 = await start(w, dg, df); await back(run3, 300); const r3 = await settle(w, run3, { t: 300, gold: Math.floor(c * 0.95) })
        ok(r3.ok && !r3.sum.cut && await flag(w, 'gold_hi') === 1, `${dg}@${df}：接近上限全額入帳，只記 gold_hi`, r3.sum)
    }
    // 裝備的金幣加成讀伺服器的存檔
    const u = await mk({ eq: { belt: { u: 1, k: 'g_belt1' } } }), run = await start(u, 'goblin', 2); await back(run, 300); const r = await settle(u, run, { t: 300, gold: 9999999 }), c1 = await cap('goblin', 2, r.sum.secs), c2 = await cap('goblin', 2, r.sum.secs, 1.12)
    ok(r.sum.gold > c1 * 1.05 && r.sum.gold <= c2 * 1.03, '身上有金幣加成的裝備：上限跟著提高', [r.sum.gold, c1, c2])
    const z = await mk(), rz = await start(z, 'forge', 2), s0 = await settle(z, rz, { t: 600, gold: 50000 }); ok(s0.ok && s0.sum.gold < 1500, '開場立刻結算並宣稱打了 600 秒：幾乎沒有金幣', s0.sum)
}

// ── 4. 通關秒數：開場到伺服器收到終局王倒下
{
    const win = async (u, el, extra = 20) => { const run = await start(u); await back(run, el); const l = await call(u, 'run_drop', { p_run: run, p_src: 'lord' }); if (!l.ok) return { l }; await db.query(`update public.runs set started_at = started_at - make_interval(secs => $2), lord_at = lord_at - make_interval(secs => $2) where id = $1`, [run, extra]); return settle(u, run, { t: 1, won: true }) }
    const rec = (u) => one(`select secs, rv from public.clear_records where user_id = $1 and dungeon = 'goblin' and diff = 0`, [u])
    const u = await mk(), lt = CFG.dg.goblin.p2.lt
    let r = await win(u, 372); ok(r.ok && r.sum.won && r.sum.cs >= 372 && r.sum.cs <= 374, `通關秒數是伺服器量的（用戶端回報 1 秒，記 ${r.sum && r.sum.cs}）`, r.sum); let a = await rec(u); ok(a && a.secs === r.sum.cs, '結算時就寫進最快紀錄', a)
    let c = await call(u, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 61, p_cls: 'knight' }); ok(c.ok && (await rec(u)).secs === a.secs, '回報 61 秒：不採用', c)
    r = await win(u, 640); ok(r.sum.cs >= 640 && (await rec(u)).secs === a.secs, '途中暫停的場次：秒數較長、照常通關，最快紀錄保留較快的一場', r.sum.cs)
    r = await win(u, 330); ok((await rec(u)).secs === r.sum.cs && r.sum.cs < a.secs, '更快的一場更新紀錄')
    r = await win(u, lt - 60); ok(r.l && r.l.reason === 'early', `終局王出現（${lt} 秒）之前不能通關`)
    r = await win(u, lt - 8); ok(r.ok && r.sum.cs >= lt, '網路誤差內提早幾秒：紀錄最快只到終局王出現的時間', r.sum && r.sum.cs)
    const w = await mk(), rw = await start(w); await back(rw, 400); r = await settle(w, rw, { t: 310, won: true }); ok(r.sum.won && r.sum.cs >= 400 && (await rec(w)).secs === r.sum.cs, '終局王倒下的請求沒送到：以結算的時間為準（只會比較慢，不會比較快）', r.sum)
    const v = await mk(), rv = await start(v); await back(rv, 200); r = await settle(v, rv, { t: 400, won: true }); ok(!(await rec(v)) && !r.sum.cs && !r.sum.won, '終局王還沒出現就宣稱通關：不算通關、沒有秒數', r.sum)
    c = await call(v, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 300, p_cls: 'knight' }); ok(!c.ok && c.reason === 'norun' && !(await rec(v)), '沒有通關過的人回報秒數：拒絕', c)
    // P2-01A：升級前由用戶端回報的紀錄（sv = false）被第一筆伺服器紀錄取代，即使舊的比較快；之後只有更快才更新
    const o = await mk(); await db.query(`insert into public.clear_records (dungeon, diff, user_id, secs, cls, pv) values ('goblin', 0, $1, $2, 'knight', 2)`, [o, lt + 1])
    const full = (u) => one(`select secs, cls, sv from public.clear_records where user_id = $1 and dungeon = 'goblin' and diff = 0`, [u])
    r = await win(o, 500); let f = await full(o); ok(f.sv && f.secs === r.sum.cs && f.secs >= 500, '舊的自報紀錄：第一場伺服器確認的通關就取代，不會永遠佔著', f)
    r = await win(o, 600); ok((await full(o)).secs === f.secs, '取代之後照常只留最快的一場')
    ok((await db.query(`select 1 from public.clear_records where not sv`)).rows.length === 0, '結算寫入的紀錄全部是伺服器量的')
    // 職業：出征時送來的不是真的職業，排行上留白；真的職業照記
    const q = await mk(), rq = (await call(q, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: '全服第一' })).run; await back(rq, 420); await call(q, 'run_drop', { p_run: rq, p_src: 'lord' }); await settle(q, rq, { t: 420, won: true })
    ok((await full(q)).cls === '' && (await full(o)).cls === 'knight', '職業只記認得的，任意文字不會上排行', await full(q))
    c = await rpc(q, 'dg_fast_get', {}, CL); ok(c.status === 200 && Object.values(c.body.top).every((x) => ['', 'knight', 'mage', 'archer', 'swordsman'].includes(x.c)), '排行查詢正常', c.body)
    // 直接寫表：一般玩家沒有權限
    ok((await db.query(`select has_table_privilege('authenticated', 'public.clear_records', 'insert, update, delete, select') h, has_function_privilege('authenticated', 'public._clear_put(public.runs)', 'execute') f`)).rows.every((x) => !x.h && !x.f), '玩家不能直接讀寫紀錄表，也不能呼叫內部函式')
}
console.log(fail ? `\n✗ ${fail} 項失敗` : '\n✓ 全部通過'); process.exit(fail ? 1 : 0)
