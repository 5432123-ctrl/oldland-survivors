// 取出 src/game.js 裡擺攤的位置規則（@stall-rule-begin…end），讓測試能和伺服器的 _stall_spot 逐點比對
import { readFileSync } from 'node:fs'
const src = readFileSync(new URL('../src/game.js', import.meta.url), 'utf8')
const body = src.slice(src.indexOf('// @stall-rule-begin'), src.indexOf('// @stall-rule-end'))
export const stallSpot = new Function(body + '\nreturn stallRule')()
