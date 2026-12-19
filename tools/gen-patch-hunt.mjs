// 資料庫更新檔：自動狩獵・冒險者月卡（T-K01，2026-12-19）
//   node tools/gen-patch-hunt.mjs [線上目前的版本 commit=762275e]
//   → supabase/patch-hunt.sql            資料表、函式、設定（正式站 off、Beta 只開放測試帳號）、月卡道具登記（loot／loot_beta 的 stack＋items）
//     supabase/patch-hunt-rollback.sql   還原：兩站關閉、移除自動狩獵與月卡的函式；資料表、設定、紀錄保留；
//                                        月卡的保護（存檔拿不掉、不能亂寄、鑽石對帳）保留新版：已經發出去的月卡與鑽石不會變成異常或被舊版用戶端弄丟
// 內測服與 Beta 共用同一個資料庫：套用後內測服玩家不受影響（hunt.on.prod = off；月卡只能寄給單一測試帳號）。
// PGlite 演練：線上版本＋更新檔（兩次）＝ 新版 schema（函式、資料表、權限、索引完全相同）、既有存檔／信件／帳號不變、loot 設定只多了 mcard；
//   還原（兩次）＝ 線上版本（保留項目除外）；還原後再套用一次 → 回到新版，Beta 恢復只開放測試帳號。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '762275e'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql'), OLB = show('supabase/loot-beta.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)).sort(), added = [...newF.keys()].filter((k) => !oldF.has(k)).sort(), removed = [...oldF.keys()].filter((k) => !newF.has(k))
const EXP_C = '_asset_check,_bl_keep,_bl_owe,gm_mail_send,gm_ops_get'
const EXP_A = '_hunt_cfg,_hunt_charge,_hunt_close,_hunt_el,_hunt_env,_hunt_mode,_hunt_view,gm_hunt_cfg,gm_hunt_get,gm_hunt_set,hunt_report,hunt_run_start,hunt_state,mcard_daily,mcard_use'
if (changed.join() !== EXP_C || added.join() !== EXP_A || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const KEEP = ['_asset_check', '_bl_keep', '_bl_owe', 'gm_mail_send']
const a = S.indexOf('-- @hunt-begin'), b = S.indexOf('-- @hunt-end')
if (a < 0 || b < a) throw new Error('找不到自動狩獵段落')
const sec = S.slice(a, b + '-- @hunt-end'.length)
for (const k of added) if (!sec.includes(`function public.${k}(`)) throw new Error('新增的函式不在自動狩獵段落裡：' + k)

const B = await boot({ sql: [S, L, LB] })
const drops = (await B.db.query(`select 'drop function if exists public.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ');' q from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = any($1) order by p.proname`, [added])).rows.map((x) => x.q)
if (drops.length !== added.length) throw new Error('drop 清單數量不對')

const patch = `-- OLDLAND Survivors 資料庫更新：自動狩獵・冒險者月卡（T-K01）。由 tools/gen-patch-hunt.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料。
-- 內容：hunt_acct／hunt_day／hunt_runs／mcard_log 資料表、game_config 'hunt'（正式站 off、Beta 只開放測試帳號、每日免費 3600 秒、月卡 30 天／每日 200 鑽石）、
--   hunt_state／hunt_run_start／hunt_report／mcard_use／mcard_daily、GM 的 gm_hunt_get／gm_hunt_set／gm_hunt_cfg、
--   月卡道具登記（loot／loot_beta 的 stack.mcard＋items.mcard：受管制、沒有賣價）、存檔拿不掉月卡（_bl_keep）、
--   月卡只能寄給單一測試帳號直到正式站開放（gm_mail_send）、月卡每日鑽石納入鑽石對帳（_asset_check）、功能暫停清單多一項 hunt（gm_ops_get）。
-- 內測服玩家不受影響：hunt.on.prod = off。沒有任何收費功能。
-- 回退：supabase/patch-hunt-rollback.sql。
begin;
select set_config('ol.reason', 'T-K01 自動狩獵與冒險者月卡：Beta', true);
${changed.map((k) => newF.get(k)).join('\n\n')}

${sec}

update public.game_config set v = jsonb_set(jsonb_set(v, '{stack,mcard}', '99'::jsonb), '{items,mcard}', '{"q":3}'::jsonb) where k in ('loot', 'loot_beta') and v ? 'items' and v ? 'stack';
update public.game_config set v = jsonb_set(jsonb_set(v, '{stack,mcard7}', '99'::jsonb), '{items,mcard7}', '{"q":2}'::jsonb) where k in ('loot', 'loot_beta') and v ? 'items' and v ? 'stack';
-- 封測用七日月卡的天數（設定已經存在的資料庫補上；已經有就不動）
update public.game_config set v = jsonb_set(v, '{card,d7}', '7'::jsonb) where k = 'hunt' and v ? 'card' and not (v -> 'card') ? 'd7';
-- 還原（patch-hunt-rollback.sql）會把兩站都關掉；再套用時把 Beta 恢復成只開放測試帳號（正式站的開關不動）
update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"'::jsonb) where k = 'hunt' and coalesce(v -> 'on' ->> 'beta', 'off') = 'off';
select v as hunt from public.game_config where k = 'hunt';
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：自動狩獵・冒險者月卡。由 tools/gen-patch-hunt.mjs 產生，請勿手動修改。可重複執行。
-- 兩站關閉、移除自動狩獵與月卡的函式（用戶端呼叫會失敗 → 入口不顯示，手動出征不受影響）。
-- 保留：資料表 hunt_acct／hunt_day／hunt_runs／mcard_log 與設定 'hunt'（月卡期限、已領紀錄不刪，之後重新套用會接續）、loot 設定裡的 mcard（維持受管制）、
--   ${KEEP.join('、')}（新版）：玩家身上還沒用的月卡不會被舊版用戶端弄丟、月卡不能亂寄、已發的每日鑽石不會被當成異常。
begin;
select set_config('ol.reason', 'T-K01 自動狩獵與冒險者月卡：還原', true);
${changed.filter((k) => !KEEP.includes(k)).map((k) => oldF.get(k)).join('\n\n')}

update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'::jsonb), '{unl}', '{"prod":"off","beta":"off"}'::jsonb) where k = 'hunt';
${drops.join('\n')}
commit;
`
for (const [f, t] of [['patch-hunt.sql', patch], ['patch-hunt-rollback.sql', rollback]]) {
    if (/^\s*(update|delete)\b(?![^;]*\bwhere\b)[^;]*;/im.test(t.replace(/\$\$[\s\S]*?\$\$/g, ''))) throw new Error(f + '：有不帶 where 的 update／delete（pg_safeupdate 會拒絕）')
    fs.writeFileSync(new URL('supabase/' + f, root), t)
}

// ── PGlite 演練
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'acl:' || c.relname k, coalesce(c.relacl::text, '') || c.relrowsecurity v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}/g, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const cfg = async (db, k) => (await db.query(`select v from public.game_config where k = $1`, [k])).rows[0]?.v
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x))
const diff = (x, y) => [...new Set([...x.keys(), ...y.keys()])].filter((k) => x.get(k) !== y.get(k))
const PROD = 'prod.275.0', BETA = 'beta.276.0'
const snap = async (A) => canon([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, created_at, read_at, claimed_at, deleted_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows])
const A = await boot({ sql: [O, OL, OLB] })
await A.db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const us = []
for (const [email, role] of [['p@x', 'player'], ['t@x', 'tester'], ['g@x', 'gm']]) {
    const u = await A.user(email); await A.rpc(u, 'account_bootstrap', {}, PROD)
    await A.db.query(`update public.profiles set role = $2 where id = $1`, [u, role])
    await A.rpc(u, 'save_put', { p_data: { gold: 77, dia: 0, cls: 'knight', bag: [{ k: 'stone', n: 3, u: 1 }], eq: {}, ep: 1, uid: 5 }, p_rev: 0 }, PROD)
    us.push(u)
}
await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '補償', '', '[{"k":"gold","n":5}]')`, [us[0]])
const s0 = await snap(A), sigOld = await sig(A.db), lootOld = await cfg(A.db, 'loot'), lbOld = await cfg(A.db, 'loot_beta'), opsOld = await cfg(A.db, 'ops')
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const lootA = await cfg(A.db, 'loot'), lbA = await cfg(A.db, 'loot_beta')
const strip = (v) => { const x = JSON.parse(JSON.stringify(v)); delete x.stack.mcard; delete x.items.mcard; delete x.stack.mcard7; delete x.items.mcard7; return x }
const lootOk = canon(lootA) === canon(await cfg(B.db, 'loot')) && canon(strip(lootA)) === canon(lootOld) && lbA.items.mcard.q === 3 && lbA.stack.mcard === 99 && canon(strip(lbA)) === canon(lbOld) /* 線上的 loot-beta.sql 比 loot.js 舊，只比「除了 mcard 之外沒變」 */
const hA = await cfg(A.db, 'hunt'), cfgOk = canon(hA) === canon(await cfg(B.db, 'hunt')) && hA.on.prod === 'off' && hA.on.beta === 'tester' && canon(await cfg(A.db, 'ops')) === canon(opsOld)
// 套用後：內測服一般玩家不受影響（關閉、手動出征照常、存檔沒變）；Beta 測試帳號可用
const DG = Object.keys(globalThis.OL_LOOT.CFG.dg)[0]
const p1 = (await A.rpc(us[0], 'hunt_state', {}, PROD)).body, p2 = (await A.rpc(us[0], 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, PROD)).body
const p3 = (await A.rpc(us[0], 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, PROD)).body
const prodOk = p1.on === false && p2.ok === false && p2.reason === 'hunt_off' && p3.ok === true && (await snap(A)) === s0
const t1 = (await A.rpc(us[1], 'hunt_state', {}, BETA)).body, betaOk = t1.on === true && t1.left_s === 3600
// 發一張月卡給測試帳號並使用（還原後要留著）
await A.rpc(us[2], 'gm_mail_send', { p_target: 'one', p_user: us[1], p_sender: '', p_title: '月卡', p_body: '', p_items: [{ k: 'mcard', n: 2 }] }, PROD)
const mid = (await A.db.query(`select id from public.mails where user_id = $1 order by id desc limit 1`, [us[1]])).rows[0].id
const rev = async (u) => (await A.db.query(`select rev from public.saves where user_id = $1`, [u])).rows[0].rev
await A.rpc(us[1], 'mail_claim', { p_ids: [mid], p_rev: await rev(us[1]) }, BETA)
const use = (await A.rpc(us[1], 'mcard_use', { p_rev: await rev(us[1]) }, BETA)).body
const day = (await A.rpc(us[1], 'mcard_daily', { p_rev: await rev(us[1]) }, BETA)).body
const useOk = use.ok === true && day.ok === true && day.data.dia === 200
// 還原
const sR = await snap(A)
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keepT = /^(col|idx|acl):(hunt_|mcard_)/, keepFn = new RegExp('^(' + KEEP.join('|') + ')\\(')
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keepT.test(k) && !keepFn.test(k))
const hR = await cfg(A.db, 'hunt'), rbOk = hR.on.prod === 'off' && hR.on.beta === 'off' && (await snap(A)) === sR
const gone = (await A.rpc(us[1], 'hunt_state', {}, BETA)).status !== 200
// 還原後：月卡還在、舊版用戶端存檔拿不掉、鑽石不算異常、月卡不能再寄
const sv = (await A.db.query(`select data, rev from public.saves where user_id = $1`, [us[1]])).rows[0]
const d = JSON.parse(JSON.stringify(sv.data)); d.bag = d.bag.filter((o) => o && o.k !== 'mcard')
await A.rpc(us[1], 'save_put', { p_data: d, p_rev: sv.rev }, PROD)
const sv2 = (await A.db.query(`select data from public.saves where user_id = $1`, [us[1]])).rows[0].data
const kept = [...(sv2.bag || []), ...(sv2.box || [])].some((o) => o && o.k === 'mcard' && (o.n || 1) === 1) && sv2.dia === 200
const noAlarm = +(await A.db.query(`select count(*) n from public._asset_check() x where x.kind = 'dia_mismatch'`)).rows[0].n === 0
const lock = (await A.rpc(us[2], 'gm_mail_send', { p_target: 'one', p_user: us[1], p_sender: '', p_title: '月卡', p_body: '', p_items: [{ k: 'mcard', n: 1 }] }, PROD)).status !== 200
const until = (await A.db.query(`select card_until from public.hunt_acct where user_id = $1`, [us[1]])).rows[0]?.card_until
// 再套用：回到新版、Beta 恢復、月卡期限接續
await A.db.exec(patch); await A.refresh()
const d3 = diff(await sig(A.db), await sig(B.db)), hB = await cfg(A.db, 'hunt')
const t2 = (await A.rpc(us[1], 'hunt_state', {}, BETA)).body
const again = !d3.length && hB.on.beta === 'tester' && hB.on.prod === 'off' && t2.card.on === true && until && t2.card.until === new Date(until).getTime() && t2.daily.got === true
const ok = (c) => (c ? '✓' : '✗')
console.log(`patch-hunt.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added.length} 個函式；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '函式／資料表／權限／索引完全相同 ✓'}；既有資料${k1 ? '沒變 ✓' : '被改動 ✗'}；loot 設定只多了 mcard ${ok(lootOk)}；hunt 設定＝預設、ops 沒動 ${ok(cfgOk)}`)
console.log(`   內測服一般玩家：關閉、手動出征照常、存檔沒變 ${ok(prodOk)}；Beta 測試帳號可用 ${ok(betaOk)}；發月卡→使用→每日鑽石 ${ok(useOk)}`)
console.log(`2. 還原（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（保留：資料表與設定、' + KEEP.join('／') + '）'}；兩站關閉、資料沒變 ${ok(rbOk)}；函式已移除 ${ok(gone)}`)
console.log(`   還原後：沒用的月卡與已領的鑽石都還在（舊版用戶端存檔拿不掉）${ok(kept)}；鑽石對帳不誤報 ${ok(noAlarm)}；月卡不能再寄 ${ok(lock)}`)
console.log(`3. 還原後再套用：回到新版、Beta 恢復只開放測試帳號、月卡期限與每日紀錄接續 ${ok(again)}`)
// 4. 內測服＋Beta 共用的資料庫已經套用過第一版更新檔（918f1ea，Beta ?v=276）：在那之上套用這一版，結果也要和新版 schema 完全相同（舊的 mcard_use(integer) 要被移除）
const P1 = execSync('git show 918f1ea:supabase/patch-hunt.sql', { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const C = await boot({ sql: [O, OL, OLB] })
await C.db.exec(P1); await C.db.exec(patch); await C.db.exec(patch)
const d4 = diff(await sig(C.db), await sig(B.db)), h4 = await cfg(C.db, 'hunt'), l4 = await cfg(C.db, 'loot')
const up4 = !d4.length && h4.card.d7 === 7 && h4.on.prod === 'off' && l4.items.mcard7.q === 2 && l4.stack.mcard7 === 99
console.log(`4. ${ref}＋第一版更新檔（918f1ea）＋這一版（兩次） vs 新版 schema：${d4.length ? '不同 ✗ ' + d4.join('、') : '完全相同 ✓'}；七日月卡設定與道具登記 ${ok(up4)}`)
process.exit(up4 && !d1.length && k1 && lootOk && cfgOk && prodOk && betaOk && useOk && !d2.length && rbOk && gone && kept && noAlarm && lock && again ? 0 : 1)
