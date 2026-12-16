// v1.18.5 封測前安全修正的資料庫更新檔：node tools/gen-patch-1185.mjs → supabase/patch-1185.sql（＋ patch-1185-rollback.sql）
//   patch-1185.sql ＝ 和 BASE（預設 git HEAD 的 schema.sql）不同的每一個函式＋新增的內部函式與它們的權限收回。
//   不改玩家的存檔、資產、帳號與 game_config。可重複執行。兩個資料庫（內測服＋Beta、公開測試服）都套同一份。
//   patch-1185-rollback.sql：改過的函式換回 BASE 的版本、移除新增的函式。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const root = new URL('..', import.meta.url)
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const BASE = process.env.BASE || 'HEAD'
const base = norm(execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }))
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
if (GONE.length) throw new Error('有函式被移除了：' + GONE.join(' '))
const sig = (d) => d.slice(0, d.indexOf(')') + 1)
for (const k of CHG) if (sig(A.get(k)) !== sig(B.get(k))) throw new Error(k + ' 的參數變了（要先 drop）')
const revs = NEW.map((k) => {
    const m = s.match(new RegExp(`^revoke execute on function public\\.${k}\\([^;]*;`, 'm'))
    if (!m) throw new Error(k + ' 沒有收回權限')
    return m[0]
})
const fns = [...NEW, ...CHG].map((k) => A.get(k))
for (const t of fns) for (const m of t.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where（正式服 pg_safeupdate）：' + m[0].slice(0, 80))
const out = `-- v1.18.5 封測前安全修正的資料庫更新檔：由 tools/gen-patch-1185.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：${NEW.join('、') || '（無）'}
-- 修改（${CHG.length} 個函式）：${CHG.join('、')}
-- 不修改玩家的存檔、資產、帳號與設定。可重複執行。還原：patch-1185-rollback.sql
begin;
${fns.join('\n\n')}

${revs.join('\n')}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-1185.sql', import.meta.url), out)
const drops = NEW.map((k) => `drop function if exists ${sig(A.get(k)).replace('create or replace function ', '').replace(/\b(p_[a-z_0-9]+|rid) ([a-z\[\]]+)( default [^,)]+)?/g, '$2')};`)
const rb = `-- 還原 patch-1185.sql（v1.18.5 封測前安全修正）：改過的函式換回 ${BASE} 的版本，移除新增的函式。由 tools/gen-patch-1185.mjs 產生，不要手改。
begin;
${CHG.map((k) => B.get(k)).join('\n\n')}

${drops.join('\n')}
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-1185-rollback.sql', import.meta.url), rb)
console.log('新增', NEW.join(' '), '／修改', CHG.join(' '))
