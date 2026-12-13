// OLDLAND 語音測試核心（壓測、權限探測、機器人留房）。兩個地方會用：
//   ① tools/voice-loadtest.html（無頭 Chrome，憑證檔模式）
//   ② Beta 遊戲頁（GM 已登入，先在頁面上點一下讓瀏覽器允許音訊）：在開發者主控台執行
//        eval(await (await fetch('https://raw.githubusercontent.com/5432123-ctrl/oldland-survivors/<commit>/tools/voice-loadtest.js')).text())
//        OL_LT.beta({ scenarios: [{ name: '20 人', n: 20, pubs: 3, dur: 60 }], probe: true, hold: true })
//      頁面用伺服器函式 gm_voice_test_tokens 自己拿測試憑證（只限 Beta 房間、30 分鐘），憑證只在這一頁的記憶體裡，不經過檔案、網址或對話。
//      注意：gm_voice_test_tokens 在 2026-12-13 壓測完成後已從資料庫移除；要再壓測時先從 git 歷史（f188363 的 supabase/schema.sql）暫時加回，測完再移除。
//      進度與結果放在 window.__OL_LT（log、status、result；只有統計與狀態）；hold 階段把 window.__OL_LT.cmd 設成 'rejoin1' 或 'stop' 控制機器人。
//      （公開網站連不到本機伺服器：瀏覽器會擋公開網頁呼叫 127.0.0.1，所以結果留在頁面裡讀取。）
// OL_LT.run(cfg, io)：cfg = { url, tokens, tavern, scenarios: [{ name, n, pubs, dur }], probe, hold }；io = { log(m), status(obj), cmd() → 'stop' | 'rejoin<i>' }
;(function () {
    'use strict'
    let LK = null, IO = null
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const log = (m) => Promise.resolve(IO && IO.log(m)).catch(() => {})
    const msg = (e) => String(e && (e.message || e.reason) || e).slice(0, 120)
    const tmo = (p, ms) => Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error('timeout')), ms))])
    const reasonName = (r) => { const D = LK.DisconnectReason || {}; for (const k in D) if (D[k] === r) return k; return String(r) }
    let AC = null
    function toneTrack(i) {
        AC = AC || new AudioContext()
        const osc = AC.createOscillator(), g = AC.createGain(), dst = AC.createMediaStreamDestination()
        osc.type = 'triangle'; osc.frequency.value = 260 + 37 * i; osc.connect(g); g.connect(dst); osc.start(); g.gain.value = 0
        let on = false; const flip = () => { on = !on; g.gain.setTargetAtTime(on ? 0.25 : 0, AC.currentTime, 0.02); setTimeout(flip, on ? 900 + (i * 53) % 700 : 500 + (i * 31) % 600) } // 像講話：一段有聲、一段停頓
        setTimeout(flip, (i * 97) % 800)
        return new LK.LocalAudioTrack(dst.stream.getAudioTracks()[0], undefined, false)
    }
    async function stats(c) {
        const o = { in: [], out: null, pair: null }
        for (const p of c.room.remoteParticipants.values()) for (const pub of p.audioTrackPublications.values()) {
            if (!pub.track) continue
            const rep = await pub.track.getRTCStatsReport(); if (!rep) continue
            rep.forEach((s) => {
                if (s.type === 'inbound-rtp' && s.kind === 'audio') o.in.push({ from: p.identity, pr: s.packetsReceived || 0, pl: s.packetsLost || 0, j: s.jitter || 0, b: s.bytesReceived || 0, e: s.totalAudioEnergy || 0, ts: s.totalSamplesReceived || 0, cs: s.concealedSamples || 0, jbd: s.jitterBufferDelay || 0, jbe: s.jitterBufferEmittedCount || 0 })
                if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded' && !o.pair) o.pair = { rtt: s.currentRoundTripTime, lc: s.localCandidateId }
            })
            if (o.pair && o.pair.lc && !o.pair.type) { const lc = rep.get(o.pair.lc); if (lc) { o.pair.type = lc.candidateType; o.pair.proto = lc.protocol; o.pair.relay = lc.relayProtocol || '' } }
        }
        if (c.track) {
            const rep = await c.track.getRTCStatsReport()
            if (rep) rep.forEach((s) => {
                if (s.type === 'outbound-rtp' && s.kind === 'audio') o.out = Object.assign(o.out || {}, { b: s.bytesSent || 0, ps: s.packetsSent || 0 })
                if (s.type === 'remote-inbound-rtp' && s.kind === 'audio') o.out = Object.assign(o.out || {}, { rtt: s.roundTripTime, fl: s.fractionLost, rj: s.jitter })
            })
        }
        return o
    }
    async function scenario(sc, url, tokens) {
        const t0 = new Date().toISOString()
        await log(`▶ ${sc.name}：${sc.n} 人、${sc.pubs} 人開麥、${sc.dur} 秒（${t0}）`)
        const cs = [], fails = [], joins = []
        await Promise.all(tokens.slice(0, sc.n).map(async (tok, i) => {
            const room = new LK.Room({ adaptiveStream: false, dynacast: false, webAudioMix: false })
            const c = { i, room, spk: 0, subs: 0 }
            room.on(LK.RoomEvent.TrackSubscribed, (track) => { if (track.kind === 'audio') { c.subs++; const el = track.attach(); el.volume = 0; document.body.appendChild(el) } })
                .on(LK.RoomEvent.ActiveSpeakersChanged, (sp) => { c.spk += sp.filter((p) => p !== room.localParticipant).length })
            const s = performance.now()
            try { await room.connect(url, tok, { autoSubscribe: true }); joins.push(Math.round(performance.now() - s)); cs[i] = c } catch (e) { fails.push(i + ':' + String(e && e.message || e).slice(0, 80)) }
        }))
        const live = cs.filter(Boolean)
        for (const c of live.slice(0, sc.pubs)) {
            try { c.track = toneTrack(c.i); await c.room.localParticipant.publishTrack(c.track, { source: LK.Track.Source.Microphone, dtx: true, red: true, audioPreset: LK.AudioPresets.speech }) } catch (e) { fails.push('pub' + c.i + ':' + String(e && e.message || e).slice(0, 80)) }
        }
        await sleep(6000) // 等訂閱與抖動緩衝穩定
        const a = await Promise.all(live.map(stats)), ta = performance.now()
        await sleep(sc.dur * 1000)
        const b = await Promise.all(live.map(stats)), sec = (performance.now() - ta) / 1000
        const t1 = new Date().toISOString()
        // 統計（只算 a、b 兩次快照之間）
        let pr = 0, pl = 0, bin = 0, ts = 0, cs2 = 0, silentStreams = 0, streams = 0, jit = [], jbd = 0, jbe = 0, rtts = [], bout = 0, pairs = {}
        live.forEach((c, k) => {
            const A = a[k], B = b[k]
            for (const x of B.in) {
                const y = A.in.find((z) => z.from === x.from) || { pr: 0, pl: 0, b: 0, e: 0, ts: 0, cs: 0, jbd: 0, jbe: 0 }
                streams++; pr += x.pr - y.pr; pl += Math.max(0, x.pl - y.pl); bin += x.b - y.b; ts += x.ts - y.ts; cs2 += x.cs - y.cs; jbd += x.jbd - y.jbd; jbe += x.jbe - y.jbe; jit.push(x.j)
                if ((x.b - y.b) * 8 / sec < 8000) silentStreams++ // 平均不到 8 kbps ＝ 只剩 DTX 的靜音封包（音量 0 播放時 totalAudioEnergy 不準，改看位元率）
            }
            if (B.out && A.out) { bout += B.out.b - A.out.b; if (B.out.rtt != null) rtts.push(B.out.rtt) }
            if (B.pair) { if (B.pair.rtt != null) rtts.push(B.pair.rtt); const k2 = B.pair.type + '/' + B.pair.proto + (B.pair.relay ? '/' + B.pair.relay : ''); pairs[k2] = (pairs[k2] || 0) + 1 }
        })
        const pct = (arr, q) => { if (!arr.length) return null; const s = [...arr].sort((m, n) => m - n); return s[Math.min(s.length - 1, Math.floor(q * s.length))] }
        const out = {
            name: sc.name, n: sc.n, pubs: sc.pubs, sec: Math.round(sec), start: t0, end: t1,
            joined: live.length, fails, joinMs: { p50: pct(joins, 0.5), p95: pct(joins, 0.95), max: Math.max(...joins) },
            streams, expectedStreams: live.length * Math.min(sc.pubs, live.length) - Math.min(sc.pubs, live.length), silentStreams,
            lossPct: pr + pl ? +(100 * pl / (pr + pl)).toFixed(3) : null, concealPct: ts ? +(100 * cs2 / ts).toFixed(3) : null,
            jitterMs: { p50: jit.length ? +(1000 * pct(jit, 0.5)).toFixed(1) : null, p95: jit.length ? +(1000 * pct(jit, 0.95)).toFixed(1) : null },
            jbMs: jbe ? +(1000 * jbd / jbe).toFixed(1) : null,
            rttMs: { p50: rtts.length ? Math.round(1000 * pct(rtts, 0.5)) : null, p95: rtts.length ? Math.round(1000 * pct(rtts, 0.95)) : null },
            downKbps: +(bin * 8 / sec / 1000).toFixed(1), upKbps: +(bout * 8 / sec / 1000).toFixed(1), perStreamKbps: streams ? +(bin * 8 / sec / 1000 / streams).toFixed(1) : null,
            speakerEvents: live.reduce((s, c) => s + c.spk, 0), pairs,
        }
        for (const c of live) { try { await c.room.disconnect() } catch (_) { } }
        await sleep(4000)
        await log(`■ ${sc.name} 完成：進房 ${out.joined}/${sc.n}，遺失 ${out.lossPct}%，斷音 ${out.concealPct}%，RTT p50 ${out.rttMs.p50} ms`)
        return out
    }
    // 權限探測：A 用壓測憑證（權限與遊戲簽發的一樣），B 在同一房間旁觀，看 A 越權的東西有沒有真的到 B
    async function probe(url, ta, tb) {
        const o = {}, A = new LK.Room(), B = new LK.Room()
        let gotData = 0, gotVideo = 0, nameEv = 0, metaEv = 0
        B.on(LK.RoomEvent.DataReceived, () => { gotData++ }).on(LK.RoomEvent.TrackPublished, (pub) => { if (pub.kind === 'video') gotVideo++ })
            .on(LK.RoomEvent.ParticipantNameChanged, () => { nameEv++ }).on(LK.RoomEvent.ParticipantMetadataChanged, () => { metaEv++ })
        await B.connect(url, tb); await A.connect(url, ta)
        const lp = A.localParticipant, P = lp.permissions || {}
        const seenA = () => [...B.remoteParticipants.values()].find((p) => p.identity === lp.identity)
        for (let i = 0; i < 40 && !seenA(); i++) await sleep(250) // 等 B 收到 A 的資料，才能比較「之前／之後」
        const name0 = seenA() && seenA().name, meta0 = seenA() && seenA().metadata
        o.perm = { canPublishData: P.canPublishData, sources: P.canPublishSources, canUpdateMetadata: P.canUpdateMetadata, hidden: P.hidden, recorder: P.recorder }
        try { await tmo(lp.publishData(new TextEncoder().encode('probe'), { reliable: true }), 8000); o.data = 'call returned' } catch (e) { o.data = 'error: ' + msg(e) }
        const cv = document.createElement('canvas'); cv.width = 160; cv.height = 120; const cx = cv.getContext('2d')
        const iv = setInterval(() => { cx.fillStyle = '#' + ((Math.random() * 0xffffff) | 0).toString(16).padStart(6, '0'); cx.fillRect(0, 0, 160, 120) }, 100)
        for (const src of ['Camera', 'ScreenShare']) {
            const vt = new LK.LocalVideoTrack(cv.captureStream(10).getVideoTracks()[0], undefined, false)
            try { await tmo(lp.publishTrack(vt, { source: LK.Track.Source[src] }), 10000); o['video_' + src] = 'call returned' } catch (e) { o['video_' + src] = 'error: ' + msg(e) }
        }
        clearInterval(iv)
        try { await tmo(lp.setMetadata('{"g":1}'), 8000); o.meta = 'call returned' } catch (e) { o.meta = 'error: ' + msg(e) }
        try { await tmo(lp.setName('GM'), 8000); o.name = 'call returned' } catch (e) { o.name = 'error: ' + msg(e) }
        await sleep(3000)
        o.observer = { seen: !!seenA(), dataReceived: gotData, videoTracksSeen: gotVideo, nameChanged: nameEv > 0 || (!!seenA() && seenA().name !== name0), metadataChanged: metaEv > 0 || (!!seenA() && seenA().metadata !== meta0) }
        A.disconnect(); B.disconnect()
        // 竄改憑證：改房名、假冒 GM、打開資料頻道，簽章不變
        const b64d = (x) => decodeURIComponent(escape(atob(x.replace(/-/g, '+').replace(/_/g, '/'))))
        const b64e = (x) => btoa(unescape(encodeURIComponent(x))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        const [h, pl, sg] = ta.split('.'); const j = JSON.parse(b64d(pl)); j.video.room = 'beta-tavern'; j.metadata = '{"g":1}'; j.video.canPublishData = true
        const R = new LK.Room()
        try { await tmo(R.connect(url, h + '.' + b64e(JSON.stringify(j)) + '.' + sg), 12000); o.forged = 'CONNECTED'; R.disconnect() } catch (e) { o.forged = 'rejected: ' + msg(e) }
        // 玩家憑證不能用管理 API
        for (const fn of ['ListParticipants', 'ListRooms', 'RemoveParticipant']) {
            try {
                const r = await tmo(fetch(url.replace(/^wss:/, 'https:') + '/twirp/livekit.RoomService/' + fn, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ta }, body: JSON.stringify({ room: 'beta-loadtest', identity: 'lt02' }) }), 8000)
                o['api_' + fn] = r.status
            } catch (e) { o['api_' + fn] = 'error: ' + msg(e) }
        }
        await sleep(2000)
        return o
    }
    // 機器人留在房間（真實遊戲用戶端、GM 踢除／清空房間的對照組）：每 2 秒回報看到誰、收到誰的聲音；等 /cmd 指令（rejoin<i>、stop）
    async function hold(url, toks) {
        const bots = toks.map((t, i) => ({ i, t, room: null, state: 'idle', reason: null, log: [] }))
        const now = () => new Date().toISOString().slice(11, 19)
        const up = async (b) => {
            const room = new LK.Room({ webAudioMix: false }); b.room = room; b.state = 'connecting'; b.reason = null
            room.on(LK.RoomEvent.Disconnected, (r) => { b.state = 'disconnected'; b.reason = reasonName(r); b.log.push(now() + ' disconnected ' + b.reason) })
                .on(LK.RoomEvent.TrackSubscribed, (track) => { if (track.kind === 'audio') { const el = track.attach(); el.volume = 0; document.body.appendChild(el) } })
            try { await tmo(room.connect(url, b.t), 15000); b.state = 'live'; b.log.push(now() + ' connected') } catch (e) { b.state = 'rejected'; b.reason = msg(e); b.log.push(now() + ' join failed ' + b.reason) }
            if (b.state === 'live' && b.i === 0) { b.track = toneTrack(7); await b.room.localParticipant.publishTrack(b.track, { source: LK.Track.Source.Microphone, dtx: true, red: true, audioPreset: LK.AudioPresets.speech }) }
        }
        for (const b of bots) await up(b)
        let last = ''
        for (;;) {
            const st = []
            for (const b of bots) {
                const rs = []
                if (b.room && b.state === 'live') for (const p of b.room.remoteParticipants.values()) {
                    let e = 0, by = 0
                    for (const pub of p.audioTrackPublications.values()) if (pub.track) { const rep = await pub.track.getRTCStatsReport(); if (rep) rep.forEach((s) => { if (s.type === 'inbound-rtp') { e += s.totalAudioEnergy || 0; by += s.bytesReceived || 0 } }) }
                    let gm = null; try { gm = JSON.parse(p.metadata || '{}').g === 1 } catch (_) { }
                    rs.push({ id: p.identity, name: p.name, mic: p.isMicrophoneEnabled, gm, energy: +e.toFixed(4), bytes: by })
                }
                st.push({ bot: b.i, id: b.room && b.room.localParticipant.identity, state: b.state, reason: b.reason, remotes: rs, log: b.log.slice(-6) })
            }
            await Promise.resolve(IO.status({ at: new Date().toISOString(), bots: st })).catch(() => {})
            let cmd = ''; try { cmd = String(await IO.cmd()).trim() } catch (_) { }
            if (cmd === 'stop') break
            if (cmd !== last) { last = cmd; const m = /^rejoin(\d+)(?:-\d+)?$/.exec(cmd); if (m && bots[+m[1]]) await up(bots[+m[1]]) } // 同一個指令只做一次；要再做一次就換尾碼（rejoin1-2）
            await sleep(2000)
        }
        for (const b of bots) { try { b.room && b.room.disconnect() } catch (_) { } }
        return bots.map((b) => ({ bot: b.i, log: b.log }))
    }

    async function run(cfg, io) {
        LK = window.LivekitClient; IO = io
        LK.setLogLevel(LK.LogLevel.warn)
        const res = []
        for (const sc of cfg.scenarios || []) res.push(await scenario(sc, cfg.url, cfg.tokens))
        let pr = null, hd = null
        if (cfg.probe && cfg.tokens.length >= 2) { await log('▶ 權限探測'); try { pr = await probe(cfg.url, cfg.tokens[0], cfg.tokens[1]) } catch (e) { pr = { err: msg(e) } } await log('■ 權限探測完成') }
        if (cfg.hold && cfg.tavern && cfg.tavern.length) { await log('▶ 機器人進入房間，等待指令'); hd = await hold(cfg.url, cfg.tavern) }
        return { ok: true, ua: navigator.userAgent, res, probe: pr, hold: hd }
    }
    // 在 Beta 遊戲頁執行（GM 已登入）：載入遊戲本身的 SDK、用 gm_voice_test_tokens 拿憑證；進度與結果放在 window.__OL_LT（只有統計與狀態）
    async function beta(cfg) {
        const W = window.__OL_LT = { log: [], status: null, cmd: '', result: null, running: true }
        const io = { log: (m) => { W.log.push(new Date().toISOString().slice(11, 19) + ' ' + m) }, status: (o) => { W.status = o }, cmd: () => W.cmd }
        try { if (!window.LivekitClient) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = ((document.querySelector('script[src*="voice.js"]') || {}).src || 'src/voice.js').replace(/voice\.js/, 'livekit-client.umd.js'); s.onload = ok; s.onerror = no; document.head.appendChild(s) }) } catch (e) { io.log('載入 LiveKit SDK 失敗'); W.result = { ok: false, err: 'sdk' }; W.running = false; return }
        const rpc = (fn, a) => window.OLAccount.rpc(fn, a)
        const need = Math.max(2, ...(cfg.scenarios || []).map((x) => x.n))
        const a = await rpc('gm_voice_test_tokens', { p_room: 'loadtest', p_n: need })
        const b = cfg.hold ? await rpc('gm_voice_test_tokens', { p_room: 'tavern', p_n: 2 }) : { ok: true, tokens: [] }
        if (!a || !a.ok || !b || !b.ok) { io.log('拿不到測試憑證：' + JSON.stringify({ a: a && a.reason, b: b && b.reason })); W.result = { ok: false, err: 'tokens' }; W.running = false; return }
        let r
        try { r = await run(Object.assign({}, cfg, { url: a.url, tokens: a.tokens, tavern: b.tokens }), io) } catch (e) { r = { ok: false, err: String(e && e.stack || e).slice(0, 600) } }
        r.page = 'beta'; W.result = r; W.running = false
    }
    window.OL_LT = { run, beta, toneTrack: (i) => toneTrack(i), ctx: () => AC }
})()
