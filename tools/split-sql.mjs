// 把很大的 SQL 檔切成幾段（只在最外層敘述的分號之後切），給 SQL Editor 一段一段執行：
//   node tools/split-sql.mjs supabase/schema.sql [每段上限位元組，預設 400000]
// 只輸出每一段的字元範圍、長度與 SHA-256（不另存檔案）：在 SQL Editor 裡用同樣的範圍切同一份檔案，再逐段核對雜湊。各段接起來＝原檔。
import fs from 'node:fs'
import crypto from 'node:crypto'
export function split(s, max = 400000) {
    const cuts = []; let i = 0
    while (i < s.length) {
        const c = s[i]
        if (c === '-' && s[i + 1] === '-') { const j = s.indexOf('\n', i); i = j < 0 ? s.length : j + 1; continue }
        if (c === '/' && s[i + 1] === '*') { let d = 1; i += 2; while (d) { if (i >= s.length) throw new Error('註解沒有結尾'); if (s.startsWith('/*', i)) { d++; i += 2 } else if (s.startsWith('*/', i)) { d--; i += 2 } else i++ } continue }
        if (c === "'" || c === '"') { // E'…' 的反斜線跳脫；兩個引號＝引號本身
            const e = c === "'" && /[eE]/.test(s[i - 1] || '') && !/[\w$]/.test(s[i - 2] || ' '); i++
            for (;;) { if (i >= s.length) throw new Error('引號沒有結尾'); if (e && s[i] === '\\') { i += 2; continue } if (s[i] === c) { if (s[i + 1] === c) { i += 2; continue } i++; break } i++ } continue
        }
        if (c === '$' && !/[\w$]/.test(s[i - 1] || ' ')) { const m = /^\$([A-Za-z_]\w*)?\$/.exec(s.slice(i, i + 80)); if (m) { const j = s.indexOf(m[0], i + m[0].length); if (j < 0) throw new Error(m[0] + ' 沒有結尾'); i = j + m[0].length; continue } }
        if (c === ';') { let j = i + 1; while (s[j] === ' ' || s[j] === '\t' || s[j] === '\r') j++; if (s.startsWith('--', j)) { const k = s.indexOf('\n', j); j = k < 0 ? s.length : k } if (s[j] === '\n') cuts.push(j + 1); else if (j >= s.length) cuts.push(s.length); i++; continue }
        i++
    }
    const out = []; let a = 0, last = 0
    for (const c of cuts) { if (Buffer.byteLength(s.slice(a, c)) > max && last > a) { out.push([a, last]); a = last } last = c }
    out.push([a, s.length]); return out
}
export const sha = (x) => crypto.createHash('sha256').update(x, 'utf8').digest('hex')
if (process.argv[1] && import.meta.url.endsWith('/split-sql.mjs') && /split-sql\.mjs$/.test(process.argv[1])) {
    const s = fs.readFileSync(process.argv[2], 'utf8').replace(/\r\n/g, '\n'), P = split(s, +(process.argv[3] || 400000))
    console.log('整份', s.length, '字元', Buffer.byteLength(s), 'B', sha(s)); P.forEach(([a, b], i) => console.log(i + 1, a, b, Buffer.byteLength(s.slice(a, b)), sha(s.slice(a, b))))
}
