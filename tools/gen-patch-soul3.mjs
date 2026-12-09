// 資料庫更新檔：招魂第三輪——Beta 測試錢包。Beta 站的普通招魂、融合手續費、購買招魂幡只扣測試金幣，帶魂魄出征只扣測試招魂幡，
//   測試補給只補到測試錢包（soul_tdia 加 g／sc 兩欄）；存檔裡的真實金幣、鑽石與背包在 Beta 一律不動。
//   一次性搬移：舊版測試補給放進背包的招魂幡（每次 20 張）——能明確辨識的部分從背包移到 Beta 測試錢包。
//   node tools/gen-patch-soul3.mjs [線上目前的版本 commit=47f15cd]  →  supabase/patch-soul3.sql、supabase/patch-soul3-rollback.sql
// PGlite 演練：線上版本＋更新檔（兩次）＝ 整份新版 schema.sql；搬移只動領過舊版補給的帳號、只搬能辨識的數量、重跑不會再搬；一般玩家完全不受影響；還原檔（兩次）回到線上版本的函式
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '47f15cd'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql'), OLB = show('supabase/loot-beta.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)).sort(), added = [...newF.keys()].filter((k) => !oldF.has(k)).sort(), removed = [...oldF.keys()].filter((k) => !newF.has(k)).sort()
const SEC = ['gm_tf_stats', 'soul_fuse', 'soul_op', 'soul_summon', 'tf_buy', 'tf_kit', 'tf_run_start', 'tf_state']
if (changed.join() !== SEC.join() || added.join() !== '_soul_tw' || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
if (L !== OL || LB !== OLB) throw new Error('loot.sql／loot-beta.sql 不應該變動')
const at = S.indexOf('-- ───────────────────────── 招魂・魂魄・融合・收藏')
if (at < 0 || S.slice(0, at) !== O.slice(0, O.indexOf('-- ───────────────────────── 招魂・魂魄・融合・收藏'))) throw new Error('招魂段落以外有變動')
const sec = S.slice(at).trimEnd()
// 一次性搬移（可重複執行：每個帳號只處理一次，留下 audit_log action = 'tf_kit_fix'）
//   舊版補給 = audit_log 的 tf_kit 紀錄裡沒有 tgold 的那些（新版補給不進背包），每次 20 張。
//   能明確辨識的測試招魂幡 = min(背包裡的招魂幡, max(0, 舊版補給張數 − 出征用掉的張數))——假設出征先用掉補給的，用真實金幣買的那幾張一定留在背包。
//   只看背包（倉庫、攤位不動）。搬到 Beta 測試錢包（soul_tdia.sc），存檔版本前進（舊分頁的存檔會被擋下重新讀取）。
const MIG = `do $$
declare
    r    record;
    d    jsonb;
    held integer;
    used integer;
    mv   integer;
    res  jsonb;
begin
    for r in select a.actor as uid, count(*)::integer as kits from public.audit_log a
             where a.action = 'tf_kit' and not (coalesce(a.detail, '{}'::jsonb) ? 'tgold') and a.actor is not null
               and not exists (select 1 from public.audit_log x where x.actor = a.actor and x.action = 'tf_kit_fix')
             group by a.actor loop
        select s.data into d from public.saves s where s.user_id = r.uid for update;
        if not found then continue; end if;
        held := coalesce((select sum((x ->> 'n')::integer) from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) x where x ->> 'k' = 'tfscroll'), 0);
        used := coalesce((select sum(l.n)::integer from public.tf_log l where l.user_id = r.uid and l.ev = 'run'), 0);
        mv := least(held, greatest(0, r.kits * 20 - used));
        if mv > 0 then
            res := public._bag_take(d, 'tfscroll', mv);
            mv := (res ->> 'n')::integer;
            update public.saves s set data = res -> 'd', rev = s.rev + 1, updated_at = now() where s.user_id = r.uid;
            insert into public.soul_tdia as t (user_id, sc) values (r.uid, mv) on conflict (user_id) do update set sc = t.sc + mv;
        end if;
        insert into public.audit_log (actor, action, target, detail) values (r.uid, 'tf_kit_fix', r.uid,
            jsonb_build_object('kits', r.kits, 'given', r.kits * 20, 'used', used, 'held', held, 'moved', mv));
    end loop;
end $$;`
for (const [k, src] of [['招魂段落', sec], ['搬移', MIG]]) for (const m of src.matchAll(/\b(update\s+public\.\w+[^;]*?|delete\s+from\s+public\.\w+[^;]*?);/gis)) if (!/\bwhere\b/i.test(m[1])) throw new Error(`${k} 有沒帶 where 的 update／delete（正式資料庫有 pg_safeupdate）`)
const patch = `-- OLDLAND Survivors 資料庫更新：招魂第三輪（Beta 測試錢包）。由 tools/gen-patch-soul3.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。loot.sql／loot-beta.sql 不變。
-- 1. Beta 測試錢包：soul_tdia 加測試金幣 g、測試招魂幡 sc。Beta 站的普通招魂、融合手續費、購買招魂幡只扣測試金幣；高級招魂只扣測試鑽石；
--    帶魂魄出征只扣測試招魂幡；測試補給補到 測試鑽石 3,000／測試金幣 200,000／測試招魂幡 20，不進背包。存檔裡的真實金幣、鑽石、背包在 Beta 一律不動。
-- 2. 一次性搬移：舊版測試補給放進背包的招魂幡，能明確辨識的部分移到 Beta 測試錢包（每個帳號只處理一次，audit_log action = tf_kit_fix）。
-- 正式站的開關仍是 off、正式設定（loot）沒有魂魄：正式站的招魂與一般玩家不受影響。回退：supabase/patch-soul3-rollback.sql。
begin;
${sec}

${MIG}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：把招魂第三輪的函式還原成 ${ref} 的版本。由 tools/gen-patch-soul3.mjs 產生，請勿手動修改。可重複執行。
-- soul_tdia 的 g／sc 欄位與已經搬到測試錢包的招魂幡保留（還原後不再使用）。
begin;
${SEC.map((k) => oldF.get(k)).join('\n\n')}

drop function if exists public._soul_tw(uuid);
commit;
`
fs.writeFileSync(new URL('supabase/patch-soul3.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-soul3-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') || is_nullable v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'acl:' || c.relname k, coalesce(c.relacl::text, '') || c.relrowsecurity v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}/g, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const J = (x) => JSON.stringify(x)
const bag = (items) => { const b = Array(48).fill(null); items.forEach((x, i) => { b[i] = x }); return b }
const A = await boot({ sql: [O, OL, OLB] })
// 一般玩家：背包裡有自己買的招魂幡 7 張（沒有領過補給）
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
await A.db.query(`insert into public.saves (user_id, data, rev) values ($1, $2, 3) on conflict (user_id) do update set data = excluded.data, rev = 3`, [u, J({ gold: 500, cls: 'knight', bag: bag([{ k: 'tfscroll', n: 7, u: 1 }]), eq: {} })])
// 測試帳號 A：舊版補給 1 次（20 張）、自己買 1 張、出征 11 次 → 背包 10 張；能辨識的測試招魂幡 = 20 − 11 = 9，留下 1 張（自己買的）
const ta = await A.user('a@example.com'); await A.rpc(ta, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'gm' where id = $1`, [ta])
await A.db.query(`insert into public.saves (user_id, data, rev) values ($1, $2, 5) on conflict (user_id) do update set data = excluded.data, rev = 5`, [ta, J({ gold: 220175, dia: 50, cls: 'knight', bag: bag([{ k: 'tfscroll', n: 10, u: 2 }, { k: 'potion_s', n: 3, u: 3 }]), eq: {} })])
await A.db.query(`insert into public.audit_log (actor, action, target, detail) values ($1, 'tf_kit', $1, '{"tdia":3000}')`, [ta]); await A.db.query(`update public.audit_log set at = now() - interval '1 day' where action = 'tf_kit'`)
await A.db.query(`insert into public.tf_log (user_id, env, role, ev, k, n, gold) select $1, 'beta', 'gm', 'run', 'slime', 1, 0 from generate_series(1, 11)`, [ta])
await A.db.query(`insert into public.tf_log (user_id, env, role, ev, k, n, gold) values ($1, 'beta', 'gm', 'buy', 'tfscroll', 1, 100)`, [ta])
// 測試帳號 B：舊版補給 2 次（40 張）、出征 5 次、背包只剩 3 張（其他放進倉庫）→ 只搬背包的 3 張
const tb = await A.user('b@example.com'); await A.rpc(tb, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'tester' where id = $1`, [tb]); await A.db.query(`update public.audit_log set at = now() - interval '1 day' where action = 'tf_kit'`)
await A.db.query(`insert into public.saves (user_id, data, rev) values ($1, $2, 2) on conflict (user_id) do update set data = excluded.data, rev = 2`, [tb, J({ gold: 10, cls: 'knight', bag: bag([{ k: 'tfscroll', n: 3, u: 4 }]), wh: [{ k: 'tfscroll', n: 30, u: 5 }], eq: {} })])
await A.db.query(`insert into public.audit_log (actor, action, target, detail) values ($1, 'tf_kit', $1, null), ($1, 'tf_kit', $1, '{"tdia":3000}')`, [tb]); await A.db.query(`update public.audit_log set at = now() - interval '1 day' where action = 'tf_kit'`)
await A.db.query(`insert into public.tf_log (user_id, env, role, ev, k, n, gold) select $1, 'beta', 'tester', 'run', 'slime', 1, 0 from generate_series(1, 5)`, [tb]); await A.db.query(`update public.audit_log set at = now() - interval '1 day' where action = 'tf_kit'`)
const sv = async (id) => (await A.db.query(`select data, rev from public.saves where user_id = $1`, [id])).rows[0]
const u0 = J(await sv(u)), sigOld = await sig(A.db)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] }), d1 = diff(await sig(A.db), await sig(B.db))
const wa = (await A.db.query(`select sc, g, n from public.soul_tdia where user_id = $1`, [ta])).rows[0] || {}, wb = (await A.db.query(`select sc from public.soul_tdia where user_id = $1`, [tb])).rows[0] || {}
const sa = await sv(ta), sb = await sv(tb), nb = (d) => d.bag.filter((x) => x && x.k === 'tfscroll').reduce((a, x) => a + x.n, 0)
const fix = (await A.db.query(`select count(*)::int c from public.audit_log where action = 'tf_kit_fix'`)).rows[0].c
const migOk = nb(sa.data) === 1 && wa.sc === 9 && sa.rev === 6 && sa.data.gold === 220175 && sa.data.dia === 50 && sa.data.bag[1].k === 'potion_s'
    && nb(sb.data) === 0 && wb.sc === 3 && sb.data.wh[0].n === 30 && fix === 2 && J(await sv(u)) === u0
