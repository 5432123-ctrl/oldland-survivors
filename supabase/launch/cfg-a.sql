-- 正式開服 開發線 A（經濟數值）：既有資料庫的設定更新。可以重複執行。
--
-- 套用順序（不能顛倒）：
--   1. supabase/schema.sql      先有 _enh_tab 與新的 _run_drop／run_respin
--   2. supabase/loot.sql        掉落表 v21、地獄撿取金幣、祝福強化石製作費、強化表 enh（這份會直接覆寫舊設定）
--      supabase/loot-beta.sql   只有存在 loot_beta 設定的資料庫（內測服＋Beta）要跑；內容和 loot.sql 相同
--   3. 這一份                   loot.sql 管不到、又不會被 on conflict do nothing 更新的設定，最後做核對
-- 1 和 2 之間強化會暫時失敗（讀不到強化表就中止，不扣任何東西），所以要在維護中一起套。

begin;

-- 藥水不再從怪物掉落（創辦人裁定，維持取消）：兩站都關
insert into public.game_config (k, v) values ('potdrop', '{"on":{"prod":"off","beta":"off"}}'::jsonb)
    on conflict (k) do update set v = excluded.v;

-- 核對：任何一項不符就整份取消並說明原因
do $$
declare
    c  jsonb := (select v from public.game_config where k = 'loot');
    b  jsonb := (select v from public.game_config where k = 'loot_beta');
    e  jsonb := public._enh_tab();
    dg text;
begin
    if coalesce((c ->> 'v')::integer, 0) < 21 then raise exception '掉落表不是 v21 以上：先跑 supabase/loot.sql'; end if;
    if c ? 'respin' or c ? 'dia' or c ? 'reroll' then raise exception '掉落設定還有轉盤：先跑 supabase/loot.sql'; end if;
    if b is not null and b is distinct from c then raise exception 'loot_beta 和 loot 不同：先跑 supabase/loot-beta.sql'; end if;
    if e -> 'g' is distinct from '[50,100,150,200,250,300,2500,3750,5000,7500,20000,30000,40000,60000,100000]'::jsonb then raise exception '強化費用不是正式開服的數值'; end if;
    if (c -> 'bless' -> 'craft' ->> 'g')::integer is distinct from 1000 then raise exception '祝福強化石製作費不是 1000'; end if;
    foreach dg in array array['goblin', 'crypt', 'castle', 'forge'] loop
        if (c -> 'dg' -> dg -> 'gr' ->> 2)::numeric is distinct from (case dg when 'goblin' then 0.7 when 'crypt' then 0.65 when 'castle' then 0.55 else 0.5 end) then raise exception '% 地獄撿取金幣倍率不對', dg; end if;
        if c -> 'dg' -> dg ? 'board' or c -> 'dg' -> dg ? 'spin' then raise exception '% 還有轉盤設定', dg; end if;
    end loop;
end $$;

commit;

-- 套用後給人看的摘要（唯讀）
select d.key as dungeon, d.value -> 'coin' as coin_cap, d.value -> 'gr' as pick_rate,
       coalesce(d.value -> 'pk', c.v -> 'pk') -> 2 as hell_king, coalesce(d.value -> 'pl', c.v -> 'pl') -> 2 as hell_lord
    from public.game_config c, jsonb_each(c.v -> 'dg') d where c.k = 'loot' order by 1;
