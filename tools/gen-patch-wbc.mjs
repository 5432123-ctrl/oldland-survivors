// 資料庫更新檔：血月古龍狩獵寶箱（T-W03）＋全遊戲共用的流量等級（T-W04）
//   node tools/gen-patch-wbc.mjs [線上目前的版本 commit=b51da7b]
//   → supabase/patch-wbc.sql            schema.sql 的 @wbc 與 @flow 兩段（設定、欄位、資料表、新函式）＋改過的既有函式（整個函式重新定義）
//     supabase/patch-wbc-rollback.sql   還原：既有函式換回線上版本、移除新函式；資料表與欄位保留（開箱、補發紀錄不刪）
// 內測服與 Beta 共用同一個資料庫：套用後正式站（chest.on.prod = off）的世界 BOSS 結算、領獎完全照舊；Beta 只開放測試玩家／GM。
// 流量等級：game_config 'flow' 預設 lv 0（自動判斷：連線數 a1／a2），restart_state 多回傳一個 flow 欄位（舊版用戶端不讀）。
// PGlite 演練：線上版本＋更新檔（兩次）＝新版 schema（函式內容與權限、資料表欄位完全相同）；還原（兩次）＝線上版本的函式；還原後再套用 → 回到新版。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'b51da7b'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
const cut = (a, b) => { const i = S.indexOf(a), j = S.indexOf(b); if (i < 0 || j < i) throw new Error('找不到段落 ' + a); return S.slice(i, j + b.length) }
const secW = cut('-- @wbc-begin', '-- @wbc-end'), secF = cut('-- @flow-begin', '-- @flow-end')
// 一個函式在 schema.sql 裡的定義（同名可能出現多次：後面的覆蓋前面的，取最後一個）
function fnText(src, name) {
    const re = new RegExp(`create or replace function public\\.${name}\\(`, 'g'); let m, last = -1
    while ((m = re.exec(src))) last = m.index
    if (last < 0) throw new Error('找不到函式 ' + name)
    const op = src.indexOf('$$', last), end = op < 0 ? -1 : src.indexOf('$$;', op + 2); if (end < 0) throw new Error('函式沒有結尾 ' + name)
    return src.slice(last, end + 3)
}
const fnList = async (B) => (await B.db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig, p.proname n, md5(pg_get_functiondef(p.oid)) h,
    has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u, has_function_privilege('public', p.oid, 'execute') pb
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' order by 1`)).rows
const fmt = (rows) => rows.map((r) => `${r.sig} ${r.h} ${r.a}${r.u}${r.pb}`).join('\n')
const cols = async (B) => (await B.db.query(`select table_name || '.' || column_name || ' ' || data_type || ' ' || coalesce(column_default, '') c from information_schema.columns where table_schema = 'public' order by 1`)).rows.map((r) => r.c).join('\n')
// 新版與線上版本各開一個資料庫，比出新增與改過的函式
const N = await boot({ sql: [S, L] }), newF = await fnList(N), want = fmt(newF), wantC = await cols(N)
const T = await boot({ sql: [O, OL] }), oldF = await fnList(T), base = fmt(oldF)
const oldH = new Map(oldF.map((r) => [r.sig, r.h])), newSig = new Set(newF.map((r) => r.sig))
const added = newF.filter((r) => !oldH.has(r.sig)).map((r) => r.sig), changed = newF.filter((r) => oldH.has(r.sig) && oldH.get(r.sig) !== r.h).map((r) => r.n)
const removed = oldF.filter((r) => !newSig.has(r.sig)).map((r) => r.sig)
if (removed.length) throw new Error('新版少了函式（這個更新檔不處理刪除）：' + removed.join(', '))
const inSec = (n) => new RegExp(`create or replace function public\\.${n}\\(`).test(secW + secF)
const chg = [...new Set(changed)].filter((n) => !inSec(n))
for (const s of added) { const n = s.split('(')[0]; if (!inSec(n)) throw new Error('新函式不在 @wbc／@flow 段落裡：' + s) }
console.log('新函式：' + added.join(', ')); console.log('改過的既有函式：' + chg.join(', '))
const head = (t) => `-- OLDLAND Survivors 資料庫更新：血月古龍狩獵寶箱（T-W03）＋全遊戲共用的流量等級（T-W04）${t}。由 tools/gen-patch-wbc.mjs 產生，請勿手動修改。\n-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。線上版本：${ref}。\n`
const patch = head('') + `-- 套用後：正式站寶箱關閉（chest.on.prod = off，世界 BOSS 的結算與領獎照舊）、Beta 只開放測試玩家／GM（測試寶箱只顯示結果、不寫存檔）；流量等級自動判斷。\n-- 正式站開放寶箱另外用 release SQL（先套 loot.sql 讓設定認得 wbchest）。\n\nbegin;\n\n`
    + secW + '\n\n' + secF + '\n\n-- ── 改過的既有函式 ──\n\n' + chg.map((n) => fnText(S, n)).join('\n\n') + '\n\ncommit;\n'
const rollback = head('的還原') + `-- 既有函式換回線上版本、移除新函式與 flow 設定；資料表與欄位保留（wb_tchest／wb_chest_log／wb_memo、wb_rewards.chest／top：紀錄不刪）。\n\nbegin;\n\n`
    + chg.map((n) => fnText(O, n)).join('\n\n') + '\n\n' + added.map((s) => `drop function if exists public.${s};`).join('\n')
    + `\ndelete from public.game_config where k = 'flow';\nupdate public.game_config set v = v - 'chest' where k = 'wb' and v ? 'chest';\n\ncommit;\n`
const step = async (q, expF, expC, m) => { await T.db.exec(q); const got = fmt(await fnList(T)); if (got !== expF) { const a = got.split('\n'), b = expF.split('\n'); console.log(a.filter((x) => !b.includes(x)).slice(0, 5), b.filter((x) => !a.includes(x)).slice(0, 5)); throw new Error('演練失敗：' + m) } if (expC && (await cols(T)) !== expC) throw new Error('欄位不同：' + m); console.log('✓ ' + m) }
await step(patch, want, wantC, '線上版本＋更新檔＝新版（函式、權限、欄位）'); await step(patch, want, wantC, '重複套用結果相同')
await step(rollback, base, null, '還原＝線上版本的函式'); await step(rollback, base, null, '重複還原結果相同'); await step(patch, want, wantC, '還原後再套用＝新版')
const c = (await T.db.query(`select v -> 'chest' -> 'on' o from public.game_config where k = 'wb'`)).rows[0].o
if (!c || c.prod !== 'off' || c.beta !== 'tester') throw new Error('寶箱開關預設值不對')
const fl = (await T.db.query(`select public._flow_now() n`)).rows[0].n; if (fl !== 0) throw new Error('流量等級預設不是 0')
fs.writeFileSync(new URL('supabase/patch-wbc.sql', root), patch); fs.writeFileSync(new URL('supabase/patch-wbc-rollback.sql', root), rollback)
console.log(`已產生 supabase/patch-wbc.sql（${patch.length} 字）與 patch-wbc-rollback.sql（${rollback.length} 字）`)
process.exit(0)
