// 玩家擺攤（Beta）資料庫更新檔
//   node tools/gen-patch-stall.mjs [線上目前的版本 commit=main]  →  supabase/patch-stall.sql、supabase/patch-stall-rollback.sql
// 線上目前的版本 = v1.4.6（patch-v1.4.6.sql＋patch-v1.4.6b.sql 之後的 schema.sql）。PGlite 演練：
//   1. 線上版本＋更新檔（執行兩次）＝ 整份新版 schema.sql；既有存檔、信件、帳號一個位元組都不變；擺攤設定是「只有測試玩家、只有 beta 站」
//   2. 開一個攤位之後執行還原檔（兩次）：攤位全部收掉、未售商品用信件寄回而且領得回來（強化等級不變）；玩家用的 stall_* 函式移除；其餘資料不變
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'main'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
const expC = ['_mail_give_loot', 'mail_claim', '_recall_match', 'gm_assets', 'gm_asset_log', 'gm_scan', '_season_reset'].sort().join()
const expA = ['_stall_cfg', '_stall_on', '_stall_spot', '_stall_shut', '_stall_sweep', 'stall_list', 'stall_open', 'stall_view', 'stall_buy', 'stall_close', 'gm_stalls', 'gm_stall_close'].sort().join()
if (changed.slice().sort().join() !== expC || added.slice().sort().join() !== expA || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const mark = '-- ───────────────────────── 玩家擺攤（Beta） ─────────────────────────', at = S.indexOf(mark)
if (at < 0 || S.indexOf(mark, at + 1) >= 0) throw new Error('找不到擺攤段落')
const sect = S.slice(at).trim() // 資料表、設定、所有 stall_* 函式與權限（整段可重複執行）
for (const k of added) if (!sect.includes(`function public.${k}(`)) throw new Error('擺攤段落少了 ' + k)
if (O.includes('stall_items')) throw new Error(ref + ' 已經有擺攤了')
const order = (names, src) => names.slice().sort((a, b) => src.indexOf(`function public.${a}(`) - src.indexOf(`function public.${b}(`))
const patch = `-- OLDLAND Survivors 資料庫更新：玩家擺攤（Beta）。由 tools/gen-patch-stall.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-v1.4.6b.sql 已執行。
-- 新增 stalls／stall_items 兩張表、設定 game_config 'stall'（預設：只有測試玩家、只有 beta 站）、${added.length} 個函式；變更 ${changed.length} 個既有函式：
--   _mail_give_loot（寄存信的裝備放回背包時保留強化等級；寄存信本來就沒有強化過的裝備，行為不變）、mail_claim（擺攤信件放得下的先領、沒有期限；一般信與寄存信不變）、
--   _recall_match／gm_assets／gm_asset_log／gm_scan（GM 追蹤認得擺攤來的裝備、順便收掉到期攤位）、_season_reset（重置時一併清掉攤位）。
-- 不改任何存檔、信件、帳號或既有設定。正式站（x-ol-client = prod）的請求一律拿到「沒開放」，正式版用戶端也沒有任何擺攤程式。
-- 回退：執行 supabase/patch-stall-rollback.sql（會先把所有攤位收掉、把商品寄回）。
begin;
${sect}

${order(changed, S).map((k) => newF.get(k)).join('\n\n')}
commit;
`
const rollback = `-- OLDLAND Survivors：停用玩家擺攤。由 tools/gen-patch-stall.mjs 產生，請勿手動修改。可重複執行。
-- 先把所有營業中的攤位收掉（未售商品用沒有期限的信寄回給攤主），關閉設定，再移除玩家用的 stall_* 函式。
-- stalls／stall_items 兩張表與交易紀錄保留（GM 追蹤還看得到）；mail_claim 等函式維持新版，玩家才領得回擺攤信件裡的商品與所得。
begin;
do $$
declare r record;
begin
    if to_regprocedure('public._stall_shut(bigint, text, uuid)') is not null and to_regclass('public.stalls') is not null then
        for r in select t.id from public.stalls t where t.closed_at is null order by t.id loop perform public._stall_shut(r.id, 'gm', null); end loop;
    end if;
end $$;
update public.game_config set v = jsonb_set(v, '{on}', '"off"') where k = 'stall';
drop function if exists public.stall_list(boolean);
drop function if exists public.stall_open(text, integer, integer, integer, jsonb, integer);
drop function if exists public.stall_view(bigint);
drop function if exists public.stall_buy(bigint, numeric, integer);
drop function if exists public.stall_close();
commit;
`
fs.writeFileSync(new URL('supabase/patch-stall.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-stall-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'rls:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const bag = () => { const b = Array(48).fill(null); b[0] = { k: 'g_sword4', u: 5, e: 3 }; b[1] = { k: 'c_ring2', u: 6 }; return b }
const seed = async (A) => {
    const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
    await A.rpc(u, 'save_put', { p_data: { ep: 1, gold: 9000, bag: bag(), eq: {}, box: [], wh: [], uid: 9, gift: {}, meta: {}, name: '演練' }, p_rev: 0 })
    await A.db.query(`update public.saves set data = jsonb_set(data, '{bag,0,e}', '3') where user_id = $1`, [u]) // save_put 不接受用戶端自己寫的強化等級，直接改資料庫
    await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '補償', '', '[{"k":"gold","n":5}]')`, [u])
    await A.db.query(`insert into public.mails (user_id, sender, title, body, items, kind, expires_at) values ($1, '驛站', '寄存', '', '[{"k":"c_ring2","n":1,"u":7}]', 'loot', now() + interval '2 days')`, [u])
    return u
}
const snap = async (A) => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, kind, created_at, read_at, claimed_at, deleted_at, expires_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query(`select k, v from public.game_config where k <> 'stall' and k <> 'spec' order by k`)).rows])
const A = await boot({ sql: [O, OL] }), u = await seed(A), s0 = await snap(A)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const cfg = (await A.db.query(`select v from public.game_config where k = 'stall'`)).rows[0].v, gated = cfg.on === 'tester' && JSON.stringify(cfg.env) === '["beta"]'
// 正式站的請求、一般玩家：沒開放
const offProd = (await A.rpc(u, 'stall_list', { p_cfg: true }, 'prod.105.2')).body, offBeta = (await A.rpc(u, 'stall_list', { p_cfg: true }, 'beta.107.2')).body
// 測試玩家在 beta 站開一個攤位，然後執行還原檔
await A.db.query(`update public.profiles set role = 'tester' where id = $1`, [u])
const rev = (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0].rev
const op = (await A.rpc(u, 'stall_open', { p_name: '演練攤位', p_x: 1190, p_y: 850, p_tint: 0, p_items: [{ u: 5, price: 3000 }], p_rev: rev }, 'beta.107.2')).body
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const gone = (await A.rpc(u, 'stall_list', {}, 'beta.107.2')).status === 404
const st = (await A.db.query('select closed_at is not null c, close_why, back_mail from public.stalls')).rows
const sm = (await A.db.query(`select id from public.mails where kind = 'stall' and user_id = $1`, [u])).rows
const rev2 = (await A.db.query('select rev from public.saves where user_id = $1', [u])).rows[0].rev
const cl = sm.length ? (await A.rpc(u, 'mail_claim', { p_ids: [sm[0].id], p_rev: rev2 }, 'beta.107.2')).body : {}
const back = cl.ok && cl.data.bag.some((o) => o && o.k === 'g_sword4' && o.u === 5 && o.e === 3) && cl.data.gold === 9000 - 500
console.log(`patch-stall.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added.length} 個函式；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；既有資料${k1 ? '沒變 ✓' : '被改動 ✗'}；預設只開放 beta 站的測試玩家 ${gated ? '✓' : '✗'}；正式站／一般玩家拿到沒開放 ${offProd.on === false && offBeta.on === false && !offProd.cfg ? '✓' : '✗ ' + JSON.stringify([offProd, offBeta]).slice(0, 200)}`)
console.log(`2. 開攤 ${op.ok ? '✓' : '✗ ' + JSON.stringify(op)} → 還原檔（兩次）：攤位收掉 ${st.length === 1 && st[0].c && st[0].close_why === 'gm' && st[0].back_mail ? '✓' : '✗'}；玩家函式移除 ${gone ? '✓' : '✗'}；商品從信件領回（+3 不變、租金已扣）${back ? '✓' : '✗ ' + JSON.stringify(cl).slice(0, 300)}；返還信只有一封 ${sm.length === 1 ? '✓' : '✗'}`)
process.exit(!d1.length && k1 && gated && offProd.on === false && offBeta.on === false && op.ok && gone && back && sm.length === 1 ? 0 : 1)
