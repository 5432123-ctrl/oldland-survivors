-- 訪客跨瀏覽器接續（綁定 Google 用）的資料庫更新檔：由 tools/gen-patch-handoff.mjs 從 supabase/schema.sql 產生，不要手改。
-- 全部是新增（1 張資料表 handoffs、6 個函式），不修改任何既有函式、資料表、登入流程或玩家資料；可重複執行。還原：patch-handoff-rollback.sql
begin;
-- @handoff-begin
-- ───────────────────────── 訪客跨瀏覽器接續（綁定 Google 用） ─────────────────────────
-- 問題：LINE 等 App 的內建瀏覽器不能做 Google 登入，而訪客的登入狀態只存在那個內建瀏覽器裡。
-- 做法：訪客在原本的瀏覽器產生一張「一次性、5 分鐘有效」的接續單，把這個訪客的登入狀態交給外部瀏覽器（Safari／Chrome），
--       在那裡完成 Google 綁定。帳號還是同一個（同一個 user id），不搬任何玩家資料。
-- 安全設計：
--   · 接續碼（256 bit 亂數）只在網址裡；伺服器只存它的 SHA-256（id），不知道接續碼本身。
--   · 登入憑證在用戶端用「接續碼＋4 位數驗證碼」導出的金鑰加密後才上傳（ct）；資料庫裡沒有可以直接使用的憑證。
--   · 4 位數驗證碼不在網址裡（顯示在原本的畫面上，由玩家在新瀏覽器輸入）；連結被轉傳或看到也不夠。錯 5 次整張作廢。
--   · 建立接續單必須以那個訪客的身分登入（auth.uid()）＝確認原訪客的控制權；Google 的控制權由 Google 登入本身確認。
--   · 一次只會有一個瀏覽器持有這個訪客的登入：原本的瀏覽器在接續期間不更新憑證，接續完成（moved）後就放掉。
--     伺服器用 auth.refresh_tokens 判斷新瀏覽器是不是真的換到了憑證（就算確認訊息沒送到也看得出來）。
--   · 全程不碰 saves／profiles 等玩家資料；每一步都寫進 audit_log。
--   這一段（@handoff-begin～@handoff-end）可以整段重複執行，也就是 supabase/patch-handoff.sql；還原用 supabase/patch-handoff-rollback.sql。
create table if not exists public.handoffs (
    id         text primary key,                 -- sha256('id:' || 接續碼)，十六進位
    user_id    uuid not null,                    -- 產生接續單的訪客
    sid        uuid,                             -- 那個瀏覽器的登入工作階段（auth.sessions.id）
    pin        text not null,                    -- sha256('pin:' || 接續碼 || ':' || 驗證碼)
    ct         text,                             -- 加密過的登入憑證；用完、過期、作廢就清掉
    who        text,                             -- 第一個通過驗證的瀏覽器的隨機識別（雜湊）；同一個瀏覽器斷線重試可以再拿一次
    tries      integer not null default 0,       -- 驗證碼輸入錯誤次數
    state      text not null default 'open' check (state in ('open', 'claimed', 'moved', 'dead')),
    why        text,
    at         timestamptz not null default now(),
    claimed_at timestamptz,
    done_at    timestamptz
);
create index if not exists handoffs_user on public.handoffs (user_id, at desc);
alter table public.handoffs enable row level security; -- 沒有 policy、沒有 grant：只能透過下面的函式存取
revoke all on public.handoffs from anon, authenticated;

-- 依時間與實際狀況推進一張接續單的狀態（open 5 分鐘沒人接 → dead；claimed 之後新瀏覽器換到憑證 → moved；180 秒內沒換到 → dead）
create or replace function public._handoff_roll(p_id text) returns public.handoffs
language plpgsql security definer set search_path = '' as $$
declare
    h   public.handoffs;
    rot boolean;
begin
    select * into h from public.handoffs where id = p_id for update;
    if not found then return null; end if;
    if h.state = 'open' and now() > h.at + interval '300 seconds' then
        update public.handoffs set state = 'dead', why = 'expired', ct = null, done_at = now() where id = p_id returning * into h;
    elsif h.state = 'claimed' then
        rot := h.sid is not null and exists (select 1 from auth.refresh_tokens t where t.session_id = h.sid and t.created_at > h.at);
        if rot then
            update public.handoffs set state = 'moved', why = coalesce(why, 'rotated'), ct = null, done_at = now() where id = p_id returning * into h;
            insert into public.audit_log (actor, action, target, detail) values (h.user_id, 'handoff_moved', h.user_id, jsonb_build_object('id', left(h.id, 12), 'by', 'rotated'));
        elsif now() > h.claimed_at + interval '180 seconds' then
            update public.handoffs set state = 'dead', why = 'unused', ct = null, done_at = now() where id = p_id returning * into h;
        end if;
    end if;
    return h;
end $$;
revoke all on function public._handoff_roll(text) from public, anon, authenticated;

