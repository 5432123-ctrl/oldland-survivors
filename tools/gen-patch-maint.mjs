// v1.18.2 停機維護與緊急營運控制的資料庫更新檔：node tools/gen-patch-maint.mjs → supabase/patch-maint.sql（＋ patch-maint-rollback.sql）
//   patch-maint.sql ＝ schema.sql 的 @maint-ddl-begin～end（restarts 的 4 個欄位與索引、舊的 6 參數 gm_restart_set）
//     ＋ @maint-begin～end（新增的停機維護函式）＋ _ops_off ＋ 和 origin/main 不同的每一個函式（從 schema.sql 原樣擷取最後一次定義）＋ 權限。
//   不改玩家的存檔、資產、帳號與任何遊戲設定（game_config 不動）；可重複執行。
//   patch-maint-rollback.sql：改過的函式換回 origin/main 的版本、移除新增的函式；restarts 新增的欄位保留（無害，再套一次更新檔不受影響）。
import fs from 'node:fs'
import crypto from 'node:crypto'
import { execSync } from 'node:child_process'
const norm = (s) => s.replace(/\r\n/g, '\n')
const root = new URL('..', import.meta.url)
const s = norm(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'))
const BASE = process.env.BASE || 'origin/main'
const base = norm(execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }))
const block = (a, z) => { const i = s.indexOf(a), j = s.indexOf(z); if (i < 0 || j < i) throw new Error('schema.sql 找不到 ' + a); return s.slice(i, j + z.length) }
const ddl = block('-- @maint-ddl-begin', '-- @maint-ddl-end'), sec = block('-- @maint-begin', '-- @maint-end')
// 每個函式的所有定義（同名函式在 schema.sql 裡可能定義不只一次，以最後一次為準）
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
const extra = NEW.filter((k) => !inSec(k))
if (GONE.length) throw new Error('有函式被移除了：' + GONE.join(' '))
if (extra.join() !== '_ops_off') throw new Error('@maint 段落以外的新函式：' + extra.join(' '))
const sig = (d) => d.slice(0, d.indexOf(')') + 1)
for (const k of CHG) if (k !== 'gm_restart_set' && sig(A.get(k)) !== sig(B.get(k))) throw new Error(k + ' 的參數變了（要先 drop）')
const body = [...extra, ...CHG].map((k) => A.get(k))
// 正式資料庫開著 pg_safeupdate：不能有沒有 where 的 update／delete
for (const t of [ddl, sec, ...body]) for (const m of t.matchAll(/\b(update|delete from)\s+public\.\w+[^;]*;/gi)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where：' + m[0].slice(0, 120))
const RS7 = 'public.gm_restart_set(text, integer, text, text, integer, integer, integer)', RS6 = 'public.gm_restart_set(text, integer, text, text, integer, integer)'
const out = `-- v1.18.2 停機維護與緊急營運控制的資料庫更新檔：由 tools/gen-patch-maint.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：restarts 的 maint_eta／ended_at／ended_by／end_why 欄位（停機維護＝帶預計恢復時間的重啟）、gm_maint_set（延長）、gm_maint_end（結束）、
--   內部函式 _maint_now／_maint_row／_ops_hold／_ops_shift／_ops_off；gm_restart_set 多一個參數 p_maint（停機維護的時長）。
-- 修改（${CHG.length} 個函式）：${CHG.join('、')}
--   受管制的操作都帶功能名稱（可以個別暫停：團本、招魂、倉庫、轉職、語音、聊天）；停機維護中一般玩家被伺服器擋下、GM 可以驗證、存檔與結算照常；
--   被擋住的期間寄存信與攤位不逾期，恢復時補回時間；暫停語音或緊急維護時關閉語音房間。
-- 不修改玩家的存檔、資產、帳號，也不改 game_config（營運狀態、經濟與戰鬥設定都不動）。可重複執行。還原：patch-maint-rollback.sql
begin;
${ddl}

${sec}

-- ── 新增或修改的函式（和 schema.sql 相同）
${body.join('\n\n')}

revoke execute on function public._ops_off(text) from public, anon, authenticated;
revoke execute on function ${RS7} from public, anon, authenticated;
grant execute on function ${RS7} to authenticated;
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-maint.sql', import.meta.url), out)
const drops = NEW.map((k) => { const d = A.get(k); return `drop function if exists ${sig(d).replace('create or replace function ', '').replace(/\b(p_[a-z_0-9]+) ([a-z\[\]]+)( default [^,)]+)?/g, '$2')};` })
const rb = `-- 還原 patch-maint.sql（v1.18.2 停機維護）：改過的函式換回 ${BASE} 的版本，移除新增的函式。由 tools/gen-patch-maint.mjs 產生，不要手改。
-- restarts 新增的欄位保留（舊的函式不讀它們）：還原前請先結束或取消進行中的停機維護（否則那一筆會當成已經執行過的一般重啟）。
-- 營運狀態裡新的暫停項目（raid、soul、wh、job、voice、chat）在舊函式裡沒有作用；還原前請先在 GM 營運頁恢復它們。
begin;
drop function if exists ${RS7};
${drops.join('\n')}

${CHG.map((k) => B.get(k)).join('\n\n')}

revoke execute on function ${RS6} from public, anon, authenticated;
grant execute on function ${RS6} to authenticated;
commit;
notify pgrst, 'reload schema';
`
fs.writeFileSync(new URL('../supabase/patch-maint-rollback.sql', import.meta.url), rb)
const h = (t) => crypto.createHash('sha256').update(t).digest('hex')
console.log('base', BASE, '| new', NEW.join(' '), '| changed', CHG.length)
console.log('patch-maint.sql', out.length, 'chars sha256', h(out))
console.log('patch-maint-rollback.sql', rb.length, 'chars sha256', h(rb))
