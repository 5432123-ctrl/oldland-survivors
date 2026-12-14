-- 還原 patch-social.sql：移除聊天金鑰、文字禁言、文字檢舉欄位與戰報函式；voice_report／gm_voice_list 換回之前的版本。
-- 注意：文字聊天的檢舉紀錄（voice_reports.src = chat）與文字禁言名單會一起刪除（GM 操作的 audit_log 保留）；語音檢舉不受影響。
-- 已經寫入世界廣播的戰報（world_bc kind = run）是短期顯示資料，3 天後自動清掉。
-- 還原後，新版用戶端拿不到聊天金鑰：聊天送不出去、也看不到別人的訊息——要同時把用戶端換回之前的版本。
begin;
drop function if exists public.run_bc(uuid);
drop function if exists public.gm_chat_ban(uuid, integer, text);
drop function if exists public.chat_report(text, text, text, jsonb);
drop function if exists public.chat_words();
drop function if exists public.chat_who(jsonb);
drop function if exists public.chat_key(text, text);
drop function if exists public._chat_pub_ok(text);
drop function if exists public._chat_ban(uuid);
drop function if exists public._chat_env();
drop table if exists public.chat_keys;
drop table if exists public.chat_bans;
delete from public.voice_reports r where r.src = 'chat';
alter table public.voice_reports drop constraint if exists voice_reports_src_chk;
alter table public.voice_reports drop column if exists ev;
alter table public.voice_reports drop column if exists src;
delete from public.game_config g where g.k = 'chat';

create or replace function public.voice_report(p_vid text, p_reason text, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    me  public.voice_ids;
    tg  public.voice_ids;
    nt  text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p_reason, '') not in ('abuse', 'harass', 'spam', 'noise', 'other') or char_length(coalesce(nt, '')) > 200 or coalesce(p_vid, '') !~ '^v[0-9a-f]{15}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into me from public.voice_ids i where i.user_id = uid;
    select * into tg from public.voice_ids i where i.vid = p_vid;
    if tg.user_id is null or me.user_id is null or me.last_tok < now() - interval '2 hours' or tg.last_tok < now() - interval '2 hours' or tg.room is distinct from me.room then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if tg.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform pg_advisory_xact_lock(hashtextextended('vrep:' || uid::text, 0));
    if exists (select 1 from public.voice_reports r where r.reporter = uid and r.target = tg.user_id and r.at > now() - interval '24 hours') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if (select count(*) from public.voice_reports r where r.reporter = uid and r.at > now() - interval '24 hours') >= 10 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    insert into public.voice_reports (env, room, reporter, target, r_name, t_name, reason, note)
        values (public._voice_env(), coalesce(me.room, ''), uid, tg.user_id, p.name, (select x.name from public.profiles x where x.id = tg.user_id), p_reason, nt);
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.gm_voice_list() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb := public._voice_cfg();
    rk  text;
    ev  text;
    r   public.voice_rooms;
    rs  jsonb := '[]'::jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    for ev in select unnest(array['prod', 'beta']) loop
        for rk in select jsonb_object_keys(coalesce(c -> 'rooms', '{}'::jsonb)) order by 1 loop
            r := public._voice_sync(ev, rk, 2);
            rs := rs || jsonb_build_array(jsonb_build_object('env', ev, 'k', rk, 'name', c -> 'rooms' -> rk ->> 'name', 'max', c -> 'rooms' -> rk -> 'max', 'n', coalesce(r.n, 0), 'err', r.err, 'rq', r.rq is not null,
                'at', case when r.at is null then null else floor(extract(epoch from r.at) * 1000)::bigint end,
                'ps', coalesce((select jsonb_agg(jsonb_build_object('vid', q.e ->> 0, 'name', q.e ->> 1, 'gm', (q.e ->> 2)::integer, 'mic', (q.e ->> 3)::integer, 'uid', i.user_id))
                    from jsonb_array_elements(r.ps) q(e) left join public.voice_ids i on i.vid = q.e ->> 0), '[]'::jsonb)));
        end loop;
    end loop;
    return jsonb_build_object('ok', true, 'on', c -> 'on', 'key', public._voice_key() is not null,
        'net', to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is not null,
        'rooms', rs,
        'reports', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'env', x.env, 'room', x.room, 'reporter', x.reporter, 'target', x.target, 'r_name', x.r_name, 't_name', x.t_name,
            'reason', x.reason, 'note', x.note, 'state', x.state, 'gm_note', x.gm_note, 'at', x.at,
            'n7', (select count(*) from public.voice_reports y where y.target = x.target and y.at > now() - interval '7 days'),
            'ban', (select coalesce(b.until::text, 'forever') from public.voice_bans b where b.user_id = x.target and (b.until is null or b.until > now()))) order by x.id desc)
            from (select * from public.voice_reports v where v.state = 'open' or v.at > now() - interval '3 days' order by v.id desc limit 100) x), '[]'::jsonb),
        'bans', coalesce((select jsonb_agg(jsonb_build_object('uid', b.user_id, 'name', (select p.name from public.profiles p where p.id = b.user_id), 'until', b.until, 'reason', b.reason, 'at', b.at) order by b.at desc)
            from public.voice_bans b where b.until is null or b.until > now()), '[]'::jsonb));
end $$;
commit;
notify pgrst, 'reload schema';
