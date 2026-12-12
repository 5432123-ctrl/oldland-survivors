-- 二轉（進階職業）資料庫更新檔：聖騎士／闇騎士。只對測試玩家生效（job.adv 只在 loot_beta）；正式設定只多 job.base。
-- 由 tools/gen-patch-adv.mjs 產生（基準：d7d8e05），不要手改。可重複執行。
-- 改寫 1 個函式、新增 2 個：_job_nl、_job_tree_ok、_job_guard
begin;

create or replace function public._job_nl(p_n jsonb, p_nd jsonb, p_id text) returns numeric
language sql immutable set search_path = '' as $$
    select case when p_nd ? p_id and jsonb_typeof(p_n -> p_id) = 'number'
        then least(greatest(floor((p_n ->> p_id)::numeric), 0), (p_nd -> p_id ->> 0)::numeric) else 0 end
$$;

create or replace function public._job_tree_ok(p_nd jsonb, p_n jsonb, p_lv integer) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
    id  text;
    d   jsonb;
    q   jsonb;
    lv  numeric;
    pas numeric := 0;
begin
    if p_nd is null or jsonb_typeof(p_n) <> 'object' then return true; end if;
    for id in select t.k from jsonb_object_keys(p_n) t(k) loop
        d := p_nd -> id;
        if d is not null and jsonb_array_length(d) >= 8 and (d ->> 7)::integer = 1 then pas := pas + public._job_nl(p_n, p_nd, id) * (d ->> 1)::numeric; end if;
    end loop;
    for id in select t.k from jsonb_object_keys(p_n) t(k) loop
        d := p_nd -> id;
        continue when d is null or jsonb_array_length(d) < 8;
        lv := public._job_nl(p_n, p_nd, id);
        continue when lv < 1;
        if p_lv < (d ->> 2)::integer then return false; end if;                                              -- JOB 等級不足
        if (d ->> 3) <> '' and public._job_nl(p_n, p_nd, d ->> 3) >= 1 then return false; end if;             -- 互斥的分歧兩邊都學了
        for q in select t.x from jsonb_array_elements(d -> 4) t(x) loop
            if public._job_nl(p_n, p_nd, q ->> 0) < (q ->> 1)::numeric then return false; end if;             -- 前置節點
        end loop;
        if jsonb_array_length(d -> 5) > 0 and not exists (select 1 from jsonb_array_elements(d -> 5) t(x)
            where public._job_nl(p_n, p_nd, t.x ->> 0) >= (t.x ->> 1)::numeric) then return false; end if;      -- 擇一前置
        if (d ->> 6)::numeric > 0 and pas - lv * (d ->> 1)::numeric < (d ->> 6)::numeric then return false; end if; -- 被動投入點數（不含這個節點自己）
    end loop;
    return true;
end $$;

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
            elsif not public._job_tree_ok(nd, r -> 'n', (s ->> 'lv')::integer) then -- 二轉：等級門檻、前置、互斥分歧（配點退回，等級與經驗不變）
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

revoke execute on function public._job_nl(jsonb, jsonb, text), public._job_tree_ok(jsonb, jsonb, integer) from public, anon, authenticated;

