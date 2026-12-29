// 團本伺服器：隊員載入慢（手機第一次下載戰場素材）時不能提早開戰，更不能一開場就判全滅（2026-12-29 驗收前發現）。
//   node tools/test-raid-late.mjs　（虛擬時間，不連網路）
import { Rig } from './raidsrv/rig.mjs'
let pass = 0, fail = 0
const ok = (c, n, x) => { c ? pass++ : fail++; console.log((c ? '✓ ' : '✗ ') + n + (c || x === undefined ? '' : ' ' + JSON.stringify(x))) }
const st = (R) => { const S = R.room.B.S; return { t: +R.T.toFixed(1), ph: S.ph, res: S.res, why: S.why } }, begin = (R, sec = 60) => { R.run(sec, (r) => r.room.B.S.ph > 0 || r.room.B.S.res); return st(R) }
for (const boss of ['gobking', 'lichlord']) {
    { const R = new Rig({ boss }), a = begin(R); ok(a.ph === 1 && a.t < 41, `${boss}：大家都準時 → 照常開戰`, a); R.run(5); ok(!R.room.B.S.res, `${boss}：開戰 5 秒後還在打`, st(R)) }
    { const R = new Rig({ boss }); for (const i of [0, 1, 2, 3]) R.cut.add(i); R.run(25); ok(R.room.B.S.ph === 0 && !R.room.B.S.res, `${boss}：四個人都載入 25 秒 → 還在集結，沒有判全滅`, st(R)); R.cut.clear(); const a = begin(R); R.run(5); ok(a.ph === 1 && !R.room.B.S.res, `${boss}：四個人到齊後正常開戰`, [a, st(R)]) }
    { const R = new Rig({ boss }); R.cut.add(3); const a = begin(R); R.run(5); ok(a.ph === 1 && a.t <= 41 && !R.room.B.S.res, `${boss}：一個人一直沒來 → 最晚 40 秒開戰，其他人照打`, [a, st(R)]) }
    { const R = new Rig({ boss }); R.mem[3].left = true; R.room.roster(R.mem.map((m) => ({ ...m }))); R.cut.add(3); const a = begin(R); ok(a.ph === 1, `${boss}：有人在開場前離開 → 不用等`, a) }
    { const R = new Rig({ boss }); for (const i of [0, 1, 2, 3]) R.cut.add(i); R.run(50); ok(R.room.B.S.res === 'fail', `${boss}：完全沒有人來 → 最後仍會結束，不會卡住`, st(R)) }
}
console.log(`通過 ${pass}，失敗 ${fail}`); process.exit(fail ? 1 : 0)