-- 訪客產生接續單。一次只有一張有效；一小時最多 8 張。
create or replace function public.handoff_new(p_id text, p_pin text, p_ct text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    sid uuid;
    x   record;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public._is_guest(uid) then return jsonb_build_object('ok', false, 'reason', 'linked'); end if; -- 已經綁定 Google 的帳號不需要（直接用 Google 登入）
    if p_id is null or p_id !~ '^[0-9a-f]{64}$' or p_pin is null or p_pin !~ '^[0-9a-f]{64}$' or p_ct is null or length(p_ct) < 40 or length(p_ct) > 2000 then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    begin sid := (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id')::uuid; exception when others then sid := null; end;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    for x in select id from public.handoffs where user_id = uid and state in ('open', 'claimed') loop perform public._handoff_roll(x.id); end loop;
    if exists (select 1 from public.handoffs where user_id = uid and state = 'claimed') then return jsonb_build_object('ok', false, 'reason', 'wait'); end if; -- 有一張正在被接續：等它結束
    if (select count(*) from public.handoffs where user_id = uid and at > now() - interval '1 hour') >= 8 then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    update public.handoffs set state = 'dead', why = 'replaced', ct = null, done_at = now() where user_id = uid and state = 'open';
    delete from public.handoffs where at < now() - interval '30 days';
    insert into public.handoffs (id, user_id, sid, pin, ct) values (p_id, uid, sid, p_pin, p_ct);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'handoff_new', uid, jsonb_build_object('id', left(p_id, 12)));
    return jsonb_build_object('ok', true, 'ttl', 300);
end $$;

-- 訪客取消還沒被接走的接續單（關掉視窗時）。已經被接走的不能取消，回傳目前狀態。
create or replace function public.handoff_cancel(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    h   public.handoffs;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    h := public._handoff_roll(p_id);
    if h.id is null or h.user_id <> uid then return jsonb_build_object('ok', false, 's', 'dead'); end if;
    if h.state = 'open' then
        update public.handoffs set state = 'dead', why = 'cancel', ct = null, done_at = now() where id = p_id returning * into h;
    end if;
    return jsonb_build_object('ok', h.state = 'dead', 's', case h.state when 'claimed' then 'wait' else h.state end);
end $$;

-- 接續單現在的狀態（原本的瀏覽器用來判斷還能不能繼續使用自己的登入）：open｜wait（已被接走，等新瀏覽器完成）｜moved（已移到新瀏覽器）｜dead
-- 要知道 id（接續碼的雜湊）才查得到，所以不需要登入；回傳的內容不含任何憑證。
create or replace function public.handoff_state(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h public.handoffs;
begin
    if p_id is null or p_id !~ '^[0-9a-f]{64}$' then return jsonb_build_object('s', 'dead'); end if;
    h := public._handoff_roll(p_id);
    if h.id is null then return jsonb_build_object('s', 'dead'); end if;
    return jsonb_build_object('s', case h.state when 'claimed' then 'wait' else h.state end, 'why', h.why,
        'left', case when h.state = 'open' then greatest(0, ceil(300 - extract(epoch from now() - h.at)))::integer end,
        'linked', not public._is_guest(h.user_id));
end $$;

-- 新瀏覽器領取接續單：要有接續碼（id）＋驗證碼（p_pin 是兩者的雜湊）。成功時回傳加密的憑證與「幾秒內要用掉」。
-- 只有第一個通過驗證的瀏覽器（p_who）拿得到；同一個瀏覽器重試會再拿到同一份。驗證碼錯 5 次整張作廢。
create or replace function public.handoff_claim(p_id text, p_pin text, p_who text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h public.handoffs;
begin
    if p_id is null or p_id !~ '^[0-9a-f]{64}$' or p_who is null or p_who !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    h := public._handoff_roll(p_id);
    if h.id is null or h.state in ('dead', 'moved') or h.ct is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if h.state = 'claimed' and h.who is distinct from p_who then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if p_pin is null or h.pin <> p_pin then
        if h.state = 'claimed' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
        update public.handoffs set tries = tries + 1 where id = p_id returning * into h;
        if h.tries >= 5 then
            update public.handoffs set state = 'dead', why = 'pin', ct = null, done_at = now() where id = p_id;
            insert into public.audit_log (actor, action, target, detail) values (null, 'handoff_lock', h.user_id, jsonb_build_object('id', left(h.id, 12)));
            return jsonb_build_object('ok', false, 'reason', 'gone');
        end if;
        return jsonb_build_object('ok', false, 'reason', 'pin', 'left', 5 - h.tries);
    end if;
    if h.state = 'open' then
        update public.handoffs set state = 'claimed', who = p_who, claimed_at = now() where id = p_id returning * into h;
        insert into public.audit_log (actor, action, target, detail) values (null, 'handoff_claim', h.user_id, jsonb_build_object('id', left(h.id, 12)));
    end if;
    return jsonb_build_object('ok', true, 'ct', h.ct, 'use', greatest(0, floor(120 - extract(epoch from now() - h.claimed_at)))::integer);
end $$;

-- 新瀏覽器已經用接續來的憑證登入成功（以那個訪客的身分呼叫）：接續完成，原本的瀏覽器放掉登入
create or replace function public.handoff_ack(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    h   public.handoffs;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    h := public._handoff_roll(p_id);
    if h.id is null or h.user_id <> uid then return jsonb_build_object('ok', false); end if;
    if h.state = 'claimed' then
        update public.handoffs set state = 'moved', why = 'ack', ct = null, done_at = now() where id = p_id returning * into h;
        insert into public.audit_log (actor, action, target, detail) values (uid, 'handoff_moved', uid, jsonb_build_object('id', left(h.id, 12), 'by', 'ack'));
    end if;
    return jsonb_build_object('ok', h.state = 'moved');
end $$;

revoke execute on function public.handoff_new(text, text, text), public.handoff_cancel(text), public.handoff_ack(text), public.handoff_state(text), public.handoff_claim(text, text, text) from public, anon;
grant execute on function public.handoff_new(text, text, text), public.handoff_cancel(text), public.handoff_ack(text) to authenticated;
grant execute on function public.handoff_state(text), public.handoff_claim(text, text, text) to anon, authenticated;
-- @handoff-end
commit;
notify pgrst, 'reload schema';
