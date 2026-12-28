// 測試台：同一個程序裡放一個房間和幾個測試玩家（真正的用戶端程式），用虛擬時間快轉，封包延遲可調。不連網路、不碰資料庫。
import { Room, topicOf } from './room.mjs'
import { Bot } from './bot.mjs'
import { sampleSave } from './sample.mjs'
export const KEY = 'ab'.repeat(32), SK = (i) => String(i).repeat(64)
export class Rig {
    constructor(o) {
        this.o = { boss: 'gobking', cls: ['knight', 'archer', 'mage', 'swordsman'], lat: 0.05, q: 4, e: 7, hpMul: 0.3, soul: '', ...o }; const { cls, boss } = this.o
        this.T = 0; this.i = 0; this.due = []; this.pub = 0; this.cut = new Set(); this.tap = null; this.hookIn = null
        this.mem = cls.map((c, i) => ({ s: i, n: 'P' + i, c, sk: SK(i), save: sampleSave(c, this.o.q, this.o.e), un: this.o.soul ? [this.o.soul] : [], soul: this.o.soul || null, left: false }))
        this.row = { id: 'rig', key: KEY, boss, n: cls.length, limit: this.o.limit || 480, grace: 140, el: 0, mem: this.mem }
        this.room = new Room(this.row, null, { hpMul: this.o.hpMul }); this.room.roster(this.mem); this.tk = topicOf(KEY)
        this.bots = cls.map((c, i) => this.bot(i))
    }
    bot(i, t = 0) {
        const m = this.mem[i]
        return new Bot({ t, late: t > 20, save: m.save, soul: m.un, nf: this.o.soul, grace: 140, limit: this.row.limit, rm: { id: 'rig', key: KEY, sk: m.sk, boss: this.row.boss, srv: true, me: i, mem: this.mem.map((x) => ({ s: x.s, n: x.n, c: x.c })) },
            net: { online: true, sub() { }, unsub() { }, pub: (tp, b) => { if (!this.cut.has(i)) this.fromClient(Buffer.from(b), i) } } })
    }
    fromClient(u, i) { if (this.tap) this.tap(u, i); this.at(() => { this.room.msg(u); this.bots.forEach((x, k) => { if (k !== i && x && !this.cut.has(k)) this.at(() => x.msg('r/' + this.tk + '/p', u)) }) }) }
    at(fn) { this.due.push([this.T + this.o.lat, fn]) }
    step() {
        const dt = 1 / 60; this.T += dt; this.i++
        const d = this.due.filter((x) => x[0] <= this.T); if (d.length) { this.due = this.due.filter((x) => x[0] > this.T); for (const x of d) x[1]() }
        if (this.i % 2 === 0 && this.room) this.room.step(1 / 30)
        this.pub += dt; if (this.pub >= 0.125 && this.room) { this.pub -= 0.125; const u = this.last = Buffer.from(this.room.packet()); this.bots.forEach((b, k) => { if (b && !this.cut.has(k)) this.at(() => b.msg('r/' + this.tk + '/s', u)) }) }
        for (const b of this.bots) if (b) b.step(dt)
    }
    run(sec, until) { for (let i = 0; i < sec * 60; i++) { if (until && until(this)) return true; this.step() } return !until }
    fight() { return this.run(40, (R) => R.room.B.S.ph > 0) } // 走到第一階段開打
    restart() { const ck = JSON.parse(JSON.stringify(this.room.save())); this.room = new Room(ck.r, ck); return ck }
}
