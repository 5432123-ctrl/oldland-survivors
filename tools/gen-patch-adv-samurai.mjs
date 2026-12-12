// 武士二轉（劍豪／修羅）Beta 的資料庫設定更新檔：node tools/gen-patch-adv-samurai.mjs
//   → supabase/patch-adv-samurai.sql（＋ patch-adv-samurai-rollback.sql）
// 和法師、弓手二轉的 patch-adv-mage.sql／patch-adv-archer.sql 同一套做法：只用 jsonb_set 加設定，不改函式、不動存檔、可重複執行；
// 不重跑整份 loot.sql／loot-beta.sql（那兩份最後會跑 _qlock() 掃過所有存檔）。
//   loot_beta（只有測試玩家／GM）：job.adv、job.nodes、job.base 各加兩個職業
//   loot（正式）：只加 job.base 的一轉對照——run_start 只在職業出現在 job.adv 或 job.base 時檢查二轉資格；
//                 正式設定沒有 job.adv，一般玩家（含改過的用戶端）以武士二轉出征一律被伺服器拒絕。
import fs from 'node:fs'
import '../src/loot.js'
new Function(fs.readFileSync(new URL('../src/jobadv.js', import.meta.url), 'utf8'))()
const L = globalThis.OL_LOOT, A = globalThis.OL_JOBADV, ADV = L.CFG.job.adv
const CLS = ['kensei', 'asura']
const j = (o) => JSON.stringify(o).replace(/'/g, "''")
const set = (key, path, v) => `update public.game_config set v = jsonb_set(v, '{${path}}', '${j(v)}'::jsonb, true), updated_at = now() where k = '${key}';`
const out = [
    '-- 武士二轉（劍豪／修羅）Beta：只加設定，不改函式、不動存檔。可重複執行。還原：patch-adv-samurai-rollback.sql',
    '-- loot_beta（只有測試玩家／GM 使用）：job.adv、job.nodes、job.base 各加兩個職業',
    '-- loot（正式）：只加 job.base 的一轉對照（和騎士／法師／弓手二轉相同；正式設定沒有 job.adv，一般玩家拿不到二轉）',
    '-- 由 tools/gen-patch-adv-samurai.mjs 從 src/loot.js、src/jobadv.js 產生（和 tools/gen-loot-sql.mjs 的輸出一致）',
    'begin;', ''
]
for (const c of CLS) out.push(set('loot_beta', 'job,adv,' + c, ADV[c]))
for (const c of CLS) out.push(set('loot_beta', 'job,nodes,' + c, A.rules(c)))
for (const c of CLS) out.push(set('loot_beta', 'job,base,' + c, ADV[c].base))
for (const c of CLS) out.push(set('loot', 'job,base,' + c, ADV[c].base))
out.push('', 'commit;', '')
fs.writeFileSync(new URL('../supabase/patch-adv-samurai.sql', import.meta.url), out.join('\n'))
const rb = [
    '-- 還原 patch-adv-samurai.sql：拿掉測試設定 loot_beta 裡武士二轉的 job.adv 與 job.nodes（測試玩家也不能再轉職或出征成武士二轉）。可重複執行。',
    '-- job.base（loot_beta 與正式 loot）刻意保留：run_start 只在職業出現在 job.adv 或 job.base 時檢查二轉資格，',
    '-- 留著 base 對照、拿掉 adv，伺服器就會拒絕任何人以武士二轉出征（拿掉 base 反而不檢查）。存檔裡的 job.kensei／asura 紀錄不動；',
    '-- 仍是武士二轉職業的測試帳號在職業公會換回武士即可。',
    'begin;', '',
    ...CLS.map((c) => `update public.game_config set v = v #- '{job,adv,${c}}' #- '{job,nodes,${c}}', updated_at = now() where k = 'loot_beta';`),
    '', 'commit;', ''
]
fs.writeFileSync(new URL('../supabase/patch-adv-samurai-rollback.sql', import.meta.url), rb.join('\n'))
console.log('supabase/patch-adv-samurai.sql：' + CLS.map((c) => c + ' ' + Object.keys(A.rules(c)).length + ' 節點').join('、'))
