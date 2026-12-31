-- 哥布林之夜的單場金幣上限：終局王登場後怪潮照常全速，上限原本當成四成（創辦人 2026-12-31 同意修正）。可重複執行。
begin;
set local lock_timeout = '3s';
do $chk$ begin
    if (select md5(replace(p.prosrc, chr(13), '')) from pg_proc p where p.oid = 'public._gold_cap(jsonb,integer,numeric,numeric,integer,numeric,jsonb)'::regprocedure) not in ('50b01d0a1f238a72e8652fe1bc860f64', '5dd693447e090f24830024b9a5f1bf43') then raise exception '線上的 _gold_cap 和預期不同，停止'; end if;
    if (select v #>> '{dg,goblin,pre}' from public.game_config where k = 'loot') is distinct from 'g_' then raise exception '掉落設定和預期不同，停止'; end if;
end $chk$;
create or replace function public._gold_cap(p_dg jsonb, p_diff integer, p_t numeric, p_el numeric, p_elites integer, p_greed numeric, p_cfg jsonb) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
    gp   jsonb := p_cfg -> 'gp';
    t    numeric := greatest(coalesce(p_t, 0), 0);
    lt   numeric := coalesce((p_dg ->> 'lt')::numeric, 600);
    kt   numeric := coalesce((p_dg ->> 'kt')::numeric, 300);
    lc   numeric := coalesce((p_dg ->> 'lc')::numeric, (gp ->> 'lc')::numeric, 1); -- 終局王登場後的出怪倍率：副本自己的 dg.lc 優先（哥布林之夜 1：怪潮不減速），沒有就用 gp.lc
    nw   integer;
    i    integer;
    a    numeric;
    b    numeric;
    mobs numeric := 0;
    e    jsonb;
    lo   numeric;
    hi   numeric;
    m    numeric;             -- 金幣倍率（裝備 × 副本）
    co   numeric;
    n    numeric;             -- 一般怪掉的金幣枚數
    el   numeric;
    ech  numeric;
    fx   numeric := 0;        -- 固定精英（寶箱必掉）
    bs   numeric := 0;        -- 王
    s    numeric;
    vr   numeric;
begin
    if p_el < 3 then return 0; end if; -- 開場 3 秒內還來不及打倒怪再撿到金幣
    if jsonb_typeof(gp) is distinct from 'object' or jsonb_typeof(p_dg -> 'gv') is distinct from 'array' or jsonb_typeof(p_dg -> 'ew') is distinct from 'array' then
        return floor(public._at(p_dg -> 'coin', p_diff) * (100 * least(1, p_el / 300) + 2.0 * t));
    end if;
    nw := jsonb_array_length(p_dg -> 'ew');
    for i in 0 .. nw - 1 loop
        a := (p_dg -> 'ew' -> i ->> 0)::numeric;
        b := least(t, lt, case when i < nw - 1 then (p_dg -> 'ew' -> (i + 1) ->> 0)::numeric else lt end);
        if b > a then mobs := mobs + (p_dg -> 'ew' -> i ->> 1)::numeric * (b - a); end if;
    end loop;
    mobs := mobs + (p_dg -> 'ew' -> (nw - 1) ->> 1)::numeric * lc * greatest(t - lt, 0);
    for e in select x from jsonb_array_elements(gp -> 'ev') x loop if t >= (e ->> 0)::numeric then mobs := mobs + (e ->> 1)::numeric; end if; end loop;
    mobs := mobs * coalesce(public._at(p_dg -> 'en', p_diff), 1);
    e := p_dg -> 'gv' -> least(greatest(p_diff, 0), jsonb_array_length(p_dg -> 'gv') - 1); lo := (e ->> 0)::numeric; hi := (e ->> 1)::numeric;
    m := greatest(coalesce(p_greed, 1), 1) * coalesce(case when jsonb_typeof(p_dg -> 'gr') = 'array' then public._at(p_dg -> 'gr', p_diff) end, 1);
    co := public._at(gp -> 'co', p_diff); ech := public._at(gp -> 'ech', p_diff);
    n := mobs * (gp ->> 'p')::numeric * public._at(gp -> 'cd', p_diff);
    s := n * ((lo + hi) / 2 * m + 1);
    vr := n * ((lo * lo + lo * hi + hi * hi) / 3) * m * m;
    -- 精英：固定出現的寶箱必掉，其餘依機率
    for e in select x from jsonb_array_elements(p_dg -> 'ef') x loop if t + 5 >= (e ->> 0)::numeric then fx := fx + (e ->> 1)::numeric; end if; end loop;
    el := greatest(least(public._elite_cap(p_dg, p_diff, p_el), greatest(coalesce(p_elites, 0), 0) + (gp ->> 'em')::numeric), 0); fx := least(fx, el);
    a := (gp ->> 'ch')::numeric * co * m;                                                          -- 一個寶箱的金幣
    s := s + el * (gp ->> 'ec')::numeric * ((gp ->> 'cv')::numeric * co * m + 1) + (fx + (el - fx) * ech) * (a + 1);
    vr := vr + (el - fx) * ech * (1 - ech) * a * a;
    -- 王：時間到了才算（一般王 kmax 隻，第二隻和終局王一起出現）
    if t + 5 >= kt then bs := least(1, public._at(p_dg -> 'kmax', p_diff)); end if;
    if t + 5 >= lt then bs := public._at(p_dg -> 'kmax', p_diff) + 1; end if;
    s := s + bs * ((gp ->> 'bc')::numeric * ((gp ->> 'cv')::numeric * co * m + 1) + a + 1);
    return ceil(s + (gp ->> 'z')::numeric * sqrt(vr));
end $$;
update public.game_config set v = jsonb_set(v, '{dg,goblin,lc}', '1'::jsonb) where k in ('loot', 'loot_beta') and v #> '{dg,goblin}' is not null;
do $chk$ begin
    if (select v #>> '{dg,goblin,lc}' from public.game_config where k = 'loot') is distinct from '1' then raise exception '套用後核對失敗，全部還原'; end if;
end $chk$;
commit;
select md5(replace(p.prosrc, chr(13), '')) as fn, (select v #> '{dg,goblin,lc}' from public.game_config where k = 'loot') as lc from pg_proc p where p.oid = 'public._gold_cap(jsonb,integer,numeric,numeric,integer,numeric,jsonb)'::regprocedure;
