// 純網路往返時間：TCP 三向交握（connect）的時間≈一次往返，不經過任何伺服器程式。node tools/raid-lag/tcp-rtt.mjs <host> <port> <次數>
import net from 'node:net'
const [host, port, nS] = process.argv.slice(2); const N = +nS || 30
const one = () => new Promise((res) => { const t = performance.now(); const s = net.connect({ host, port: +port }); s.setTimeout(5000); s.on('connect', () => { res(performance.now() - t); s.destroy() }); s.on('error', () => res(null)); s.on('timeout', () => { s.destroy(); res(null) }) })
const a = []; for (let i = 0; i < N; i++) { const v = await one(); if (v != null) a.push(v); await new Promise((r) => setTimeout(r, 200)) }
a.sort((x, y) => x - y); const p = (q) => +a[Math.min(a.length - 1, Math.floor(a.length * q))].toFixed(1)
console.log(JSON.stringify({ host, port: +port, n: a.length, fail: N - a.length, min: +a[0].toFixed(1), p50: p(0.5), p90: p(0.9), max: +a[a.length - 1].toFixed(1) }))
