-- OLDLAND Survivors 資料庫還原：把招魂第四輪還原成 d95c7b4 的版本。由 tools/gen-patch-soul4.mjs 產生，請勿手動修改。可重複執行。
begin;
create or replace function public.tf_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._tf_on(p.role) then return jsonb_build_object('ok', true, 'on', false, 'un', '[]'::jsonb, 'bank', '{}'::jsonb); end if;
    return jsonb_build_object('ok', true, 'on', true, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid),
        'kit', p.role in ('tester', 'gm') and (public._client() ->> 'ch') = 'beta');
end $$;

drop function if exists public.soul_show_ok(jsonb);
drop function if exists public._soul_vt(uuid);
drop function if exists public._soul_vtok(text, text, text);
commit;
