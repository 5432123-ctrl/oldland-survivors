// 測試與模擬載入團本程式用：src/raid.js 需要先載入同一資料夾的 src/raidsim.js（共用的戰鬥模擬），這裡把兩份依序接好。
//   指定的 raid.js 是還沒拆出模擬的舊版（檔案裡自己有 BOSSES 資料）時，只載入它自己。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
export function raidSrc(file = process.env.OL_RAID_JS) { // OL_RAID_JS：測舊版頁面的 raid.js
    const f = !file ? fileURLToPath(new URL('../src/raid.js', import.meta.url)) : file instanceof URL || /^file:/.test(file) ? fileURLToPath(file) : file
    const s = fs.readFileSync(f, 'utf8'), sim = path.join(path.dirname(f), 'raidsim.js')
    return (/OL_RAIDSIM/.test(s) ? fs.readFileSync(fs.existsSync(sim) ? sim : fileURLToPath(new URL('../src/raidsim.js', import.meta.url)), 'utf8') + '\n;' : '') + s
}
