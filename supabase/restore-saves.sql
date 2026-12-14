-- 從備份還原「指定玩家」的存檔（public.saves）——事故處理用（v1.18.2）。
-- 只有經營者決定要還原時才執行（共通準則：刪檔、重置、重大資產處置由使用者決定）；流程見〈營運管理 Skill〉〈事故與還原〉。
-- 在 Supabase SQL Editor 整份執行。預設只預覽（apply = false），不改任何資料。
--   ① 改下面 _rp 的四個值 → 執行，看結果表：每位玩家目前／來源的 rev、來源時間、之後發生了什麼（攤位、信件、出征）
--   ② 和經營者確認後，把 apply 改成 true 再執行一次 → 結果表 done = true 的就是已還原
-- 安全設計：
--   · 一定要指定玩家（uids），一次最多 200 位；全服資料庫還原不用這份檔案（用 Supabase 平台備份，見 Skill）
--   · 還原前把每位玩家目前的存檔留一份到 save_backups（reason = 'restore_pre'）：還原本身可以撤銷
--     （撤銷＝src 改 'save_backups'、before 留 null，再對同一批玩家還原一次）
--   · rev 加一：還在線上的舊用戶端下次存檔會收到 conflict，改用伺服器上的進度，不會把還原蓋回去
--   · 來源存檔裡有「現在還掛在攤位上」或「來源時間之後賣掉」的物品：那位玩家不還原（避免資產複製），結果表標出來，先處理攤位
--   · 來源時間之後領過的信件、結算過的出征會列出來：還原後那些東西會跟著消失，需要的話另外補寄
--   · 寫 audit_log（action = 'save_restore'）
-- 只讀寫 public.saves、public.save_backups、public.audit_log；不動信件、攤位、設定。整份在一個交易裡，出錯就全部不生效。
begin;
create temp table _rp on commit drop as select
    'bak_v1182'::text  as src,     -- 來源：備份 schema（例如 bak_v1182，裡面要有 saves 表），或 'save_backups'（每位玩家自動留的存檔紀錄）
    null::timestamptz  as before,  -- src = 'save_backups' 時：取這個時間（含）之前最後一份；null = 最新一份
    '{}'::uuid[]       as uids,    -- 要還原的玩家 user_id，例如 '{11111111-2222-3333-4444-555555555555}'
    false              as apply;   -- false = 只預覽；true = 真的還原
create temp table _rs (user_id uuid primary key, src_rev integer, src_at timestamptz, data jsonb, src_md5 text,
    live_rev integer, live_md5 text, stall_hold integer not null default 0, mails_after integer not null default 0, runs_after integer not null default 0,
    note text, done boolean not null default false) on commit drop;
do $$
declare p record; n integer := 0;
begin
    select * into p from _rp;
    if coalesce(cardinality(p.uids), 0) = 0 then raise exception '請在 uids 指定要還原的玩家（全服還原不用這份檔案）'; end if;
    if cardinality(p.uids) > 200 then raise exception '一次最多 200 位玩家'; end if;
    if p.src = 'save_backups' then
        insert into _rs (user_id, src_rev, src_at, data)
        select distinct on (b.user_id) b.user_id, b.rev, b.created_at, b.data from public.save_backups b
        where b.user_id = any (p.uids) and (p.before is null or b.created_at <= p.before)
        order by b.user_id, b.created_at desc, b.id desc;
    elsif p.src ~ '^bak_[a-z0-9_]+$' and to_regclass(p.src || '.saves') is not null then
        execute format('insert into _rs (user_id, src_rev, src_at, data) select user_id, rev, updated_at, data from %I.saves where user_id = any ($1)', p.src) using p.uids;
    else
        raise exception '找不到來源「%」：要是 bak_ 開頭、裡面有 saves 表的 schema，或 save_backups', p.src;
    end if;
    update _rs set src_md5 = md5(data::text);
    update _rs r set live_rev = s.rev, live_md5 = md5(s.data::text) from public.saves s where s.user_id = r.user_id;
    -- 來源存檔裡的物品現在掛在攤位上，或在來源時間之後賣掉了：還原會讓物品同時存在兩個地方
    update _rs r set stall_hold = (select count(*) from public.stall_items i
        where i.seller = r.user_id and (i.state = 'on' or (i.state = 'sold' and i.at > r.src_at))
          and exists (select 1 from public._inv(r.data) x where x ->> 'u' = i.u::text));
    update _rs r set mails_after = (select count(*) from public.mails m where m.user_id = r.user_id and m.claimed_at > r.src_at),
                     runs_after = (select count(*) from public.runs u where u.user_id = r.user_id and u.settled_at > r.src_at);
    update _rs set note = case when live_rev is null then '這位玩家目前沒有存檔（不還原）'
                               when live_md5 = src_md5 then '和來源相同（不用還原）'
                               when stall_hold > 0 then '來源裡有現在在攤位上或之後賣掉的物品：先處理攤位（不還原）'
                               else '可以還原' end;
    if p.apply then
        perform public._backup_save(r.user_id, 'restore_pre') from _rs r where r.note = '可以還原';
        update public.saves s set data = r.data, rev = s.rev + 1, updated_at = now() from _rs r where s.user_id = r.user_id and r.note = '可以還原';
        get diagnostics n = row_count;
        update _rs set done = true where note = '可以還原';
        insert into public.audit_log (actor, action, target, detail)
        select null, 'save_restore', r.user_id, jsonb_build_object('src', p.src, 'before', p.before, 'src_rev', r.src_rev, 'src_at', r.src_at, 'old_rev', r.live_rev,
            'old_md5', r.live_md5, 'new_md5', r.src_md5, 'mails_after', r.mails_after, 'runs_after', r.runs_after)
        from _rs r where r.done;
    end if;
end $$;
select u.id as user_id, pr.name, r.live_rev, r.src_rev, r.src_at, r.stall_hold, r.mails_after, r.runs_after,
       coalesce(r.note, '來源裡沒有這位玩家（不還原）') as note, coalesce(r.done, false) as done,
       (select apply from _rp) as apply
from unnest((select uids from _rp)) u(id)
left join _rs r on r.user_id = u.id
left join public.profiles pr on pr.id = u.id
order by r.done desc nulls last, pr.name;
commit;
