// v1.0.1 升級演練：用正式資料庫目前的版本（commit 68eda63 的 schema.sql）建資料庫、放入玩家資料，
// 再套用現在的 schema.sql（加上郵件），確認存檔不受影響、郵件可以用。
//   node tools/test-mail-upgrade.mjs
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const old = execSync('git show 68eda63:supabase/schema.sql', { encoding: 'utf8', maxBuffer: 1 << 26 })
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const { db, rpc, user, refresh } = await boot({ sql: [old, read('../supabase/loot.sql')] })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)) } else console.log('✓ ' + msg) }
await db.query(`update public.game_config set v = '2'::jsonb where k = 'epoch'`); await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const GM = await user('gm@example.com'), A = await user('a@example.com')
for (const u of [GM, A]) await rpc(u, 'account_bootstrap', {})
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
const save = { ep: 2, gold: 777, name: '舊玩家', bag: [{ u: 1, k: 'stone', n: 12 }, ...Array(47).fill(null)], eq: {}, box: [], uid: 1, job: { knight: { lv: 7, xp: 30, n: {}, xv: 2 } } }
await db.query(`insert into public.saves (user_id, data, rev) values ($1, $2, 5)`, [A, JSON.stringify(save)])
const before = (await db.query(`select data, rev from public.saves where user_id = $1`, [A])).rows[0]
await db.exec(read('../supabase/schema.sql')); await refresh()
const after = (await db.query(`select data, rev from public.saves where user_id = $1`, [A])).rows[0]
ok(JSON.stringify(after.data) === JSON.stringify(before.data) && after.rev === before.rev, '套用新版 schema.sql：既有存檔與版本完全不變')
await db.exec(read('../supabase/schema.sql')); await refresh()
ok(true, '新版 schema.sql 可以重複執行')
let r = await rpc(GM, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: '', p_title: '升級測試', p_body: '', p_items: [{ k: 'gold', n: 100 }] })
ok(r.status === 200 && r.body.n === 2, '升級後可以群發', r)
const m = (await rpc(A, 'mail_list', {})).body[0]
r = await rpc(A, 'mail_claim', { p_ids: [m.id], p_rev: 5 })
ok(r.status === 200 && r.body.ok && r.body.data.gold === 877 && r.body.data.job.knight.lv === 7, '舊玩家可以領取，其他資料保留', r.body)
r = await rpc(A, 'save_put', { p_data: r.body.data, p_rev: 6 })
ok(r.status === 200 && r.body.ok && !r.body.fixed, '領取後正常存檔', r.body)
console.log(`\n${n - fails} / ${n} 通過`); process.exit(fails ? 1 : 0)
