// v1.24.1 發布流程測試（PGlite）：v1.24.0 的資料庫＋既有玩家資料 → patch → release → rollback。node tools/test-release-gearsoul.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const lf = (s) => s.replace(/\r\n/g, '\n'), R = (f) => lf(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')), G = (f) => lf(execSync('git show 8111b8c:supabase/' + f, { maxBuffer: 1 << 28 }).toString('utf8'))
let bad = 0, n = 0; const ok = (c, m, x) => { n++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))); if (!c) bad++ }
for (const single of [false, true]) {
    console.log(single ? '── 公開測試服（單一站台）' : '── 內測服＋Beta 共用庫')
    const { db, rpc, user, refresh } = await boot({ sql: [G('schema.sql'), G('loot.sql'), ...(single ? [] : [G('loot-beta.sql')])] }), q = async (s, a) => (await db.query(s, a)).rows
    if (single) await db.exec(`insert into public.game_config (k, v) values ('site', '"single"') on conflict (k) do update set v = '"single"'`)
    await db.exec(`update public.game_config set v = '"all"' where k = 'loot_strict'; update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"},"pity":{"prod":"all","beta":"all"}}' where k = 'tf'; update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"}}' where k = 'bless'`)
    const C = (await q(`select v from public.game_config where k = 'loot'`))[0].v, F = (x) => Object.keys(C.tf.forms).find((f) => C.tf.forms[f].q === x), gear = Object.keys(C.items).find((k) => C.items[k].q === 2 && C.items[k].sell > 0 && !C.items[k].c)
    const call = async (u, fn, a, ch) => (await rpc(u, fn, a, ch)).body, sv = async (u) => (await q(`select data, rev from public.saves where user_id = $1`, [u]))[0]
    const u = await user('a@x'); await call(u, 'account_bootstrap', {}, 'prod.345.1'); await call(u, 'save_put', { p_data: { ep: 1, gold: 100, cls: 'knight', bag: Array(48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者' }, p_rev: 0 }, 'prod.345.1')
    await q(`update public.saves set data = data || $2 where user_id = $1`, [u, JSON.stringify({ gold: 1e6, bag: [{ u: 5, k: gear, e: 7 }, { u: 6, k: 'stone', n: 90 }, ...Array(46).fill(null)] })])
    await q(`insert into public.soul_bank (user_id, form, n, env) values ($1, $2, 200, 'prod'), ($1, $3, 50, 'prod')`, [u, F(1), F(3)]); await q(`insert into public.soul_pity (user_id, env, k, n) values ($1, 'prod', 'f0', 7), ($1, 'prod', 'f1', 13), ($1, 'prod', 'f2', 28), ($1, 'prod', 'f3', 44), ($1, 'prod', 'n2', 222)`, [u])
    const snap = async () => JSON.stringify([await q(`select user_id, md5(data::text) m, rev from public.saves order by 1`), await q(`select * from public.soul_bank order by 1, 2, 3`), await q(`select user_id, env, k, n from public.soul_pity order by 1, 2, 3`), await q(`select * from public.tf_unlocks order by 1, 2`)])
    const s0 = await snap(); let why = ''; try { await db.exec(R('release-gearsoul.sql')) } catch (e) { why = e.message; await db.exec('rollback') } ok(/patch-gearsoul/.test(why), '沒套更新檔：發布檔自己停下來', why)
    await db.exec(R('patch-gearsoul.sql')); await refresh(); let r = await call(u, 'tf_state', {}, 'prod.347.1'); ok(!r.pv.c.up && await snap() === s0, '套更新檔：正式站規則不變、玩家資料一字不差')
    await db.exec(R('patch-gearsoul.sql')); await db.exec(R('release-gearsoul.sql')); await db.exec(R('release-gearsoul.sql')); ok(await snap() === s0, '發布（各套兩次）：存檔、魂魄庫、收服、保底進度一字不差')
    r = await call(u, 'tf_state', {}, 'prod.347.1'); ok(r.pv.c.f.join() === '0,20,20,20' && r.pv.c.up.length === 4 && r.pv.n.f1 === 13 && r.pv.n.f3 === 44 && r.pv.n.n2 === 222, '新用戶端讀到新規則與原本的進度', r.pv)
    const fuse = async (o, ch, k) => call(u, 'soul_fuse', { p_souls: o, p_rev: (await sv(u)).rev, p_key: k }, ch)
    r = await fuse({ [F(1)]: 4 }, 'prod.345.1', 'old-00000001'); ok(r.reason === 'bad' && await snap() === s0, '舊頁面（?v=345）融合：請重新整理，什麼都沒扣', r)
    r = await fuse({ [F(3)]: 8 }, 'prod.347.1', 'new-00000001'); ok(r.ok && r.rs.length === 2 && r.rs[0].up, '紫→紅舊進度 44：第一次就晉升', r.rs)
    r = await call(u, 'gear_lock', { p_uid: 5, p_on: true, p_rev: (await sv(u)).rev }, 'prod.347.1'); ok(r.ok, '正式站可以上鎖', r)
    for (const ch of ['prod.345.1', 'prod.347.1']) { r = await call(u, 'enhance_item', { p_uid: 5, p_rev: (await sv(u)).rev }, ch); ok(r.reason === 'locked', `上鎖後強化被拒絕（${ch}）`, r) }
    await db.exec(R('release-gearsoul-rollback.sql')); r = await call(u, 'tf_state', {}, 'prod.345.1'); ok(!r.pv.c.up && r.pv.c.f.join() === '10,20,30,60', '還原：正式站回到舊規則', r.pv.c); r = await call(u, 'gear_lock', { p_uid: 5, p_on: false, p_rev: (await sv(u)).rev }, 'prod.347.1'); ok(r.ok, '還原後仍可解鎖')
    r = await fuse({ [F(1)]: 4 }, 'prod.345.1', 'old-00000002'); ok(r.ok, '還原後舊頁面可以融合', r)
    await db.exec(R('patch-gearsoul-rollback.sql')); r = await fuse({ [F(1)]: 4 }, 'prod.345.1', 'old-00000003'); ok(r.ok, '函式也還原後：照常', r)
}
console.log(`${n - bad} / ${n} 通過`); process.exit(bad ? 1 : 0)
