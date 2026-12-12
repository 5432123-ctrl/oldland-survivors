-- 正式二轉流程（Beta v180）：新增 job_adv_bc（二轉達成的全服廣播）。只新增函式，不改設定、不動存檔，可重複執行。還原：patch-adv-bc-rollback.sql
-- 由 tools/gen-patch-adv-bc.mjs 從 supabase/schema.sql 擷取
begin;

-- 二轉達成的全服廣播（Beta v180）：用戶端在「第一次踏上某條職業線的二轉」（轉職儀式）時呼叫一次，回傳 { ok, bc 廣播編號 }。
--   * 伺服器自己檢查資格：設定裡有這個二轉（正式設定 loot 沒有 job.adv → 一律不廣播）、存檔裡一轉已達等級上限（_job_can）。
--   * 一般玩家走 _bc_add（role = player、沒有停權）；測試帳號／GM 只在 Beta 環境廣播（二轉公開前只有測試玩家能轉職，兩邊互不顯示）。
--   * ukey = adv:<帳號>:<一轉職業>：每個帳號每條職業線最多一則——第二個分支、之後換來換去都不會再廣播，網路重送也不會重複。
--   * 不改存檔、不給任何東西；任何錯誤都回 ok = false，不影響轉職本身（轉職只是存檔裡的職業，照舊由 save_put／_job_guard 檢查）。
create or replace function public.job_adv_bc(p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    cfg jsonb;
    d   jsonb;
    pr  public.profiles;
    b   text;
    env text;
    i   bigint;
begin
    cfg := public._cfg();
    if uid is null or p_cls is null or cfg -> 'job' -> 'adv' -> p_cls is null then return jsonb_build_object('ok', false); end if;
    b := cfg -> 'job' -> 'adv' -> p_cls ->> 'base';
    select s.data into d from public.saves s where s.user_id = uid;
    if d is null or b is null or not public._job_can(d, p_cls, cfg) then return jsonb_build_object('ok', false); end if;
    select * into pr from public.profiles where id = uid;
    if not found or pr.banned then return jsonb_build_object('ok', false); end if;
    env := coalesce(public._client() ->> 'ch', 'prod');
    if pr.role = 'player' then
        i := public._bc_add(uid, 'adv', 'adv:' || uid || ':' || b, jsonb_build_object('c', p_cls));
    elsif env = 'beta' then
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (env, 'adv', 'adv:' || uid || ':' || b, uid, jsonb_build_object('c', p_cls, 'n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
    end if;
    return jsonb_build_object('ok', i is not null, 'bc', i);
exception when others then return jsonb_build_object('ok', false);
end $$;
revoke execute on function public.job_adv_bc(text) from public, anon;
grant execute on function public.job_adv_bc(text) to authenticated;

commit;
