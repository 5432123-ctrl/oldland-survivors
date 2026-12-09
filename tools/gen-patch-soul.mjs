// 資料庫更新檔：招魂・魂魄・融合・收藏（soul_bank、soul_ops、tf_log.dia／isnew、soul_summon／soul_fuse／soul_op、_soul_*；tf_use／tf_fuse 移除；
//   _run_finish 把魂魄直接入庫、_mail_items 拒絕魂魄附件、擺攤還原成不收魂魄；測試鑽石另放 soul_tdia；一次性把 Beta 的變身卡轉進魂魄庫）
//   node tools/gen-patch-soul.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-soul.sql、supabase/patch-soul-rollback.sql
// PGlite 演練：線上版本（Beta v121）＋更新檔（兩次）＝ 整份新版 schema.sql，沒有變身卡的存檔、信件、帳號、場次不變；有變身卡的帳號轉換後總量守恆；
// 還原檔（兩次）回到線上版本的函式（新資料表與欄位保留；已經轉進魂魄庫的魂魄不會變回背包道具）
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'HEAD'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql'), OLB = show('supabase/loot-beta.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
const SEC = ['gm_tf_stats', 'gm_tf_user', 'tf_kit', 'tf_state'] // 在招魂段落裡、隨段落一起更新的
const OUT = changed.filter((k) => !SEC.includes(k)).sort() // 段落外面被改到的
if (OUT.join() !== ['_mail_items', '_run_drop', '_run_finish', '_stall_shut', 'stall_buy', 'stall_open'].sort().join() || changed.filter((k) => SEC.includes(k)).length !== SEC.length
    || added.slice().sort().join() !== '_soul_bank,_soul_give,_soul_migrate,_soul_tdia,_soul_un,soul_fuse,soul_op,soul_summon' || removed.slice().sort().join() !== 'tf_fuse,tf_use') throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
