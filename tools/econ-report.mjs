// OLDLAND 經濟健康檢查：把 supabase/audit-econ-readonly.sql 的結果（raw JSON）整理成統計摘要與歷史指標。純本機、不連任何伺服器。
// 用法：node tools/econ-report.mjs AI自我開發/經濟健康報告/raw/2026-12-08.json
//   產出：AI自我開發/經濟健康報告/<日期>-data.md（原始統計摘要，表格＋文字長條圖）
//         AI自我開發/經濟健康報告/history.csv（一次檢查一列；同一日期重跑會覆蓋那一列）
//   排除規則與指標定義見 AI自我開發/遊戲經濟健康檢查Skill/SKILL.md。
import fs from 'node:fs'
import path from 'node:path'

const rawPath = process.argv[2]
if (!rawPath) { console.error('usage: node tools/econ-report.mjs <raw.json>'); process.exit(1) }
const J = JSON.parse(fs.readFileSync(rawPath, 'utf8'))
const OUT = path.join(path.dirname(path.resolve(rawPath)), '..')
const AT = Date.parse(J.at) / 1000
const DATE = new Date((AT + 8 * 3600) * 1000).toISOString().slice(0, 10) // 台灣日期
const BUILD = (() => { try { return fs.readFileSync('src/game.js', 'utf8').match(/BUILD\s*=\s*'([^']+)'/)?.[1] } catch { return null } })() || '?'

// ───── 小工具
const sum = (a) => a.reduce((x, y) => x + (+y || 0), 0)
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo) }
const r0 = (v) => (v == null || !isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US'))
const r1 = (v) => (v == null || !isFinite(v) ? '—' : (Math.round(v * 10) / 10).toLocaleString('en-US'))
const r2 = (v) => (v == null || !isFinite(v) ? '—' : (Math.round(v * 100) / 100).toString())
const pc = (v) => (v == null || !isFinite(v) ? '—' : Math.round(v * 1000) / 10 + '%')
const bar = (v, max, w = 20) => (max > 0 ? '█'.repeat(Math.round((v / max) * w)) || (v > 0 ? '▏' : '') : '')
const tbl = (head, rows) => ['| ' + head.join(' | ') + ' |', '|' + head.map(() => '---').join('|') + '|', ...rows.map((r) => '| ' + r.join(' | ') + ' |')].join('\n')
const QN = ['白', '綠', '藍', '紫', '紅', '金']
const DN = { goblin: '哥布林之夜', crypt: '亡骨墓穴' }, DF = ['普通', '困難', '地獄']
const dimName = (d) => { const [g, f] = d.split('@'); return (DN[g] || g) + '・' + (DF[+f] || f) }
const CLS = { knight: '騎士', mage: '法師', archer: '弓手', swordsman: '武士' }

// ───── 玩家（players 陣列欄位）
const P = { name: 0, id: 1, guest: 2, created: 3, seen: 4, cls: 5, job: 6, gold: 7, dia: 8, stack: 9, gearq: 10, eq: 11, wins: 12, clears: 13, r3: 14, hi: 15, saved: 16 }
const TEST_NAME = /測試|test/i // 名稱就是測試用途的帳號：列為疑似測試，不進主要統計（GM 確認後可改成正式排除）
const all = J.players.map((p) => ({
    name: p[P.name], id: p[P.id], guest: p[P.guest], created: p[P.created], seen: Math.max(p[P.seen] || 0, p[P.saved] || 0), cls: p[P.cls],
    job: p[P.job] || {}, jobMax: Math.max(1, ...Object.values(p[P.job] || { x: 1 })), jobSum: sum(Object.values(p[P.job] || {})),
    gold: +p[P.gold] || 0, dia: +p[P.dia] || 0, st: p[P.stack] || {}, gearq: p[P.gearq] || [0, 0, 0, 0, 0, 0], eq: p[P.eq] || [], wins: +p[P.wins] || 0,
    clears: p[P.clears] || {}, r3: p[P.r3] || [0, 0, 0, 0], hi: p[P.hi] || [],
    test: TEST_NAME.test(p[P.name] || ''), empty: !p[P.name] && !p[P.job]
}))
const pl = all.filter((p) => !p.test)
const played = pl.filter((p) => p.wins > 0 || p.r3[0] > 0 || Object.keys(p.clears).length)
const W = [['24h', 24], ['3d', 72], ['7d', 168], ['all', 1e9]]
const act = (h) => pl.filter((p) => AT - p.seen <= h * 3600)

// ───── econ（一般玩家、正式服）
const E = {} // m → dim → day → v
for (const [k, v] of Object.entries(J.econ || {})) { const [day, m, dim] = k.split('|'); ((E[m] ||= {})[dim] ||= {})[day] = v }
const days = [...new Set(Object.keys(J.econ || {}).map((k) => k.split('|')[0]))].sort()
const eSum = (m, dim = null, day = null) => { const o = E[m] || {}; let t = 0; for (const [d, byDay] of Object.entries(o)) { if (dim != null && d !== dim) continue; for (const [dd, v] of Object.entries(byDay)) if (day == null || dd === day) t += v }; return t }
const ePrefix = (pre, day = null) => sum(Object.keys(E).filter((m) => m.startsWith(pre)).map((m) => eSum(m, null, day)))
const dims = ['goblin@0', 'goblin@1', 'goblin@2', 'crypt@0', 'crypt@1', 'crypt@2']

const lines = []
const h = (s) => lines.push('', s, '')
lines.push(`# OLDLAND 經濟健康檢查 — 原始統計摘要 ${DATE}`, '', `> 自動產生（\`node tools/econ-report.mjs ${rawPath.replace(/\\/g, '/')}\`）。分析與建議寫在同目錄的 \`${DATE}.md\`。`,
    `> 快照時間 ${J.at}（UTC）｜程式 BUILD ${BUILD}｜掉落設定 v${J.cfg.v}（最後更新 ${J.cfg.updated_at}）｜loot_strict ${J.cfg.strict}｜經濟紀錄起日 ${J.span.econ_from}｜第一個帳號 ${J.span.first_profile}｜賽季重置 ${J.span.season_reset}`,
    `> 口徑：正式服（env = prod）一般玩家（role = player、未停權）；訪客算一般玩家。已排除：${Object.entries(J.excluded || {}).map(([k, v]) => k + ' ' + v).join('、')}；疑似測試帳號（名稱）${all.filter((p) => p.test).map((p) => p.name).join('、') || '無'}。`)

// ───── 一、活躍
h('## 一、玩家活躍')
lines.push(tbl(['期間', '活躍（有紀錄的活動）', '新增', '回訪（期間前建立）', '參與副本'], W.map(([n, hh]) => {
    const a = act(hh), nw = pl.filter((p) => AT - p.created <= hh * 3600)
    const part = hh === 72 ? pl.filter((p) => p.r3[0] > 0).length + '（runs 3 天）' : hh === 24 ? '見下表當日' : played.length + '（曾出征）'
    return [n, a.length, nw.length, a.filter((p) => AT - p.created > hh * 3600).length, part]
})))
lines.push('', `累計註冊 ${pl.length}（訪客 ${pl.filter((p) => p.guest).length}、Google ${pl.filter((p) => !p.guest).length}；從未建立角色或從未出征 ${pl.length - played.length}）。`)
lines.push('', tbl(['日期（台灣）', '活躍', '出征人數', '新增', '場次（runs）', '通關', '每位出征玩家場次', ''], Object.entries(J.daily_users || {}).map(([d, [a, r, n]]) => {
    const rd = (J.runs_day || {})[d] || [0, 0, 0]
    return [d, a, r, n, rd[0], rd[2], r ? r1(rd[0] / r) : '—', bar(rd[0], 200)]
})))
const part3 = pl.filter((p) => p.r3[0] > 0), secs3 = part3.map((p) => p.r3[1] / 3600)
lines.push('', `最近 3 天出征玩家 ${part3.length} 人：遊玩時間（場次開始到結算，單場上限 1 小時）平均 ${r1(sum(secs3) / (secs3.length || 1))} 小時、中位數 ${r1(pct(secs3, 0.5))} 小時、最多 ${r1(Math.max(0, ...secs3))} 小時；場次 平均 ${r1(sum(part3.map((p) => p.r3[0])) / (part3.length || 1))}、中位數 ${r1(pct(part3.map((p) => p.r3[0]), 0.5))}。`)
lines.push(`經濟紀錄的總戰鬥時間（${days[0]}～${days.at(-1)}）${r1(eSum('secs') / 3600)} 小時、${eSum('runs')} 場、通關 ${eSum('clears')}。`)
// 職業
const rc = J.runs_cls || {}, rcN = sum(Object.values(rc).map((x) => x[0]))
lines.push('', tbl(['職業', '最近 3 天場次', '占比', '使用人數', '目前職業（人）', ''], Object.keys(CLS).map((c) => [CLS[c], (rc[c] || [0])[0], pc((rc[c] || [0])[0] / rcN), (rc[c] || [0, 0])[1], pl.filter((p) => p.cls === c && !p.empty).length, bar((rc[c] || [0])[0], rcN)])))
// JOB
const JB = [[1, 1], [2, 5], [6, 10], [11, 20], [21, 30], [31, 40], [41, 50]]
lines.push('', tbl(['最高 JOB', '人數', ''], JB.map(([a, b]) => { const n = played.filter((p) => p.jobMax >= a && p.jobMax <= b).length; return [a === b ? a : `${a}–${b}`, n, bar(n, played.length)] })))
lines.push('', `（只算曾出征的 ${played.length} 人；JOB 上限 50。最高 ${Math.max(...played.map((p) => p.jobMax))}，中位數 ${r1(pct(played.map((p) => p.jobMax), 0.5))}。）`)
// 副本・難度
lines.push('', tbl(['副本・難度', '場次（經濟紀錄）', '通關', '通關率', 'runs 3 天：場次', '通關', '未通關結算（陣亡或撤退）', '未結算（中斷）', '人數'], dims.map((d) => {
    const r = (J.runs || {})[d] || {}, n = eSum('runs', d), c = eSum('clears', d)
    return [dimName(d), n, c, pc(c / n), r.n || 0, r.won || 0, (r.settled || 0) - (r.won || 0), (r.n || 0) - (r.settled || 0), r.users || 0]
})))

// ───── 二、金幣
h('## 二、金幣經濟')
const golds = pl.filter((p) => !p.empty).map((p) => p.gold), gT = sum(golds), gs = [...golds].sort((a, b) => b - a)
const top10p = Math.max(1, Math.round(gs.length * 0.1))
lines.push(tbl(['項目', '數值'], [
    ['全服持有（一般玩家，不含 GM）', r0(gT)], ['人數（有角色）', golds.length], ['平均', r0(gT / golds.length)], ['中位數', r0(pct(golds, 0.5))],
    ['P25／P75／P90／P95', [0.25, 0.75, 0.9, 0.95].map((q) => r0(pct(golds, q))).join('／')],
    [`前 10%（${top10p} 人）占比`, pc(sum(gs.slice(0, top10p)) / gT)], ['前 2 人占比', pc(sum(gs.slice(0, 2)) / gT)],
    ['3 天內活躍：人數／中位數／合計', (() => { const a = act(72).filter((p) => !p.empty).map((p) => p.gold); return `${a.length}／${r0(pct(a, 0.5))}／${r0(sum(a))}` })()],
    ['3 天以上未上線：人數／中位數／合計', (() => { const a = pl.filter((p) => !p.empty && AT - p.seen > 72 * 3600).map((p) => p.gold); return `${a.length}／${r0(pct(a, 0.5))}／${r0(sum(a))}` })()],
    ['未領信件的金幣', r0((J.mail_pending?.items || {})['gm|gold'] || 0)], ['GM 帳號持有（另列）', '不在這份資料（excluded）']
]))
lines.push('', tbl(['排名', '玩家', 'JOB', '金幣', ''], gs.slice(0, 10).map((g, i) => { const p = pl.find((x) => x.gold === g); return [i + 1, p.name, p.jobMax, r0(g), bar(g, gs[0])] })))
// 流量
// 口徑同伺服器 public._econ_kind：產出＝遊戲系統新增的金幣；回收＝離開經濟的金幣（含擺攤租金、交易手續費、GM 供應攤全額）；
// 玩家間成交是轉移（不算產出或回收）；GM 發放與測試補給另列，不算進產出合計。
const SRC = [['副本拾取', 'gold_in:pickup'], ['通關＋首通獎勵', 'gold_in:clear'], ['出售裝備（班洛）', 'gold_in:shop_sell'], ['用戶端使用道具（金幣袋＝小瑪莉獎勵）', 'gold_in:client'], ['使用金幣袋（伺服器，正式開服起）', 'gold_in:item_use']]
const GMT = [['GM 發放（信件／補償）', 'gold_in:mail'], ['測試補給', 'gold_in:supply']]
const XFR = [['市集購買（買方付出）', 'gold_out:stall_buy'], ['市集賣方實收（領信時入帳）', 'gold_in:stall']]
const SNK = [['藥水購買', 'gold_out:potion'], ['強化', 'gold_out:enhance'], ['小瑪莉付費轉動（金幣）', 'wheel_in:gold'], ['商店購買裝備／道具', 'gold_out:shop_buy'], ['擺攤租金', 'gold_out:stall_rent'], ['市集手續費', 'stall_fee'], ['GM 供應攤（全額回收）', 'gold_out:gm_stall'], ['祝福強化石合成（v1.9.0）', 'gold_out:bless_craft'], ['洗點（正式開服起）', 'gold_out:job_reset'], ['其他（用戶端扣除）', 'gold_out:client']]
const flow = (list, day) => list.map(([n, m]) => [n, eSum(m, null, day)])
lines.push('', '金幣產出與回收（經濟紀錄，台灣日期；玩家間成交、GM 發放、測試補給不算在產出／回收合計，另列在表格下方）：', '')
const fhead = ['項目', ...days, '合計']
const frows = (list) => list.map(([n, m]) => [n, ...days.map((d) => r0(eSum(m, null, d))), r0(eSum(m))])
lines.push(tbl(fhead, [...frows(SRC), ['**產出合計**', ...days.map((d) => r0(sum(flow(SRC, d).map((x) => x[1])))), r0(sum(flow(SRC).map((x) => x[1])))],
    ...frows(SNK), ['**回收合計**', ...days.map((d) => r0(sum(flow(SNK, d).map((x) => x[1])))), r0(sum(flow(SNK).map((x) => x[1])))],
    ['**淨增加**', ...days.map((d) => r0(sum(flow(SRC, d).map((x) => x[1])) - sum(flow(SNK, d).map((x) => x[1])))), r0(sum(flow(SRC).map((x) => x[1])) - sum(flow(SNK).map((x) => x[1])))],
    ['回收率', ...days.map((d) => pc(sum(flow(SNK, d).map((x) => x[1])) / sum(flow(SRC, d).map((x) => x[1])))), pc(sum(flow(SNK).map((x) => x[1])) / sum(flow(SRC).map((x) => x[1])))],
    ['出征人數', ...days.map((d) => (J.daily_users?.[d] || [0, 0])[1]), ''],
    ['每位出征玩家淨增加', ...days.map((d) => r0((sum(flow(SRC, d).map((x) => x[1])) - sum(flow(SNK, d).map((x) => x[1]))) / ((J.daily_users?.[d] || [0, 1])[1] || 1))), ''],
    ...frows(GMT).map((r) => ['（另列）' + r[0], ...r.slice(1)]), ...frows(XFR).map((r) => ['（轉移）' + r[0], ...r.slice(1)])]))
// 鑽石流通（2026-12-28 起擺攤與即時交易以鑽石計價）：不和金幣加總
const DFL = [['市集購買（買方付出）', 'dia_out:stall_buy'], ['市集賣方實收（領信時入帳）', 'dia_in:stall'], ['即時交易與贈送（給出）', 'dia_out:trade'], ['即時交易與贈送（收到）', 'dia_in:trade'], ['市集手續費（回收）', 'dia_fee:stall'], ['即時交易手續費（回收）', 'dia_fee:trade']]
if (DFL.some(([, m]) => eSum(m) > 0)) lines.push('', '玩家之間的鑽石流通（不和金幣加總；手續費離開經濟）：', '', tbl(fhead, frows(DFL)))
// 市集：賣方身分 > 買方身分 | xfer（一般攤位，金幣轉移）或 sink（GM 供應攤，全額回收）
const MKN = { xfer: '一般攤位（轉移；手續費回收）', sink: 'GM 一般攤位轉供應（全額回收）', supply: 'GM 供應攤（全額回收）', xfer_dia: '一般攤位・鑽石（轉移；手續費回收）', sink_dia: 'GM 一般攤位轉供應・鑽石（全額回收）', supply_dia: 'GM 供應攤・鑽石（全額回收）' }
const MK = Object.entries(J.market || {}).map(([k, v]) => { const [who, kind] = k.split('|'); return [who, MKN[kind] || kind, v[0], r0(v[1]), r0(v[2]), v[3]] })
lines.push('', '市集成交（正式服，全部期間；賣方 > 買方身分）：', '', MK.length ? tbl(['賣方>買方', '攤位', '件數', '成交金額', '手續費', '買家人數'], MK) : '（沒有成交）')
const MO = J.market_open || []
lines.push('', `目前開張的攤位：${MO.length} 個${MO.length ? '（' + MO.map((m) => `#${m[0]} ${m[1]}「${m[2]}」剩 ${m[3]} 件${m[4] ? '・供應攤' : ''}`).join('；') + '）' : ''}。GM 帳號的一般攤位賣出時，金幣從玩家轉到 GM 帳號（GM 帳號不在主要統計），轉成供應攤後才算全額回收。`)
lines.push('', `舊版帶入（legacy_in，非本期產出）：金幣 ${r0(eSum('legacy_in', 'gold'))}、強化石 ${r0(eSum('legacy_in', 'stone'))}、裝備 ${eSum('legacy_in', 'gear')} 件。GM 帳號自己的測試補給與 GM 信件見〈九〉。`)

// ───── 三、副本收益（每副本・難度）
// 副本收益只比較「有藥水紀錄的日子」（pot_gold 從那天起才有），收入與花費同一段期間
const potDays = days.filter((d) => Object.values(E.pot_gold || {}).some((o) => o[d] > 0))
const dS = (m, dim) => sum(potDays.map((d) => eSum(m, dim, d)))
h(`## 三、副本收益比較（經濟紀錄 ${potDays[0]}～${potDays.at(-1)}，有藥水紀錄的日子；藥水＝實際喝掉的瓶數 × 商店價；強化石＝通關／精英＋小瑪莉）`)
const dr = dims.map((d) => {
    const n = dS('runs', d), s = dS('secs', d), gin = dS('gold_in:pickup', d) + dS('gold_in:clear', d), pot = dS('pot_gold', d), spinG = dS('wheel_in:gold', d)
    const st = dS('stone_in', d) + dS('wheel_out:stone', d), jx = dS('jobxp', d), gear = [0, 1, 2, 3, 4, 5].map((q) => dS(`gear:q${q}:0`, d) + dS(`gear:q${q}:1`, d) + dS(`gear:q${q}:2`, d))
    const hrs = s / 3600 + n * 1.5 / 60 // 加上每場 1.5 分鐘整備（Skill 的換算口徑）
    return { d, n, c: dS('clears', d), s, gin, pot, spinG, st, jx, gear, hrs, net: gin - pot }
})
lines.push(tbl(['副本・難度', '場次', '通關率', '平均分鐘', '金幣收入／場', '藥水／場', '淨收入／場', '藥水占收入', 'JOB／場', '強化石／場', '淨金幣／時', 'JOB／時', '強化石／時', '藍／百場', '紫／百場', '紅／百場'], dr.map((x) => [
    dimName(x.d), x.n, pc(x.c / x.n), r1(x.s / x.n / 60), r0(x.gin / x.n), r0(x.pot / x.n), r0(x.net / x.n), pc(x.pot / x.gin), r0(x.jx / x.n), r1(x.st / x.n),
    r0(x.net / x.hrs), r0(x.jx / x.hrs), r1(x.st / x.hrs), r1(x.gear[2] / x.n * 100), r1(x.gear[3] / x.n * 100), r1(x.gear[4] / x.n * 100)])))
lines.push('', '淨金幣／時（含 1.5 分鐘整備）：', '')
const mxNet = Math.max(...dr.map((x) => x.net / x.hrs))
lines.push('```', ...dr.map((x) => `${dimName(x.d).padEnd(9, '　')} ${bar(Math.max(0, x.net / x.hrs), mxNet, 30).padEnd(30)} ${r0(x.net / x.hrs)}`), '```')
lines.push('', '最近 3 天 runs（逐場）：時間、藥水中位數、不喝藥水的比例、各職業平均藥水：', '')
lines.push(tbl(['副本・難度', '結算場次', '平均／中位數分鐘', '通關場中位數分鐘', '藥水平均／中位數（金幣）', '不喝藥水場次', '職業平均藥水（金幣）'], dims.map((d) => {
    const r = J.runs?.[d] || {}
    return [dimName(d), r.settled || 0, `${r1(r.dur_avg / 60)}／${r1(r.dur_med / 60)}`, r1(r.dur_won_med / 60), `${r0(r.pot_avg)}／${r0(r.pot_med)}`, `${r.pot_zero || 0}（${pc((r.pot_zero || 0) / (r.settled || 1))}）`,
        Object.entries(r.pot_cls || {}).map(([c, v]) => (CLS[c] || c) + ' ' + r0(v)).join('、')]
})))

// ───── 四、裝備
h('## 四、裝備產出與稀有程度')
const A = J.alog || {}, ag = (ev, q, i = 3) => (A[`${ev}|${q}`] || [0, 0, 0, 0])[i]
const NORMAL = ['drop', 'wheel', 'spin'], BUY = ['buy'], GMSRC = ['mail', 'supply', 'return'], OLD = ['legacy', 'migrate'], EXIT = ['sell', 'enh_fail', 'expire', 'recall', 'gone', 'autosell']
const exist = [0, 1, 2, 3, 4, 5].map((q) => sum(Object.entries(J.gear_loc || {}).filter(([k]) => k.split('|')[1] === String(q)).map(([, v]) => v)))
lines.push(tbl(['品質', '正常產出 24h／3d／7d／全部', '商店購買', 'GM／補給', '舊版帶入', '目前存在', '持有人數', '已退出（賣出／強化爆裝／回收／逾期）', '每百場（經濟紀錄）', '每百小時'], [0, 1, 2, 3, 4].map((q) => {
    const prod = [0, 1, 2, 3].map((i) => sum(NORMAL.map((ev) => ag(ev, q, i))))
    const tot = eSum(`gear:q${q}:0`) + eSum(`gear:q${q}:1`) + eSum(`gear:q${q}:2`)
    return [QN[q], prod.join('／'), sum(BUY.map((ev) => ag(ev, q))), sum(GMSRC.map((ev) => ag(ev, q))), sum(OLD.map((ev) => ag(ev, q))), exist[q], (J.gear_owners || [])[q] || 0,
        `${ag('sell', q)}／${ag('enh_fail', q)}／${ag('recall', q)}／${ag('expire', q)}`, r2(tot / eSum('runs') * 100), r1(tot / (eSum('secs') / 3600) * 100)]
})))
lines.push('', '目前位置（件）：', '', tbl(['位置', ...QN.slice(0, 5)], ['eq', 'bag', 'wh', 'box', 'mail'].map((l) => [({ eq: '穿戴中', bag: '背包', wh: '倉庫', box: '暫存箱（舊）', mail: '信箱' })[l], ...[0, 1, 2, 3, 4].map((q) => (J.gear_loc || {})[`${l}|${q}`] || 0)])))
lines.push('', '理論與實際（最近 3 天 runs；理論＝每場實際打倒的精英／王／終局王數 × 目前 pe／pk／pl ＋ 討伐寶箱轉動次數 × 盤面機率）：', '')
lines.push(tbl(['副本・難度', '場次（同版本）', '藍 理論／實際', '紫 理論／實際', '紅 理論／實際', '有效判定（精英／王／終局王／轉動，全部場次）'], dims.map((d) => {
    const r = J.runs?.[d] || {}, e = r.expv || [], g = r.gotv || []
    return [dimName(d), r.nv ?? '—', `${r2(e[2])}／${g[2] ?? 0}`, `${r2(e[3])}／${g[3] ?? 0}`, `${r2(e[4])}／${g[4] ?? 0}`, `${r.elites}／${r.kings}／${r.lords}／${r.turns}`]
})))
const eT = [2, 3, 4].map((q) => sum(dims.map((d) => (J.runs?.[d]?.expv || [])[q] || 0))), gT2 = [2, 3, 4].map((q) => sum(dims.map((d) => (J.runs?.[d]?.gotv || [])[q] || 0)))
lines.push('', `合計（同版本）：藍 理論 ${r2(eT[0])}／實際 ${gT2[0]}、紫 ${r2(eT[1])}／${gT2[1]}、紅 ${r2(eT[2])}／${gT2[2]}。泊松近似：實際 ≥ 觀察值的機率（右尾）藍 ${pc(poissonTail(eT[0], gT2[0]))}、紫 ${pc(poissonTail(eT[1], gT2[1]))}；≤ 觀察值（左尾）藍 ${pc(poissonCdf(eT[0], gT2[0]))}、紫 ${pc(poissonCdf(eT[1], gT2[1]))}、紅 ${pc(poissonCdf(eT[2], gT2[2]))}。`)
function poissonCdf(l, k) { let t = 0, p = Math.exp(-l); for (let i = 0; i <= k; i++) { t += p; p *= l / (i + 1) } return t }
function poissonTail(l, k) { return k <= 0 ? 1 : 1 - poissonCdf(l, k - 1) }

// ───── 五、強化
h('## 五、強化')
const EN = {} // from → kind → { ok, fail, rate }
for (const [k, v] of Object.entries(J.enh || {})) { const [f, w, ev, rate] = k.split('|'); const o = ((EN[f] ||= {})[w] ||= { ok: 0, fail: 0, rate: +rate }); o[ev === 'enh_ok' ? 'ok' : 'fail'] += v; o.rate = +rate }
lines.push(tbl(['從', '武器 嘗試', '成功', '實際', '設定', '防具 嘗試', '成功', '實際', '設定'], Object.keys(EN).map(Number).sort((a, b) => a - b).map((f) => {
    const w = EN[f].w || { ok: 0, fail: 0 }, a = EN[f].a || { ok: 0, fail: 0 }
    return [`+${f}→+${f + 1}`, w.ok + w.fail, w.ok, w.ok + w.fail ? pc(w.ok / (w.ok + w.fail)) : '—', w.rate ? w.rate + '%' : '—', a.ok + a.fail, a.ok, a.ok + a.fail ? pc(a.ok / (a.ok + a.fail)) : '—', a.rate ? a.rate + '%' : '—']
})))
const enhAll = Object.values(EN).flatMap((o) => Object.values(o)), eAt = sum(enhAll.map((o) => o.ok + o.fail)), eExp = sum(enhAll.map((o) => (o.ok + o.fail) * o.rate / 100))
lines.push('', `履歷（v1.0.5 起、一般玩家）：嘗試 ${eAt}、成功 ${sum(enhAll.map((o) => o.ok))}（設定期望 ${r1(eExp)}）、爆裝 ${sum(enhAll.map((o) => o.fail))}；強化過的玩家 ${J.enh_users}。經濟紀錄（全期間）：成功 ${ePrefix('enh_ok')}、失敗 ${ePrefix('enh_fail')}、金幣 ${r0(eSum('gold_out:enhance'))}、強化石 ${r0(eSum('stone_out:enhance'))}。`)
lines.push('', '爆裝（品質｜從）：' + Object.entries(J.enh_fail_q || {}).map(([k, v]) => `${QN[+k.split('|')[0]]}${k.split('|')[1]}×${v}`).join('、'))
const GE = J.gear_enh || {}, maxE = Math.max(0, ...Object.keys(GE).map((k) => +k.split('|')[1]))
lines.push('', tbl(['品質＼強化', ...Array.from({ length: maxE + 1 }, (_, i) => '+' + i)], [0, 1, 2, 3, 4].map((q) => [QN[q], ...Array.from({ length: maxE + 1 }, (_, e) => ((GE[`${q}|${e}|w`] || 0) + (GE[`${q}|${e}|a`] || 0)) || '')])))
const eqd = played.filter((p) => p.eq.length).map((p) => ({ n: p.name, w: p.eq.find((x) => x[2] === 1), avg: sum(p.eq.map((x) => x[1])) / p.eq.length, cnt: p.eq.length }))
lines.push('', tbl(['玩家（曾出征、有穿裝備）', '武器（品質+強化）', '穿戴件數', '穿戴平均強化'], eqd.sort((a, b) => b.avg - a.avg).map((x) => [x.n, x.w ? `${QN[x.w[0]]}+${x.w[1]}` : '—', x.cnt, r1(x.avg)])))
const hiE = (lv) => sum(Object.entries(GE).filter(([k]) => +k.split('|')[1] >= lv).map(([, v]) => v))
lines.push('', `高強化普及：+6 以上 ${hiE(6)} 件、+7 以上 ${hiE(7)}、+8 以上 ${hiE(8)}、+9 以上 ${hiE(9)}、+10 以上 ${hiE(10)}。`)

// ───── 六、消耗品與道具
h('## 六、消耗品與道具')
const ITEMS = [['紅色藥水', 'pot_r'], ['橙色藥水', 'pot_o'], ['白色藥水', 'pot_w'], ['強化石', 'stone'], ['勇者手記', 'jobbook'], ['回溯沙漏', 'jobreset'], ['金幣袋', 'purse'], ['大金幣袋', 'purse2'], ['初心者補給箱', 'nb_box']]
const holders = (k, ex = []) => pl.filter((p) => !p.empty && !ex.includes(p.name)).map((p) => +(p.st[k] || 0))
const potOut = (k) => eSum(`pot_use:${k}`), potIn = (k) => eSum(`pot_buy:${k}`) + eSum(`pot_got:${k}`)
lines.push(tbl(['道具', '全服存量（人）', '活躍 3 天：平均／中位數', '最大持有占比', '期間取得（主要來源）', '期間消耗（用途）', 'GM 信件發放（已領）', '未領信件'], ITEMS.map(([n, k]) => {
    const tot = (J.stack_total?.[k] || [0, 0]), a = act(72).filter((p) => !p.empty).map((p) => +(p.st[k] || 0)), mx = Math.max(0, ...holders(k))
    let src = '—', use = '—'
    if (k.startsWith('pot_')) { src = `商店 ${r0(eSum('pot_buy:' + k))}、精英掉落 ${r0(eSum('pot_got:' + k))}`; use = `戰鬥 ${r0(potOut(k))}` }
    if (k === 'stone') { src = `通關／精英 ${r0(eSum('stone_in'))}＋小瑪莉 ${r0(eSum('wheel_out:stone'))}＋舊版帶入 ${r0(eSum('legacy_in', 'stone'))}`; use = `強化 ${r0(eSum('stone_out:enhance'))}` }
    if (k === 'jobbook') { src = `小瑪莉 ${eSum('wheel_out:jobbook')}、回溯沙漏返還 ${eSum('jobbook_in:reset')}`; use = '使用量無紀錄' }
    if (k === 'jobreset') { src = 'GM 信件'; use = `使用 ${eSum('job_reset')}` }
    if (k === 'purse' || k === 'purse2') { src = `小瑪莉 ${eSum('wheel_out:' + k)}`; use = '使用後換金幣（gold_in:client）' }
    return [n, `${r0(tot[0])}（${tot[1]}）`, `${r1(sum(a) / (a.length || 1))}／${r1(pct(a, 0.5))}`, tot[0] ? pc(mx / tot[0]) : '—', src, use, r0((J.gm_mail_claimed || {})[k] || 0), r0((J.mail_pending?.items || {})['gm|' + k] || 0)]
})))
lines.push('', `鑽石：玩家持有 ${r0(sum(pl.map((p) => p.dia)))}（${pl.filter((p) => p.dia > 0).length} 人）、信件取得 ${r0(eSum('dia_in:mail'))}（GM 回收補償）、小瑪莉鑽石轉動花掉 ${r0(eSum('wheel_in:dia'))}。`)
const potBuyG = eSum('gold_out:potion'), potUseG = sum(['pot_r', 'pot_o', 'pot_w'].map((k) => potOut(k) * J.cfg.pot.buy[k])), potGotG = sum(['pot_r', 'pot_o', 'pot_w'].map((k) => eSum('pot_got:' + k) * J.cfg.pot.buy[k]))
lines.push('', `藥水（金幣換算）：購買 ${r0(potBuyG)}、戰鬥喝掉 ${r0(potUseG)}、精英掉落 ${r0(potGotG)}（掉落占用量 ${pc(potGotG / potUseG)}）。`)

// ───── 七、成長
h('## 七、玩家成長（曾出征的玩家）')
const grp = (p) => (p.wins >= 40 ? '高遊玩（40 場以上通關）' : p.wins >= 10 ? '一般（10–39）' : '新手（1–9 場或未通關）')
const G = {}; for (const p of played) (G[grp(p)] ||= []).push(p)
lines.push(tbl(['分組', '人數', 'JOB 最高（中位數）', '金幣中位數', '藍以上件數（中位數）', '紫以上件數（合計）', '穿戴平均強化（中位數）', '解鎖：困難／地獄（人）'], Object.entries(G).map(([g, ps]) => [g, ps.length, r1(pct(ps.map((p) => p.jobMax), 0.5)), r0(pct(ps.map((p) => p.gold), 0.5)),
    r1(pct(ps.map((p) => p.gearq[2] + p.gearq[3] + p.gearq[4]), 0.5)), sum(ps.map((p) => p.gearq[3] + p.gearq[4])), r1(pct(ps.map((p) => (p.eq.length ? sum(p.eq.map((x) => x[1])) / p.eq.length : 0)), 0.5)),
    `${ps.filter((p) => Object.keys(p.clears).some((k) => k.endsWith('@1'))).length}／${ps.filter((p) => Object.keys(p.clears).some((k) => k.endsWith('@2'))).length}`])))
lines.push('', tbl(['玩家', '帳號', '建立後（天）', 'JOB（各職業）', '通關', '金幣', '裝備 白/綠/藍/紫/紅', '最近 3 天 場次／小時／藥水'], played.sort((a, b) => b.wins - a.wins).map((p) => [p.name, p.guest ? '訪客' : 'Google', r1((AT - p.created) / 86400),
    Object.entries(p.job).filter(([, v]) => v > 1).map(([c, v]) => (CLS[c] || c) + v).join(' ') || '1', p.wins, r0(p.gold), p.gearq.slice(0, 5).join('/'), `${p.r3[0]}／${r1(p.r3[1] / 3600)}／${r0(p.r3[3])}`])))

// ───── 八之二、破碎精華・祝福強化石（v1.9.0；只算一般玩家的真實資產，Beta 測試工坊不在這裡）
if (J.bless) {
    const B = J.bless
    h('## 八之二、破碎精華・祝福強化石')
    lines.push(`開關：${JSON.stringify(B.on || {})}｜存量：精華 ${r0(J.stack_total?.shard?.[0] || 0)}（${J.stack_total?.shard?.[1] || 0} 人）、祝福強化石 ${r0(J.stack_total?.bstone?.[0] || 0)}（${J.stack_total?.bstone?.[1] || 0} 人）｜累計合成：${B.craft ? `${B.craft[0]} 次、${r0(B.craft[1])} 顆（精華 ${r0(B.craft[2])}、強化石 ${r0(B.craft[3])}、金幣 ${r0(B.craft[4])}）` : '0'}｜Beta 測試工坊紀錄 ${B.test || 0} 筆（不算進正式經濟）`)
    lines.push('', '爆裝（一般強化失敗）與產生的精華：', '', tbl(['品質', '碎掉前', '件數', '精華'], Object.entries(B.broke || {}).sort().map(([k, v]) => { const [q, e] = k.split('|'); return [QN[+q] || q, e, v[0], r0(v[1])] })))
    lines.push('', '強化（v1.9.0 流程）：', '', tbl(['模式', '結果', '次數', '強化石', '祝福強化石', '金幣'], Object.entries(B.enh || {}).sort().map(([k, v]) => { const [m, ok] = k.split('|'); return [m === 'b' ? '祝福' : '一般', ok === 'true' ? '成功' : '失敗', v[0], r0(v[1]), r0(v[2]), r0(v[3])] })))
}

// ───── 九、異常與資料品質
h('## 九、異常與資料品質')
lines.push(tbl(['種類', '風險', '狀態', '次數', '玩家', '最後'], (J.flags || []).map((f) => [f[0], f[1], f[2], f[3], f[4], f[7]])))
lines.push('', `重複資產識別碼（同帳號同 u，含信箱）：${J.dup_u ? JSON.stringify(J.dup_u) : '0'}｜沒有 u 的裝備：${J.no_u_gear}｜找不到任何履歷的裝備：${J.untraced_gear}｜GM 回收案件：${(J.recalls || []).map((r) => `#${r[0]} ${r[2]}（${r[1]}，${r[3]?.recalled} 件，補償鑽石 ${r[3]?.dia}）`).join('；') || '無'}`)
lines.push('', 'GM 信件批次（附件 × 收件人）：', '', tbl(['日期', '對象', '人數', '標題', '附件'], (J.gm_batches || []).map((b) => [b[0], b[1], b[2], b[3], b[4].map((x) => `${x.k}×${x.n}`).join('、')])))
lines.push('', `GM／測試帳號（另列，不進主要統計）：${Object.entries(J.econ_other || {}).filter(([k]) => /runs|gold_in|gold_out|pot_gold|stone/.test(k)).map(([k, v]) => k + ' ' + r0(v)).join('、')}；runs 3 天 GM 場次 ${JSON.stringify(J.runs_other || {})}。`)

fs.writeFileSync(path.join(OUT, `${DATE}-data.md`), lines.join('\n') + '\n')

// ───── 歷史指標（一次一列）
const hist = path.join(OUT, 'history.csv')
const tot = (list) => sum(list.map(([, m]) => eSum(m)))
const row = {
    date: DATE, at: J.at, build: BUILD, loot_v: J.cfg.v, econ_from: J.span.econ_from, econ_days: days.length,
    players: pl.length, played: played.length, active_24h: act(24).length, active_3d: act(72).length, active_7d: act(168).length,
    runs: eSum('runs'), clears: eSum('clears'), play_h: r1(eSum('secs') / 3600).replace(/,/g, ''),
    gold_stock: gT, gold_median: Math.round(pct(golds, 0.5)), gold_p90: Math.round(pct(golds, 0.9)), gold_top10_share: r2(sum(gs.slice(0, top10p)) / gT),
    gold_in: tot(SRC), gold_out: tot(SNK), gold_recovery: r2(tot(SNK) / tot(SRC)), gold_in_per_h: Math.round((eSum('gold_in:pickup') + eSum('gold_in:clear')) / (eSum('secs') / 3600)),
    pot_gold_share: r2(sum(dims.map((d) => dS('pot_gold', d))) / sum(dims.map((d) => dS('gold_in:pickup', d) + dS('gold_in:clear', d)))),
    stone_in: eSum('stone_in') + eSum('wheel_out:stone'), stone_out: eSum('stone_out:enhance') + eSum('stone_out:craft'), stone_craft: eSum('stone_out:craft'), shard_in: ePrefix('shard_in'), shard_stock: J.stack_total?.shard?.[0] || 0, bstone_stock: J.stack_total?.bstone?.[0] || 0, bstone_made: eSum('bstone_in:craft'), bstone_used: eSum('bstone_out:enhance'), stone_stock: J.stack_total?.stone?.[0] || 0,
    gear_q2_made: sum(NORMAL.map((ev) => ag(ev, 2))), gear_q3_made: sum(NORMAL.map((ev) => ag(ev, 3))), gear_q4_made: sum(NORMAL.map((ev) => ag(ev, 4))),
    gear_q2_exist: exist[2], gear_q3_exist: exist[3], gear_q4_exist: exist[4], enh_tries: eAt, enh_hi7: hiE(7),
    job_max: Math.max(...played.map((p) => p.jobMax)), job_median: pct(played.map((p) => p.jobMax), 0.5), jobxp_per_h: Math.round(eSum('jobxp') / (eSum('secs') / 3600)),
    flags_open: (J.flags || []).filter((f) => f[2] === 'open').length,
    gold_gm: tot(GMT.slice(0, 1)), gold_test: tot(GMT.slice(1)), gold_xfer: eSum('gold_out:stall_buy'), gold_mkt_sink: eSum('stall_fee') + eSum('gold_out:stall_rent') + eSum('gold_out:gm_stall'),
    def: 'v2' // v2（2026-12-08 起）：gold_in 只算產出，不含 GM 發放與測試補給；gold_out 含市集租金、手續費、GM 供應攤
}
const cols = Object.keys(row)
let rows = fs.existsSync(hist) ? fs.readFileSync(hist, 'utf8').trim().split('\n').slice(1).filter((l) => !l.startsWith(DATE + ',')) : []
rows.push(cols.map((c) => String(row[c]).replace(/,/g, '')).join(','))
fs.writeFileSync(hist, [cols.join(','), ...rows.sort()].join('\n') + '\n')
console.log(`wrote ${DATE}-data.md and history.csv (${rows.length} rows)`)
