// patch-fix1221.sql 的升級演練：PGlite 裡用修正前（git c4a0189）的 schema.sql＋loot.sql 建資料庫，
// 套更新檔兩次 ＝ 新版 loot.sql 的設定與新版 raid_end；套還原檔兩次 ＝ 修正前；再套一次更新檔 ＝ 新版。只在記憶體。
//   node tools/test-patch-fix1221.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8')
const git = (f) => execSync(`git show c4a0189:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
let fail = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 260)); if (!c) fail++ }
const cfgOf = (sql) => JSON.parse(sql.match(/insert into public\.game_config \(k, v\) values \('loot', '([\s\S]*?)'::jsonb\)/)[1].replace(/''/g, "'"))
const NEW = cfgOf(rd('supabase/loot.sql')), OLD = cfgOf(git('supabase/loot.sql'))

const { db } = await boot({ sql: [git('supabase/schema.sql'), git('supabase/loot.sql')] })
const loot = async () => (await db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v
const fn = async () => (await db.query(`select prosrc from pg_proc where proname = 'raid_end'`)).rows.map((r) => r.prosrc).join('|')
const grants = async () => (await db.query(`select array_agg(grantee::regrole::text order by 1) g from (select (aclexplode(proacl)).grantee from pg_proc where proname = 'raid_end') x`)).rows[0].g
const canon = (x) => Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b)) // jsonb 會重排欄位順序
const run = (f) => db.exec(rd('supabase/' + f))

// 正式資料庫的 loot 設定可能被其他更新檔改過其他欄位（例如商店價格）：先在舊設定加一個標記欄位，確認更新檔不會蓋掉
await db.query(`update public.game_config set v = v || '{"_mark": 7}'::jsonb where k = 'loot'`)
const l0 = await loot(), f0 = await fn(), g0 = await grants()
ok(same(l0.pe, OLD.pe) && !l0.qr && f0.includes("'df'"), '起點：修正前的設定與 raid_end（廣播寫 dg／df）')

await run('patch-fix1221.sql'); await run('patch-fix1221.sql')
let l1 = await loot(); const f1 = await fn()
const strip = (o) => { const x = { ...o }; delete x._mark; return x }
ok(same(strip(l1), NEW), '套兩次：loot 設定和新版 loot.sql 完全相同', Object.keys(NEW).filter((k) => !same(NEW[k], l1[k])))
ok(l1._mark === 7, '其他欄位（標記）保留')
ok(f1.includes("'rb', r.boss") && !f1.includes("'df', 2"), 'raid_end：廣播改寫團本首領')
ok(same(await grants(), g0), 'raid_end 的權限不變', await grants())
const S = rd('supabase/schema.sql').replace(/\r\n/g, '\n'), body = S.slice(S.indexOf('-- @raidend-begin'), S.indexOf('-- @raidend-end'))
ok(body.replace(/\r\n/g, '\n').includes(f1.replace(/\r\n/g, '\n').trim().slice(0, 4000)), 'raid_end 與 schema.sql 相同')

await run('patch-fix1221-rollback.sql'); await run('patch-fix1221-rollback.sql')
const l2 = await loot(), f2 = await fn()
ok(same(strip(l2), OLD) && l2._mark === 7, '還原兩次：loot 回到修正前（其他欄位保留）', Object.keys(OLD).filter((k) => !same(OLD[k], l2[k])))
ok(f2 === f0, '還原：raid_end 回到修正前')
await run('patch-fix1221.sql')
ok(same(strip(await loot()), NEW) && (await fn()) === f1, '還原後再套用 ＝ 新版')

// 版本保護：掉落表版本不是 20 的資料庫不會被改
await db.query(`update public.game_config set v = jsonb_set(v, '{v}', '21') where k = 'loot'`)
const l3 = await loot(); await run('patch-fix1221-rollback.sql')
ok(same(await loot(), l3), '掉落表版本不同（21）時不改動 loot 設定')
console.log(fail ? `✗ ${fail} 項失敗` : '全部通過'); process.exit(fail ? 1 : 0)
