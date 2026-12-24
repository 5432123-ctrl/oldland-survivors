// 巫妖王最短通關時間 120 → 75 與誤判異常結案（PGlite）：node tools/test-raid2-tmin.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, user } = await boot(); let bad = 0
const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, c || x === undefined ? '' : JSON.stringify(x)) }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const sql = fs.readFileSync('supabase/config-raid2-tmin.sql', 'utf8').replace(/\r/g, ''), back = fs.readFileSync('supabase/config-raid2-tmin-rollback.sql', 'utf8').replace(/\r/g, '')
const tm = async () => (await one(`select (v->'boss'->'lichlord'->>'tmin')::int t, (v->'boss'->'gobking'->>'tmin')::int g from public.game_config where k='raid'`))
ok((await tm()).t === 75, 'schema 的預設已是 75'); await db.exec(back); ok((await tm()).t === 120, '還原檔回到 120')
const u = await user('tm@example.com'); await db.query(`insert into public.profiles (id) values ($1) on conflict do nothing`, [u])
const cols = (await db.query(`select column_name c from information_schema.columns where table_schema='public' and table_name='raid_rooms' and is_nullable='NO' and column_default is null`)).rows.map((r) => r.c); console.log('必填欄位', cols.join(','))
const val = { env: 'prod', boss: 'lichlord', owner: u, code: 'X', lead: u, leader: u, host: u }
const room = async (boss, res) => { const f = [...new Set([...cols.filter((c) => c !== 'id'), 'boss', 'env', 'state', 'result', 'started_at'])], v = f.map((c) => c === 'boss' ? boss : c === 'state' ? 'done' : c === 'result' ? res : c === 'started_at' ? new Date() : val[c] ?? 'x' + Math.random().toString(36).slice(2, 7)); const r = await one(`insert into public.raid_rooms (${f}) values (${f.map((_, i) => '$' + (i + 1))}) returning id`, v); return r.id }
const flag = (rm, el, kind = 'raid_early') => db.query(`insert into public.asset_flags (user_id, kind, sev, dkey, detail, n) values ($1,$2,2,$3,$4,13)`, [u, kind, rm, JSON.stringify({ el })])
const a = await room('lichlord', 'win'), b = await room('gobking', 'win'), c = await room('lichlord', 'fail'), d = await room('lichlord', 'win')
await flag(a, 119.1); await flag(b, 60); await flag(c, 100); await flag(d, 40); await flag(a, 119, 'raid_minority')
await db.exec(sql); await db.exec(sql)
const t = await tm(); ok(t.t === 75 && t.g === 75, '門檻 75；哥布林王不動', t)
const st = Object.fromEntries((await db.query(`select dkey||kind k, state, n, note from public.asset_flags`)).rows.map((r) => [r.k, r]))
ok(st[a + 'raid_early'].state === 'ok' && st[a + 'raid_early'].n === 13 && st[a + 'raid_early'].note, '誤判結案，次數保留', st)
ok([b + 'raid_early', c + 'raid_early', d + 'raid_early', a + 'raid_minority'].every((k) => st[k].state === 'open'), '其他異常（哥布林王、失敗場、低於 75 秒、其他種類）不動', st)
ok(+(await one(`select count(*) c from public.audit_log where action='flag_set' and detail->>'by'='config-raid2-tmin.sql'`)).c === 1, '稽核一筆，重跑不重複')
console.log(bad ? `✗ ${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0)
