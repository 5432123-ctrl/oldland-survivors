// Tiny static file server for OLDLAND Survivors (no dependencies).  node server.mjs [port]
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const port = Number(process.argv[2] || process.env.PORT || 5273)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.mp3': 'audio/mpeg', '.json': 'application/json' }

http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    if (p === '/') p = '/index.html'
    const file = path.join(root, p)
    if (!file.startsWith(root)) { res.writeHead(403); return res.end() }
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end('not found') }
        res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' })
        res.end(data)
    })
}).listen(port, () => console.log(`OLDLAND Survivors: http://localhost:${port}`))
