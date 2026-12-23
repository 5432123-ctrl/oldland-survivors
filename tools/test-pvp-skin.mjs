// 競技場技能畫面的相容性檢查：每個職業在競技場用得到的每一招，都要對應到副本的特效（src/pvp.js 的 SKIN），
// 而且用到的特效圖、特效物件都真的存在於副本的繪製程式（src/game.js）。新增職業或技能時這支會先擋下來，
// 避免競技場與回放又變成另一套畫面。
//   node tools/test-pvp-skin.mjs          檢查
//   node tools/test-pvp-skin.mjs --doc    重新產生〈技能視覺對應表〉
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
globalThis.window = globalThis; createRequire(import.meta.url)(path.join(ROOT, 'src/pvpcore.js'))
const P = globalThis.OL_PVP
const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n')
const game = rd('src/game.js'), pvp = rd('src/pvp.js')
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('✗ ' + m) } else console.log('✓ ' + m) }
// 每一招的對應區塊（SKIN.<招式> = { … }，到下一個 SKIN.／CLSFX. 為止）
const A = pvp.indexOf('各職業的技能特效對應'), B = pvp.indexOf('技能特效對應結束'), body = pvp.slice(A, B)
ok(A > 0 && B > A, 'src/pvp.js 有技能特效對應表')
const blocks = {}; { const re = /^\s*(SKIN|CLSFX)\.(\w+) = /gm; let m, last = null; while ((m = re.exec(body))) { if (last) last.end = m.index; last = { kind: m[1], key: m[2], start: m.index, end: body.length }; blocks[m[1] + '.' + m[2]] = last } for (const b of Object.values(blocks)) b.src = body.slice(b.start, b.end) }
// 副本認得的特效圖與特效物件
const fxd = new Set(); { const i = game.indexOf('const FXD = {'), j = game.indexOf('\nconst ', i + 10); for (const m of game.slice(i, j).matchAll(/(\w+): \[\d/g)) fxd.add(m[1]) }
const types = new Set([...game.matchAll(/(?:f|s)\.type === '(\w+)'/g)].map((m) => m[1])); types.add('spr')
const names = {}; for (const m of game.matchAll(/^\s{4}(\w+): \{[^\n]*?\bname: '([^']+)'/gm)) if (!names[m[1]]) names[m[1]] = m[2]
const ALIAS = { flame: 'fire', kice: 'kice', orb: 'orb' }
const ULT = { whirl: '迴旋斬', overload: '魔力過載', arrowStorm: '箭雨風暴', bladeStorm: '千刃亂舞', divine: '神聖領域', bloodmoon: '血月狂宴', cataclysm: '元素天災', hellgate: '冥府之門', advent: '聖靈降臨', starfall: '天弓・流星', crimson: '血獄天穹', mushin: '無想劍域', mugen: '無間修羅' } // 能量技的名字只給這份文件用；程式裡的代號才是對應的依據
const CN = { knight: '騎士', mage: '法師', archer: '弓手', swordsman: '武士', paladin: '聖騎士', darkknight: '闇騎士', archmage: '魔導士', warlock: '咒術師', cleric: '聖靈使', sharpshooter: '神射手', bloodarcher: '血弓使', kensei: '劍豪', asura: '修羅' }
const HOOK = { cast: '起手', hit: '出手', boom: '爆開', shot: '投射物', end: '投射物消失', zone: '地面範圍', buff: '增益', ult: '能量技開場', struck: '打中對手' }
const kitOf = (cls) => { const bc = P.bcOf(cls), C = P.CLS[cls]; return [...new Set([C.start, ...(P.KIT_ADV[cls] || P.KIT_BASE[bc] || []), C.ult])] }
const rows = []; let nSkill = 0
for (const cls of Object.keys(P.CLS)) {
    const miss = [], bad = []
    for (const k of kitOf(cls)) {
        nSkill++
        const b = blocks['SKIN.' + k]; if (!b) { miss.push(k); continue }
        const hooks = Object.keys(HOOK).filter((h) => new RegExp('\\b' + h + '\\(c').test(b.src))
        const sprs = [...new Set([...b.src.matchAll(/(?:F\.spr|s\.fly|F\.draw|F\.S|F\.R)\('(\w+)'/g)].map((m) => m[1]))]
        const tys = [...new Set([...b.src.matchAll(/\btype: '(\w+)'/g), ...b.src.matchAll(/s\.arrow\('(\w+)'/g)].map((m) => m[1]))]
        for (const s of sprs) if (!fxd.has(s)) bad.push(k + '：特效圖 ' + s)
        for (const t of tys) if (!types.has(t)) bad.push(k + '：特效物件 ' + t)
        if (!hooks.length) bad.push(k + '：沒有任何對應')
        rows.push({ cls, k, name: ULT[k] || names[k] || names[ALIAS[k]] || k, hooks, sprs, tys, T: P.SK[k].t })
    }
    ok(!miss.length, `${CN[cls]}：每一招都有副本特效對應${miss.length ? '（缺 ' + miss.join('、') + '）' : ''}`)
    ok(!bad.length, `${CN[cls]}：用到的特效圖與特效物件都存在${bad.length ? '（' + bad.join('；') + '）' : ''}`)
}
for (const b of Object.values(blocks)) if (b.kind === 'SKIN') ok(!!P.SK[b.key], `對應表的 ${b.key} 是戰鬥核心裡真的有的招式`)
ok(P.V === 2, '戰鬥核心版本仍是 2（畫面的修改沒有動到戰鬥規則）')
ok(!/\bG\.(?!fx\b)\w+/.test(body.replace(/\/\/[^\n]*/g, '')), '對應表沒有直接讀寫副本的戰鬥狀態（G）')
// 對應表文件
const TN = { arc: '扇形', ring: '身邊一圈', beam: '直線', blast: '落點圓形', zone: '地面持續範圍', shot: '投射物', zap: '鎖定對手', buff: '強化自己', dash: '位移' }
let doc = `# 競技場技能視覺對應表\n\n這份文件由 \`node tools/test-pvp-skin.mjs --doc\` 從程式產生，不要手改。每一招在競技場（即時對戰與回放共用同一套）沿用副本的哪些特效：\n\n- **判定形狀**：競技場戰鬥核心實際的命中形狀（預警線畫的就是它）。\n- **時機**：戰鬥事件發生時放特效的時間點。\n- **副本特效圖／特效物件**：直接取自副本的素材與繪製程式（名稱是程式裡的代號）。\n\n共 ${Object.keys(P.CLS).length} 個職業、${nSkill} 招。\n`
for (const cls of Object.keys(P.CLS)) { doc += `\n## ${CN[cls]}\n\n| 招式 | 判定形狀 | 時機 | 副本特效圖 | 副本特效物件 |\n|---|---|---|---|---|\n`; for (const r of rows.filter((r) => r.cls === cls)) doc += `| ${r.name}（${r.k}）${P.CLS[cls].ult === r.k ? '・能量技' : ''} | ${TN[r.T] || r.T} | ${r.hooks.map((h) => HOOK[h]).join('、')} | ${r.sprs.join('、') || '—'} | ${r.tys.join('、') || '—'} |\n`; if (blocks['CLSFX.' + cls]) doc += `\n另有依角色狀態畫的特效（CLSFX.${cls}）。\n` }
const DOC = 'AI自我開發/PVP競技場/技能視覺對應表.md'
if (process.argv.includes('--doc')) { fs.writeFileSync(path.join(ROOT, DOC), doc); console.log('已寫入 ' + DOC) }
else ok(fs.existsSync(path.join(ROOT, DOC)) && rd(DOC) === doc, '〈技能視覺對應表〉和程式一致（不一致就跑 --doc 重新產生）')
console.log(fail ? `\n${fail} 項沒過` : '\n全部通過'); process.exit(fail ? 1 : 0)
