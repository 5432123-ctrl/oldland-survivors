// 產生二轉（進階職業，v1.15.0）的資料庫更新檔與回復檔：
//   supabase/patch-adv.sql          ＝ schema.sql 裡和基準版本（預設 git HEAD~0 的上一個正式版 schema）不同的函式＋loot / loot_beta 設定裡新增的路徑（jsonb_set，不整份覆蓋）
//   supabase/patch-adv-rollback.sql ＝ 把那些函式換回基準版本、刪掉新增的函式、把新增的設定路徑拿掉
//   node tools/gen-patch-adv.mjs [基準 commit，預設 5a82771（v1.14.2）] [檔名，預設 patch-adv]
//   第二版（二轉深化：專屬普攻與技能樹，基準 d7d8e05）：node tools/gen-patch-adv.mjs d7d8e05 patch-adv2
//     → 新增 _job_nl／_job_tree_ok、改寫 _job_guard，並把 loot_beta 的二轉節點表（job.nodes.<二轉職業>）整份換成新版；回復檔換回舊版節點表
// 向下相容：正式設定（loot）只多一個 job.base（二轉職業 → 一轉職業，只用來判斷裝備穿戴）；job.adv 與二轉的節點表只在測試設定（loot_beta），
//   所以正式玩家與舊版用戶端的行為完全不變。函式只新增 3 個、改寫的都保持原本的參數與回傳格式。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const BASE = process.argv[2] || '5a82771', NAME = process.argv[3] || 'patch-adv'
const rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const old = (f) => execSync(`git show ${BASE}:supabase/${f}`, { maxBuffer: 1 << 28 }).toString().replace(/\r\n/g, '\n')
// 把 schema.sql 拆成函式：{ 'name(args)': 完整的 create or replace function … $$; }
function funcs(sql) {
    const m = new Map(), re = /create or replace function public\.(\w+)\s*\(/g
    let x
    while ((x = re.exec(sql))) {
        let i = x.index + x[0].length, depth = 1
        while (depth && i < sql.length) { const c = sql[i++]; if (c === '(') depth++; else if (c === ')') depth-- }
        const args = sql.slice(x.index + x[0].length, i - 1).replace(/\s+/g, ' ').trim()
        const tag = /\bas\s+(\$\w*\$)/.exec(sql.slice(i, i + 4000)); if (!tag) throw new Error('找不到函式本體：' + x[1])
        const b0 = sql.indexOf(tag[1], i) + tag[1].length, b1 = sql.indexOf(tag[1], b0), end = sql.indexOf(';', b1) + 1
        const types = args.split(',').map((a) => a.trim().replace(/\s+default\s+.*$/i, '').split(' ').slice(1).join(' ')).filter(Boolean).join(', ')
        m.set(`${x[1]}(${types})`, sql.slice(x.index, end)) // 同名同參數的函式在檔案裡出現多次時，以最後一次為準
    }
    return m
}
const A = funcs(old('schema.sql')), B = funcs(rd('schema.sql'))
const changed = [...B.keys()].filter((k) => A.get(k) !== B.get(k)), added = changed.filter((k) => !A.has(k))
const gone = [...A.keys()].filter((k) => !B.has(k)); if (gone.length) throw new Error('基準版本有、現在沒有的函式（這個工具不處理刪除）：' + gone.join(', '))
// 新增的內部函式要收回執行權限（和 schema.sql 一樣）
const revoke = added.length ? `revoke execute on function ${added.map((k) => 'public.' + k).join(', ')} from public, anon, authenticated;\n` : ''
// 設定不整份覆蓋（線上的設定可能調過），只加上新舊兩版之間「新增」的路徑；回復檔把這些路徑拿掉。出現修改或刪除就停下來（這個工具只處理新增）
const cfgJ = (sql, k) => { const m = new RegExp(`insert into public\\.game_config \\(k, v\\) values \\('${k}', '([\\s\\S]*?)'::jsonb`).exec(sql); if (!m) throw new Error('找不到設定：' + k); return JSON.parse(m[1].replace(/''/g, "'")) }
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x)
function adds(a, b, p, out) {
    if (JSON.stringify(a) === JSON.stringify(b)) return out
    if (a !== undefined && b !== undefined && p.length === 3 && p[0] === 'job' && p[1] === 'nodes') { out.push([p, b, a]); return out } // 一個職業的節點表：整份替換（回復檔換回舊的）
    if (isObj(a) && isObj(b)) { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) adds(a[k], b[k], [...p, k], out); return out }
    if (a !== undefined) throw new Error('設定有修改或刪除（只處理新增）：' + p.join('.'))
    out.push([p, b]); return out
}
const q = (s) => "'" + s.replace(/'/g, "''") + "'"
const cfgUp = (f, k) => adds(cfgJ(old(f), k), cfgJ(rd(f), k), [], []).map(([p, v]) => `update public.game_config set v = jsonb_set(v, '{${p.join(',')}}', ${q(JSON.stringify(v))}::jsonb, true), updated_at = now() where k = '${k}';\n`).join('')
const cfgDown = (f, k) => adds(cfgJ(old(f), k), cfgJ(rd(f), k), [], []).map(([p, , o]) => (o !== undefined ? `update public.game_config set v = jsonb_set(v, '{${p.join(',')}}', ${q(JSON.stringify(o))}::jsonb, true), updated_at = now() where k = '${k}';\n` : `update public.game_config set v = v #- '{${p.join(',')}}', updated_at = now() where k = '${k}';\n`)).join('')
const safe = (s) => { for (const m of s.matchAll(/^\s*(update|delete from)\s+public\.\w+[^;]*;/gim)) if (!/\bwhere\b/i.test(m[0])) throw new Error('沒有 where（正式資料庫開著 pg_safeupdate）：' + m[0].slice(0, 120)) }
const head = (t) => `-- ${t}\n-- 由 tools/gen-patch-adv.mjs 產生（基準：${BASE}），不要手改。可重複執行。\n`
const up = head('二轉（進階職業）資料庫更新檔：聖騎士／闇騎士。只對測試玩家生效（job.adv 只在 loot_beta）；正式設定只多 job.base。')
    + `-- 改寫 ${changed.length - added.length} 個函式、新增 ${added.length} 個：${changed.map((k) => k.split('(')[0]).join('、')}\nbegin;\n\n`
    + changed.map((k) => B.get(k)).join('\n\n') + '\n\n' + revoke + '\n'
    + cfgUp('loot.sql', 'loot') + cfgUp('loot-beta.sql', 'loot_beta') + '\ncommit;\n'
const down = head('二轉（進階職業）資料庫回復檔：函式與兩份設定換回更新前的版本。測試玩家存檔裡的二轉紀錄（save.job.paladin／darkknight）留著不動，舊版函式不會讀它。')
    + 'begin;\n\n' + changed.filter((k) => A.has(k)).map((k) => A.get(k)).join('\n\n') + '\n\n'
    + added.map((k) => `drop function if exists public.${k};`).join('\n') + '\n\n'
    + cfgDown('loot.sql', 'loot') + cfgDown('loot-beta.sql', 'loot_beta') + '\ncommit;\n'
safe(up); safe(down)
fs.writeFileSync(new URL(`../supabase/${NAME}.sql`, import.meta.url), up)
fs.writeFileSync(new URL(`../supabase/${NAME}-rollback.sql`, import.meta.url), down)
console.log(NAME + '.sql', up.length, 'bytes；' + NAME + '-rollback.sql', down.length, 'bytes')
console.log('改寫：', changed.filter((k) => A.has(k)).join('  '))
console.log('新增：', added.join('  '))
