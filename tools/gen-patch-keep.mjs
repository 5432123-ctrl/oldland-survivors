// 產生存檔資產守恆的資料庫更新檔：supabase/patch-keep.sql 與 supabase/patch-keep-rollback.sql
//   node tools/gen-patch-keep.mjs [還原基準的 git 版本，預設 main（正式服）]
// patch-keep.sql ＝ schema.sql 的 @keep-begin～@keep-end（新增 save_anoms 資料表與 6 個內部函式）＋ 修改過的 save_put、_save_track。可重複執行。
// patch-keep-rollback.sql ＝ 還原基準版本的 save_put、_save_track，並移除新增的函式；save_anoms 資料表保留（只是紀錄，不影響遊戲）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const base = process.argv[2] || 'main'
const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
const old = execSync(`git show ${base}:supabase/schema.sql`, { encoding: 'utf8', maxBuffer: 1 << 26 })
const fn = (s, name) => {
    const a = s.indexOf(`create or replace function public.${name}(`); if (a < 0) throw new Error('找不到 ' + name)
    const z = s.indexOf('end $$;', a); if (z < 0) throw new Error('找不到 ' + name + ' 的結尾')
    return s.slice(a, z + 'end $$;'.length)
}
const a = schema.indexOf('-- @keep-begin'), z = schema.indexOf('-- @keep-end')
if (a < 0 || z < a) throw new Error('schema.sql 找不到 @keep-begin／@keep-end')
const sec = schema.slice(a, z + '-- @keep-end'.length)
const CHANGED = ['save_put', '_save_track']
const body = sec + '\n\n' + CHANGED.map((n) => fn(schema, n)).join('\n\n')
for (const m of body.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120)) // 正式服開著 pg_safeupdate
for (const n of CHANGED) if (fn(old, n) === fn(schema, n)) throw new Error(n + ' 和 ' + base + ' 一樣，不需要放進更新檔？')
const NEW_FNS = ['_keep_on(text)', '_cctx()', '_ge(jsonb)', '_gear_keys(jsonb)', '_gear_sig(jsonb, jsonb)', '_gear_keep(jsonb, jsonb, jsonb)', '_gear_list(jsonb, jsonb)', '_gear_anom(uuid, integer, integer, jsonb, jsonb, text)']
for (const f of NEW_FNS) if (!sec.includes(`function public.${f.split('(')[0]}(`)) throw new Error('@keep 段落沒有 ' + f)
const out = `-- 存檔資產守恆（2026-12-12）的資料庫更新檔：由 tools/gen-patch-keep.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：save_anoms 資料表（只在存檔被修正時寫）、8 個內部函式、設定 keep（先寫 "tester"）；修改：save_put（裝備逐件守恆）、_save_track（消失紀錄附上用戶端資訊）。
-- 不改任何玩家資料；可重複執行。還原：patch-keep-rollback.sql
begin;
-- 正式服先只對測試玩家與 GM 開啟（Beta 驗證）；確認後執行：update public.game_config set v = '"all"'::jsonb where k = 'keep';
insert into public.game_config (k, v) values ('keep', '"tester"'::jsonb) on conflict (k) do nothing;
${body}
commit;
notify pgrst, 'reload schema';
`
const rb = `-- 存檔資產守恆（patch-keep）的還原檔：由 tools/gen-patch-keep.mjs 產生（還原成 ${base} 的 save_put、_save_track），不要手改。
-- save_anoms 資料表與 keep 設定保留（只是紀錄／沒有函式讀它就沒有作用）；移除新增的內部函式。可重複執行。
begin;
${CHANGED.map((n) => fn(old, n)).join('\n\n')}

${NEW_FNS.map((f) => `drop function if exists public.${f};`).join('\n')}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-keep.sql', import.meta.url), out)
fs.writeFileSync(new URL('../supabase/patch-keep-rollback.sql', import.meta.url), rb)
console.log('patch-keep.sql', out.length, 'bytes；patch-keep-rollback.sql', rb.length, 'bytes（基準 ' + base + '）')