if (L !== OL) throw new Error('loot.sql 不應該變動（正式設定不含魂魄；測試設定在 loot-beta.sql）')
const at = S.indexOf('-- ───────────────────────── 招魂・魂魄・融合・收藏')
if (at < 0 || !O.startsWith(S.slice(0, 2000))) throw new Error('找不到招魂段落')
const sec = S.slice(at).trimEnd()
// 正式資料庫開著 pg_safeupdate：沒有 where 的 update／delete 會被拒絕
for (const [k, src] of [...OUT.map((k) => [k, newF.get(k)]), ['招魂段落', sec]]) for (const m of src.matchAll(/\b(update\s+public\.\w+[^;]*?|delete\s+from\s+public\.\w+[^;]*?);/gis)) if (!/\bwhere\b/i.test(m[1])) throw new Error(`${k} 有沒帶 where 的 update／delete：${m[1].slice(0, 80)}`)
const patch = `-- OLDLAND Survivors 資料庫更新：招魂・魂魄・融合・收藏。由 tools/gen-patch-soul.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）；接著執行 supabase/loot-beta.sql（測試玩家／GM 的設定：招魂價格與機率、融合機率、掉落）。
-- 新增 soul_bank（魂魄庫）、soul_ops（招魂與融合紀錄）、soul_tdia（Beta 測試鑽石）、tf_log.dia／isnew；新函式 soul_summon／soul_fuse／soul_op；移除 tf_use／tf_fuse；tf_state／tf_kit／gm_tf_stats／gm_tf_user 更新。
-- 段落外：_run_drop（只改註解）、_run_finish（副本掉到的魂魄結算時直接入庫，不進背包與寄存信）、_mail_items（魂魄不能當信件附件）、stall_open／stall_buy／_stall_shut（還原成不收魂魄）。
-- 最後執行一次 _soul_migrate()：把 Beta 期間測試帳號的變身卡（背包、倉庫、暫存箱、未領信件、攤位上未售出）轉進魂魄庫，每個帳號寫一筆 audit_log。
-- 正式站的開關仍是 off、正式設定（loot）沒有魂魄：一般玩家的存檔、信件、場次與掉落完全不受影響。回退函式：supabase/patch-soul-rollback.sql。
begin;
${OUT.map((k) => newF.get(k)).join('\n\n')}

${sec}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：把招魂系統的函式還原成 Beta v121（變身卡）的版本。由 tools/gen-patch-soul.mjs 產生，請勿手動修改。可重複執行；之後要再執行 v121 的 loot-beta.sql。
-- soul_bank、soul_ops、soul_tdia、tf_log.dia／isnew 保留。注意：已經轉進魂魄庫的魂魄不會變回背包道具（收服紀錄 tf_unlocks 不受影響）。
begin;
${[...OUT, ...SEC].map((k) => oldF.get(k)).join('\n\n')}

${removed.map((k) => oldF.get(k)).join('\n\n')}

drop function if exists public.soul_summon(text, integer, integer, text);
drop function if exists public.soul_fuse(jsonb, integer, text);
drop function if exists public.soul_op(text);
drop function if exists public._soul_migrate();
drop function if exists public._soul_give(uuid, text, text, jsonb);
drop function if exists public._soul_bank(uuid);
drop function if exists public._soul_un(uuid);
drop function if exists public._soul_tdia(uuid);
revoke execute on function public.tf_use(text, integer), public.tf_fuse(jsonb, integer) from public, anon, authenticated;
grant execute on function public.tf_use(text, integer), public.tf_fuse(jsonb, integer) to authenticated;
commit;
`
fs.writeFileSync(new URL('supabase/patch-soul.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-soul-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'acl:' || c.relname k, coalesce(c.relacl::text, '') || c.relrowsecurity v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}/g, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const BETA = 'beta.121.1', PROD = 'prod.121.1'
const seed = async (A) => {
    const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
    await A.rpc(u, 'save_put', { p_data: { gold: 77, cls: 'knight', bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
    await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '補償', '', '[{"k":"gold","n":5}]')`, [u])
    const run = (await A.rpc(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).body.run
    // 測試玩家：v121 的變身卡散在背包、倉庫、暫存箱、信件與攤位；已經解鎖 slime
    const t = await A.user('t@example.com'); await A.rpc(t, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'tester', name = 'tt' where id = $1`, [t])
    const bag = Array(48).fill(null); bag[0] = { u: 1, k: 'tc_slime', n: 3 }; bag[1] = { u: 2, k: 'tc_lich', n: 2 }; bag[2] = { u: 3, k: 'stone', n: 9 }; bag[3] = { u: 4, k: 'tfscroll', n: 5 }; bag[4] = { u: 5, k: 'tc_rabbit', n: 4 }
    await A.db.query(`insert into public.saves (user_id, data, rev) values ($1, $2, 1) on conflict (user_id) do update set data = excluded.data`, [t, JSON.stringify({ gold: 9000, cls: 'knight', uid: 20, bag, eq: {}, box: [{ u: 6, k: 'tc_goblin', n: 2 }, { u: 7, k: 'stone', n: 1 }], wh: [null, { u: 8, k: 'tc_slime', n: 1 }, { u: 9, k: 'g_ring1' }] })])
    await A.db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, 'slime', 'beta')`, [t])
    await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '卡片', '', '[{"k":"tc_warrior","n":2},{"k":"stone","n":3}]')`, [t])
    const st = await A.rpc(t, 'stall_open', { p_name: '測試攤', p_x: 0, p_y: 0, p_tint: 0, p_items: [{ u: 5, price: 100 }, { u: 5, price: 120 }], p_rev: 1 }, BETA) // 位置不合法也沒關係：下面直接寫表
    let stall = null
    if (!(st.body && st.body.ok)) {
        stall = (await A.db.query(`insert into public.stalls (env, user_id, owner, name, x, y, tint, rent, left_n, expires_at) values ('beta', $1, 'tt', '測試攤', 900, 900, 0, 0, 2, now() + interval '1 day') returning id`, [t])).rows[0].id
        await A.db.query(`insert into public.stall_items (stall_id, env, seller, k, u, e, q, price) values ($1, 'beta', $2, 'tc_archer', null, 0, 1, 100), ($1, 'beta', $2, 'tc_archer', null, 0, 1, 120)`, [stall, t])
    }
    return { u, run, t, stall }
}
const snap = async (A, skip) => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves where user_id <> $1 order by user_id', [skip])).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, created_at, read_at, claimed_at, deleted_at from public.mails where user_id <> $1 order by id', [skip])).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows,
    (await A.db.query('select id, user_id, dungeon, diff, started_at, loot, stones, elites, kings, lords, settled_at, outcome from public.runs order by id')).rows])
