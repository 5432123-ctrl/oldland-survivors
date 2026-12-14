// 資料庫權限邊界稽核（PGlite；模擬 Supabase 的預設權限：public schema 的新函式／新表自動授權給 anon、authenticated）
//   node tools/audit-privs.mjs            → 列出開放給 anon／authenticated 的函式與表，標出可疑項目
//   node tools/audit-privs.mjs --check    → 有可疑項目就以失敗結束（回歸測試用）
// 為什麼要模擬預設權限：真正的 Supabase 在 public schema 建立的函式會「明確」授權給 anon／authenticated（不只 PUBLIC），
// 所以只 revoke from public 不夠；PostgREST 也不會擋底線開頭的函式名稱（pg-mock 的 rpc() 會擋，正式服不會）。
import fs from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
const db = new PGlite()
await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
    create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`)
for (const f of ['../supabase/schema.sql', '../supabase/loot.sql']) await db.exec(read(f))
const fns = (await db.query(`
    select p.proname as name, pg_get_function_identity_arguments(p.oid) as args, p.prosecdef as definer,
           has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth,
           p.prosrc as src, coalesce(array_to_string(p.proconfig, ','), '') as cfg
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows
const tabs = (await db.query(`
    select c.relname as name, c.relrowsecurity as rls,
           has_table_privilege('anon', c.oid, 'select') as a_sel, has_table_privilege('authenticated', c.oid, 'select') as u_sel,
           has_table_privilege('anon', c.oid, 'insert,update,delete') as a_w, has_table_privilege('authenticated', c.oid, 'insert,update,delete') as u_w,
           (select count(*) from pg_policy pl where pl.polrelid = c.oid) as pols
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p','v','m') order by 1`)).rows
const open = fns.filter((f) => f.anon || f.auth)
const flags = []
for (const f of open) {
    const why = []
    if (f.name.startsWith('_')) why.push('內部函式（_開頭）對外開放')
    if (f.definer && !/search_path/.test(f.cfg)) why.push('security definer 沒有固定 search_path')
    if (f.definer && !/auth\.uid\(\)|is_gm\(\)|_gm_ok|is_ops/.test(f.src) && !/^(restart_state|maint_state|ops_state|rank_get|dg_fast_get|news_)/.test(f.name)) why.push('definer 但函式內沒有 auth.uid()／is_gm()')
    if (f.anon && f.definer && /auth\.uid\(\)/.test(f.src) === false) why.push('anon 可呼叫')
    if (why.length) flags.push({ fn: `${f.name}(${f.args})`, anon: f.anon, auth: f.auth, definer: f.definer, why })
}
const tflags = tabs.filter((t) => (t.a_sel || t.u_sel || t.a_w || t.u_w) && (!t.rls || t.a_w || t.u_w)).map((t) => ({ ...t }))
const trls = tabs.filter((t) => !t.rls)
console.log(`函式 ${fns.length}，對外開放 ${open.length}（anon ${open.filter((f) => f.anon).length}）`)
console.log(`表 ${tabs.length}，沒開 RLS ${trls.length}：${trls.map((t) => t.name).join(', ') || '—'}`)
console.log(`\n可疑的表（有權限且沒有 RLS，或有寫入權限）：${tflags.length}`)
for (const t of tflags) console.log(`  ${t.name}  rls=${t.rls} anonSel=${t.a_sel} authSel=${t.u_sel} anonW=${t.a_w} authW=${t.u_w} policies=${t.pols}`)
console.log(`\n可疑的函式：${flags.length}`)
for (const f of flags) console.log(`  ${f.fn}  anon=${f.anon} auth=${f.auth} definer=${f.definer}  ${f.why.join('；')}`)
if (process.argv.includes('--list')) for (const f of open) console.log(`OPEN ${f.anon ? 'A' : '-'}${f.auth ? 'U' : '-'} ${f.definer ? 'D' : 'I'} ${f.name}(${f.args})`)
if (process.argv.includes('--check')) process.exit(flags.length || tflags.length ? 1 : 0)
