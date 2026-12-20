// 資料庫更新檔：單一操作權（T-A32～T-A35，2026-12-20）
//   node tools/gen-patch-seat.mjs [線上目前的版本 commit=57d2ec2]
//   → supabase/patch-seat.sql            play_seats 資料表、runs 的新欄位、seat_claim／seat_state 與內部檢查、
//                                        營運閘門與 29 個會改變狀態的函式加上操作權檢查、run_claim 只補領已經結束的場次、run_sup 通報規則、
//                                        run_drop 多一個選填參數 p_pr（途中進度）；設定 game_config 'seat'：正式站 off、Beta all
//     supabase/patch-seat-rollback.sql   還原：兩站關閉、函式回到線上版本、移除操作權的函式；資料表與欄位保留（之後重新套用會接續）
// 內測服與 Beta 共用同一個資料庫：套用後內測服的請求完全照舊（seat.on.prod = off：不檢查操作權、run_claim／run_sup 用舊規則；
//   run_drop 新增的參數是選填，內測服的用戶端不會帶）。
// PGlite 演練：線上版本＋更新檔（兩次）＝ 新版 schema（函式、資料表、權限、索引完全相同）、既有存檔／信件／帳號不變；
//   套用後內測服（prod 標頭）的多裝置行為和以前一樣；Beta 生效；還原（兩次）＝ 線上版本（保留項目除外）；還原後再套用 → 回到新版。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || '57d2ec2'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
if (show('supabase/loot.sql') !== L) throw new Error('loot.sql 和線上版本不同：這個更新檔不處理 loot 設定')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)).sort(), added = [...newF.keys()].filter((k) => !oldF.has(k)).sort(), removed = [...oldF.keys()].filter((k) => !newF.has(k))
const EXP_C = '_ops_gate,_run_drop,awaken_claim,awaken_roll,awaken_test,awk_test_set,bless_t_craft,bless_t_enh,friend_act,friend_req,hunt_report,job_adv_bc,legend_fire,legend_take,mail_delete,mail_read,ng_fire,ng_roll,quest_skip,raid_create,raid_inv,raid_invite,raid_join,raid_match,raid_rec_post,raid_set,raid_start,raid_state,restart_state,run_bc,run_claim,run_drop,run_settle,run_start,spec_join,tf_run_start'
const EXP_A = '_jnum,_seat_chk,_seat_gen,_seat_me,_seat_minv,_seat_on,_seat_on_ch,seat_claim,seat_state'
if (changed.join() !== EXP_C || added.join() !== EXP_A || removed.length) throw new Error(`函式變動和預期不同：\n新增 ${added}\n變更 ${changed}\n刪除 ${removed}`)
const a = S.indexOf('-- @seat-begin'), b = S.indexOf('-- @seat-end')
if (a < 0 || b < a) throw new Error('找不到單一操作權段落')
const sec = S.slice(a, b + '-- @seat-end'.length)
for (const k of added) if (!sec.includes(`function public.${k}(`)) throw new Error('新增的函式不在單一操作權段落裡：' + k)
const ACL = (sig) => `revoke execute on function public.${sig} from public, anon, authenticated;\ngrant execute on function public.${sig} to authenticated;`
const RD_NEW = 'run_drop(uuid, text, jsonb, jsonb, jsonb)', RD_OLD = 'run_drop(uuid, text, jsonb, jsonb)'

const B = await boot({ sql: [S, L] })
const drops = (await B.db.query(`select 'drop function if exists public.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ');' q from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = any($1) order by 1`, [added])).rows.map((r) => r.q)
if (drops.length !== added.length) throw new Error('drop 清單數量不對')

