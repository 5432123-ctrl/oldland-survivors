// 產生多人團本的資料庫更新檔：supabase/patch-raid.sql ＝ schema.sql 的 @raid-begin～@raid-end 段落（全部是新增，可重複執行）
//   node tools/gen-patch-raid.mjs
import fs from 'node:fs'
const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
const a = schema.indexOf('-- @raid-begin'), z = schema.indexOf('-- @raid-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @raid-begin／@raid-end')
const sec = schema.slice(a, z + '-- @raid-end'.length)
// 正式資料庫開著 pg_safeupdate：函式裡不能有沒有 where 的 update／delete
for (const m of sec.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120))
const out = `-- 多人團本（Beta）資料庫更新檔：由 tools/gen-patch-raid.mjs 從 supabase/schema.sql 產生，不要手改。\n-- 全部是新增（4 張資料表、game_config 'raid' 一列、21 個函式），不修改任何既有函式、資料表或玩家資料；可重複執行。還原：patch-raid-rollback.sql\nbegin;\nselect set_config('ol.actor', 'tool', true), set_config('ol.reason', '多人團本 Beta', true);\n${sec}\ncommit;\n`
fs.writeFileSync(new URL('../supabase/patch-raid.sql', import.meta.url), out)
console.log('patch-raid.sql', out.length, 'bytes')

// 團本結算紀錄與異常標記：只含這次的變更（raid_members.st 一欄、game_config 'raid'.log、3 個新函式，以及重新定義 raid_end）
const cut = (a0, z0) => { const i = schema.indexOf(a0), j = schema.indexOf(z0); if (i < 0 || j < i) throw new Error('schema.sql 找不到 ' + a0); return schema.slice(i, j + z0.length) }
const log = `-- 團本結算紀錄與異常標記的資料庫更新檔：由 tools/gen-patch-raid.mjs 從 supabase/schema.sql 產生，不要手改。\n-- 新增：raid_members.st 一欄、game_config 'raid' 的 log 門檻、3 個函式（_raid_st／_raid_flags／gm_raid_log）；修改：raid_end（多存一份回報統計，判定與獎勵規則不變）。\n-- 可重複執行。還原：patch-raid-log-rollback.sql\nbegin;\nselect set_config('ol.actor', 'tool', true), set_config('ol.reason', '團本結算紀錄', true);\n${cut('-- @raidlog-begin', '-- @raidlog-end')}\n${cut('-- @raidend-begin', '-- @raidend-end')}\ncommit;\n`
fs.writeFileSync(new URL('../supabase/patch-raid-log.sql', import.meta.url), log)
console.log('patch-raid-log.sql', log.length, 'bytes')

// 安全選卡時間的結算緩衝：boss 設定多一個 grace（秒），raid_end 的「時限＋60」改讀這個值（沒有時仍是 60）
const grace = `-- 團本結算緩衝的資料庫更新檔：由 tools/gen-patch-raid.mjs 從 supabase/schema.sql 產生，不要手改。\n-- 修改：game_config 'raid' 的 boss.gobking 多一個 grace = 140；raid_end 兩處「時限＋60 秒」改成「時限＋grace」（沒有 grace 時仍是 60）。\n-- 不動資料表、玩家資料、次數、鑽石、掉落與異常標記門檻；可重複執行。還原：patch-raid-grace-rollback.sql\n\n${cut('-- @raidgrace-begin', '-- @raidgrace-end')}\n\n${cut('-- @raidend-begin', '-- @raidend-end')}\n\nnotify pgrst, 'reload schema';\n`
fs.writeFileSync(new URL('../supabase/patch-raid-grace.sql', import.meta.url), grace)
console.log('patch-raid-grace.sql', grace.length, 'bytes')

// fast 標記扣掉安全時間：只重新定義 _raid_flags（判斷用，不影響結算、獎勵與次數）
{
    const i = schema.indexOf('create or replace function public._raid_flags('), j = schema.indexOf('end $$;', i) + 'end $$;'.length
    if (i < 0) throw new Error('schema.sql 找不到 _raid_flags')
    const fast = `-- 團本 fast 異常標記扣掉安全時間的資料庫更新檔：由 tools/gen-patch-raid.mjs 從 supabase/schema.sql 產生，不要手改。\n-- 修改：_raid_flags（只給 GM 觀察用的標記）的 fast 改成「開戰到通關的秒數 − 隊員回報的安全時間（最多到結算緩衝）」。\n-- 不動 raid_end、資料表、玩家資料、次數、鑽石、掉落、門檻；可重複執行。還原：patch-raid-fast-rollback.sql\n\n${schema.slice(i, j)}\nrevoke all on function public._raid_flags(uuid) from public, anon, authenticated;\n\nnotify pgrst, 'reload schema';\n`
    fs.writeFileSync(new URL('../supabase/patch-raid-fast.sql', import.meta.url), fast)
    console.log('patch-raid-fast.sql', fast.length, 'bytes')
}
