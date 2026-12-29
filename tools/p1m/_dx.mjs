import { execSync, spawnSync } from 'node:child_process'
const B = JSON.parse(execSync('node tools/p1m/std.mjs boss').toString()).filter((x) => x.v === 'chk')
const q = spawnSync('node', ['tools/p1m/run.mjs', 'C:/Users/FANG/AppData/Local/Temp/claude/s/587907873119/scratchpad/m2/dx.jsonl', '9', JSON.stringify([1.3, 1.6, 2].flatMap((dx) => B.filter((x) => x.dg < 2).map((x) => ({ ...x, dx, v: 'dx' + dx })))), '4', '54500'], { encoding: 'utf8' }); console.log(q.stdout.slice(-300), q.stderr.slice(0, 300))
