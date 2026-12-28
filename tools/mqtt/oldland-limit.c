/*
 * OLDLAND 自架 MQTT 的流量保護外掛（mosquitto 2.0 plugin v5；2026-12-16）。安裝與說明：tools/mqtt/README.md〈流量保護〉。
 *
 * 保證的事：
 *   1. 每條連線各自的「訊息數／秒」與「位元組／秒」上限（token bucket，可短暫爆發），超過的發佈直接丟掉、不轉送。
 *   2. 會送給大廳所有人的頻道（p/<id>、m、c、rs、b、k、v）另外有更緊的每條連線上限與每則大小上限；
 *      再加上整個入口（listener）合計的上限（保險絲：多條連線一起灌也只會讓大廳變慢，不會把所有手機和主機拖垮）。
 *   3. 只接受遊戲用到的主題形狀與各自的大小上限（觀戰 s/、團本 r/ 最多 32 KB；其他都很小）；其他一律丟掉。
 *   4. 訂閱只接受遊戲用到的形狀（萬用字元只有 p/# 與 r/<代號>/#），每條連線最多 max_subs 個。
 *   5. 一直超過上限（違規分數累積到 strike_kick）就斷開那條連線（遺囑照常送出：別人畫面上的角色會消失）。
 *   6. 遺囑（will）也走同一套主題與大小檢查。帶 retain 的發佈、MQTT 5 的訊息屬性（user property 等）一律丟掉（遊戲只用 MQTT 3.1.1、從不保留）。
 *
 * 不保證的事（README〈剩餘風險〉）：連線之前的事（Caddy＋oldland-mqtt-auth 管）；WebSocket 上單一封包的記憶體上限
 * （mosquitto 2.0 的 WebSocket 路徑不檢查 max_packet_size）；同一個人開很多條連線（每條各自一份額度，靠驗證服務的每 IP 限速）。
 *
 * 設定（plugin_opt_*，都可以省略）：tag（記錄用的名字）、mode（enforce＝丟掉／斷線；observe＝只計數記錄，用來先觀察）、
 *   all_msgs、all_msgs_burst、all_bytes、all_bytes_burst、fan_msgs、fan_msgs_burst、fan_bytes、fan_bytes_burst、
 *   small_msgs、small_msgs_burst、global_msgs、global_bytes、strike_kick、strike_decay、max_subs、log_interval（摘要間隔秒數）。
 * 記錄（log_type warning）：斷線一行 "oldland-limit[<tag>]: kick ..."（每分鐘最多 30 行）；每分鐘有事才寫一行摘要
 *   "oldland-limit[<tag>]: 60s drop=… dropB=… kick=… fuse=… subdeny=… clients=…"（oldland-mqtt-mon.sh 會加總與通報）。
 */
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <mosquitto.h>
#include <mosquitto_broker.h>
#include <mosquitto_plugin.h>

#define ROOT "oldland-survivors/v1/"
#define ROOTLEN 21
#define NB 4096         /* 雜湊表的桶數（2 的次方） */
#define MAXSUB 64       /* 每條連線最多記幾個訂閱（max_subs 的硬上限） */
#define MAXENT 50000    /* 追蹤的連線數上限：超過就不追蹤新連線（放行，並記錄一次） */

enum { C_BAD = 0, C_FAN, C_BIG, C_SMALL };

typedef struct ent {
	struct ent *next;
	const struct mosquitto *client;
	double last, seen;              /* 上次補充額度、上次有動作（秒，單調時鐘） */
	double am, ab, fm, fb, sm;      /* 額度：全部訊息、全部位元組、大廳訊息、大廳位元組、小型點對點訊息 */
	double strikes;                 /* 違規分數（隨時間遞減） */
	int nsub;
	uint64_t sub[MAXSUB];           /* 已訂閱主題的雜湊（不含 mount_point） */
} ent;

typedef struct {
	mosquitto_plugin_id_t *pid;
	char tag[24];
	bool enforce;
	double all_m, all_mb, all_b, all_bb;
	double fan_m, fan_mb, fan_b, fan_bb;
	double sm_m, sm_mb;
	double g_m, g_b, gm, gb, glast;
	double strike_kick, strike_decay;
	int max_subs;
	ent *tab[NB];
	size_t n;
	bool full_logged;
	unsigned long drop, dropb, kick, fuse, subdeny, kicklog;
	double last_log, last_sweep, log_iv;
} ctx;

