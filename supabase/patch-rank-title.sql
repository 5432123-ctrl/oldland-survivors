-- 王者稱號的身分核對・伺服器修補（v1.15.1）。內容和 schema.sql @rank2 段落的同名函式逐字相同；可以重複執行。
-- 只新增三個函式（簽發／核對城鎮頭頂稱號的展示憑證），不改資料表、存檔、排名或任何資產。不重啟、不改 min_v。
-- 回復：drop function if exists public.rank_title_ok(jsonb); drop function if exists public.rank_title_tok(text); drop function if exists public._rank_ttok(uuid, text, bigint);
begin;
-- 王者稱號的身分核對（v1.15.1）：城鎮的頭頂稱號不能只看名字（大廳的名字是各用戶端自己送的，可以假冒）。
--   持有者向伺服器取一個展示憑證（綁定 帳號＋這次連線的大廳代號＋10 分鐘時段，用伺服器金鑰簽），隨位置一起送出；
--   看到的人把「名字＋大廳代號＋憑證」批次交給 rank_title_ok 核對：名字必須是目前快照的第一名、憑證必須是這個帳號為這個大廳代號簽的（這個或上一個時段）。
--   假冒名字的人拿不到別人帳號的憑證；抄別人的憑證也要同時冒用對方的大廳代號，而且 20 分鐘內就失效。
create or replace function public._rank_ttok(p_uid uuid, p_nid text, p_b bigint) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or p_uid is null or coalesce(p_nid, '') = '' then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':rank:' || p_uid::text || '|' || p_nid || '|' || p_b, 'UTF8')), 'hex'), 16) end
$$;
-- 自己的展示憑證：{ ok, bs: [拿到第一名的榜], tok }（沒有第一名時沒有 tok）
create or replace function public.rank_title_tok(p_nid text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    bs  jsonb;
begin
    if uid is null or coalesce(p_nid, '') !~ '^[a-z0-9]{1,16}$' then return jsonb_build_object('ok', false); end if;
    select jsonb_agg(r.b order by r.b) into bs from public.rank_board r where r.gen = (select m.gen from public.rank_meta m where m.id = 1) and r.ord = 1 and r.user_id = uid;
    if bs is null then return jsonb_build_object('ok', true, 'bs', '[]'::jsonb); end if;
    return jsonb_build_object('ok', true, 'bs', bs, 'tok', public._rank_ttok(uid, p_nid, floor(extract(epoch from now()) / 600)::bigint));
end $$;
-- 核對別人：[[名字, 大廳代號, 憑證], …]（最多 20 筆）→ 每筆回傳他目前拿到第一名的榜（陣列），核對不過是 null
create or replace function public.rank_title_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 20 then '[]'::jsonb
        else coalesce((select jsonb_agg((
                select jsonb_agg(r.b order by r.b) from public.rank_board r
                where jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and length(x ->> 1) <= 16
                  and r.gen = (select m.gen from public.rank_meta m where m.id = 1) and r.ord = 1 and r.name = x ->> 0
                  and x ->> 2 in (public._rank_ttok(r.user_id, x ->> 1, floor(extract(epoch from now()) / 600)::bigint),
                                  public._rank_ttok(r.user_id, x ->> 1, floor(extract(epoch from now()) / 600)::bigint - 1))
            ) order by i) from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;
revoke execute on function public._rank_ttok(uuid, text, bigint) from public, anon, authenticated;
revoke execute on function public.rank_title_tok(text), public.rank_title_ok(jsonb) from public, anon;
grant execute on function public.rank_title_tok(text), public.rank_title_ok(jsonb) to authenticated;
commit;