const A = await boot({ sql: [O, OL, OLB] }), { u, run, t } = await seed(A), s0 = await snap(A, t), sigOld = await sig(A.db)
const tcOf = async () => { const d = (await A.db.query('select data from public.saves where user_id = $1', [t])).rows[0].data; return JSON.stringify(d).split('"tc_').length - 1 }
await A.db.exec(patch)
const un1 = (await A.db.query(`select form from public.tf_unlocks where user_id = $1 order by form`, [t])).rows.map((x) => x.form).join(), bk1 = (await A.db.query(`select coalesce(jsonb_object_agg(form, n), '{}') b from public.soul_bank where user_id = $1`, [t])).rows[0].b
await A.db.exec(patch); await A.db.exec(LB); await A.refresh()
const un2 = (await A.db.query(`select form from public.tf_unlocks where user_id = $1 order by form`, [t])).rows.map((x) => x.form).join(), bk2 = (await A.db.query(`select coalesce(jsonb_object_agg(form, n), '{}') b from public.soul_bank where user_id = $1`, [t])).rows[0].b
// 轉換前：slime 3+1、lich 2、rabbit 4（若開攤成功則少 2 張在攤位上）、goblin 2、warrior 2（信）、archer 2（直接寫進攤位時）；已解鎖 slime
const tot = Object.values(bk2).reduce((a, b) => a + b, 0) + un2.split(',').length - 1 // − 原本就解鎖的 slime
const md = (await A.db.query(`select items from public.mails where user_id = $1 and title = '卡片'`, [t])).rows[0].items, au = (await A.db.query(`select count(*)::int c from public.audit_log where action = 'soul_migrate'`)).rows[0].c
const stl = (await A.db.query(`select count(*) filter (where i.state = 'on')::int o, (select count(*)::int from public.stalls s where s.closed_at is null and s.user_id = $1) open from public.stall_items i where i.seller = $1`, [t])).rows[0]
const mig = (await tcOf()) === 0 && tot === 16 && JSON.stringify(bk1) === JSON.stringify(bk2) && un1 === un2 && JSON.stringify(md) === '[{"k": "stone", "n": 3}]'.replace(/ /g, '') || false
const migOk = (await tcOf()) === 0 && tot === 16 && JSON.stringify(bk1) === JSON.stringify(bk2) && un1 === un2 && md.length === 1 && md[0].k === 'stone' && au === 1 && stl.o === 0 && stl.open === 0
const B = await boot({ sql: [S, L, LB] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A, t)) === s0
const pr = (await A.rpc(u, 'tf_state', {}, PROD)).body, pt = { st: (await A.rpc(u, 'gm_tf_stats', {}, BETA)).status }
const ps = (await A.rpc(u, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: 1, p_key: 'k-00000001' }, PROD)).body
const off = pr && pr.ok === true && pr.on === false && ps && ps.reason === 'off' && pt.st >= 400 && (await snap(A, t)) === s0
await A.db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [run])
const old = (await A.rpc(u, 'run_drop', { p_run: run, p_src: 'lord' }, PROD)).body, oldOk = old && old.ok === true && Array.isArray(old.tc) && old.tc.length === 0 && !!old.board // 一般場次照舊、沒有魂魄
const ts = (await A.rpc(t, 'tf_state', {}, BETA)).body, tOk = ts && ts.on === true && ts.un.length === un2.split(',').length && Object.keys(ts.bank).length === Object.keys(bk2).length
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keep = /^col:(soul_(bank|ops|tdia)|tf_log)[.]|^idx:soul_|^acl:soul_(bank|ops|tdia)$|^cfg:loot_beta$/
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keep.test(k))
console.log(`patch-soul.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added}；變更 ${changed}；移除 ${removed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；沒有變身卡的帳號資料${k1 ? '沒變 ✓' : '被改動 ✗'}；正式站玩家呼叫 → ${off ? '功能關閉、一般玩家呼叫 GM 函式被拒、資料沒變 ✓' : '異常 ✗ ' + JSON.stringify([pr, pt, ps])}；一般場次掉落判定${oldOk ? '照舊 ✓' : '異常 ✗ ' + JSON.stringify(old)}`)
console.log(`2. 資產轉換：測試帳號 16 張變身卡（背包 9、倉庫 1、暫存箱 2、信件 2、攤位 2；原本已解鎖 slime）→ 收服 ${un2}；魂魄庫 ${JSON.stringify(bk2)}；${migOk ? '總量守恆、原處清空、信件其他附件保留、攤位下架收攤、第二次執行沒有再轉換、稽核 1 筆 ✓' : '異常 ✗ ' + JSON.stringify({ tc: await tcOf(), tot, bk1, bk2, un1, un2, md, au, stl })}；轉換後 tf_state ${tOk ? '✓' : '✗ ' + JSON.stringify(ts)}`)
console.log(`3. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（soul_bank、soul_ops、tf_log 新欄位保留）'}`)
process.exit(!d1.length && !d2.length && k1 && off && oldOk && migOk && tOk ? 0 : 1)
