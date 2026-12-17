// 網路往返時間（不登入）：同一條已建立的 HTTPS 連線上連續送 N 次小請求，每次的時間≈一次網路往返＋伺服器回應一個錯誤頁。
// node tools/raid-lag/https-rtt.mjs <host> <port> <path> <次數>
import https from 'node:https'
const [host, port, path, nS] = process.argv.slice(2); const N = +nS || 40
const agent = new https.Agent({ keepAlive: true, maxSockets: 1 })
const one = () => new Promise((res) => { const t = performance.now(); const r = https.request({ host, port: +port, path, method: 'GET', agent, timeout: 8000 }, (s) => { s.resume(); s.on('end', () => res(performance.now() - t)) }); r.on('error', () => res(null)); r.on('timeout', () => { r.destroy(); res(null) }); r.end() })
const a = []; await one(); for (let i = 0; i < N; i++) { const v = await one(); if (v != null) a.push(v); await new Promise((r) => setTimeout(r, 150)) }
a.sort((x, y) => x - y); const p = (q) => +a[Math.min(a.length - 1, Math.floor(a.length * q))].toFixed(1)
console.log(JSON.stringify({ host, n: a.length, min: +a[0].toFixed(1), p50: p(0.5), p90: p(0.9), p99: p(0.99), max: +a[a.length - 1].toFixed(1) }))
process.exit(0)
