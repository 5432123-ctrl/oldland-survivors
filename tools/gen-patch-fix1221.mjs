// 產生 supabase/patch-fix1221.sql 與 patch-fix1221-rollback.sql（2026-12-21 修正：章節掉落品質範圍、團本掉落廣播來源）。
//   node tools/gen-patch-fix1221.mjs
// 內容：
//   1. game_config 'loot' 只換四個欄位：pe（困難精英不掉白裝）、dg.castle.pk／pl／board（第三章回到 普通 白～藍、困難 綠～紫、地獄 藍～紅）、qr（品質範圍設定）。
//      不整份重跑 loot.sql（那會順便跑 _qlock 掃全部存檔）；其他設定、機率、物品池都不動。值直接取自 src/loot.js，不手打。
//   2. raid_end：從 supabase/schema.sql 的 @raidend-begin／@raidend-end 區段取出（世界廣播改寫團本首領 rb，不再寫借用的 dg／df）。
// 還原檔的舊值取自 git HEAD 的 src/loot.js 對應的 loot.sql（generator 產生前的版本存在 git），所以要在 commit 這次修改之前產生。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const git = (f) => execSync(`git show ${process.env.FIX1221_BASE || 'c4a0189'}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
const cfgOf = (sql) => { const m = sql.match(/insert into public\.game_config \(k, v\) values \('loot', '([\s\S]*?)'::jsonb\)/); if (!m) throw new Error('找不到 loot 設定'); return JSON.parse(m[1].replace(/''/g, "'")) }
const NEW = cfgOf(rd('supabase/loot.sql')), OLD = cfgOf(git('supabase/loot.sql'))
if (NEW.v !== OLD.v) throw new Error('掉落表版本不同，請改用完整的 loot.sql')
const fnOf = (sql) => { const a = sql.indexOf('-- @raidend-begin'), b = sql.indexOf('-- @raidend-end'); if (a < 0 || b < a) throw new Error('找不到 raid_end 區段'); return sql.slice(a, b + '-- @raidend-end'.length) }
const fnNew = fnOf(rd('supabase/schema.sql')), fnOld = fnOf(git('supabase/schema.sql'))
if (fnNew === fnOld) throw new Error('raid_end 沒有變化')
const lit = (x) => `'${JSON.stringify(x).replace(/'/g, "''")}'::jsonb`
const set = (C) => `update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(jsonb_set(v,
    '{pe}', ${lit(C.pe)}),
    '{dg,castle,pk}', ${lit(C.dg.castle.pk)}),
    '{dg,castle,pl}', ${lit(C.dg.castle.pl)}),
    '{dg,castle,board}', ${lit(C.dg.castle.board)})${C.qr ? `
  || jsonb_build_object('qr', ${lit(C.qr)})` : ` - 'qr'`}
where k = 'loot' and (v->>'v')::int = ${C.v};`
const head = (t) => `-- ${t}
-- 由 tools/gen-patch-fix1221.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 只動 game_config 'loot' 的 pe、dg.castle.pk／pl／board、qr 四個欄位，與 raid_end 函式；不動玩家存檔、裝備、機率以外的設定。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg、公開測試服 hgtxlzpjnnsxakbiwycr（兩個都要）。掉落表版本 ${NEW.v}。
`
const out = (f, s) => { fs.writeFileSync(new URL('supabase/' + f, root), s); console.log(`supabase/${f}：${s.length} bytes`) }
out('patch-fix1221.sql', head('2026-12-21 修正：各章節掉落品質範圍（普通 白～藍、困難 綠～紫、地獄 藍～紅）＋團本掉落廣播顯示團本名稱') + `
begin;
-- 1. 掉落品質範圍：困難精英不掉白裝；第三章王城回到和其他章節相同的範圍（範圍內的機率不變，超出範圍的品質歸零）；qr 記錄範圍（generator 會擋下違規的表）
${set(NEW)}

-- 2. 團本結算的世界廣播：來源寫團本首領（rb），不再寫借用的掉落池（哥布林之夜・地獄）
${fnNew}
commit;
`)
out('patch-fix1221-rollback.sql', head('還原 patch-fix1221.sql：掉落表回到修正前、raid_end 回到修正前（新版用戶端仍看得懂舊的廣播格式）') + `
begin;
${set(OLD)}

${fnOld}
commit;
`)
