// 團本延遲盤查用的本機靜態伺服器：服務遊戲資料夾，但把 src/config.js 換成指向本機測試後台（pg-mock）的版本——不改倉庫裡的 config.js。
//   node tools/raid-lag/srv.mjs <遊戲資料夾> <埠> <pg-mock 埠> <世代> [程式快照資料夾]
// 快照資料夾（git archive 解出來的舊版 index.html／sw.js／src）用來比較「改動前」：程式用快照、素材仍用遊戲資料夾。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
const [ROOT, PORT, PG, EP, OVER] = [path.resolve(process.argv[2]), +process.argv[3], process.argv[4], process.argv[5] || '2', process.argv[6] && path.resolve(process.argv[6])]
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.json': 'application/json', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.woff2': 'font/woff2' }
const CFG = `window.OL_CONFIG = { supabaseUrl: 'http://localhost:${PG}', supabaseKey: 'mock', accountsPublic: true, epoch: ${EP}, env: 'internal', lobby: 'town1', label: '', beta: true, mqtt: '', mqttOn: '' }`
http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'
    if (p === '/src/config.js') { res.writeHead(200, { 'Content-Type': T['.js'], 'Cache-Control': 'no-store' }); return res.end(CFG) }
    let file = path.join(ROOT, p)
    if (OVER && /^\/(index\.html|sw\.js|src\/)/.test(p) && fs.existsSync(path.join(OVER, p))) file = path.join(OVER, p)
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('404') }
    const st = fs.statSync(file), h = { 'Content-Type': T[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }
    if (req.headers.range) { const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range), a = m[1] ? +m[1] : 0, e = m[2] ? +m[2] : st.size - 1; res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${e}/${st.size}`, 'Content-Length': e - a + 1, 'Accept-Ranges': 'bytes' }); return fs.createReadStream(file, { start: a, end: e }).pipe(res) }
    res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(file).pipe(res)
}).listen(PORT, '127.0.0.1', () => console.log('srv', PORT))
