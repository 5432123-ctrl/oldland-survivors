// 營運部 API 憑證（ops_api 用）產生工具：經營者在自己的電腦執行，不要由 AI 執行，也不要貼到對話。
//   node tools/ops-api-key.mjs --label ops-2026-12 [--days 180] [--out <檔案>] [--force]
//   1. 產生 256 位元隨機憑證（olk_ 開頭，共 47 字），**只寫進檔案**（預設 %USERPROFILE%\.oldland-ops\ops-api-key），不顯示在畫面上；
//      Windows 上用 icacls 把檔案權限限制成只有目前的使用者。營運部的程式從這個檔案讀。
//   2. 畫面上只顯示一行 SQL（含憑證的 SHA-256 雜湊、名稱、到期日）：貼到 Supabase SQL Editor（專案 odnhsczwyzajolgubmgg）執行。
//      雜湊還原不出憑證，所以這一行進到 SQL Editor 的紀錄也沒關係。
//   輪替：用新的名稱再跑一次（--force 覆寫檔案）→ 貼 SQL → 確認營運部取數成功 → 撤銷舊的：
//      update public.ops_keys set revoked_at = now() where label = '<舊名稱>';
//   自我測試：node tools/ops-api-key.mjs --selftest（不產生任何檔案）
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export const make = () => 'olk_' + crypto.randomBytes(32).toString('base64url')
export const hashHex = (k) => crypto.createHash('sha256').update(k, 'utf8').digest('hex')
export const FORMAT = /^olk_[A-Za-z0-9_-]{43}$/
export const sqlLine = (label, hex, days) => `insert into public.ops_keys (label, hash, expires_at) values ('${label}', '\\x${hex}', ${days > 0 ? `now() + interval '${days} days'` : 'null'});`

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1] }
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
    if (process.argv.includes('--selftest')) {
        const ks = Array.from({ length: 1000 }, make)
        const ok = ks.every((k) => FORMAT.test(k) && k.length === 47) && new Set(ks).size === ks.length
            && hashHex('olk_' + 'A'.repeat(43)) === crypto.createHash('sha256').update(Buffer.from('olk_' + 'A'.repeat(43))).digest('hex')
            && /^insert into public\.ops_keys .* '\\x[0-9a-f]{64}', now\(\) \+ interval '180 days'\);$/.test(sqlLine('t', hashHex(ks[0]), 180))
        console.log(ok ? '✓ 自我測試通過（格式、唯一性、雜湊、SQL）' : '✗ 自我測試失敗'); process.exit(ok ? 0 : 1)
    }
    const label = arg('label'), days = Number(arg('days', 180)), out = path.resolve(arg('out', path.join(os.homedir(), '.oldland-ops', 'ops-api-key')))
    if (!label || !/^[A-Za-z0-9_.-]{1,40}$/.test(label)) { console.error('要給 --label（英數字、_ . -，最多 40 字），例如 --label ops-2026-12'); process.exit(1) }
    if (!(days >= 0 && days <= 3650)) { console.error('--days 要在 0～3650（0＝不過期）'); process.exit(1) }
    if (fs.existsSync(out) && !process.argv.includes('--force')) { console.error('檔案已經存在：' + out + '\n輪替時加 --force 覆寫（營運部下次取數就會用新的；確認成功後再撤銷舊的名稱）'); process.exit(1) }
    const k = make()
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, k + '\n', { mode: 0o600 })
    let acl = '（非 Windows：檔案權限 600）'
    if (process.platform === 'win32') {
        try { execFileSync('icacls', [out, '/inheritance:r', '/grant:r', `${os.userInfo().username}:F`], { stdio: 'ignore' }); acl = '（已限制成只有 ' + os.userInfo().username + ' 能讀）' } catch (_) { acl = '（icacls 失敗：請手動確認只有你能讀這個檔案）' }
    }
    console.log(`憑證已寫入：${out} ${acl}\n畫面上不會顯示憑證本身。\n\n① 把下面這一行貼到 Supabase SQL Editor（專案 odnhsczwyzajolgubmgg）執行：\n\n${sqlLine(label, hashHex(k), days)}\n\n② 告訴營運部：憑證檔案在上面的路徑（名稱 ${label}${days > 0 ? `，${days} 天後到期` : '，不過期'}）。`)
}
