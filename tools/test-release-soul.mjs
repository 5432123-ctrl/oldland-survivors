// release-soul.sql／release-soul-rollback.sql 的驗證（PGlite）：node tools/test-release-soul.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const R = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
let bad = 0; const ok = (c, m, x) => { console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))); if (!c) bad++ }
const { db, rpc, user } = await boot({ beta: true })
const tf = async () => (await db.query(`select v from public.game_config where k = 'tf'`)).rows[0].v, cv = async () => Object.fromEntries((await db.query(`select k, v -> 'cv' as c from public.game_config where k in ('raid', 'wb', 'pvp')`)).rows.map((r) => [r.k, r.c]))
const rel = R('release-soul.sql'), rb = R('release-soul-rollback.sql')
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'tf'`) // 線上：招魂在正式站已經開放
const U = await user('p@x'); await rpc(U, 'account_bootstrap', {}, 'prod.400.1')
await db.query(`insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values ($1, 'k-00000001', 'h', 3, 'dia', 300, '[{"f":"slime","q":0},{"f":"slime","q":0},{"f":"slime","q":0}]', 'prod', 'player')`, [U])
let e = null; try { await db.exec(rel.replace('rv       constant integer := 344;', 'rv       constant integer := 0;')) } catch (x) { e = x.message; await db.exec('rollback') } ok(/rv/.test(e || '') && (await tf()).pity.prod === 'off', '沒填版本號（rv = 0）：整個停下來，什麼都沒改（發布檔已填 344，這裡換回 0 來測）', e)
const c0 = await cv(), go = rel.replace('rv       constant integer := 344;', 'rv       constant integer := 400;')
ok(go !== rel, '可以填入版本號')
await db.exec(go); let t = await tf(), c = await cv()
ok(t.raid.prod === 'all' && t.wb.prod === 'all' && t.pvp.prod === 'all' && t.pity.prod === 'all' && t.raid.beta === 'all' && t.pity.beta === 'all', '正式站四個開關都打開，Beta 不變', t)
ok(c.raid.prod === 400 && c.wb.prod === 400 && c.pvp.prod === 400, '團本／世界 BOSS／競技場的最低版本提高到這次的 ?v=', c)
ok((await db.query(`select n from public.soul_pity where user_id = $1 and env = 'prod' and k = 'h2'`, [U])).rows[0]?.n === 3, '正式站的保底進度已補算')
await db.query(`update public.soul_pity set n = 9 where user_id = $1 and k = 'h2'`, [U]); await db.exec(go.replace(':= 400;', ':= 390;')); c = await cv()
ok(c.raid.prod === 400 && (await db.query(`select n from public.soul_pity where user_id = $1 and k = 'h2'`, [U])).rows[0].n === 9, '重複執行：最低版本不會往回調、已有的進度不會被蓋掉', c)
await db.exec(go.replace('open_pvp constant boolean := true;', 'open_pvp constant boolean := false;')); ok((await tf()).pvp.prod === 'off' && (await tf()).raid.prod === 'all', 'open_pvp = false：競技場的魂魄維持關閉，其他照開')
await db.exec(rb); t = await tf(); ok(t.raid.prod === 'off' && t.wb.prod === 'off' && t.pvp.prod === 'off' && t.pity.prod === 'off' && t.on.prod === 'all' && t.pity.beta === 'all', '還原：四個開關關閉，招魂本身與 Beta 不動', t)
ok((await db.query(`select count(*)::int c from public.soul_pity where env = 'prod'`)).rows[0].c > 0, '還原：保底進度保留')
await db.query(`update public.game_config set v = v - 'pityc' where k = 'tf'`); e = null; try { await db.exec(go) } catch (x) { e = x.message; await db.exec('rollback') } ok(/patch-soulpity/.test(e || ''), '缺少前置更新檔：停下來並說明要先套哪一個', e)
console.log(bad ? `✗ ${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0)
