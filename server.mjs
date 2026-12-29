// Tiny static file server for OLDLAND Survivors (no dependencies).  node server.mjs [port]
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(process.env.OL_SITE || path.dirname(fileURLToPath(import.meta.url))) // OL_SITE：改放別的資料夾（測舊版頁面）
const port = Number(process.argv[2] || process.env.PORT || 5273)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.mp3': 'audio/mpeg', '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' }

const BRIDGE = `<script>addEventListener('message', async (e) => { if (!e.origin.startsWith('http://localhost:') || !e.data || e.data.br !== 1) return; let r; try { r = await (0, eval)(e.data.code) } catch (x) { r = 'ERR ' + x } try { r = JSON.parse(JSON.stringify(r === undefined ? null : r)) } catch (_) { r = String(r) } e.source.postMessage({ br: 2, id: e.data.id, r }, e.origin) })</script>`
http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    if (p.endsWith('/')) p += 'index.html' // 和 GitHub Pages 一樣：資料夾 → index.html
    const file = path.join(root, p)
    if (!file.startsWith(root)) { res.writeHead(403); return res.end() }
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end('not found') }
        // 多客戶端測試（tools/spec-harness.html）：?bridge=1 的頁面加上一個只接受 localhost 父頁面的 postMessage 執行橋（只在這個本機伺服器，不會部署）
        if (p.endsWith('index.html') && new URL(req.url, 'http://x').searchParams.get('bridge') === '1') data = Buffer.from(data.toString('utf8').replace('</body>', BRIDGE + '</body>'))
        res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' })
        res.end(data)
    })
}).listen(port, () => console.log(`OLDLAND Survivors: http://localhost:${port}`))
