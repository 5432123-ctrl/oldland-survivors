// 副本節奏加速（Beta）的資料庫更新檔：伺服器的王出現時間、精英出現區間改成讀掉落設定（dg.kt／lt／es），沒有這些欄位的舊設定照舊用 300／600／90 秒。
// 只含 schema.sql 有變更的函式，並在 PGlite 演練：
//   「線上目前的版本（預設 5c8c7a7 = v1.1.1 正式版）＋更新檔（執行兩次）」和「整份新版 schema.sql」的函式、權限、資料表、索引、設定完全相同；
//   既有存檔、帳號與設定一個位元組都不變；正式設定（loot v15，沒有 kt／lt）下終局王仍要 10:00、一般王 5:00 才能判定（正式服行為不變）；
//   測試設定（loot_beta v16）下終局王 6:00、一般王 3:00 就能判定。
//   node tools/gen-patch-pace.mjs [舊版 commit=5c8c7a7] [輸出檔名=patch-pace.sql]  →  supabase/<輸出檔名>（v17 的 JOB 章節倍率：node tools/gen-patch-pace.mjs d6328d0 patch-job.sql）
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '5c8c7a7', outName = process.argv[3] || 'patch-pace.sql'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), O = show('supabase/schema.sql'), L = show('supabase/loot.sql'), LB = read('supabase/loot-beta.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); if (e < 0) throw new Error('找不到結尾 ' + x[1]); let b = e + 3
        for (;;) { const nl = src.indexOf('\n', b + 1), line = src.slice(b + 1, nl < 0 ? src.length : nl); if (/^(revoke|grant) /.test(line)) b = nl; else break }
        const k = x[1] + src.slice(x.index, src.indexOf(')', x.index)); m.set(k, { name: x[1], text: src.slice(x.index, b) + '\n' }) }
    return m }
const oldF = fns(O), newF = fns(S), changed = [...newF].filter(([k, v]) => !oldF.has(k) || oldF.get(k).text !== v.text).map(([, v]) => v)
const gone = [...oldF].filter(([k]) => !newF.has(k)).map(([, v]) => v.name); if (gone.length) throw new Error('舊版有、新版沒有的函式：' + gone.join('、'))
if (S.split('\n').some((l) => /^(alter table|drop function|create table)/.test(l) && !O.includes(l))) throw new Error('有新的資料表／欄位／簽名變更：這支產生器不處理')
const acl0 = (S.match(/^(revoke|grant) execute on function [^;]*;/gm) || []).filter((x) => !O.includes(x)); if (acl0.length) throw new Error('權限有變更：這支產生器不處理')
const patch = `-- OLDLAND Survivors 資料庫更新：副本節奏加速（Beta）。由 tools/gen-patch-pace.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或設定：
${outName === 'patch-pace.sql' ? `--   王出現的時間與隨機精英的區間改讀掉落設定（dg.kt 一般王、dg.lt 終局王、dg.es 精英開始），沒有這些欄位時照舊（300／600／90 秒）。
--   正式設定（loot v15）沒有這些欄位，正式服行為完全不變；只有測試設定（loot_beta v16，supabase/loot-beta.sql）會用到 3:00／6:00。
--   異常偵測「通關比終局王出場還早」也改用正式設定的 dg.lt。
` : `--   一場的 JOB 經驗再乘章節倍率 dg.jm（沒有設定 = 1）。正式設定（loot v15）沒有 jm，正式服行為完全不變；只有測試設定（loot_beta v17）的亡骨墓穴是 1.1。
`}--   變更的函式：${changed.map((x) => x.name).join('、')}
begin;
${changed.map((x) => x.text).join('\n')}
commit;
`
fs.writeFileSync(new URL('supabase/' + outName, root), patch)
// 演練
const sig = async (db) => [...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, v::text v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'tbl:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows]
const A = await boot({ sql: [O, L] })
const u = await A.user('p@example.com'), t = await A.user('tester@example.com')
for (const x of [u, t]) { await A.rpc(x, 'account_bootstrap', {}); await A.rpc(x, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 }) }
await A.db.query(`update public.profiles set role = 'tester' where id = $1`, [t])
const snap = async () => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows, (await A.db.query(`select k, v from public.game_config order by k`)).rows, (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows])
const before = await snap()
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const kept = (await snap()) === before
const B = await boot({ sql: [S, L] })
const CR = String.fromCharCode(13), a = await sig(A.db), b = await sig(B.db), ma = new Map(a.map((x) => [x.k, x.v.split(CR).join('')])), mb = new Map(b.map((x) => [x.k, x.v.split(CR).join('')]))
const diff = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k))
// 正式設定（沒有 kt／lt）：王的時間照舊
const at = async (uid, secs, src, d = 0) => { const r = await A.rpc(uid, 'run_start', { p_dungeon: 'goblin', p_diff: d, p_cls: 'knight' }); await A.db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [r.body.run, String(secs)]); return (await A.rpc(uid, 'run_drop', { p_run: r.body.run, p_src: src })).body }
const prod = (await at(u, 400, 'lord')).reason === 'early' && (await at(u, 650, 'lord')).ok === true && (await at(u, 250, 'king')).reason === 'early' && (await at(u, 310, 'king')).ok === true
// 測試設定（loot_beta v16）：終局王 6:00、一般王 3:00
await A.db.exec(LB)
const beta = (await at(t, 340, 'lord')).reason === 'early' && (await at(t, 365, 'lord')).ok === true && (await at(t, 160, 'king')).reason === 'early' && (await at(t, 185, 'king')).ok === true
const prod2 = (await at(u, 400, 'lord')).reason === 'early' // 一般玩家仍用正式設定
const same = !diff.length
console.log(`${outName} ${(patch.length / 1024).toFixed(1)} KB；變更的函式：${changed.map((x) => x.name).join('、')}`)
console.log(`${ref}＋更新檔（執行兩次） vs 整份新版：${same ? '完全相同 ✓' : '不同 ✗ ' + diff.join('、')}；既有存檔／設定／帳號${kept ? '沒有變動 ✓' : '被改動 ✗'}；正式設定的王時間不變（5:00／10:00）${prod && prod2 ? ' ✓' : ' ✗'}；測試設定 3:00／6:00${beta ? ' ✓' : ' ✗'}`)
process.exit(same && kept && prod && prod2 && beta ? 0 : 1)