// 補丁之後：Beta 的招魂、融合、購買、出征只用測試錢包；正式站一般玩家照舊
await A.db.query(`update public.saves set data = data || '{"gold": 999999}'::jsonb, rev = rev + 1 where user_id = $1`, [ta])
const BETA = 'beta.123.1', PROD = 'prod.123.1'
const rv = async (id) => (await sv(id)).rev
let r = (await A.rpc(ta, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: await rv(ta), p_key: 'mig-sum-0001' }, BETA)).body
const noGold = r && r.ok === false && r.reason === 'gold' && (await sv(ta)).data.gold === 999999 // 測試金幣是 0：拒絕，真實金幣不動
r = (await A.rpc(ta, 'tf_kit', { p_rev: await rv(ta) }, BETA)).body
const kitOk = r && r.ok && r.tw && r.tw.gold === 200000 && r.tw.sc === 20 && r.tw.dia === 3000 && nb((await sv(ta)).data) === 1 // greatest(9, 20) = 20
r = (await A.rpc(ta, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: await rv(ta), p_key: 'mig-sum-0002' }, BETA)).body
const sumOk = r && r.ok && r.cur === 'tgold' && r.tw.gold === 190000 && (await sv(ta)).data.gold === 999999
r = (await A.rpc(ta, 'tf_buy', { p_n: 2, p_rev: await rv(ta) }, BETA)).body
const buyOk = r && r.ok && r.tw.sc === 22 && r.tw.gold === 189800 && nb((await sv(ta)).data) === 1 && (await sv(ta)).data.gold === 999999
const pt = (await A.rpc(ta, 'tf_state', {}, PROD)).body
console.log(`patch-soul3.sql ${(patch.length / 1024).toFixed(1)} KB、patch-soul3-rollback.sql ${(rollback.length / 1024).toFixed(1)} KB；新增 ${added}；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}`)
console.log(`2. 搬移：${migOk ? 'A 背包 10 → 1（留下自己買的）、測試錢包 +9；B 背包 3 → 0、倉庫 30 不動；一般玩家不變；重跑不再搬 ✓' : '異常 ✗ ' + J({ sa, sb, wa, wb, fix })}`)
console.log(`3. 補丁之後的 Beta：${noGold && kitOk && sumOk && buyOk ? '沒有測試金幣就拒絕、補給只進測試錢包、普通招魂與購買只扣測試金幣，真實金幣與背包不動 ✓' : '異常 ✗ ' + J({ noGold, kitOk, sumOk, buyOk, r })}；正式站開關${pt && pt.on === false ? '關閉 ✓' : '異常 ✗'}`)
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keep = /^col:soul_tdia[.](g|sc)$/
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keep.test(k))
console.log(`4. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（soul_tdia.g／sc 欄位保留）'}`)
process.exit(!d1.length && !d2.length && migOk && noGold && kitOk && sumOk && buyOk && pt && pt.on === false ? 0 : 1)
