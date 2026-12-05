// 把 src/loot.js 的掉落設定（CFG）寫成 supabase/loot.sql，給伺服器的 run_* 函式與存檔檢查使用。
//   node tools/gen-loot-sql.mjs
// 改了掉落表、新增裝備或調整賣價之後重跑一次，再把 supabase/loot.sql 貼到 Supabase 的 SQL Editor 執行（要先執行過 schema.sql）。
import fs from 'node:fs'
import '../src/loot.js'
const L = globalThis.OL_LOOT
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
        sk.forEach((k, idx) => { N[k] = [1, idx < 3 ? 0 : 1]; N[k + '_m'] = [5, 1]; N[k + '_a'] = [3, 1]; N[k + '_b'] = [3, 1]; N[k + '_x'] = [1, 3] })
        const pi = part.indexOf('pas: [')
        for (const m of part.slice(pi).matchAll(/\['(\w+)', '[^']*', '[^']*', (\d+), (\d+), (\d)/g)) N[m[1]] = [+m[2], +m[3]]
        if (sk.length !== 6 || pi < 0 || Object.keys(N).length < 31) throw new Error('JT 解析異常：' + cls)
    })
    if (Object.keys(out).length < 2) throw new Error('JT 解析異常')
    return out
}
L.CFG.job.nodes = jobNodes()
const gear = Object.keys(L.GEAR).map((k) => `(${q(k)}, ${q(L.GEAR[k].slot === 'weapon' ? 'weapon' : 'armor')})`)
const sql = `-- 由 tools/gen-loot-sql.mjs 從 src/loot.js 產生，請勿手動修改。（掉落表版本 ${L.CFG.v}）
-- 內容：掉落表、轉盤、結算與存檔檢查用的設定（game_config.loot），以及可以強化的裝備清單（enh_items）。
insert into public.game_config (k, v) values ('loot', ${q(JSON.stringify(L.CFG))}::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
insert into public.enh_items (k, kind) values
    ${gear.join(',\n    ')}
    on conflict (k) do update set kind = excluded.kind;
-- 存檔裡還沒開放品質的裝備（qmax 以上，目前是金裝）換成金幣（見 schema.sql 的 _qlock）
select public._qlock() as qlock_saves;
`
fs.writeFileSync(new URL('../supabase/loot.sql', import.meta.url), sql)
console.log('supabase/loot.sql：' + Object.keys(L.GEAR).length + ' 件裝備，' + Object.keys(L.CFG.job.nodes).join('/') + ' 技能樹，' + Object.keys(L.CFG.dg).length + ' 個副本，' + sql.length + ' bytes')
