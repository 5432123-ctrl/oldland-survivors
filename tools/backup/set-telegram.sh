#!/usr/bin/env bash
# OLDLAND 營運警報：設定 Telegram Bot（經營者自己在 VPS 上執行；AI 不經手憑證）。
#
#   sudo bash /opt/oldland-backup/set-telegram.sh
#
# 會做的事：
#   1. 讓你貼上 Bot token（輸入時不顯示），用 getMe 確認 token 有效、顯示 bot 的帳號名稱。
#   2. 請你在手機的 Telegram 對這個 bot 按「開始」（/start），再從 getUpdates 找出你的私人 chat id。
#   3. 寫進 /etc/oldland-backup/telegram.env（root 0600），從 VPS 送一則測試私訊。
#   4. 告訴你 Supabase Vault 要填的名稱（值由你自己在儀表板輸入，這支程式不會顯示 token）。
# token 不會出現在指令列參數、log、終端機畫面或 git；chat id 只顯示在你自己的終端機上（Vault 要用）。
set -Eeuo pipefail
umask 077
ETC=${OLB_ETC:-/etc/oldland-backup}
OUT=$ETC/telegram.env
[ "$(id -u)" = 0 ] || { echo "請用 root 執行" >&2; exit 1; }
command -v curl >/dev/null && command -v python3 >/dev/null || { echo "需要 curl 與 python3" >&2; exit 1; }
api() { # $1 = 方法（getMe／getUpdates／sendMessage）；其餘參數給 curl。token 從標準輸入給 curl，不進指令列
    local m=$1; shift
    printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$TOKEN" "$m" | curl -sS -m 20 -K - "$@" 2>/dev/null || echo '{"ok":false}'
}
jget() { python3 -c 'import json,sys
try: d = json.loads(sys.stdin.read())
except Exception: d = {}
print(eval(sys.argv[1], {"d": d}) if d.get("ok") else "")' "$1"; }

echo "== OLDLAND 營運警報：Telegram Bot 設定"
echo "還沒有 bot：在 Telegram 搜尋 @BotFather → /newbot → 取名 → 拿到一串像 123456789:AA... 的 token。"
read -rsp "貼上 Bot token（輸入時不會顯示）：" TOKEN; echo
TOKEN=$(printf '%s' "$TOKEN" | tr -d '[:space:]')
[[ "$TOKEN" =~ ^[0-9]{5,15}:[A-Za-z0-9_-]{30,}$ ]] || { echo "格式不對（應該是 數字:英數字）。沒有寫入任何東西。" >&2; exit 1; }
BOT=$(api getMe | jget 'd["result"]["username"]')
[ -n "$BOT" ] || { echo "Telegram 不認得這個 token（getMe 失敗）。沒有寫入任何東西。" >&2; exit 1; }
echo "✓ token 有效：bot 是 @$BOT"
echo
echo "現在用手機打開 Telegram，搜尋 @$BOT，按「開始」（或傳 /start）。"
read -rp "傳好之後按 Enter…" _
CHATS=$(api getUpdates --data-urlencode 'allowed_updates=["message"]' | python3 -c 'import json,sys
try: d = json.loads(sys.stdin.read())
except Exception: d = {}
seen = {}
for u in d.get("result", []) if d.get("ok") else []:
    c = (u.get("message") or {}).get("chat") or {}
    if c.get("type") == "private": seen[c["id"]] = (c.get("first_name") or "") + ((" @" + c["username"]) if c.get("username") else "")
for k, v in seen.items(): print(f"{k}\t{v}")')
[ -n "$CHATS" ] || { echo "沒找到私訊。確認是對 @$BOT 按了開始，再執行一次。（若這個 bot 設過 webhook，getUpdates 會拿不到訊息）" >&2; exit 1; }
if [ "$(printf '%s\n' "$CHATS" | wc -l)" -gt 1 ]; then
    echo "這個 bot 收到不只一個人的私訊："; printf '%s\n' "$CHATS" | nl -w2 -s'. '
    read -rp "哪一個是你（輸入編號）：" PICK
    LINE=$(printf '%s\n' "$CHATS" | sed -n "${PICK}p")
else LINE=$CHATS; fi
CHAT=${LINE%%$'\t'*}; WHO=${LINE#*$'\t'}
[[ "$CHAT" =~ ^-?[0-9]{3,20}$ ]] || { echo "chat id 不正確，沒有寫入。" >&2; exit 1; }
echo "✓ 你的私人 chat：$WHO（chat id $CHAT）"
printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_CHAT_ID=%s\n' "$TOKEN" "$CHAT" > "$OUT.tmp"
chmod 600 "$OUT.tmp"; mv "$OUT.tmp" "$OUT"
# 舊的 backup.env 裡的通知欄位（已取消 Discord；Telegram 改放 telegram.env）拿掉，避免混淆
[ -f "$ETC/backup.env" ] && sed -i '/^DISCORD_WEBHOOK_URL=/d; /^TELEGRAM_BOT_TOKEN=/d; /^TELEGRAM_CHAT_ID=/d; /^# 失敗通知/d' "$ETC/backup.env"
echo "✓ 已寫入 $OUT（root 0600）"
OK=$(api sendMessage --data-urlencode "chat_id=$CHAT" --data-urlencode "text=✅ OLDLAND 營運警報已設定（VPS 端）。之後備份失敗、逾時、完整性驗證失敗與恢復正常都會傳到這裡。" | jget 'd["ok"]')
[ "$OK" = True ] && echo "✓ 已送出一則測試私訊，請看手機" || echo "✗ 測試私訊送出失敗，請檢查後重跑" >&2
cat <<MSG

== 最後一步：資料庫端（逾時監控與恢復通知由資料庫送，VPS 停擺時也能通知）
在 Supabase 儀表板 → Integrations → Vault → Secrets → Add new secret：
  Name：ops_notify_telegram
  Secret：<你的 Bot token>|$CHAT      （token 和 chat id 中間是一條直線 |，不要有空白）
token 請自己貼，不要貼到聊天或任何文件裡。之前若建過 ops_notify_discord，可以刪掉。
填好後告訴 AI「Vault 填好了」，它會在 SQL Editor 跑 select public._ops_notify_test(); 驗證資料庫端。
MSG
unset TOKEN
