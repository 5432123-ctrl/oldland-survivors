// 產生 supabase/patch-petshow.sql 與 patch-petshow-rollback.sql（別人看得到寵物，T-PETSHOW，2026-12-25 Beta）。
//   node tools/gen-patch-petshow.mjs
// 內容（都取自 supabase/schema.sql，不手打）：_pet_tok（展示憑證）、pet_show_ok（唯讀核對）兩個新函式，_pet_view 多回傳 tok。
// 只多一個欄位與兩個唯讀函式：不改資料表、存檔、寵物能力；舊版用戶端不讀 tok，所以和內測服共用的資料庫可以先套。還原檔的 _pet_view 取自 git（PET_BASE，預設 c840428＝v1.25.5）。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n')
const S = lf(fs.readFileSync(new URL('supabase/schema.sql', root), 'utf8')), O = lf(execSync(`git show ${process.env.PET_BASE || 'c840428'}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }))
const fn = (s, n) => { const a = `create or replace function public.${n}(`; if (s.split(a).length !== 2) throw new Error('不是剛好一份：' + n); const i = s.indexOf(a), j = s.indexOf('\n$$;\n', i); return s.slice(i, j + 5) }
const [tok, ok, view] = ['_pet_tok', 'pet_show_ok', '_pet_view'].map((n) => fn(S, n)), view0 = fn(O, '_pet_view')
if (!view.includes("'tok'") || view0.includes("'tok'") || O.includes('_pet_tok(')) throw new Error('新舊版本不對')
const head = (t) => `-- ${t}\n-- 由 tools/gen-patch-petshow.mjs 從 supabase/schema.sql 產生，請勿手動修改。可以重複執行。不動任何資料表與玩家資料。\n`
const rv = 'revoke all on function public._pet_view(uuid, text) from public, anon, authenticated;'
const out = (f, s) => { fs.writeFileSync(new URL('supabase/' + f, root), s); console.log(`supabase/${f}：${Buffer.byteLength(s)} bytes`) }
out('patch-petshow.sql', head('別人看得到寵物（T-PETSHOW）：寵物的展示憑證與唯讀核對') + `begin;
${tok}${ok}${view}${rv}
revoke all on function public._pet_tok(text, text, text), public.pet_show_ok(jsonb) from public, anon, authenticated;
grant execute on function public.pet_show_ok(jsonb) to authenticated;
commit;
notify pgrst, 'reload schema';
`)
out('patch-petshow-rollback.sql', head('還原 patch-petshow.sql：_pet_view 回到 v1.25.5、移除兩個函式（用戶端會自動停止顯示別人的寵物，自己的照常）') + `begin;
${view0}${rv}
drop function if exists public.pet_show_ok(jsonb);
drop function if exists public._pet_tok(text, text, text);
commit;
notify pgrst, 'reload schema';
`)
