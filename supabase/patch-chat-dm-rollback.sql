-- 還原 patch-chat-dm.sql：檢舉證據的長度上限回到 60
begin;
create or replace function public.chat_report(p_kid text, p_reason text, p_note text, p_ev jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    k   public.chat_keys;
    ev  text := public._chat_env();
    nt  text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p_reason, '') not in ('abuse', 'harass', 'spam', 'other') or char_length(coalesce(nt, '')) > 200 or coalesce(p_kid, '') !~ '^k[0-9a-f]{15}$'
       or jsonb_typeof(p_ev) <> 'array' or jsonb_array_length(p_ev) not between 1 and 6
       or exists (select 1 from jsonb_array_elements(p_ev) e(m) where jsonb_typeof(m) <> 'object' or m ->> 'k' is distinct from p_kid
                  or coalesce(m ->> 'i', '') !~ '^[a-z0-9]{1,16}$' or jsonb_typeof(m -> 't') <> 'number' or jsonb_typeof(m -> 'm') <> 'string' or char_length(m ->> 'm') > 60
                  or coalesce(m ->> 's', '') !~ '^[A-Za-z0-9_-]{40,120}$' or exists (select 1 from jsonb_object_keys(m) x where x not in ('v', 'k', 'i', 't', 'm', 's'))) then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    select * into k from public.chat_keys x where x.kid = p_kid and x.env = ev and x.at > now() - interval '3 days';
    if not found or not exists (select 1 from public.chat_keys x where x.user_id = uid and x.env = ev and x.at > now() - interval '1 day') then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if k.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform pg_advisory_xact_lock(hashtextextended('vrep:' || uid::text, 0)); -- 和語音檢舉同一把鎖：每天的次數合計
    if exists (select 1 from public.voice_reports r where r.reporter = uid and r.target = k.user_id and r.src = 'chat' and r.at > now() - interval '24 hours') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if (select count(*) from public.voice_reports r where r.reporter = uid and r.at > now() - interval '24 hours') >= 10 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    insert into public.voice_reports (env, room, reporter, target, r_name, t_name, reason, note, src, ev)
        values (ev, 'town', uid, k.user_id, p.name, (select x.name from public.profiles x where x.id = k.user_id), p_reason, nt, 'chat',
                jsonb_build_object('kid', k.kid, 'nid', k.nid, 'pub', k.pub, 'env', k.env, 'ka', floor(extract(epoch from k.at) * 1000)::bigint, 'msgs', p_ev));
    update public.voice_reports r set ev = null where r.ev is not null and r.state <> 'open' and r.done_at < now() - interval '30 days'; -- 隱私：處理完 30 天的證據順便清掉
    return jsonb_build_object('ok', true);
end $$;
commit;
