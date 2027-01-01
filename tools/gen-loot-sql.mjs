// 把 src/loot.js 的掉落設定（CFG）寫成 supabase/loot.sql，給伺服器的 run_* 函式與存檔檢查使用。
//   node tools/gen-loot-sql.mjs            → supabase/loot.sql（game_config 'loot'：一般玩家用的正式設定）
//   node tools/gen-loot-sql.mjs --beta     → supabase/loot-beta.sql（game_config 'loot_beta'：只有測試玩家／GM 用，見 schema.sql 的 _cfg）
//   測試期間只產生並執行 --beta；使用者確認公開時才產生 loot.sql（同時刪掉 loot_beta），一般玩家才會換到新的設定。
// 改了掉落表、新增裝備或調整賣價之後重跑一次，再把 supabase/loot.sql 貼到 Supabase 的 SQL Editor 執行（要先執行過 schema.sql）。
import fs from 'node:fs'
import '../src/loot.js'
const L = globalThis.OL_LOOT
// 各章節副本的品質範圍（CFG.qr，2026-12-21 使用者確立）：伺服器擲骰只讀設定，所以設定本身有超出範圍的品質就不產生
{ const bad = L.qrBad(); if (bad.length) throw new Error('掉落品質超出 CFG.qr 範圍：' + bad.join('、')) }
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'"
// JOB 技能樹的節點花費（伺服器檢查「花掉的技能點 ≤ 等級可得的點數」用）：從 src/game.js 的 JT 讀出各職業的技能與被動，
// 規則和 game.js 的 NODES 相同：前 3 招技能 0 點、其他技能 1 點；精通 1 點×5 級；分支 a／b 1 點×3 級；奧義 3 點；被動照 pas 表。
// 輸出 { 職業: { 節點: [最高等級, 每級點數] } }。tools/test-job.mjs 會在瀏覽器裡和 NODES 逐一比對。
function jobNodes() {
    const src = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8')
    const i = src.indexOf('const JT = {'), j = src.indexOf('\nconst NODES = {}', i)
    if (i < 0 || j < 0) throw new Error('game.js 裡找不到 JT／NODES')
    const body = src.slice(i, j).replace(/\r/g, ''), out = {}
    const re = /\n {4}(\w+): \{\n {8}skills: \[([^\]]+)\]/g
    const heads = [...body.matchAll(re)]
    heads.forEach((h, n) => {
        const cls = h[1], part = body.slice(h.index, n + 1 < heads.length ? heads[n + 1].index : body.length)
        const sk = h[2].split(',').map((x) => x.trim().replace(/'/g, ''))
        const N = (out[cls] = {})
        const fm = part.match(/\n {8}free: (\d+)/), free = fm ? +fm[1] : 3 // 二轉：free = 一開始就會的招數
        sk.forEach((k, idx) => { N[k] = [1, idx < free ? 0 : 1]; N[k + '_m'] = [5, 1]; N[k + '_a'] = [3, 1]; N[k + '_b'] = [3, 1]; N[k + '_x'] = [1, 3] })
        const pi = part.indexOf('pas: [')
        for (const m of part.slice(pi).matchAll(/\['(\w+)', '[^']*', '[^']*', (\d+), (\d+), (\d)/g)) N[m[1]] = [+m[2], +m[3]]
        if (sk.length !== (fm ? 4 : 6) || pi < 0 || Object.keys(N).length < (fm ? 26 : 31)) throw new Error('JT 解析異常：' + cls)
    })
    if (Object.keys(out).length < 2) throw new Error('JT 解析異常')
    // 二轉：技能樹資料在 src/jobadv.js，節點規則多了等級門檻、互斥、前置（伺服器的 _job_tree_ok 逐項檢查）
    new Function(fs.readFileSync(new URL('../src/jobadv.js', import.meta.url), 'utf8'))()
    for (const cls in globalThis.OL_JOBADV.T) out[cls] = globalThis.OL_JOBADV.rules(cls)
    return out
}
L.CFG.job.nodes = jobNodes()
// 二轉技能樹的版本（job.tv）：樹改版時用戶端會把舊配點全部退回一次，伺服器 _job_guard 只在版本真的換了的那一次放行（平常退點只能由 job_reset 做）
L.CFG.job.tv = Object.fromEntries(Object.entries(globalThis.OL_JOBADV.T).map(([k, t]) => [k, t.tv ?? (t.adv && t.adv.tv)]).filter((x) => x[1] != null))
if (Object.keys(L.CFG.job.tv).length !== Object.keys(globalThis.OL_JOBADV.T).length) throw new Error('二轉技能樹缺少版本 tv')
// 二轉（job.adv）：job.base = { 二轉職業: 一轉職業 } 兩份設定都有（只用來判斷裝備穿戴）；
//   測試中（job.advTest）時，adv 與二轉的節點表只寫進測試設定（--beta）——正式設定沒有，伺服器就不承認一般玩家的二轉
const ADV = L.CFG.job.adv || {}, ADV_TEST = !!L.CFG.job.advTest
L.CFG.job.base = Object.fromEntries(Object.keys(ADV).map((k) => [k, ADV[k].base]))
for (const k in ADV) if (!L.CFG.job.nodes[k]) throw new Error('二轉職業沒有技能樹：' + k)
// 測試中的章節（CFG.kn 第三章、CFG.fn 第四章，同一套規則；dg＝副本 id）：test 時只寫進測試設定
const TCH = [['castle', L.CFG.kn], ['forge', L.CFG.fn]].filter(([, c]) => c).map(([dg, c]) => ({ dg: c.dg || dg, k: c.k, tf: c.tf, test: !!c.test }))
const gear = Object.keys(L.GEAR).filter((k) => !L.GEAR[k].noEnh && !(!process.argv.includes('--beta') && TCH.some((c) => c.test && c.k.includes(k)))).map((k) => `(${q(k)}, ${q(L.GEAR[k].slot === 'weapon' ? 'weapon' : 'armor')})`)
const BETA = process.argv.includes('--beta'), KEY = BETA ? 'loot_beta' : 'loot', OUT = BETA ? 'loot-beta.sql' : 'loot.sql'
// v1.13.0：Beta 測試中的新裝備（CFG.gn.k）在測試設定裡賣價 0——不能賣給商人、不能擺攤（stall_open 只收 sell > 0 的裝備），
//   一般強化碎裂也不產生破碎精華（enhance_bless）。測試資產不換成真的金幣或材料、不流到一般玩家；正式設定（loot.sql）照常有賣價。
// 魂魄的經驗加成（tf.xp／tf.jx，2026-12-13 Beta）：測試中（tf.xpTest）只寫進測試設定——正式設定沒有 jx，伺服器 _job_run 就不加 JOB 經驗
const TFX_TEST = !!(L.CFG.tf && L.CFG.tf.xpTest)
// 第三章〈失落的王城〉（2026-12-13 Beta，CFG.kn）：測試中（kn.test）只寫進測試設定，而且測試設定裡王城裝備賣價 0（和 v1.13.0 的 gn.test 同一個做法）；
//   正式設定拿掉 dg.castle、王城裝備（items／shop.sell）、新魂魄（tf.forms）與副本專屬小王的魂魄——一般玩家的伺服器規則完全不變
//   第四章〈凜冬熔爐〉（2026-12-22 Beta，CFG.fn）照同一套規則（dg.forge、f_ 裝備、凜冬熔爐的魂魄；含新魂魄的收藏組合也一起拿掉）
const CFGOUT = (BETA && L.CFG.gn && L.CFG.gn.test) || (!BETA && ADV_TEST) || (!BETA && TFX_TEST) || TCH.length ? JSON.parse(JSON.stringify(L.CFG)) : L.CFG
delete CFGOUT.kn; delete CFGOUT.fn
for (const C of TCH) {
    if (!C.test) continue
    if (BETA) { for (const k of C.k) { CFGOUT.items[k].sell = 0; CFGOUT.shop.sell[k] = 0 } continue }
    delete CFGOUT.dg[C.dg]; for (const k of C.k) { delete CFGOUT.items[k]; delete CFGOUT.shop.sell[k] }
    for (const f of C.tf) { delete CFGOUT.tf.forms[f]; delete CFGOUT.items['tc_' + f]; delete CFGOUT.stack['tc_' + f] }
    for (const id in CFGOUT.tf.sets) if (CFGOUT.tf.sets[id].f.some((f) => C.tf.includes(f))) delete CFGOUT.tf.sets[id]
}
if (!BETA && ADV_TEST) { for (const k in ADV) delete CFGOUT.job.nodes[k]; delete CFGOUT.job.adv }
if (!BETA && TFX_TEST) { delete CFGOUT.tf.xp; delete CFGOUT.tf.jx }
delete CFGOUT.job.advTest
// 強化表（CFG.enh）另外寫進 game_config 'enh'（schema.sql 的 _enh_tab 只讀它），兩份產出都寫同一份；掉落設定裡不重複放
const ENH = L.CFG.enh; delete CFGOUT.enh
for (const k of ['w', 'a', 'st', 'g']) if (!Array.isArray(ENH[k]) || ENH[k].length !== 15 || ENH[k].some((x) => !(Number.isInteger(x) && x > 0))) throw new Error('CFG.enh.' + k + ' 要有 15 個正整數')
// 章節 JOB 倍率測試中（dg.<副本>.jm0，2026-12-13 Beta）：正式設定用 jm0（目前公開的值）、測試設定用 jm；兩份設定都不帶 jm0
for (const id in CFGOUT.dg) { const d = CFGOUT.dg[id]; if (d && d.jm0 != null) { if (!BETA) d.jm = d.jm0; delete d.jm0 } }
// 副本收益測試中（dg.<副本>.p0，2026-12-22 T-BOSS：第三、四章金幣）：p0 放「正式設定目前公開的值」（例：{ clear: [...] }）——正式設定套回 p0、測試設定用新的值；兩份設定都不帶 p0
for (const id in CFGOUT.dg) { const d = CFGOUT.dg[id]; if (d && d.p0) { if (!BETA) Object.assign(d, d.p0); delete d.p0 } }
if (CFGOUT.tf) delete CFGOUT.tf.xpTest
if (BETA && L.CFG.gn && L.CFG.gn.test) for (const k of L.CFG.gn.k) { CFGOUT.items[k].sell = 0; CFGOUT.shop.sell[k] = 0 }
const sql = `-- 由 tools/gen-loot-sql.mjs${BETA ? ' --beta' : ''} 從 src/loot.js 產生，請勿手動修改。（掉落表版本 ${L.CFG.v}）
-- 內容：掉落表、結算與存檔檢查用的設定（game_config.${KEY}${BETA ? '：只有測試玩家／GM 使用，一般玩家仍用 loot' : ''}）、強化表（game_config.enh），以及可以強化的裝備清單（enh_items）。
insert into public.game_config (k, v) values ('${KEY}', ${q(JSON.stringify(CFGOUT))}::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
insert into public.game_config (k, v) values ('enh', ${q(JSON.stringify(ENH))}::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
${BETA ? '' : "delete from public.game_config where k = 'loot_beta'; -- 正式公開：測試設定併入正式設定\n"}insert into public.enh_items (k, kind) values
    ${gear.join(',\n    ')}
    on conflict (k) do update set kind = excluded.kind;
-- 存檔裡還沒開放品質的裝備（qmax 以上，目前是金裝）換成金幣（見 schema.sql 的 _qlock）
select public._qlock() as qlock_saves;
`
fs.writeFileSync(new URL('../supabase/' + OUT, import.meta.url), sql)
console.log('supabase/' + OUT + '：' + Object.keys(L.GEAR).length + ' 件裝備，' + Object.keys(L.CFG.job.nodes).join('/') + ' 技能樹，' + Object.keys(L.CFG.dg).length + ' 個副本，' + sql.length + ' bytes')
