-- 舊版小王魂魄退役・伺服器修補（2026-12-13，第三章〈失落的王城〉）。內容和 schema.sql「舊版小王魂魄退役」段落的同名物件逐字相同；可以重複執行。
-- 只新增：轉換紀錄表 soul_retire_log、一次性轉換 _soul_retire(env)、回復 _soul_retire_undo(env)。不改其他函式、存檔或掉落設定。
-- 真正的轉換要和「拿掉舊魂魄的掉落設定」在同一個交易裡執行（否則中間可能又招到舊魂魄）：
--   Beta：loot-beta.sql ＋ select public._soul_retire('beta');
--   正式站（發布時）：loot.sql ＋ select public._soul_retire('prod');
-- 回復：select public._soul_retire_undo('<env>'); 再套回舊的掉落設定（見 patch-soul-retire-rollback.sql）。
begin;
-- @soul_retire
-- 舊版小王魂魄退役（2026-12-13，第三章）：哥布林王 gking → 哥布林法師 gmage、墓穴守衛長 warden → 喪鐘守墓人 knell（四隻都是紫色）。
-- 兩個副本換了專屬小王，舊小王的魂魄從招魂池移除（掉落設定的 tf.forms 不再有它們）；已經持有的照下面的規則轉成新的小王魂魄，總數不變：
--   * 只收服了舊的：收服紀錄直接改成新的（保留原本的收服時間）。
--   * 新舊都收服了：舊的那一個變成新魂魄的重複（新魂魄的魂魄庫 +1）。
--   * 魂魄庫裡的舊魂魄：全部加到新魂魄的魂魄庫。
--   * 還沒結算的場次入體的是舊魂魄：改記成新魂魄（同為紫色，JOB 經驗加成相同）。
-- p_env：轉換哪一站（beta｜prod），兩站的魂魄資產各自獨立。每一筆變動記在 soul_retire_log（回復用），每個帳號寫一筆 audit_log。
-- 重跑不會重複轉換（舊魂魄已經沒有了）。魂魄不是背包道具，背包、倉庫、信件、攤位裡不會有它們，不用處理。
create table if not exists public.soul_retire_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    env     text not null,
    old     text not null,
    new     text not null,
    how     text not null,  -- un：收服紀錄改成新魂魄　dup：新舊都收服了，舊的進新魂魄的魂魄庫　bank：魂魄庫搬過去
    n       integer not null default 1,
    at0     timestamptz     -- un／dup：舊魂魄原本的收服時間（回復用）
);
alter table public.soul_retire_log enable row level security;
revoke all on public.soul_retire_log from anon, authenticated;

