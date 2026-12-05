// 把 src/loot.js 的掉落設定（CFG）寫成 supabase/loot.sql，給伺服器的 run_* 函式與存檔檢查使用。
//   node tools/gen-loot-sql.mjs
// 改了掉落表、新增裝備或調整賣價之後重跑一次，再把 supabase/loot.sql 貼到 Supabase 的 SQL Editor 執行（要先執行過 schema.sql）。
import fs from 'node:fs'
import '../src/loot.js'
const L = globalThis.OL_LOOT
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'"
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
console.log('supabase/loot.sql：' + Object.keys(L.GEAR).length + ' 件裝備，' + Object.keys(L.CFG.dg).length + ' 個副本，' + sql.length + ' bytes')
