// 二轉資料庫更新檔的升級／回復測試：舊版資料庫（基準 commit 的 schema＋loot＋loot-beta）套 patch-adv.sql 之後，
//   所有函式與兩份設定要和「全新安裝的新版」一模一樣；再套 patch-adv-rollback.sql 要回到和舊版一模一樣。
//   node tools/test-adv-patch.mjs [基準 commit，預設 d7d8e05] [檔名，預設 patch-adv2]
//   （第一版 patch-adv.sql 的基準是 5a82771，已在 2026-12-11 套用到線上；schema 之後又改過，所以現在預設驗證第二版）
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = process.argv[2] || 'd7d8e05', NAME = process.argv[3] || 'patch-adv2'
const rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')
const old = (f) => execSync(`git show ${BASE}:supabase/${f}`, { maxBuffer: 1 << 28 }).toString()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const snap = async (db) => {
    const f = (await db.query(`select p.oid::regprocedure::text as k, md5(pg_get_functiondef(p.oid)) as h, coalesce(p.proacl::text, '') as acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows
    const c = (await db.query(`select k, md5(v::text) as h from public.game_config where k in ('loot', 'loot_beta') order by 1`)).rows
    return { f: new Map(f.map((x) => [x.k, x.h + '|' + x.acl])), c: JSON.stringify(c) }
}
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const OLD = [old('schema.sql'), old('loot.sql'), old('loot-beta.sql')]
const fresh = await boot({ beta: true }), S1 = await snap(fresh.db)
const base = await boot({ sql: OLD }), S0 = await snap(base.db)
const up = await boot({ sql: OLD })
// 舊版資料庫裡先放一個玩家（確認更新不動存檔）
const U = await up.user('p@example.com'); await up.rpc(U, 'account_bootstrap', {})
await up.rpc(U, 'save_put', { p_data: { ep: 1, gold: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, cls: 'knight' }, p_rev: 0 })
const sv0 = (await up.db.query(`select md5(data::text) h, rev from public.saves where user_id = $1`, [U])).rows[0]
await up.db.exec(rd(NAME + '.sql'))
let S = await snap(up.db)
ok(diff(S.f, S1.f).length === 0, '套用更新檔後：所有函式（含權限）和全新安裝的新版相同', diff(S.f, S1.f))
ok(S.c === S1.c, '套用後：loot 與 loot_beta 設定和新版相同')
const sv1 = (await up.db.query(`select md5(data::text) h, rev from public.saves where user_id = $1`, [U])).rows[0]
ok(sv0.h === sv1.h && sv0.rev === sv1.rev, '套用更新檔不會動到任何存檔')
await up.db.exec(rd(NAME + '.sql')); S = await snap(up.db)
ok(diff(S.f, S1.f).length === 0 && S.c === S1.c, '更新檔可以重複執行')
await up.refresh?.()
let r = await up.rpc(U, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
ok(r.status === 200 && r.body.ok, '更新後：一般玩家照常開場', r.body)
r = await up.rpc(U, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'paladin' })
ok(r.status === 200 && r.body.ok === false && r.body.reason === 'cls', '更新後：一般玩家不能用二轉開場', r.body)
await up.db.exec(rd(NAME + '-rollback.sql')); S = await snap(up.db)
ok(diff(S.f, S0.f).length === 0, '套用回復檔後：所有函式（含權限）和更新前相同', diff(S.f, S0.f))
ok(S.c === S0.c, '回復後：loot 與 loot_beta 設定和更新前相同')
console.log(`\n${n - fails}／${n} 通過`); process.exit(fails ? 1 : 0)
