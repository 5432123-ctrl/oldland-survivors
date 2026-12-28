-- 封測 PVP 資料匯出（唯讀；由 tools/pvp/export-cbt.mjs 呼叫，不要單獨執行：這裡的輸出還有帳號編號與名稱，去識別化在腳本裡做，不落地）。
-- 每一列是一筆 JSON：meta（筆數、設定）→ battle → replay → ladder → day → week → reward。
begin transaction isolation level repeatable read read only;
select jsonb_build_object('t', 'meta', 'at', now(), 'site', (select g.v #>> '{}' from public.game_config g where g.k = 'env_name'), 'wk', public._raid_wk(),
    'n', jsonb_build_object('battle', (select count(*) from public.pvp_battles), 'replay', (select count(*) from public.pvp_replays), 'ladder', (select count(*) from public.pvp_ladder),
        'part', (select count(*) from public.pvp_wk), 'week', (select count(*) from public.pvp_weeks), 'reward', (select count(*) from public.pvp_week_rw)),
    'cfg', (select g.v from public.game_config g where g.k = 'pvp'))::text;
select jsonb_build_object('t', 'battle', 'id', b.id, 'env', b.env, 'atk', b.atk, 'def', b.def, 'an', b.an, 'dn', b.dn, 'ac', b.ac, 'dc', b.dc, 'alv', b.alv, 'dlv', b.dlv, 'ark', b.ark, 'drk', b.drk, 'ark1', b.ark1, 'drk1', b.drk1,
    'seed', b.seed::text, 'init', b.init, 'inp', b.inp, 'claim', b.claim, 'res', b.res, 'st', b.st, 'win', b.win, 'vok', b.vok, 'cv', b.cv, 'flag', b.flag, 'tries', b.tries, 't0', b.t0, 'sub_at', b.sub_at, 'done_at', b.done_at)::text
    from public.pvp_battles b order by b.t0, b.id;
select jsonb_build_object('t', 'replay', 'id', r.battle, 'data', r.data, 'keep', r.keep, 'at', r.at)::text from public.pvp_replays r order by r.at, r.battle;
select jsonb_build_object('t', 'ladder', 'env', l.env, 'uid', l.user_id, 'rk', l.rk, 'best', l.best, 'champ', l.champ, 'w', l.w, 'l', l.l, 'dw', l.dw, 'dl', l.dl, 'joined_at', l.joined_at, 'last_at', l.last_at)::text from public.pvp_ladder l order by l.env, l.rk;
select jsonb_build_object('t', 'part', 'env', k.env, 'uid', k.user_id, 'wk', k.wk, 'n', k.n)::text from public.pvp_wk k order by k.env, k.wk, k.user_id;
select jsonb_build_object('t', 'week', 'env', w.env, 'wk', w.wk, 'at', w.at, 'n', w.n, 'note', w.note)::text from public.pvp_weeks w order by w.env, w.wk;
select jsonb_build_object('t', 'reward', 'env', w.env, 'wk', w.wk, 'uid', w.user_id, 'rk', w.rk, 'code', w.code, 'dia', w.dia)::text from public.pvp_week_rw w order by w.env, w.wk, w.rk;
commit;