static double now_s(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static size_t hidx(const struct mosquitto *p)
{
	uint64_t x = (uint64_t)(uintptr_t)p;
	x ^= x >> 17; x *= 0x9E3779B97F4A7C15ull; x ^= x >> 29;
	return (size_t)(x & (NB - 1));
}

static uint64_t fnv(const char *s)
{
	uint64_t h = 1469598103934665603ull;
	while(*s){ h ^= (unsigned char)*s++; h *= 1099511628211ull; }
	return h;
}

static double mind(double a, double b) { return a < b ? a : b; }

static ent *find(ctx *c, const struct mosquitto *client, bool create, double t)
{
	size_t i = hidx(client);
	ent *e;
	for(e = c->tab[i]; e; e = e->next){
		if(e->client == client) return e;
	}
	if(!create) return NULL;
	if(c->n >= MAXENT){
		if(!c->full_logged){
			c->full_logged = true;
			mosquitto_log_printf(MOSQ_LOG_WARNING, "oldland-limit[%s]: table full (%d), new clients not tracked", c->tag, MAXENT);
		}
		return NULL;
	}
	e = calloc(1, sizeof(ent));
	if(!e) return NULL;
	e->client = client;
	e->last = e->seen = t;
	/* 新連線先給一半的爆發額度：被斷線後一直重新連線的人，每次能多送的量也只有一半 */
	e->am = c->all_mb / 2; e->ab = c->all_bb / 2; e->fm = c->fan_mb / 2; e->fb = c->fan_bb / 2; e->sm = c->sm_mb / 2;
	e->next = c->tab[i];
	c->tab[i] = e;
	c->n++;
	return e;
}

static void drop_ent(ctx *c, const struct mosquitto *client)
{
	size_t i = hidx(client);
	ent **pp = &c->tab[i];
	while(*pp){
		if((*pp)->client == client){
			ent *e = *pp;
			*pp = e->next;
			free(e);
			c->n--;
			return;
		}
		pp = &(*pp)->next;
	}
}

static void refill(ctx *c, ent *e, double t)
{
	double dt = t - e->last;
	if(dt > 0){
		e->am = mind(c->all_mb, e->am + c->all_m * dt);
		e->ab = mind(c->all_bb, e->ab + c->all_b * dt);
		e->fm = mind(c->fan_mb, e->fm + c->fan_m * dt);
		e->fb = mind(c->fan_bb, e->fb + c->fan_b * dt);
		e->sm = mind(c->sm_mb, e->sm + c->sm_m * dt);
		e->strikes -= c->strike_decay * dt;
		if(e->strikes < 0) e->strikes = 0;
		e->last = t;
	}
	e->seen = t;
}

/* 去掉 mount_point（int/、pub/ … 一層）：回傳從 ROOT 開始的位置；不是遊戲主題回傳 NULL */
static const char *at_root(const char *t)
{
	if(strncmp(t, ROOT, ROOTLEN) == 0) return t;
	const char *s = strchr(t, '/');
	if(s && strncmp(s + 1, ROOT, ROOTLEN) == 0) return s + 1;
	return NULL;
}

/* ROOT 之後的頻道代號（town1、beta1、pub1、dev、loadtest…：小寫英數 1～16 字）之後的位置 */
static const char *after_lobby(const char *root)
{
	const char *t = root + ROOTLEN;
	int n = 0;
	while(t[n] && t[n] != '/'){
		char ch = t[n];
		if(!((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9'))) return NULL;
		if(++n > 16) return NULL;
	}
	if(n == 0 || t[n] != '/') return NULL;
	return t + n + 1;
}

/* 一段代號（玩家、觀戰、團本頻道、語音代號）：英數與 _ -，1～max 字；回傳長度，不合規則回傳 0 */
static size_t seg(const char *s, size_t max)
{
	size_t n = 0;
	while(s[n] && s[n] != '/'){
		char ch = s[n];
		if(!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-')) return 0;
		if(++n > max) return 0;
	}
	return n;
}

static bool one_of(const char *r)
{
	return !strcmp(r, "c") || !strcmp(r, "rs") || !strcmp(r, "b") || !strcmp(r, "k") || !strcmp(r, "v");
}

/* 發佈的主題（頻道之後的部分）→ 種類與每則大小上限 */
static int pub_class(const char *r, uint32_t *max)
{
	size_t n;
	if(!r) return C_BAD;
	if(!strcmp(r, "m")){ *max = 64; return C_FAN; } /* 城鎮移動（2026-12-28，約 30 B；沒有代號，內容帶著） */
	if(one_of(r)){ *max = 2048; return C_FAN; }
	if(r[0] && r[1] == '/'){
		const char *s = r + 2;
		switch(r[0]){
			case 'p': n = seg(s, 40); if(n && !s[n]){ *max = 2048; return C_FAN; } break;   /* 名片（約 200 B）、心跳（約 20 B） */
			case 's': n = seg(s, 40); if(n && !s[n]){ *max = 32768; return C_BIG; } break;  /* 觀戰快照（SPEC.buf 32 KB） */
			case 'w': n = seg(s, 40); if(n && !s[n]){ *max = 1024; return C_SMALL; } break; /* 觀眾報到／彈幕、私訊、只回給剛進村的人的名片（約 250 B） */
			case 'f': n = seg(s, 40); if(n && !s[n]){ *max = 64; return C_SMALL; } break;   /* 戰友提示（4 位元組以內） */
			case 'r': /* 團本 r/<代號>/p、r/<代號>/s */
				n = seg(s, 64);
				if(n && s[n] == '/' && (s[n + 1] == 'p' || s[n + 1] == 's') && !s[n + 2]){ *max = 32768; return C_BIG; }
				break;
		}
	}
	return C_BAD;
}

/* 訂閱的形狀：m、c、rs、b、k、v、p/#、s/<id>、w/<id>、f/<id>、r/<代號>/# */
static bool sub_ok(const char *r)
{
	size_t n;
	if(!r) return false;
	if(one_of(r) || !strcmp(r, "m") || !strcmp(r, "p/#")) return true;
	if(r[0] && r[1] == '/'){
		const char *s = r + 2;
		switch(r[0]){
			case 's': case 'w': case 'f': n = seg(s, 40); return n && !s[n];
			case 'r': n = seg(s, 64); return n && s[n] == '/' && s[n + 1] == '#' && !s[n + 2];
		}
	}
	return false;
}

static const char *cid(const struct mosquitto *client)
{
	const char *id = mosquitto_client_id(client);
	return id ? id : "?";
}

/* 違規：記分、記錄；回傳給 mosquitto 的結果（丟掉＝ACL_DENIED；斷線＝其他錯誤碼，handle__publish 會中斷這條連線） */
static int violate(ctx *c, ent *e, const struct mosquitto *client, uint32_t bytes, double pts, const char *why)
{
	c->drop++;
	c->dropb += bytes;
	if(e){
		e->strikes += pts;
		if(e->strikes >= c->strike_kick){
			e->strikes = 0;
			c->kick++;
			if(c->kicklog < 30){
				c->kicklog++;
				mosquitto_log_printf(MOSQ_LOG_WARNING, "oldland-limit[%s]: kick id=%s why=%s%s", c->tag, cid(client), why, c->enforce ? "" : " (observe)");
			}
			if(c->enforce) return MOSQ_ERR_ADMINISTRATIVE_ACTION;
		}
	}
	return c->enforce ? MOSQ_ERR_ACL_DENIED : MOSQ_ERR_PLUGIN_DEFER;
}

static int cb_acl(int event, void *event_data, void *userdata)
{
	struct mosquitto_evt_acl_check *ed = event_data;
	ctx *c = userdata;
	(void)event;

	if(ed->access == MOSQ_ACL_READ) return MOSQ_ERR_PLUGIN_DEFER; /* 送給訂閱者：不管（acl_file 照常檢查） */

	double t = now_s();
	const char *root = at_root(ed->topic);

	if(ed->access == MOSQ_ACL_UNSUBSCRIBE){
		ent *e = root ? find(c, ed->client, false, t) : NULL;
		if(e){
			uint64_t h = fnv(root);
			for(int i = 0; i < e->nsub; i++){
				if(e->sub[i] == h){ e->sub[i] = e->sub[--e->nsub]; break; }
			}
			e->seen = t;
		}
		return MOSQ_ERR_PLUGIN_DEFER;
	}

	if(ed->access == MOSQ_ACL_SUBSCRIBE){
		if(!root || !sub_ok(after_lobby(root))){
			c->subdeny++;
			return c->enforce ? MOSQ_ERR_ACL_DENIED : MOSQ_ERR_PLUGIN_DEFER;
		}
		ent *e = find(c, ed->client, true, t);
		if(e){
			uint64_t h = fnv(root);
			e->seen = t;
			for(int i = 0; i < e->nsub; i++){
				if(e->sub[i] == h) return MOSQ_ERR_PLUGIN_DEFER;
			}
			if(e->nsub >= c->max_subs){
				c->subdeny++;
				return c->enforce ? MOSQ_ERR_ACL_DENIED : MOSQ_ERR_PLUGIN_DEFER;
			}
			e->sub[e->nsub++] = h;
		}
		return MOSQ_ERR_PLUGIN_DEFER;
	}

	if(ed->access != MOSQ_ACL_WRITE) return MOSQ_ERR_PLUGIN_DEFER;

	/* 發佈（以及連線時的遺囑）：主題形狀、大小、額度 */
	uint32_t max = 0, len = ed->payloadlen;
	size_t tl = strlen(ed->topic);
	int cls = (root && tl <= 160) ? pub_class(after_lobby(root), &max) : C_BAD;
	ent *e = find(c, ed->client, true, t);

	if(cls == C_BAD) return violate(c, e, ed->client, len, 10, "topic");
	if(ed->retain) return violate(c, e, ed->client, len, 10, "retain"); /* 遊戲從不用 retain（$SYS 統計要保留，所以不關掉 retain_available） */
	if(len > max) return violate(c, e, ed->client, len, 10, "size");
	if(!e) return MOSQ_ERR_PLUGIN_DEFER; /* 沒有追蹤（表滿了）：放行 */

	refill(c, e, t);
	double cost = (double)len + (double)tl;
	if(e->am < 1 || e->ab < cost) return violate(c, e, ed->client, len, 1, "rate");
	if(cls == C_FAN && (e->fm < 1 || e->fb < cost)) return violate(c, e, ed->client, len, 1, "rate-lobby");
	if(cls == C_SMALL && e->sm < 1) return violate(c, e, ed->client, len, 1, "rate-small");
	if(cls == C_FAN){ /* 整個入口的大廳保險絲 */
		double dt = t - c->glast;
		if(dt > 0){
			c->gm = mind(c->g_m * 2, c->gm + c->g_m * dt);
			c->gb = mind(c->g_b * 2, c->gb + c->g_b * dt);
			c->glast = t;
		}
		if(c->gm < 1 || c->gb < cost){
			c->fuse++;
			c->drop++;
			c->dropb += len;
			return c->enforce ? MOSQ_ERR_ACL_DENIED : MOSQ_ERR_PLUGIN_DEFER;
		}
		c->gm -= 1; c->gb -= cost;
		e->fm -= 1; e->fb -= cost;
	}else if(cls == C_SMALL){
		e->sm -= 1;
	}
	e->am -= 1; e->ab -= cost;
	return MOSQ_ERR_PLUGIN_DEFER;
}

/* MQTT 5 的訊息屬性不在 payloadlen 裡、但會轉送給每個訂閱者：遊戲不用，一律丟掉 */
static int cb_message(int event, void *event_data, void *userdata)
{
	struct mosquitto_evt_message *ed = event_data;
	ctx *c = userdata;
	(void)event;
	if(!ed->properties) return MOSQ_ERR_SUCCESS;
	ent *e = find(c, ed->client, false, now_s());
	int rc = violate(c, e, ed->client, ed->payloadlen, 10, "props");
	return rc == MOSQ_ERR_PLUGIN_DEFER ? MOSQ_ERR_SUCCESS : rc;
}

static int cb_disconnect(int event, void *event_data, void *userdata)
{
	struct mosquitto_evt_disconnect *ed = event_data;
	(void)event;
	drop_ent(userdata, ed->client);
	return MOSQ_ERR_SUCCESS;
}

static int cb_tick(int event, void *event_data, void *userdata)
{
	ctx *c = userdata;
	(void)event; (void)event_data;
	double t = now_s();
	if(t - c->last_sweep >= 10){ /* 很久沒有動作、也沒有訂閱的紀錄（例如斷線後的遺囑檢查留下的）收掉 */
		c->last_sweep = t;
		for(size_t i = 0; i < NB; i++){
			ent **pp = &c->tab[i];
			while(*pp){
				ent *e = *pp;
				if(e->nsub == 0 && t - e->seen > 300){ *pp = e->next; free(e); c->n--; }
				else pp = &e->next;
			}
		}
	}
	if(t - c->last_log >= c->log_iv){
		if(c->drop || c->kick || c->subdeny){
			mosquitto_log_printf(MOSQ_LOG_WARNING, "oldland-limit[%s]: %.0fs drop=%lu dropB=%lu kick=%lu fuse=%lu subdeny=%lu clients=%zu%s",
					c->tag, c->log_iv, c->drop, c->dropb, c->kick, c->fuse, c->subdeny, c->n, c->enforce ? "" : " (observe)");
		}
		c->drop = c->dropb = c->kick = c->fuse = c->subdeny = c->kicklog = 0;
		c->last_log = t;
	}
	return MOSQ_ERR_SUCCESS;
}

int mosquitto_plugin_version(int supported_version_count, const int *supported_versions)
{
	for(int i = 0; i < supported_version_count; i++){
		if(supported_versions[i] == 5) return 5;
	}
	return -1;
}

static double opt(struct mosquitto_opt *o, int n, const char *key, double def)
{
	for(int i = 0; i < n; i++){
		if(!strcmp(o[i].key, key)){
			double v = atof(o[i].value);
			if(v > 0) return v;
		}
	}
	return def;
}

int mosquitto_plugin_init(mosquitto_plugin_id_t *identifier, void **userdata, struct mosquitto_opt *opts, int opt_count)
{
	ctx *c = calloc(1, sizeof(ctx));
	if(!c) return MOSQ_ERR_NOMEM;
	c->pid = identifier;
	snprintf(c->tag, sizeof(c->tag), "%s", "?");
	c->enforce = true;
	for(int i = 0; i < opt_count; i++){
		if(!strcmp(opts[i].key, "tag")) snprintf(c->tag, sizeof(c->tag), "%s", opts[i].value);
		if(!strcmp(opts[i].key, "mode")) c->enforce = strcmp(opts[i].value, "observe") != 0;
	}
	/* 預設額度：見 README〈流量保護〉的推算（用戶端最大的正常流量的 3 倍以上） */
	c->all_m = opt(opts, opt_count, "all_msgs", 60);
	c->all_mb = opt(opts, opt_count, "all_msgs_burst", 120);
	c->all_b = opt(opts, opt_count, "all_bytes", 524288);
	c->all_bb = opt(opts, opt_count, "all_bytes_burst", 1048576);
	c->fan_m = opt(opts, opt_count, "fan_msgs", 25);
	c->fan_mb = opt(opts, opt_count, "fan_msgs_burst", 50);
	c->fan_b = opt(opts, opt_count, "fan_bytes", 16384);
	c->fan_bb = opt(opts, opt_count, "fan_bytes_burst", 49152);
	c->sm_m = opt(opts, opt_count, "small_msgs", 5);
	c->sm_mb = opt(opts, opt_count, "small_msgs_burst", 15);
	c->g_m = opt(opts, opt_count, "global_msgs", 1500);
	c->g_b = opt(opts, opt_count, "global_bytes", 1048576);
	c->strike_kick = opt(opts, opt_count, "strike_kick", 200);
	c->strike_decay = opt(opts, opt_count, "strike_decay", 5);
	c->max_subs = (int)opt(opts, opt_count, "max_subs", 32);
	c->log_iv = opt(opts, opt_count, "log_interval", 60);
	if(c->max_subs > MAXSUB) c->max_subs = MAXSUB;
	c->gm = c->g_m * 2; c->gb = c->g_b * 2;
	c->glast = c->last_log = c->last_sweep = now_s();
	*userdata = c;

	int rc = mosquitto_callback_register(identifier, MOSQ_EVT_ACL_CHECK, cb_acl, NULL, c);
	if(!rc) rc = mosquitto_callback_register(identifier, MOSQ_EVT_MESSAGE, cb_message, NULL, c);
	if(!rc) rc = mosquitto_callback_register(identifier, MOSQ_EVT_DISCONNECT, cb_disconnect, NULL, c);
	if(!rc) rc = mosquitto_callback_register(identifier, MOSQ_EVT_TICK, cb_tick, NULL, c);
	mosquitto_log_printf(MOSQ_LOG_WARNING, "oldland-limit[%s]: %s all=%.0f/s %.0fB/s lobby=%.0f/s %.0fB/s global=%.0f/s %.0fB/s rc=%d",
			c->tag, c->enforce ? "enforce" : "observe", c->all_m, c->all_b, c->fan_m, c->fan_b, c->g_m, c->g_b, rc);
	return rc;
}

int mosquitto_plugin_cleanup(void *userdata, struct mosquitto_opt *opts, int opt_count)
{
	ctx *c = userdata;
	(void)opts; (void)opt_count;
	if(!c) return MOSQ_ERR_SUCCESS;
	mosquitto_callback_unregister(c->pid, MOSQ_EVT_ACL_CHECK, cb_acl, NULL);
	mosquitto_callback_unregister(c->pid, MOSQ_EVT_MESSAGE, cb_message, NULL);
	mosquitto_callback_unregister(c->pid, MOSQ_EVT_DISCONNECT, cb_disconnect, NULL);
	mosquitto_callback_unregister(c->pid, MOSQ_EVT_TICK, cb_tick, NULL);
	for(size_t i = 0; i < NB; i++){
		ent *e = c->tab[i];
		while(e){ ent *nx = e->next; free(e); e = nx; }
	}
	free(c);
	return MOSQ_ERR_SUCCESS;
}
