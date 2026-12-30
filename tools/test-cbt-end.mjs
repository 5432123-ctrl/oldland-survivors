// 公開刪檔封測結束（T-CBT-END）：資格名單、防重領發放、重置範圍盤點、實際重置。node tools/test-cbt-end.mjs
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
let fails = 0; const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 600)); if (!c) fails++ }
const { db } = await boot({ sql: [rd('supabase/schema.sql'), rd('supabase/loot.sql')] })
const q = async (s, a) => (await db.query(s, a)).rows
const bad = async (s, a) => { try { await db.query(s, a); return null } catch (e) { return String(e.message) } }

// ── 一、歷史演練（2026-12-26～27 上線）：更新檔＝當時的 schema.sql（3a0eccf；函式與資料表都相同）。現在的升級與重置由 test-p0-upgrade.mjs 驗證
{
    const BASE = process.env.CBT_BASE || '8845e06', REL = '3a0eccf', was = (c) => execSync(`git show ${c}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
    const old = was(BASE), now = await boot({ sql: [was(REL), rd('supabase/loot.sql')] })
    const B = await boot({ sql: [old, rd('supabase/loot.sql')] }); await B.db.exec(rd('supabase/patch-fin.sql')); await B.db.exec(rd('supabase/patch-cbt-end.sql')); await B.db.exec(rd('supabase/patch-cbt-end.sql')); await B.db.exec(rd('supabase/patch-cbt-close.sql')) // T-CLOSE：封測自動關服（12-27）
    const defs = async (d) => Object.fromEntries((await d.query(`select p.oid::regprocedure::text n, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') d from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public'`)).rows.map((r) => [r.n, r.d]))
    const tabs = async (d) => JSON.stringify((await d.query(`select table_name t, column_name c, data_type d from information_schema.columns where table_schema = 'public' order by 1, ordinal_position`)).rows)
    const a = await defs(now.db), b = await defs(B.db), diff = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
    ok(diff.length === 0 && await tabs(now.db) === await tabs(B.db), '舊版＋更新檔（套兩次）＝當時的新版 schema.sql', diff.slice(0, 6))
}

// ── 二、重置範圍：每一張資料表都有歸類
const sc = (await q(`select public._season_scope() r`))[0].r
ok(sc.unknown.length === 0 && sc.gone.length === 0 && sc.both.length === 0, '所有資料表都歸類成清除或保留（新功能加表沒登記，這一項會失敗）', { unknown: sc.unknown, gone: sc.gone, both: sc.both })
const refU = (await q(`select c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'
    and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname in ('user_id', 'id') and a.atttypid = 'uuid'::regtype and (a.attname = 'user_id' or c.relname = 'profiles'))`)).map((r) => r.t)
const keptU = refU.filter((t) => sc.keep.includes(t))
ok(keptU.sort().join() === ['bug_reports', 'cbt_rec', 'cbt_roster', 'chat_bans', 'chat_keys', 'profiles', 'seen_day', 'terms_ok', 'voice_bans', 'voice_ids'].join(), '帶 user_id 而保留的表只有帳號識別、處分、登入紀錄、名單與條款同意紀錄', keptU)

// ── 三、資格名單
const U = {}; const mk = async (n, email, anon, role = 'player', banned = false) => {
    U[n] = (await q(`insert into auth.users (email, is_anonymous) values ($1, $2) returning id`, [email, anon]))[0].id
    await db.query(`insert into public.profiles (id, role, banned, name) values ($1, $2, $3, $4) on conflict (id) do update set role = excluded.role, banned = excluded.banned, name = excluded.name`, [U[n], role, banned, 'N' + n])
}
await mk('g', 'A@Example.com', false); await mk('gp', 'b@example.com', false); await mk('guest', null, true); await mk('guestp', null, true)
await mk('none', 'c@example.com', false); await mk('old', 'd@example.com', false); await mk('gm', 'gm@example.com', false, 'gm'); await mk('qa', 'qa@example.com', false, 'player', true)
const seen = (n, d) => db.query(`insert into public.seen_day (user_id, day, env) values ($1, $2, 'prod')`, [U[n], d])
for (const [n, d] of [['g', '2026-12-20'], ['g', '2026-12-21'], ['gp', '2026-12-22'], ['guest', '2026-12-22'], ['guestp', '2026-12-23'], ['old', '2026-12-01'], ['gm', '2026-12-22'], ['qa', '2026-12-22']]) await seen(n, d)
for (const [n, k] of [['gp', 'p_snow'], ['gp', 'p_ginger'], ['guestp', 'p_deer'], ['gm', 'p_star']]) await db.query(`insert into public.pets (user_id, env, k) values ($1, 'prod', $2)`, [U[n], k])
await db.query(`insert into public.pets (user_id, env, k) values ($1, 'beta', 'p_star')`, [U.g])
await db.query(`insert into public.xmas_acct (user_id, env, box, pts) values ($1, 'prod', 2, 500)`, [U.g])
ok(!!(await bad(`select public._season_reset('RESET EPOCH 1')`)), '名單還沒凍結就重置會被拒絕')
ok(!!(await bad(`select public._cbt_roster_freeze('2026-12-18', 'x')`)), '凍結：確認字串不對就拒絕')
const st = (await q(`select public._cbt_roster_freeze('2026-12-18', 'FREEZE CBT') r`))[0].r
ok(st.rows === 6 && st.a_ok === 2 && st.b_ok === 2 && +st.b_pets === 2 && +st.b_boxes === 2 && st.guests === 2 && st.guest_pets === 1 && st.skipped === 2 && st.dup_email === 0, '凍結的統計（不含信箱）', st)
const row = async (n) => (await q(`select * from public.cbt_roster where user_id = $1`, [U[n]]))[0]
const g = await row('g')
ok(g.email === 'a@example.com' && g.google && g.days === 2 && g.boxes === 2 && g.pets.length === 0 && g.skip === null, 'Google 帳號：信箱小寫、登入天數、沒開的箱子；Beta 的寵物不算')
ok((await row('gp')).pets.join() === 'p_ginger,p_snow', '擁有的聖誕寵物')
ok((await row('guestp')).email === null && !(await row('guestp')).google, '訪客照實記下，但沒有資格')
ok((await row('gm')).skip === 'role' && (await row('qa')).skip === 'banned', 'GM／測試帳號、停權（自動化測試）帳號標記為不發放')
ok(!(await row('none')) && !(await row('old')), '封測期間沒登入、也沒有寵物的帳號不進名單')
await db.query(`update public.cbt_roster set skip = 'manual' where user_id = $1`, [U.guest]); await db.query(`select public._cbt_roster_freeze('2026-12-18', 'FREEZE CBT')`)
ok((await row('guest')).skip === 'manual', '重跑凍結保留人工排除')

// ── 四、重置：清除所有遊戲資料，保留帳號、名單、登入紀錄
await db.query(`insert into public.saves (user_id, data, rev) values ($1, '{"gold":5}', 1)`, [U.g])
await db.query(`insert into public.soul_bank (user_id, form, n, env) values ($1, 'x', 1, 'prod')`, [U.g]).catch(() => {})
await db.query(`insert into public.friends (env, user_id, fid) values ('prod', $1, $2)`, [U.g, U.gp]).catch(() => {})
ok(!!(await bad(`select public._season_reset('RESET EPOCH 9')`)), '重置：確認字串不對就拒絕')
const rs = (await q(`select public._season_reset('RESET EPOCH 1') r`))[0].r
ok(rs.ok && rs.to === 2 && Object.keys(rs.left).length === 0 && rs.counts.pets >= 4 && rs.counts.xmas_acct >= 1, '重置完成、沒有殘留、備份有筆數', rs)
const left = []; for (const t of sc.wipe) if ((await q(`select count(*)::int c from public."${t}"`))[0].c) left.push(t)
ok(left.length === 0, '所有「清除」的表都是空的', left)
const k = (await q(`select (select count(*)::int from auth.users) u, (select count(*)::int from public.profiles) p, (select count(*)::int from public.profiles where name is not null) nm,
    (select count(*)::int from public.cbt_roster) r, (select count(*)::int from public.seen_day) s, (select count(*)::int from backup.season_snapshot where tbl = 'pets') bp,
    (select role from public.profiles where id = $1) gm`, [U.gm]))[0]
ok(k.u === 8 && k.p === 8 && k.nm === 0 && k.r === 6 && k.s === 8 && k.bp === 5 && k.gm === 'gm', '帳號、身分、名單、登入紀錄都在；角色名稱清空；清除的資料在備份裡', k)

// ── 五、發放與防重領（重置之後；模擬正式服換資料庫：同一個信箱、不同的 user id）
const n2 = (await q(`insert into auth.users (email, is_anonymous) values ('B@example.com', false) returning id`))[0].id
await db.query(`update public.game_config set v = v - 'pack' where k = 'cbt'`)
let r = (await q(`select public._cbt_grant($1, 'prod') r`, [n2]))[0].r
ok(r.ok && !r.a && r.a_wait && r.pets.join() === 'p_ginger,p_snow' && r.boxes === 0, '限定寵物禮包還沒設定：只補發聖誕寵物，A 留待之後', r)
await db.query(`insert into public.game_config (k, v) values ('cbt', '{"pack":["cp_dog","cp_nope"]}') on conflict (k) do update set v = excluded.v`)
r = (await q(`select public._cbt_grant($1, 'prod') r`, [n2]))[0].r; ok(!r.a && r.a_wait, '寵物代碼不在寵物設定裡（還沒上線或打錯）：不發、不標記', r)
await db.query(`update public.game_config set v = '{"pack":["cp_dog","cp_cat"]}' where k = 'cbt'`)
r = (await q(`select public._cbt_grant($1, 'prod') r`, [n2]))[0].r
ok(r.a && r.pets.length === 0, '設定後補發 A；B 不會再發', r)
r = (await q(`select public._cbt_grant($1, 'prod') r`, [n2]))[0].r
ok(!r.a && !r.a_wait && r.pets.length === 0 && r.boxes === 0, '第三次呼叫什麼都不發', r)
ok((await q(`select string_agg(k, ',' order by k) s from public.pets where user_id = $1`, [n2]))[0].s === 'p_ginger,p_snow' && (await q(`select count(*)::int c from public.cbt_packs where user_id = $1 and k is null`, [n2]))[0].c === 1, '聖誕寵物各一隻、限定寵物禮包一份')
r = (await q(`select public._cbt_grant($1, 'prod') r`, [U.g]))[0].r
ok(r.a && r.boxes === 2 && (await q(`select box, pts from public.xmas_acct where user_id = $1`, [U.g]))[0].box === 2, '沒開的寵物箱補回（聖誕點數不補）', r)
ok((await q(`select pts from public.xmas_acct where user_id = $1`, [U.g]))[0].pts === 0, '聖誕點數是 0')
for (const n of ['gm', 'qa']) { r = (await q(`select public._cbt_grant($1, 'prod') r`, [U[n]]))[0].r; ok(r.ok && !r.a && !r.a_wait && r.pets.length === 0, `不發放：${n}`, r) }
r = (await q(`select public._cbt_grant($1, 'prod') r`, [U.guestp]))[0].r; ok(!r.ok && r.reason === 'guest', '訪客沒有資格', r)
r = (await q(`select public._cbt_grant($1, 'prod') r`, [U.none]))[0].r; ok(r.ok && !r.a && r.pets.length === 0, '沒參加封測的 Google 帳號什麼都沒有')
ok(!!(await bad(`select public._cbt_roster_freeze('2026-12-18', 'FREEZE CBT')`)), '開始發放後不能再凍結')
const s2 = (await q(`select public._cbt_roster_stat() r`))[0].r; ok(s2.a_sent === 2 && s2.b_sent === 2, '發放統計', s2)
const acl = (await q(`select has_table_privilege('authenticated', 'public.cbt_roster', 'select') a, has_table_privilege('anon', 'public.cbt_roster', 'select') b,
    (select count(*)::int from pg_proc p join pg_namespace s on s.oid = p.pronamespace, unnest(array['anon', 'authenticated', 'public']) ro where s.nspname = 'public' and p.proname in ('_cbt_roster_freeze', '_cbt_roster_stat', '_cbt_grant', '_season_scope', '_season_backup', '_season_reset') and ro <> 'public' and has_function_privilege(ro, p.oid, 'execute')) f`))[0]
ok(!acl.a && !acl.b && acl.f === 0, '用戶端角色讀不到名單、不能執行任何一個後台函式', acl)
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
