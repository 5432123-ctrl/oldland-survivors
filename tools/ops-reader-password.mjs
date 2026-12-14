// 營運部唯讀角色 ops_reader 的密碼（營運數據接口 v1，@opsdata）：由經營者自己在終端機執行，AI 不執行、不經過聊天
//   node tools/ops-reader-password.mjs --host <Session pooler 主機，例如 aws-0-xx.pooler.supabase.com>
//   會在終端機印出兩樣東西（不寫任何檔案）：
//     1. 要貼到 Supabase SQL Editor 的一行：alter role ops_reader password 'SCRAM-SHA-256$…'
//        只送出 SCRAM 雜湊，明文密碼不會出現在資料庫、查詢紀錄或 pg_stat_statements。
//     2. 營運部用的完整連線字串（含明文密碼）：直接交給營運部的 scripts\save-db-url.ps1 加密保存，不要貼進聊天、Git 或任何文件。
//   換密碼＝再執行一次並貼上新的那一行（舊密碼立刻失效）。緊急停用：alter role ops_reader nologin;
//   node tools/ops-reader-password.mjs --selftest   用 RFC 7677 的測試向量驗證 SCRAM 計算（不產生密碼）
import crypto from 'node:crypto'
const PROJECT = 'odnhsczwyzajolgubmgg' // OLDLAND 專用的 Supabase 專案（不是自由人主站）
const ITER = 4096
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest()
const sha = (b) => crypto.createHash('sha256').update(b).digest()
// PostgreSQL 的 SCRAM-SHA-256 驗證值（密碼只用英數字，不需要 SASLprep）
export function scram(password, salt, iter = ITER) {
    const salted = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iter, 32, 'sha256')
    const clientKey = hmac(salted, 'Client Key'), storedKey = sha(clientKey), serverKey = hmac(salted, 'Server Key')
    return { clientKey, storedKey, serverKey, verifier: `SCRAM-SHA-256$${iter}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}` }
}
function selftest() {
    // RFC 7677 §3：user / pencil
    const salt = Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'), k = scram('pencil', salt)
    const cfb = 'n=user,r=rOprNGfwEbeRWgbNEkqO', sf = 'r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096'
    const cf = 'c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0', auth = cfb + ',' + sf + ',' + cf
    const sig = hmac(k.storedKey, auth), proof = Buffer.from(k.clientKey.map((b, i) => b ^ sig[i]))
    const okP = proof.toString('base64') === 'dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ='
    const okV = hmac(k.serverKey, auth).toString('base64') === '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4='
    console.log(`RFC 7677 ClientProof ${okP ? '✓' : '✗'}　ServerSignature ${okV ? '✓' : '✗'}`)
    process.exit(okP && okV ? 0 : 1)
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
    if (process.argv.includes('--selftest')) selftest()
    const i = process.argv.indexOf('--host'), host = i > 0 ? process.argv[i + 1] : ''
    if (!/^[a-z0-9.-]+\.pooler\.supabase\.com$/.test(host || '')) { console.error('請用 --host 指定 Session pooler 主機（Supabase 專案 → Connect → Session pooler，例如 aws-0-ap-southeast-1.pooler.supabase.com）'); process.exit(2) }
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
    let pw = ''; while (pw.length < 40) { const b = crypto.randomBytes(1)[0]; if (b < 256 - (256 % A.length)) pw += A[b % A.length] } // 約 233 位元
    const v = scram(pw, crypto.randomBytes(16)).verifier
    console.log('\n① 貼到 Supabase SQL Editor（專案 ' + PROJECT + '）執行：\n')
    console.log(`alter role ops_reader password '${v}';`)
    console.log('\n② 營運部的連線字串（含密碼）：只交給營運部的 save-db-url.ps1，不要貼進聊天、Git 或文件：\n')
    console.log(`postgresql://ops_reader.${PROJECT}:${pw}@${host}:5432/postgres?sslmode=require`)
    console.log('\n關掉這個視窗後密碼就不會再出現；忘記了就重新執行一次換新密碼。\n')
}
