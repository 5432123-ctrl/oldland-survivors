// 唯讀觀察 SQL（supabase/obs-v1110-readonly.sql）在 PGlite 上能執行、輸出一格 JSON：node tools/test-obs-sql.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
const call = async (u, fn, a = {}, ch) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const mkSave = () => ({ ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: 'x', cls: 'knight' })
const blue = Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === 2)
for (const [i, ch] of [[0, 'prod.132.1'], [1, 'prod.136.1'], [2, 'prod.136.1'], [3, 'beta.136.1']]) {
    const u = await user('p' + i + '@x'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    for (let j = 0; j < 3; j++) {
        const r = await call(u, 'run_start', { p_dungeon: 'goblin', p_diff: j % 2, p_cls: 'knight' }, ch)
        await db.query(`update public.runs set started_at = now() - interval '700 seconds', lords = 1, loot = $2 where id = $1`, [r.run, JSON.stringify([[blue, 1, 0], ['stone', 2, 0]])])
        const s = (await db.query(`select rev from public.saves where user_id = $1`, [u])).rows[0]
        const sg = ch.includes('136') ? { v: 1, cls: 'knight', job: 12 + j * 10, eq: { weapon: [2 + j, 3 * j] }, w: { sword: [10, 45, 20, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0], flame: [6, 30, 5, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] }, n: 15, of: [20, 12, 8, 4, 1], pk: [6, 4, 3, 2, 0], od: { d: 10, c: 8, new: 3 }, pd: { d: 5, c: 4 }, bf: { b_might: 2 }, lv: 30, t: 600, nf: j ? 'x' : '', tf: j, b0: [480, 9000, 28], b1: [560, 19000] } : undefined
        await call(u, 'run_settle', { p_run: r.run, p_rev: s.rev, p_t: 600, p_gold: 80, p_kills: 300, p_won: j !== 2, p_hp50: false, p_king: true, p_first: false, p_end: j === 2 ? 'dead' : 'win', ...(sg ? { p_sg: sg } : {}) }, ch)
    }
}
const sql = fs.readFileSync(new URL('../supabase/obs-v1110-readonly.sql', import.meta.url), 'utf8')
const out = await db.transaction(async (tx) => (await tx.exec(sql)).at(-1).rows[0].obs)
console.log(JSON.stringify(out, null, 1).slice(0, 4000))
const okk = out.n['1.11.0'] === 6 && out.n['1.10.0'] === 3 && out.sg_n === 6 && out.tier.length > 0 && out.skills.length === 2
console.log(okk ? '✓ 觀察 SQL：版本切分、Beta 排除、摘要統計都正確' : '✗ 觀察 SQL 結果不對'); process.exit(okk ? 0 : 1)