const patch = `-- OLDLAND Survivors 資料庫更新：單一操作權（T-A32～T-A35）。由 tools/gen-patch-seat.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料。
-- 內容：play_seats 資料表、runs 新欄位（sg／cx／last_at／prog／supq）、seat_claim／seat_state 與內部檢查（_seat_*）、
--   營運閘門（_ops_gate）與 ${changed.length - 7} 個沒走營運閘門但會改變狀態的函式加上操作權檢查、run_claim 只補領已經結束的場次（T-A32）、
--   還沒有操作權紀錄的帳號：第一個改變狀態的請求取得（舊版用戶端不會呼叫 seat_claim，也繞不過）；restart_state 回報開啟時要求的版本（seat.minv，只提示舊版更新）；
--   run_settle：被取代的舊裝置之後補送結算（新的裝置已補領）不記 dup_settle 異常、
--   被取代場次的安全通報改成「不同的 3 場」（T-A33）、run_drop 多一個選填參數 p_pr（途中進度，補領時使用）。
-- 開放範圍：game_config 'seat' = { on: { prod: off, beta: all } }。內測服（正式站標頭）的請求完全照舊。
-- 回退：supabase/patch-seat-rollback.sql。
begin;
select set_config('ol.reason', 'T-A35 單一操作權：Beta', true);
${sec}

drop function if exists public.${RD_OLD};
${changed.map((k) => newF.get(k)).join('\n\n')}
${ACL(RD_NEW)}

insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"off","beta":"all"}}'::jsonb) on conflict (k) do nothing;
-- 還原（patch-seat-rollback.sql）會把兩站都關掉；再套用時把 Beta 恢復（正式站的開關不動）
update public.game_config set v = jsonb_set(v, '{on,beta}', '"all"'::jsonb) where k = 'seat' and coalesce(v -> 'on' ->> 'beta', 'off') = 'off';
select v as seat from public.game_config where k = 'seat';
commit;
notify pgrst, 'reload schema';
`
const rollback = `-- OLDLAND Survivors 資料庫還原：單一操作權。由 tools/gen-patch-seat.mjs 產生，請勿手動修改。可重複執行。
-- 兩站關閉、函式回到 ${ref} 的版本、移除操作權的函式（新版用戶端呼叫 seat_claim 會失敗 → 當成沒有這個功能，照舊遊玩）。
-- 保留：play_seats 資料表、runs 的新欄位、設定 'seat'（之後重新套用會接續）。
begin;
select set_config('ol.reason', 'T-A35 單一操作權：還原', true);
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'::jsonb) where k = 'seat';
drop function if exists public.${RD_NEW};
${changed.map((k) => oldF.get(k)).join('\n\n')}
${ACL(RD_OLD)}
${drops.join('\n')}
commit;
notify pgrst, 'reload schema';
`
for (const [f, t] of [['patch-seat.sql', patch], ['patch-seat-rollback.sql', rollback]]) {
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
const PROD = 'prod.283.0', BETA = 'beta.284.0'
const snap = async (A) => canon([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, user_id, sender, title, body, items, created_at, read_at, claimed_at, deleted_at from public.mails order by id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows])
const A = await boot({ sql: [O, OL] })
await A.db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const us = []
for (const [email, role] of [['p@x', 'player'], ['t@x', 'tester'], ['g@x', 'gm']]) {
    const u = await A.user(email); await A.rpc(u, 'account_bootstrap', {}, PROD)
    await A.db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, 'n' + role])
    await A.rpc(u, 'save_put', { p_data: { gold: 77, dia: 0, cls: 'knight', bag: [{ k: 'stone', n: 3, u: 1 }], eq: {}, ep: 1, uid: 5 }, p_rev: 0 }, PROD)
    await A.db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u])
    us.push(u)
}
await A.db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '補償', '', '[{"k":"gold","n":5}]')`, [us[0]])
// 線上版本：一場還沒結算的場次（補領要照樣處理）
const run0 = (await A.rpc(us[0], 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, PROD)).body.run
const s0 = await snap(A), sigOld = await sig(A.db), cfgOld = canon([await cfg(A.db, 'loot'), await cfg(A.db, 'ops'), await cfg(A.db, 'hunt')])
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const sc = await cfg(A.db, 'seat'), cfgOk = sc.on.prod === 'off' && sc.on.beta === 'all' && canon([await cfg(A.db, 'loot'), await cfg(A.db, 'ops'), await cfg(A.db, 'hunt')]) === cfgOld
// 套用後的內測服（prod 標頭）：兩台裝置照舊都能操作，補領照舊（不分分頁），線上留下的舊場次正常補領
const dv = () => ({ sid: crypto.randomUUID(), ctx: 'd' + Math.random().toString(36).slice(2, 8) + '.t' + Math.random().toString(36).slice(2, 8) + '.l1' })
const D1 = dv(), D2 = dv()
const call = async (u, d, fn, a2, ch) => { const r = await A.rpc(u, fn, a2, ch, d.sid, d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const rv = async (u) => (await A.db.query(`select rev from public.saves where user_id = $1`, [u])).rows[0].rev
let r1 = await call(us[0], D1, 'seat_claim', {}, PROD), r2 = await call(us[0], D2, 'save_put', { p_data: { gold: 77, dia: 0, cls: 'knight', bag: [{ k: 'stone', n: 3, u: 1 }], eq: {}, ep: 1, uid: 5, set: { a: 1 } }, p_rev: await rv(us[0]) }, PROD)
const r3 = await call(us[0], D1, 'run_claim', { p_rev: await rv(us[0]) }, PROD)
const prodOk = r1.ok && r1.on === false && r2.ok === true && r3.ok === true && (await A.db.query(`select settled_at from public.runs where id = $1`, [run0])).rows[0].settled_at
// 套用後的 Beta：後登入者取得操作權、前一個被拒
r1 = await call(us[1], D1, 'seat_claim', {}, BETA); r2 = await call(us[1], D2, 'seat_claim', {}, BETA)
const r4 = await call(us[1], D1, 'save_put', { p_data: { gold: 1 }, p_rev: await rv(us[1]) }, BETA)
const betaOk = r1.ok && r1.gen === 1 && r2.took && r2.gen === 2 && r4._err === 400 && r4.hint === 'moved'
// 還原
const sR = await snap(A)
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const keepT = /^(col:play_seats\.|acl:play_seats|idx:play_seats|col:runs\.(sg|cx|last_at|prog|supq)$)/
const d2 = diff(await sig(A.db), sigOld).filter((k) => !keepT.test(k))
const sR2 = await cfg(A.db, 'seat'), rbOk = sR2.on.prod === 'off' && sR2.on.beta === 'off' && (await snap(A)) === sR
const gone = (await A.rpc(us[1], 'seat_claim', {}, BETA, D1.sid, D1.ctx)).status === 404
const free = (await call(us[1], D1, 'save_put', { p_data: { gold: 77, dia: 0, cls: 'knight', bag: [{ k: 'stone', n: 3, u: 1 }], eq: {}, ep: 1, uid: 5, set: { b: 1 } }, p_rev: await rv(us[1]) }, BETA)).ok === true
// 再套用：回到新版、Beta 恢復，操作權世代接續
await A.db.exec(patch); await A.refresh()
const d3 = diff(await sig(A.db), await sig(B.db)), sc3 = await cfg(A.db, 'seat')
const r5 = await call(us[1], D1, 'seat_claim', {}, BETA)
const again = !d3.length && sc3.on.beta === 'all' && sc3.on.prod === 'off' && r5.ok && r5.gen === 3
// 4. 已經套用過上一版更新檔（PREV，Beta 首次部署 2026-12-20）的資料庫：再套這一版 → 新版 schema；既有的操作權紀錄與世代保留
const PREV = process.env.SEAT_PREV || '9df01c9'
const C = await boot({ sql: [O, OL] })
const pu = await C.user('q@x'); await C.rpc(pu, 'account_bootstrap', {}, PROD)
await C.db.exec(execSync(`git show ${PREV}:supabase/patch-seat.sql`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')); await C.refresh()
const E1 = dv(); await C.rpc(pu, 'seat_claim', {}, BETA, E1.sid, E1.ctx); await C.rpc(pu, 'seat_claim', {}, BETA, E1.sid, E1.ctx)
const seat0 = canon((await C.db.query('select user_id, gen, sess, tab from public.play_seats order by user_id')).rows), cs0 = await snap(C)
await C.db.exec(patch); await C.refresh()
const d4 = diff(await sig(C.db), await sig(B.db)), seat1 = canon((await C.db.query('select user_id, gen, sess, tab from public.play_seats order by user_id')).rows)
const sc4 = await cfg(C.db, 'seat'), upOk = !d4.length && seat0 === seat1 && (await snap(C)) === cs0 && sc4.on.prod === 'off' && sc4.on.beta === 'all'
const ok = (c) => (c ? '✓' : '✗')
console.log(`patch-seat.sql ${(patch.length / 1024).toFixed(1)} KB（SHA-256 ${crypto.createHash('sha256').update(patch).digest('hex').slice(0, 16)}…）；新增 ${added.length} 個函式；變更 ${changed.length} 個`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '函式／資料表／權限／索引完全相同 ✓'}；既有資料${k1 ? '沒變 ✓' : '被改動 ✗'}；seat 設定（正式站 off、Beta all）、其他設定沒動 ${ok(cfgOk)}`)
console.log(`   內測服（prod 標頭）：不建立操作權、別的裝置照常存檔、線上留下的舊場次照舊補領 ${ok(prodOk)}；Beta：後登入者取得、前一個被拒 ${ok(betaOk)}`)
console.log(`2. 還原（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓（保留：play_seats、runs 新欄位、seat 設定）'}；兩站關閉、資料沒變 ${ok(rbOk)}；操作權函式已移除 ${ok(gone)}；Beta 照舊可以操作 ${ok(free)}`)
console.log(`3. 還原後再套用：回到新版、Beta 恢復、操作權世代接續 ${ok(again)}`)
console.log(`4. 已套用 ${PREV} 版更新檔的資料庫＋這一版：${d4.length ? '不同 ✗ ' + d4.join('、') : '和新版 schema 完全相同 ✓'}；操作權紀錄與世代保留、資料沒變、內測服仍關閉 ${ok(upOk)}`)
process.exit(!d1.length && k1 && cfgOk && prodOk && betaOk && !d2.length && rbOk && gone && free && again && upOk ? 0 : 1)
