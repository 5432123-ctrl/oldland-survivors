// v1.18.3 對外封測前安全稽核的資料庫更新檔：node tools/gen-patch-1183.mjs → supabase/patch-1183.sql（＋ patch-1183-rollback.sql）
//   patch-1183.sql ＝ schema.sql 的 @sec1183-begin～end（新增的內部函式＋權限修正）＋ 和 BASE（預設 origin/main）不同的每一個函式（從 schema.sql 原樣擷取最後一次定義）。
//   不改玩家的存檔、資產、帳號；game_config 只在 @sec1183 段落裡明寫的地方動（見檔頭說明）。可重複執行。
//   patch-1183-rollback.sql：改過的函式換回 BASE 的版本、移除新增的函式。權限的收回「不」還原（還原等於重新打開漏洞）。
import fs from 'node:fs'
import crypto from 'node:crypto'
import { execSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const root = new URL('..', import.meta.url)
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const BASE = process.env.BASE || 'origin/main'
const base = norm(execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }))
const block = (a, z) => { const i = s.indexOf(a), j = s.indexOf(z); if (i < 0 || j < i) throw new Error('schema.sql 找不到 ' + a); return s.slice(i, j + z.length) }
const sec = block('-- @sec1183-begin', '-- @sec1183-end')
const defs = (src) => {
    const o = new Map()
    for (const m of src.matchAll(/^create or replace function public\.([a-z_0-9]+)\(/gm)) {
        const i = m.index, j = src.indexOf('\nend $$;', i), k = src.indexOf('\n$$;', i)
        const e = Math.min(j < 0 ? Infinity : j + '\nend $$;'.length, k < 0 ? Infinity : k + '\n$$;'.length)
        if (e === Infinity) throw new Error(m[1] + ' 沒有結尾')
        o.set(m[1], src.slice(i, e))
    }
    return o
}
const A = defs(s), B = defs(base)
const NEW = [...A.keys()].filter((k) => !B.has(k)), GONE = [...B.keys()].filter((k) => !A.has(k))
const CHG = [...A.keys()].filter((k) => B.has(k) && A.get(k) !== B.get(k))
const inSec = (k) => sec.includes(`create or replace function public.${k}(`)
if (GONE.length) throw new Error('有函式被移除了：' + GONE.join(' '))
// @sec1183 段落以外的新函式（schema.sql 裡要在使用它的 SQL 函式之前定義，例如 _staff）：放在更新檔最前面；權限在 @sec1183 段落收回
const pre = NEW.filter((k) => !inSec(k)).map((k) => A.get(k))
for (const k of NEW.filter((k) => !inSec(k))) if (!new RegExp(`revoke execute on function[^;]*public\\.${k}\\(`).test(sec)) throw new Error(k + ' 不在 @sec1183 段落，段落裡也沒有收回它的權限')
const sig = (d) => d.slice(0, d.indexOf(')') + 1)
for (const k of CHG) if (sig(A.get(k)) !== sig(B.get(k))) throw new Error(k + ' 的參數變了（要先 drop）')
const body = CHG.filter((k) => !inSec(k)).map((k) => A.get(k))
for (const t of [sec, ...pre, ...body]) for (const m of t.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where（正式服 pg_safeupdate）：' + m[0].slice(0, 120))
const out = `-- v1.18.3 對外封測前安全稽核的資料庫更新檔：由 tools/gen-patch-1183.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：${NEW.join('、') || '（無）'}
-- 修改（${CHG.length} 個函式）：${CHG.join('、')}
-- 權限：收回對外開放的內部函式、撤銷舊版訪客移植函式（T-A07）。
-- 不修改玩家的存檔、資產與帳號。可重複執行。還原：patch-1183-rollback.sql（權限收回不還原）
begin;
${pre.join('\n\n')}

${sec}

-- ── 修改的既有函式（和 schema.sql 相同）
${body.join('\n\n')}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-1183.sql', import.meta.url), out)
const drops = NEW.map((k) => { const d = A.get(k); return `drop function if exists ${sig(d).replace('create or replace function ', '').replace(/\b(p_[a-z_0-9]+) ([a-z\[\]]+)( default [^,)]+)?/g, '$2')};` })
const rb = `-- 還原 patch-1183.sql（v1.18.3 安全稽核）：改過的函式換回 ${BASE} 的版本，移除新增的函式。由 tools/gen-patch-1183.mjs 產生，不要手改。
-- 權限的收回（_backup_save、_enh_clamp、legacy_*）不還原：還原等於重新打開漏洞。
begin;
${CHG.map((k) => B.get(k)).join('\n\n')}

${drops.join('\n')}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-1183-rollback.sql', import.meta.url), rb)
const h = (t) => crypto.createHash('sha256').update(t).digest('hex')
console.log('base', BASE, '| new', NEW.join(' ') || '-', '| changed', CHG.length, CHG.join(' '))
console.log('patch-1183.sql', out.length, 'chars sha256', h(out))
console.log('patch-1183-rollback.sql', rb.length, 'chars sha256', h(rb))
