#!/usr/bin/env bash
# oldland-cbtclose.sh 的模擬測試（全部用假的指令，不連資料庫、不送 Telegram、不備份）：bash tools/cbtclose/test-cbtclose.sh
set -u; H=$(cd "$(dirname "$0")" && pwd); W=$(mktemp -d); bad=0; T0=1000000
mk() { printf '#!/usr/bin/env bash\n%s\n' "$2" > "$W/$1"; chmod +x "$W/$1"; }
mk probe "cat $W/p.json"; mk state "cat $W/s.json"; mk backup "echo \"\$1\" >> $W/bk; [ ! -e $W/bkfail ]"; mk tg "echo \"\$1\" >> $W/tglog"
run() { CC_T0=$T0 CC_NOW=$((T0 + $1)) CC_ST=$W/st CC_PROBE=$W/probe CC_STATE=$W/state CC_BACKUP=$W/backup CC_TG=$W/tg bash "$H/oldland-cbtclose.sh" >> "$W/log" 2>&1; }
n() { [ -f "$W/$1" ] && wc -l < "$W/$1" | tr -d ' ' || echo 0; }
ok() { if [ "$1" = "$2" ]; then echo "✓ $3"; else echo "✗ $3（$1 ≠ $2）"; bad=1; fi; }
reset() { rm -rf "$W/st" "$W/bk" "$W/tglog" "$W/bkfail"; echo '{}' > "$W/p.json"; echo '{}' > "$W/s.json"; }
reset; echo '{"st":"wait","job":true}' > "$W/s.json"; run -4000; run -3000; run -2900; echo '{"next":{"kind":"cbt"},"ops":{"maint":null}}' > "$W/p.json"; run -500; run -100
echo '{"next":null,"ops":{"maint":{"kind":"cbt"}}}' > "$W/p.json"; run 20; run 70; echo '{"st":"closed","job":true}' > "$W/s.json"; run 610; ok "$(n bk)" 0 '名單還沒凍結：不備份'
echo '{"st":"frozen","rec":{"total":170},"roster":{"rows":180,"a_ok":80}}' > "$W/s.json"; run 670; run 730; ok "$(cat "$W/bk")" cbt-end '凍結後只備份一次'; ok "$(n tglog)" 0 '一切正常：不推播'; ok "$([ -e "$W/st/done" ] && echo y)" y '完成記號'
reset; run -3000; run -2940; ok "$(n tglog)" 1 '排程不見：關服前一小時就警報，15 分鐘內不重複'; run -500; ok "$(n tglog)" 2 '沒有倒數：警報'; run 30; ok "$(n tglog)" 2 '剛到點先不急'; run 60; ok "$(n tglog)" 3 '過了 22:00 沒關服：警報'; run 2200; ok "$(n tglog)/$(cat "$W/bk")" 5/cbt-end-nofreeze '名單一直沒凍結：警報並照樣備份'
reset; echo '{"ops":{"maint":{"kind":"cbt"}}}' > "$W/p.json"; echo '{"st":"closed","partial_at":"x"}' > "$W/s.json"; run 1900; run 1960; ok "$(cat "$W/bk")/$(n tglog)" cbt-end-partial/1 '結算沒完成：先備份暫存名單並通知'; echo '{"st":"frozen"}' > "$W/s.json"; run 2020; ok "$(tail -1 "$W/bk")" cbt-end '結算完成後再備份最終版'
reset; echo '{"ops":{"maint":{"kind":"cbt"}}}' > "$W/p.json"; echo '{"st":"frozen"}' > "$W/s.json"; touch "$W/bkfail"; run 700; run 760; ok "$(n tglog)" 0 '備份失敗兩次：先重試'; run 820; ok "$(n tglog)" 1 '連續三次失敗：警報'; rm "$W/bkfail"; run 880; ok "$([ -e "$W/st/done" ] && echo y)" y '之後成功就完成'
rm -rf "$W"; [ $bad = 0 ] && echo 全部通過 || echo 有失敗; exit $bad
