-- 二轉（進階職業）資料庫回復檔：函式與兩份設定換回更新前的版本。測試玩家存檔裡的二轉紀錄（save.job.paladin／darkknight）留著不動，舊版函式不會讀它。
-- 由 tools/gen-patch-adv.mjs 產生（基準：d7d8e05），不要手改。可重複執行。
begin;

create or replace function public._job_guard(p_new jsonb, p_old jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    j     jsonb := p_cfg -> 'job';
    nj    jsonb;
    oj    jsonb;
    cls   text;
    r     jsonb;
    o     jsonb;
    s     jsonb;
    nd    jsonb;
    id    text;
    v     jsonb;
    spent numeric;
    fixed boolean := false;
begin
    if j is null or jsonb_typeof(p_new) <> 'object' then return jsonb_build_object('d', p_new, 'fixed', false); end if;
    oj := case when jsonb_typeof(p_old -> 'job') = 'object' then p_old -> 'job' else '{}'::jsonb end;
    if jsonb_typeof(p_new -> 'job') is distinct from 'object' then
        return jsonb_build_object('d', p_new || jsonb_build_object('job', oj), 'fixed', oj <> '{}'::jsonb);
    end if;
    nj := p_new -> 'job';
    for cls, r in select t.k, t.x from jsonb_each(p_new -> 'job') t(k, x) loop
        if jsonb_typeof(r) <> 'object' then nj := nj - cls; fixed := true; continue; end if;
        o := oj -> cls;
        s := public._job_lvxp(o, public._job_j(j, cls)); -- 雲端的等級與經驗（沒有紀錄 = Lv 1、0 經驗）；進階職業用自己的上限與曲線
        if (r -> 'lv') is distinct from (s -> 'lv') or (r -> 'xp') is distinct from (s -> 'xp') or (r -> 'xv') is distinct from (s -> 'xv') then
            -- 數字寫法不同（1 和 1.0）不算改動
            if not (jsonb_typeof(r -> 'lv') = 'number' and jsonb_typeof(r -> 'xp') = 'number' and jsonb_typeof(r -> 'xv') = 'number'
                    and (r ->> 'lv')::numeric = (s ->> 'lv')::numeric and (r ->> 'xp')::numeric = (s ->> 'xp')::numeric and (r ->> 'xv')::numeric = (s ->> 'xv')::numeric) then
                fixed := true;
            end if;
            r := r || s;
        end if;
        -- v1.13.1：達到目前等級與經驗的時間（at，勇者榜同分排序用）只由伺服器寫入
        if (r -> 'at') is distinct from (o -> 'at') then
            r := case when o -> 'at' is not null then r || jsonb_build_object('at', o -> 'at') else r - 'at' end; fixed := true;
        end if;
        -- 洗點次數只能增加（洗點的收費看次數）
        if jsonb_typeof(o -> 'rs') = 'number' and coalesce(case when jsonb_typeof(r -> 'rs') = 'number' then (r ->> 'rs')::numeric end, -1) < (o ->> 'rs')::numeric then
            r := r || jsonb_build_object('rs', o -> 'rs'); fixed := true;
        end if;
        -- 技能點：花掉的點數（節點等級 × 每級點數，超過最高等級的部分照最高等級算）不能超過等級可得的點數
        nd := j -> 'nodes' -> cls; spent := 0;
        if nd is not null and jsonb_typeof(r -> 'n') = 'object' then
            for id, v in select t.k, t.x from jsonb_each(r -> 'n') t(k, x) loop
                continue when not (nd ? id) or jsonb_typeof(v) <> 'number';
                spent := spent + least(greatest(floor((v #>> '{}')::numeric), 0), (nd -> id ->> 0)::numeric) * (nd -> id ->> 1)::numeric;
            end loop;
            if spent > public._job_sp((s ->> 'lv')::integer) then
                r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
            end if;
        end if;
        -- 進階職業：沒有資格（一轉未滿級，或這份設定沒開放）時不能配點（資格看雲端的一轉等級，用戶端改不了）
        if spent > 0 and (j -> 'adv' -> cls is not null or j -> 'base' -> cls is not null) and not public._job_can(p_old, cls, p_cfg) then
            r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
        end if;
        nj := nj || jsonb_build_object(cls, r);
    end loop;
    -- 雲端有、這次沒送來的職業紀錄：保留雲端的
    for cls, o in select t.k, t.x from jsonb_each(oj) t(k, x) loop
        if not (nj ? cls) then nj := nj || jsonb_build_object(cls, o); fixed := true; end if;
    end loop;
    -- 舊的「王國強化」（meta，已停止販售、只會退費歸零）：等級不能比雲端高（改存檔加能力）
    if exists (select 1 from jsonb_each(case when jsonb_typeof(p_new -> 'meta') = 'object' then p_new -> 'meta' else '{}'::jsonb end) m(k, v)
               where jsonb_typeof(m.v) <> 'number' or (m.v #>> '{}')::numeric > coalesce(case when jsonb_typeof(p_old -> 'meta' -> m.k) = 'number' then (p_old -> 'meta' ->> m.k)::numeric end, 0)) then
        return jsonb_build_object('d', p_new || jsonb_build_object('job', nj, 'meta', case when jsonb_typeof(p_old -> 'meta') = 'object' then p_old -> 'meta' else '{}'::jsonb end), 'fixed', true);
    end if;
    return jsonb_build_object('d', p_new || jsonb_build_object('job', nj), 'fixed', fixed);
end $$;

drop function if exists public._job_nl(jsonb, jsonb, text);
drop function if exists public._job_tree_ok(jsonb, jsonb, integer);

update public.game_config set v = jsonb_set(v, '{job,nodes,paladin}', '{"hsword":[1,0],"hsword_m":[5,1],"hsword_a":[3,1],"hsword_b":[3,1],"hsword_x":[1,3],"aegis":[1,1],"aegis_m":[5,1],"aegis_a":[3,1],"aegis_b":[3,1],"aegis_x":[1,3],"sanct":[1,1],"sanct_m":[5,1],"sanct_a":[3,1],"sanct_b":[3,1],"sanct_x":[1,3],"lance":[1,1],"lance_m":[5,1],"lance_a":[3,1],"lance_b":[3,1],"lance_x":[1,3],"pp_vit":[5,1],"pp_faith":[5,1],"pp_ward":[3,1],"pp_zeal":[3,1],"pp_guardian":[1,3],"pp_avenger":[1,3],"pp_oath":[10,1]}'::jsonb, true), updated_at = now() where k = 'loot_beta';
update public.game_config set v = jsonb_set(v, '{job,nodes,darkknight}', '{"rend":[1,0],"rend_m":[5,1],"rend_a":[3,1],"rend_b":[3,1],"rend_x":[1,3],"grasp":[1,1],"grasp_m":[5,1],"grasp_a":[3,1],"grasp_b":[3,1],"grasp_x":[1,3],"reap":[1,1],"reap_m":[5,1],"reap_a":[3,1],"reap_b":[3,1],"reap_x":[1,3],"doom":[1,1],"doom_m":[5,1],"doom_a":[3,1],"doom_b":[3,1],"doom_x":[1,3],"dp_blood":[5,1],"dp_rage":[5,1],"dp_thirst":[3,1],"dp_cruel":[3,1],"dp_berserk":[1,3],"dp_undead":[1,3],"dp_abyss":[10,1]}'::jsonb, true), updated_at = now() where k = 'loot_beta';

commit;
