// 產生 supabase/patch-enhbox.sql 與 patch-enhbox-rollback.sql：_enh_clamp 也比對／限制暫存箱（v1.14.3 上線後發現：暫存箱搬回背包的強化裝備被歸零）
// 用法：node tools/gen-patch-enhbox.mjs <舊版 schema.sql> —— 新版取自 supabase/schema.sql，回滾取自給定的舊版（通常是 git show <commit>:supabase/schema.sql）
import { readFileSync, writeFileSync } from 'node:fs'
const grab = (src) => { const a = src.indexOf('create or replace function public._enh_clamp('); const b = src.indexOf('end $$;', a); if (a < 0 || b < 0) throw new Error('_enh_clamp not found'); return src.slice(a, b + 7) }
const NEW = grab(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
const OLD = grab(readFileSync(process.argv[2], 'utf8').replace(/\r\n/g, '\n'))
if (NEW === OLD) throw new Error('no change')
const head = (t) => `-- OLDLAND Survivors：${t}\n-- 只替換 public._enh_clamp 一個函式（create or replace 保留既有權限）；不動任何資料。可重複執行。\n`
writeFileSync(new URL('../supabase/patch-enhbox.sql', import.meta.url), (head('_enh_clamp 比對／限制暫存箱（從暫存箱搬回背包的強化裝備不再歸零）') + '\n' + NEW + '\n\nrevoke execute on function public._enh_clamp(jsonb, jsonb) from public, anon;\n').replace(/\n/g, '\r\n'))
writeFileSync(new URL('../supabase/patch-enhbox-rollback.sql', import.meta.url), (head('回滾 patch-enhbox：_enh_clamp 還原成套用前的版本（只看背包與身上）') + '\n' + OLD + '\n\nrevoke execute on function public._enh_clamp(jsonb, jsonb) from public, anon;\n').replace(/\n/g, '\r\n'))
console.log('ok', NEW.length, OLD.length)
