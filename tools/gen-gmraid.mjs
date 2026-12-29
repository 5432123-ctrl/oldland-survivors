// 產生 supabase/launch/gmraid-1-prep.sql（P2-04D：重置前的 GM 團本上線檢查）。node tools/gen-gmraid.mjs
import fs from 'node:fs'
import { build, cfgOf } from './qa/presets.mjs'
Object.assign(cfgOf('late'), { e: 15 })
const L = ['paladin', 'sharpshooter'].map((c) => { const b = build('x', 'late', c), eq = {}; for (const s in b.eq) eq[s] = b.items.find((x) => x.u === b.eq[s]); return { cls: c, job: b.job, eq } })
fs.writeFileSync(new URL('../supabase/launch/gmraid-1-prep.sql', import.meta.url), `-- P2-04D GM 團本上線檢查 ①：重置「之前」、維護中執行（tools/gen-gmraid.mjs 產生）。只套公開測試服的資料庫，套錯會停下、什麼都不改。
-- 內容：剛好兩個 GM 帳號，暫時給入場資格與測試裝備。這些全部會在接下來的 _season_reset 清掉。
-- 前提：完整備份已完成、封測名單與最終紀錄已凍結、團本服務已上線、cfg-z-raid 已套用。
-- 打完之後一定要接著重置，再跑 gmraid-2-check.sql；不可以跳過重置就開服。
begin;
set local lock_timeout = '5s';
do $gr$
declare L jsonb := $j$${JSON.stringify(L)}$j$; ids uuid[]; i integer;
begin
    if (select v #>> '{}' from public.game_config where k = 'env_name') is distinct from 'OLDLAND 公開測試服' then raise exception '這不是公開測試服的資料庫：停止'; end if;
    if public._epoch(false) <> 1 then raise exception '已經重置過（世代不是 1）：不可以再放測試裝備'; end if;
    if not exists (select 1 from public.restarts r where r.ch = 'prod' and r.maint_eta is not null and r.at <= now() and r.cancelled_at is null and r.ended_at is null) then raise exception '不在維護中：停止'; end if;
    if not exists (select 1 from public.cbt_roster) then raise exception '封測名單還沒凍結：停止'; end if;
    if (select v -> 'srv' -> 'on' ->> 'prod' from public.game_config where k = 'raid') is distinct from 'all' then raise exception '團本還不是伺服器主持：先跑 cfg-z-raid.sql'; end if;
    select array_agg(p.id order by p.created_at, p.id) into ids from public.profiles p join public.saves s on s.user_id = p.id where p.role = 'gm' and not p.banned;
    if coalesce(array_length(ids, 1), 0) <> 2 then raise exception '要剛好兩個有角色的 GM 帳號，現在是 %', coalesce(array_length(ids, 1), 0); end if;
    perform set_config('ol.actor', 'tool', true), set_config('ol.reason', 'GM 團本上線檢查（重置前，會一起清掉）', true);
    insert into public.run_firsts (user_id, dungeon, diff) select u, d, 2 from unnest(ids) u, unnest(array['goblin', 'crypt']) d on conflict do nothing;
    for i in 1..2 loop
        update public.saves s set data = s.data || (L -> (i - 1)) || jsonb_build_object('bag', (select jsonb_agg(null::jsonb) from generate_series(1, 48)), 'box', '[]'::jsonb, 'uid', 100000), rev = s.rev + 1, updated_at = now() where s.user_id = ids[i];
    end loop;
end $gr$;
commit;
select count(*) as gm_ready from public.profiles p join public.run_firsts f on f.user_id = p.id where p.role = 'gm' and f.dungeon = 'goblin' and f.diff = 2;
`)
