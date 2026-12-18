// 資料庫更新檔：新手階段禮包（T-I09，2026-12-18）
//   node tools/gen-patch-nbpack.mjs [線上目前的版本 commit=d7944ff]
//   → supabase/patch-nbpack.sql            第一步（Beta 階段）：資料表、函式、新手綁定、舊補給額度快照；正式站 off、Beta 只開放測試帳號；舊補給照常發放
//     supabase/patch-nbpack-rollback.sql   第一步的還原（新手綁定的四道檢查保留：已發出的綁定裝備仍然不能交易）
//     supabase/release-nbpack.sql          第二步（創辦人授權上線時）：停發舊補給（loot.pot.gift）、新的新手任務獎勵、正式站開放
//     supabase/release-nbpack-rollback.sql 第二步的還原：舊補給恢復發放、任務獎勵恢復、正式站關閉禮包（已領的紀錄與道具保留）
// 內測服與 Beta 共用同一個資料庫，所以分兩步：第一步不影響內測服玩家；第二步才是切換。公開測試服（開服前、只有創辦人帳號）兩步一起套用。
// PGlite 演練：
//   1. 線上版本＋第一步（兩次）＝ 新版 schema（函式、資料表、權限、索引完全相同）；既有存檔、信件、帳號不變；舊補給照常發放；正式站一般玩家領不到
//   2. ＋第二步（兩次）：設定 = 新版（pot.gift 移除、任務 q 為新獎勵、nbpack.on.prod = all）；舊版用戶端的補給箱被拿掉、整份存檔不被拒收
//   3. 第二步還原（兩次）：設定回到第一步之後；第一步還原（兩次）：除了保留的資料表、設定與四道綁定檢查之外，和線上版本相同
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'd7944ff'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
const EXP_C = '_econ_kind,_gear_keep,_gear_sig,_recall_match,_save_guard,account_bootstrap,enhance_bless,gm_assets,ops_snapshot,quest_claim,save_put,shop_sell,stall_open'
const EXP_A = '_nbpack_credit_fill,_nbpack_left,_nbpack_live,_nbpack_lv,_nbpack_on,_nbpack_view,nbpack_claim,nbpack_state'
if (changed.slice().sort().join() !== EXP_C || added.slice().sort().join() !== EXP_A || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
// 新手綁定的四道檢查：還原時保留（已經發出去的 nb 裝備仍然不能交易、不能換成精華、不能被存檔拿掉綁定）
const KEEP = ['_gear_sig', '_gear_keep', 'shop_sell', 'stall_open', 'enhance_bless']
const H1 = '-- ───────────────────────── 新手階段禮包（T-I09', H2 = '-- ───────────────────────── 變身・絕境覺醒'
const a = S.indexOf(H1), b = S.indexOf(H2)
if (a < 0 || b < a) throw new Error('找不到新手階段禮包段落')
const sec = S.slice(a, b).trimEnd()
// 任務設定：新版 schema 的預設 q（新獎勵）
const qNew = JSON.parse(S.match(/insert into public\.game_config \(k, v\) values \('quest', '(\{.*?\})'::jsonb\)/)[1]).q
const qOld = JSON.parse(O.match(/insert into public\.game_config \(k, v\) values \('quest', '(\{.*?\})'::jsonb\)/)[1]).q
const GIFT = { pot_r: 3000, pot_o: 500, pot_w: 200 }
const lit = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`
const patch = `-- OLDLAND Survivors 資料庫更新：新手階段禮包（T-I09）第一步（Beta 階段）。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料。
-- 內容：nbpack_log／nbpack_credit 資料表、game_config 'nbpack'（正式站 off、Beta 只開放測試帳號）、nbpack_claim／nbpack_state、
--   新手綁定（nb：擺攤拒絕、賣 ◉1、碎裂不留精華、存檔拿不掉）、登入回應帶禮包狀態、舊補給發放當下記錄份量（live）、
--   任務設定加上 qbeta（Beta 站先試新的新手任務獎勵；正式站的 q 不變）、既有帳號的舊補給額度快照（_nbpack_credit_fill，只做一次）。
-- 內測服玩家不受影響：舊補給照常發放（設定 loot.pot.gift 不動）、新手任務照舊。切換在第二步 release-nbpack.sql（創辦人授權）。
-- 回退：supabase/patch-nbpack-rollback.sql。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：第一步（Beta）', true);
${changed.map((k) => newF.get(k)).join('\n\n')}

${sec}

update public.game_config set v = v || jsonb_build_object('qbeta', ${lit(qNew)}) where k = 'quest';
-- 還原（patch-nbpack-rollback.sql）會把兩站都關掉；再套用第一步時把 Beta 恢復成只開放測試帳號（正式站的開關不動：第二步上線後重跑也不會關掉正式站）
update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"'::jsonb) where k = 'nbpack' and coalesce(v -> 'on' ->> 'beta', 'off') = 'off';
select public._nbpack_credit_fill() as nbpack_credit;
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：新手階段禮包第一步。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。可重複執行。
-- 先確認第二步已經還原（release-nbpack-rollback.sql）。資料表 nbpack_log／nbpack_credit 與設定 'nbpack' 保留（已領的紀錄與額度不刪）；已發出的道具留在玩家身上。
-- 新手綁定的四道檢查（${KEEP.join('、')}）保留新版：已經發出去的綁定裝備仍然不能交易、不能換成精華、存檔拿不掉綁定。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：第一步還原', true);
${changed.filter((k) => !KEEP.includes(k)).map((k) => oldF.get(k)).join('\n\n')}

update public.game_config set v = v - 'qbeta' where k = 'quest';
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'::jsonb) where k = 'nbpack';
drop function if exists public.nbpack_claim(integer, text, integer);
drop function if exists public.nbpack_state();
drop function if exists public._nbpack_view(uuid, text, jsonb);
drop function if exists public._nbpack_left(uuid);
drop function if exists public._nbpack_lv(jsonb);
drop function if exists public._nbpack_on(uuid, text, jsonb);
drop function if exists public._nbpack_live(uuid, jsonb, jsonb);
drop function if exists public._nbpack_credit_fill();
commit;
`
const release = `-- OLDLAND Survivors 資料庫更新：新手階段禮包（T-I09）第二步（上線切換）。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。可重複執行。
-- 先套用第一步 patch-nbpack.sql。創辦人授權上線時執行，和用戶端（內測服）部署同一個時段。
-- 1. 停發舊「初心者補給」：loot.pot.gift 移除（_save_guard 不再放行補給箱與附送藥水；舊版用戶端發的會在下一次存檔被拿掉，不會整份拒收）
-- 2. 新手任務獎勵：nb1 ◉200（不發武器；領過舊補給箱的帳號不發）、nb3 ◉300、nb4 勇者手記、nb5 ◉500（強化石移除）；qbeta 併入 q
-- 3. 新手階段禮包正式站開放（nbpack.on.prod = all；Beta 維持只開放測試帳號）
-- 回退：supabase/release-nbpack-rollback.sql。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：第二步（上線）', true);
do $$ begin
    if not exists (select 1 from public.game_config where k = 'nbpack' and v ? 'credit_at') then raise exception 'T-I09：先套用第一步 patch-nbpack.sql（舊補給額度快照還沒做）'; end if;
end $$;
update public.game_config set v = v #- '{pot,gift}' where k in ('loot', 'loot_beta') and v -> 'pot' ? 'gift';
update public.game_config set v = jsonb_set(v - 'qbeta', '{q}', ${lit(qNew)}) where k = 'quest';
-- Beta 驗收用的 only／fresh 一起拿掉：留著的話正式站只有清單裡的帳號看得到禮包
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'::jsonb) - 'only' - 'fresh' where k = 'nbpack';
commit;
`
const releaseRb = `-- OLDLAND Survivors 資料庫還原：新手階段禮包第二步。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。可重複執行。
-- 舊補給恢復發放（紅 3000／橙 500／白 200）、新手任務恢復舊獎勵（Beta 站保留 qbeta）、正式站關閉禮包。
-- 已領的禮包紀錄、道具、抵扣額度都保留；之後重新上線時不會重複發放（nbpack_log 主鍵）。
-- 注意：還原期間領到舊補給的帳號，save_put 會即時記下額度（live），重新上線時照樣抵扣。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：第二步還原', true);
update public.game_config set v = jsonb_set(v, '{pot,gift}', ${lit(GIFT)}) where k = 'loot';
update public.game_config set v = jsonb_set(v, '{q}', ${lit(qOld)}) || jsonb_build_object('qbeta', ${lit(qNew)}) where k = 'quest';
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'::jsonb) where k = 'nbpack';
commit;
`
// 第一步之後的修正（2026-12-18，Beta 新手引導卡關）：新手任務的 Beta 獎勵（qbeta）改成和禮包同一個開放判斷；fresh＝這之後建立的帳號也算在 only 裡
//   線上第一步是 eadc2b9 的版本；這份只換兩個函式＋設定 fresh，不動存檔
const LIVE = new Map([...fns(execSync('git show eadc2b9:supabase/schema.sql', { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n'))])
const GATE_F = ['_nbpack_on', 'quest_claim'], FRESH = '2026-12-18T03:25:46Z'
for (const k of GATE_F) if (LIVE.get(k) === newF.get(k)) throw new Error('修正沒有變動：' + k)
const gate = `-- OLDLAND Survivors 資料庫更新：新手階段禮包第一步之後的修正（Beta 新手引導卡關）。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。可重複執行。
-- 問題：Beta 的新手任務一律用新獎勵（qbeta：nb1 只發 ◉200，武器改由禮包發），但禮包只開放 only 清單裡的帳號；
--   不在清單裡的新測試帳號兩邊都拿不到（沒有武器、沒有補給箱），新手引導卡在「打開初心者補給箱」。
-- 修正：qbeta 只給看得到禮包的帳號（其他帳號照舊：新手武器＋補給箱）；nbpack 加上 fresh（第一步上線之後建立的帳號也算在 only 裡）。
-- 只換 ${GATE_F.join('、')} 兩個函式＋設定 fresh；不改存檔、不補發、不收回。正式站（內測服）不受影響：qbeta 只在 Beta 頻道、禮包 on.prod off。
-- 回退：supabase/patch-nbpack-gate-rollback.sql。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：Beta 新手任務與禮包同一個開放判斷', true);
${GATE_F.map((k) => newF.get(k)).join('\n\n')}

update public.game_config set v = v || jsonb_build_object('fresh', '${FRESH}') where k = 'nbpack';
select v - 'st' as nbpack from public.game_config where k = 'nbpack';
commit;
`
const gateRb = `-- OLDLAND Survivors 資料庫還原：patch-nbpack-gate.sql。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。可重複執行。
-- 兩個函式回到第一步（eadc2b9）的版本、拿掉 fresh。已領的禮包與任務獎勵保留。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：還原 Beta 開放判斷修正', true);
${GATE_F.map((k) => LIVE.get(k)).join('\n\n')}

update public.game_config set v = v - 'fresh' where k = 'nbpack';
commit;
`
for (const [f, t] of [['patch-nbpack.sql', patch], ['patch-nbpack-rollback.sql', rollback], ['release-nbpack.sql', release], ['release-nbpack-rollback.sql', releaseRb], ['patch-nbpack-gate.sql', gate], ['patch-nbpack-gate-rollback.sql', gateRb]]) fs.writeFileSync(new URL('supabase/' + f, root), t)

// ── PGlite 演練
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'acl:' || c.relname k, coalesce(c.relacl::text, '') || c.relrowsecurity v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}/g, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const cfg = async (db, k) => (await db.query(`select v from public.game_config where k = $1`, [k])).rows[0]?.v
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x))
const diff = (x, y) => [...new Set([...x.keys(), ...y.keys()])].filter((k) => x.get(k) !== y.get(k))
const PROD = 'prod.260.0'
const seed = async (A) => {
    // 線上版本的狀態：loot 有 pot.gift（內測服目前的設定）、新手任務正式站開放、兩個已經領過舊補給的帳號與一個新帳號
    await A.db.query(`update public.game_config set v = jsonb_set(v, '{pot,gift}', ${lit(GIFT)}) where k = 'loot'`)
    await A.db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{since}', '{"prod":"2026-12-08T11:25:21Z","beta":"2026-12-08T10:47:00Z"}') where k = 'quest'`)
    await A.db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
    await A.db.query(`insert into public.config_log (at, k, old_v, new_v) values ('2026-12-14T11:55:57Z', 'loot', '{"pot":{"gift":200}}', ${lit({ pot: { gift: GIFT } })})`)
    const us = []
    for (const [email, created, gift] of [['old200@x', '2026-12-10T00:00Z', true], ['old3000@x', '2026-12-16T00:00Z', true], ['new@x', '2026-12-17T00:00Z', false]]) {
        const u = await A.user(email); await A.rpc(u, 'account_bootstrap', {}, PROD)
        await A.rpc(u, 'save_put', { p_data: { gold: 77, cls: 'knight', bag: Array(48).fill(null), eq: {}, ep: 1 }, p_rev: 0 }, PROD)
        await A.db.query(`update public.profiles set created_at = $2 where id = $1`, [u, created])
        if (gift) await A.db.query(`update public.saves set data = data || '{"gift":{"novice":1}}', updated_at = $2 where user_id = $1`, [u, created.replace('T00', 'T01')])
        us.push(u)
    }
    await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '補償', '', '[{"k":"gold","n":5}]')`, [us[0]])
    return us
}
const snap = async (A) => canon([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, created_at, read_at, claimed_at, deleted_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows])
const A = await boot({ sql: [O, OL] }), us = await seed(A), s0 = await snap(A), sigOld = await sig(A.db), cfgOld = { loot: await cfg(A.db, 'loot'), quest: await cfg(A.db, 'quest') }
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] })
const d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const cr = (await A.db.query(`select u.email, c.pot, c.src from public.nbpack_credit c join auth.users u on u.id = c.user_id order by u.email`)).rows
const credOk = cr.length === 2 && cr[0].email === 'old200@x' && cr[0].pot.pot_r === 200 && cr[1].email === 'old3000@x' && cr[1].pot.pot_r === 3000
const loot1 = await cfg(A.db, 'loot'), q1 = await cfg(A.db, 'quest'), nb1 = await cfg(A.db, 'nbpack')
const phase1 = canon(loot1.pot.gift) === canon(GIFT) && canon(q1.q) === canon(cfgOld.quest.q) && canon(q1.qbeta) === canon(qNew) && nb1.on.prod === 'off' && nb1.credit_at
const pr = (await A.rpc(us[2], 'nbpack_claim', { p_stage: 1, p_pick: 'w_sword2', p_rev: 1 }, PROD)).body, off = pr && pr.ok === false && pr.reason === 'off' && (await snap(A)) === s0
// 第一步之後：舊補給照常發放（新帳號領到補給箱＋藥水，並記下 live 額度）
const N = await A.user('fresh@x'); await A.rpc(N, 'account_bootstrap', {}, PROD); await A.rpc(N, 'save_put', { p_data: { gold: 0, cls: 'knight', bag: Array(48).fill(null), eq: {}, ep: 1 }, p_rev: 0 }, PROD)
const giftBag = () => { const b = Array(48).fill(null); b[0] = { u: 1, k: 'nb_box' }; [999, 999, 999, 3].forEach((n, i) => { b[1 + i] = { u: 2 + i, k: 'pot_r', n } }); b[5] = { u: 6, k: 'pot_o', n: 500 }; b[6] = { u: 7, k: 'pot_w', n: 200 }; return b }
let sN = (await A.db.query(`select data, rev from public.saves where user_id = $1`, [N])).rows[0]
await A.rpc(N, 'save_put', { p_data: { ...sN.data, bag: giftBag(), uid: 7, gift: { novice: 1 } }, p_rev: sN.rev }, PROD)
sN = (await A.db.query(`select data, rev from public.saves where user_id = $1`, [N])).rows[0]
const cntA = (d, k) => (d.bag || []).reduce((s, o) => s + (o && o.k === k ? o.n || 1 : 0), 0)
const liveOk = cntA(sN.data, 'pot_r') === 3000 && cntA(sN.data, 'nb_box') === 1 && (await A.db.query(`select src from public.nbpack_credit where user_id = $1`, [N])).rows[0]?.src === 'live'
// 第二步
const sR = await snap(A)
await A.db.exec(release); await A.db.exec(release)
const loot2 = await cfg(A.db, 'loot'), q2 = await cfg(A.db, 'quest'), nb2 = await cfg(A.db, 'nbpack'), lootNew = await cfg(B.db, 'loot')
const phase2 = !loot2.pot.gift && canon(loot2) === canon({ ...lootNew }) && canon(q2.q) === canon(qNew) && !q2.qbeta && nb2.on.prod === 'all' && (await snap(A)) === sR
const N2 = await A.user('after@x'); await A.rpc(N2, 'account_bootstrap', {}, PROD); await A.rpc(N2, 'save_put', { p_data: { gold: 0, cls: 'knight', bag: Array(48).fill(null), eq: {}, ep: 1 }, p_rev: 0 }, PROD)
let s2 = (await A.db.query(`select data, rev from public.saves where user_id = $1`, [N2])).rows[0]
const put2 = (await A.rpc(N2, 'save_put', { p_data: { ...s2.data, bag: giftBag(), uid: 7, gift: { novice: 1 } }, p_rev: s2.rev }, PROD)).body
s2 = (await A.db.query(`select data, rev from public.saves where user_id = $1`, [N2])).rows[0]
const strip = put2.ok && cntA(s2.data, 'pot_r') === 0 && cntA(s2.data, 'nb_box') === 0 && !(await A.db.query(`select 1 from public.nbpack_credit where user_id = $1`, [N2])).rows.length
const c2 = (await A.rpc(N2, 'nbpack_claim', { p_stage: 1, p_pick: 'w_sword2', p_rev: s2.rev }, PROD)).body
const c3 = (await A.rpc(us[0], 'nbpack_claim', { p_stage: 1, p_pick: 'w_bow2', p_rev: (await A.db.query(`select rev from public.saves where user_id = $1`, [us[0]])).rows[0].rev }, PROD)).body
const claimOk = c2.ok && c2.got.items.find((x) => x[0] === 'pot_r')[1] === 1000 && c3.ok && c3.got.ded.pot_r === 200
// 還原：第二步 → 第一步
await A.db.exec(releaseRb); await A.db.exec(releaseRb)
const loot3 = await cfg(A.db, 'loot'), q3 = await cfg(A.db, 'quest'), nb3 = await cfg(A.db, 'nbpack')
const rb2 = canon(loot3.pot.gift) === canon(GIFT) && canon(q3.q) === canon(cfgOld.quest.q) && canon(q3.qbeta) === canon(qNew) && nb3.on.prod === 'off'
const keptLog = +(await A.db.query(`select count(*) n from public.nbpack_log`)).rows[0].n === 2
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keep = /^col:nbpack_(log|credit)\.|^idx:nbpack_(log|credit)|^acl:nbpack_(log|credit)$/
const keepFn = new RegExp('^(' + KEEP.join('|') + ')\\(')
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keep.test(k) && !keepFn.test(k))
const q4 = await cfg(A.db, 'quest'), rb1 = !q4.qbeta && canon(q4.q) === canon(cfgOld.quest.q)
// 4. 線上（eadc2b9 的第一步）＋修正（兩次）＝ 新版 schema；修正還原（兩次）＝ 線上
const LP = execSync('git show eadc2b9:supabase/patch-nbpack.sql', { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const G = await boot({ sql: [O, OL] }); await G.db.exec(LP); await G.refresh()
const sigLive = await sig(G.db), sG0 = await snap(G)
await G.db.exec(gate); await G.db.exec(gate); await G.refresh()
const d3 = diff(await sig(G.db), await sig(B.db)), fr = (await cfg(G.db, 'nbpack')).fresh === FRESH, k3 = (await snap(G)) === sG0
await G.db.exec(gateRb); await G.db.exec(gateRb); await G.refresh()
const d4 = diff(await sig(G.db), sigLive), fr0 = !('fresh' in (await cfg(G.db, 'nbpack')))
const ok = (c) => (c ? '✓' : '✗')
console.log(`patch-nbpack.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added}；變更 ${changed}`)
console.log(`1. ${ref}＋第一步（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '函式／資料表／權限／索引完全相同 ✓'}；既有資料${k1 ? '沒變 ✓' : '被改動 ✗'}`)
console.log(`   舊補給額度快照 ${ok(credOk)} ${canon(cr.map((x) => [x.email, x.src, x.pot]))}；設定（舊補給照發、q 不變、qbeta、正式站 off）${ok(phase1)}；正式站一般玩家呼叫 → ${off ? 'off、存檔沒變 ✓' : '異常 ✗ ' + canon(pr)}`)
console.log(`   第一步之後舊補給照常發放並記下 live 額度 ${ok(liveOk)}`)
console.log(`2. ＋第二步（兩次）：設定 = 新版（pot.gift 移除、新任務獎勵、正式站開放）${ok(phase2)}；舊版用戶端的補給箱與藥水被拿掉、不記額度 ${ok(strip)}；新帳號完整領 Lv.1、舊帳號抵扣紅 200 ${ok(claimOk)}`)
console.log(`3. 第二步還原（兩次）：舊補給恢復、任務恢復、正式站關閉 ${ok(rb2)}；已領紀錄保留 ${ok(keptLog)}`)
console.log(`   第一步還原（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（保留：nbpack 資料表與設定、綁定檢查 ' + KEEP.join('／') + '）'}；任務設定 ${ok(rb1)}`)
console.log(`4. 線上第一步（eadc2b9）＋修正（兩次） vs 新版 schema：${d3.length ? '不同 ✗ ' + d3.join('、') : '完全相同 ✓'}；fresh ${ok(fr)}；存檔沒變 ${ok(k3)}；修正還原（兩次） vs 線上：${d4.length ? '不同 ✗ ' + d4.join('、') : '完全相同 ✓'}；fresh 拿掉 ${ok(fr0)}`)
process.exit(!d3.length && fr && k3 && !d4.length && fr0 && !d1.length && k1 && credOk && phase1 && off && liveOk && phase2 && strip && claimOk && rb2 && keptLog && !d2.length && rb1 ? 0 : 1)