create or replace function public._soul_retire(p_env text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    mp jsonb := '{"gking": "gmage", "warden": "knell"}'::jsonb;
    o  text;
    nw text;
    r  record;
    un integer := 0;
    dp integer := 0;
    bk integer := 0;
    rn integer := 0;
    k  integer;
begin
    if p_env is null or p_env not in ('beta', 'prod') then raise exception 'soul_retire: env must be beta or prod' using errcode = '22023'; end if;
    for o, nw in select t.key, t.value #>> '{}' from jsonb_each(mp) t order by t.key loop
        -- 收服紀錄
        for r in select u.user_id, u.at from public.tf_unlocks u where u.form = o and u.env = p_env order by u.user_id for update loop
            if exists (select 1 from public.tf_unlocks x where x.user_id = r.user_id and x.form = nw and x.env = p_env) then
                delete from public.tf_unlocks u where u.user_id = r.user_id and u.form = o and u.env = p_env;
                insert into public.soul_bank as b (user_id, form, env, n) values (r.user_id, nw, p_env, 1) on conflict (user_id, form, env) do update set n = b.n + 1;
                insert into public.soul_retire_log (user_id, env, old, new, how, n, at0) values (r.user_id, p_env, o, nw, 'dup', 1, r.at);
                dp := dp + 1;
            else
                update public.tf_unlocks u set form = nw where u.user_id = r.user_id and u.form = o and u.env = p_env;
                insert into public.soul_retire_log (user_id, env, old, new, how, n, at0) values (r.user_id, p_env, o, nw, 'un', 1, r.at);
                un := un + 1;
            end if;
        end loop;
        -- 魂魄庫
        for r in select b.user_id, b.n from public.soul_bank b where b.form = o and b.env = p_env and b.n > 0 order by b.user_id for update loop
            insert into public.soul_bank as b (user_id, form, env, n) values (r.user_id, nw, p_env, r.n) on conflict (user_id, form, env) do update set n = b.n + excluded.n;
            insert into public.soul_retire_log (user_id, env, old, new, how, n) values (r.user_id, p_env, o, nw, 'bank', r.n);
            bk := bk + r.n;
        end loop;
        delete from public.soul_bank b where b.form = o and b.env = p_env;
        -- 還沒結算的場次
        update public.runs u set tf = nw where u.tf = o and u.settled_at is null and coalesce(u.env, 'prod') = p_env;
        get diagnostics k = row_count; rn := rn + k;
    end loop;
    insert into public.audit_log (actor, action, target, detail)
        select null, 'soul_retire', l.user_id, jsonb_build_object('env', p_env, 'rows', jsonb_agg(jsonb_build_object('old', l.old, 'new', l.new, 'how', l.how, 'n', l.n) order by l.id))
        from public.soul_retire_log l where l.env = p_env and l.at = now() group by l.user_id;
    return jsonb_build_object('env', p_env, 'un', un, 'dup', dp, 'bank', bk, 'runs', rn,
        'users', (select count(distinct l.user_id) from public.soul_retire_log l where l.env = p_env and l.at = now()));
end $$;

-- 回復 _soul_retire（這一站所有還沒回復的轉換，新的先回復）：收服紀錄改回舊魂魄、從新魂魄的魂魄庫扣回搬過去的數量。
-- 轉換之後玩家可能已經把新魂魄拿去融合：扣不夠的部分就只扣到 0，短少的數量回報在 short（GM 另外處理）。
create or replace function public._soul_retire_undo(p_env text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    l     record;
    have  integer;
    took  integer;
    short jsonb := '[]'::jsonb;
    n     integer := 0;
begin
    if p_env is null or p_env not in ('beta', 'prod') then raise exception 'soul_retire_undo: env must be beta or prod' using errcode = '22023'; end if;
    for l in select * from public.soul_retire_log x where x.env = p_env order by x.id desc for update loop
        if l.how = 'un' then
            if exists (select 1 from public.tf_unlocks u where u.user_id = l.user_id and u.form = l.new and u.env = p_env) then
                if exists (select 1 from public.tf_unlocks u where u.user_id = l.user_id and u.form = l.old and u.env = p_env) then
                    delete from public.tf_unlocks u where u.user_id = l.user_id and u.form = l.new and u.env = p_env;
                else
                    update public.tf_unlocks u set form = l.old, at = coalesce(l.at0, u.at) where u.user_id = l.user_id and u.form = l.new and u.env = p_env;
                end if;
            else
                short := short || jsonb_build_array(jsonb_build_object('user', l.user_id, 'form', l.new, 'how', 'un', 'n', 1));
                insert into public.tf_unlocks (user_id, form, env, at) values (l.user_id, l.old, p_env, coalesce(l.at0, now())) on conflict (user_id, form, env) do nothing;
            end if;
        else
            have := coalesce((select b.n from public.soul_bank b where b.user_id = l.user_id and b.form = l.new and b.env = p_env), 0);
            took := least(have, l.n);
            if took > 0 then update public.soul_bank b set n = b.n - took where b.user_id = l.user_id and b.form = l.new and b.env = p_env; end if;
            if took < l.n then short := short || jsonb_build_array(jsonb_build_object('user', l.user_id, 'form', l.new, 'how', l.how, 'n', l.n - took)); end if;
            if l.how = 'dup' then
                insert into public.tf_unlocks (user_id, form, env, at) values (l.user_id, l.old, p_env, coalesce(l.at0, now())) on conflict (user_id, form, env) do nothing;
            else
                insert into public.soul_bank as b (user_id, form, env, n) values (l.user_id, l.old, p_env, l.n) on conflict (user_id, form, env) do update set n = b.n + excluded.n;
            end if;
        end if;
        insert into public.audit_log (actor, action, target, detail) values (null, 'soul_retire_undo', l.user_id, jsonb_build_object('env', p_env, 'old', l.old, 'new', l.new, 'how', l.how, 'n', l.n));
        delete from public.soul_retire_log x where x.id = l.id;
        n := n + 1;
    end loop;
    return jsonb_build_object('env', p_env, 'rows', n, 'short', short);
end $$;
revoke execute on function public._soul_retire(text), public._soul_retire_undo(text) from public, anon, authenticated;
-- @soul_retire end
commit;