update public.game_config set v = jsonb_set(v, '{job,nodes,paladin}', '{"pblade_m":[5,1,1,"",[],[],0,0],"pblade_a":[3,1,8,"pblade_b",[["pblade_m",2]],[],0,0],"pblade_b":[3,1,8,"pblade_a",[["pblade_m",2]],[],0,0],"pblade_n":[5,1,26,"",[["pblade_m",5]],[],0,0],"pblade_c":[3,1,36,"",[["pblade_a",3]],[],0,0],"pblade_d":[3,1,36,"",[["pblade_b",3]],[],0,0],"pblade_z":[1,5,50,"",[["pblade_n",3]],[["pblade_c",3],["pblade_d",3]],0,0],"hsword":[1,0,1,"",[],[],0,0],"hsword_m":[5,1,1,"",[["hsword",1]],[],0,0],"hsword_a":[3,1,10,"hsword_b",[["hsword_m",2]],[],0,0],"hsword_b":[3,1,10,"hsword_a",[["hsword_m",2]],[],0,0],"hsword_x":[1,3,25,"",[["hsword_m",5]],[["hsword_a",3],["hsword_b",3]],0,0],"hsword_n":[5,1,30,"",[["hsword_m",5]],[],0,0],"hsword_c":[3,1,40,"",[["hsword_a",3]],[],0,0],"hsword_d":[3,1,40,"",[["hsword_b",3]],[],0,0],"hsword_z":[1,5,55,"",[["hsword_n",3]],[["hsword_c",3],["hsword_d",3]],0,0],"aegis":[1,1,5,"",[],[],0,0],"aegis_m":[5,1,5,"",[["aegis",1]],[],0,0],"aegis_a":[3,1,14,"aegis_b",[["aegis_m",2]],[],0,0],"aegis_b":[3,1,14,"aegis_a",[["aegis_m",2]],[],0,0],"aegis_x":[1,3,28,"",[["aegis_m",5]],[["aegis_a",3],["aegis_b",3]],0,0],"aegis_n":[5,1,34,"",[["aegis_m",5]],[],0,0],"aegis_c":[3,1,44,"",[["aegis_a",3]],[],0,0],"aegis_d":[3,1,44,"",[["aegis_b",3]],[],0,0],"aegis_z":[1,5,58,"",[["aegis_n",3]],[["aegis_c",3],["aegis_d",3]],0,0],"sanct":[1,1,12,"",[],[],0,0],"sanct_m":[5,1,12,"",[["sanct",1]],[],0,0],"sanct_a":[3,1,18,"sanct_b",[["sanct_m",2]],[],0,0],"sanct_b":[3,1,18,"sanct_a",[["sanct_m",2]],[],0,0],"sanct_x":[1,3,32,"",[["sanct_m",5]],[["sanct_a",3],["sanct_b",3]],0,0],"sanct_n":[5,1,38,"",[["sanct_m",5]],[],0,0],"sanct_c":[3,1,48,"",[["sanct_a",3]],[],0,0],"sanct_d":[3,1,48,"",[["sanct_b",3]],[],0,0],"sanct_z":[1,5,62,"",[["sanct_n",3]],[["sanct_c",3],["sanct_d",3]],0,0],"lance":[1,1,20,"",[],[],0,0],"lance_m":[5,1,20,"",[["lance",1]],[],0,0],"lance_a":[3,1,24,"lance_b",[["lance_m",2]],[],0,0],"lance_b":[3,1,24,"lance_a",[["lance_m",2]],[],0,0],"lance_x":[1,3,36,"",[["lance_m",5]],[["lance_a",3],["lance_b",3]],0,0],"lance_n":[5,1,42,"",[["lance_m",5]],[],0,0],"lance_c":[3,1,52,"",[["lance_a",3]],[],0,0],"lance_d":[3,1,52,"",[["lance_b",3]],[],0,0],"lance_z":[1,5,66,"",[["lance_n",3]],[["lance_c",3],["lance_d",3]],0,0],"pu_m":[5,1,15,"",[],[],0,0],"pp_guardian":[1,3,30,"pp_avenger",[["pu_m",2]],[],0,0],"pp_avenger":[1,3,30,"pp_guardian",[["pu_m",2]],[],0,0],"pu_z":[1,5,65,"",[["pu_m",5]],[["pp_guardian",1],["pp_avenger",1]],0,0],"pp_vit":[5,1,1,"",[],[],0,1],"pp_faith":[5,1,1,"",[],[],0,1],"pp_ward":[3,1,15,"",[],[],5,1],"pp_zeal":[3,1,15,"",[],[],5,1],"pp_oath":[10,1,45,"",[],[],10,1]}'::jsonb, true), updated_at = now() where k = 'loot_beta';
update public.game_config set v = jsonb_set(v, '{job,nodes,darkknight}', '{"dblade_m":[5,1,1,"",[],[],0,0],"dblade_a":[3,1,8,"dblade_b",[["dblade_m",2]],[],0,0],"dblade_b":[3,1,8,"dblade_a",[["dblade_m",2]],[],0,0],"dblade_n":[5,1,26,"",[["dblade_m",5]],[],0,0],"dblade_c":[3,1,36,"",[["dblade_a",3]],[],0,0],"dblade_d":[3,1,36,"",[["dblade_b",3]],[],0,0],"dblade_z":[1,5,50,"",[["dblade_n",3]],[["dblade_c",3],["dblade_d",3]],0,0],"rend":[1,0,1,"",[],[],0,0],"rend_m":[5,1,1,"",[["rend",1]],[],0,0],"rend_a":[3,1,10,"rend_b",[["rend_m",2]],[],0,0],"rend_b":[3,1,10,"rend_a",[["rend_m",2]],[],0,0],"rend_x":[1,3,25,"",[["rend_m",5]],[["rend_a",3],["rend_b",3]],0,0],"rend_n":[5,1,30,"",[["rend_m",5]],[],0,0],"rend_c":[3,1,40,"",[["rend_a",3]],[],0,0],"rend_d":[3,1,40,"",[["rend_b",3]],[],0,0],"rend_z":[1,5,55,"",[["rend_n",3]],[["rend_c",3],["rend_d",3]],0,0],"grasp":[1,1,5,"",[],[],0,0],"grasp_m":[5,1,5,"",[["grasp",1]],[],0,0],"grasp_a":[3,1,14,"grasp_b",[["grasp_m",2]],[],0,0],"grasp_b":[3,1,14,"grasp_a",[["grasp_m",2]],[],0,0],"grasp_x":[1,3,28,"",[["grasp_m",5]],[["grasp_a",3],["grasp_b",3]],0,0],"grasp_n":[5,1,34,"",[["grasp_m",5]],[],0,0],"grasp_c":[3,1,44,"",[["grasp_a",3]],[],0,0],"grasp_d":[3,1,44,"",[["grasp_b",3]],[],0,0],"grasp_z":[1,5,58,"",[["grasp_n",3]],[["grasp_c",3],["grasp_d",3]],0,0],"reap":[1,1,12,"",[],[],0,0],"reap_m":[5,1,12,"",[["reap",1]],[],0,0],"reap_a":[3,1,18,"reap_b",[["reap_m",2]],[],0,0],"reap_b":[3,1,18,"reap_a",[["reap_m",2]],[],0,0],"reap_x":[1,3,32,"",[["reap_m",5]],[["reap_a",3],["reap_b",3]],0,0],"reap_n":[5,1,38,"",[["reap_m",5]],[],0,0],"reap_c":[3,1,48,"",[["reap_a",3]],[],0,0],"reap_d":[3,1,48,"",[["reap_b",3]],[],0,0],"reap_z":[1,5,62,"",[["reap_n",3]],[["reap_c",3],["reap_d",3]],0,0],"doom":[1,1,20,"",[],[],0,0],"doom_m":[5,1,20,"",[["doom",1]],[],0,0],"doom_a":[3,1,24,"doom_b",[["doom_m",2]],[],0,0],"doom_b":[3,1,24,"doom_a",[["doom_m",2]],[],0,0],"doom_x":[1,3,36,"",[["doom_m",5]],[["doom_a",3],["doom_b",3]],0,0],"doom_n":[5,1,42,"",[["doom_m",5]],[],0,0],"doom_c":[3,1,52,"",[["doom_a",3]],[],0,0],"doom_d":[3,1,52,"",[["doom_b",3]],[],0,0],"doom_z":[1,5,66,"",[["doom_n",3]],[["doom_c",3],["doom_d",3]],0,0],"du_m":[5,1,15,"",[],[],0,0],"dp_berserk":[1,3,30,"dp_undead",[["du_m",2]],[],0,0],"dp_undead":[1,3,30,"dp_berserk",[["du_m",2]],[],0,0],"du_z":[1,5,65,"",[["du_m",5]],[["dp_berserk",1],["dp_undead",1]],0,0],"dp_blood":[5,1,1,"",[],[],0,1],"dp_rage":[5,1,1,"",[],[],0,1],"dp_thirst":[3,1,15,"",[],[],5,1],"dp_cruel":[3,1,15,"",[],[],5,1],"dp_abyss":[10,1,45,"",[],[],10,1]}'::jsonb, true), updated_at = now() where k = 'loot_beta';

commit;
