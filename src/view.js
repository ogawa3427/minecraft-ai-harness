'use strict'
// 画面用の読み取り口。AI用の observe と違い、チャットや出来事を既読にしない。
const { Vec3 } = require('./body')
const AIR = /^(air|cave_air|void_air)$/
const R = 24

class View {
  constructor (body, tools) {
    this.body = body
    this.tools = tools
    this.chat = []
    this.calls = []
    this.jobs = new Map()
    this.seq = 0
    this.map = null
    body.on('online', () => body.bot.on('chat', (from, text) => {
      this.chat.push({ at: Date.now(), from, text })
      if (this.chat.length > 100) this.chat.shift()
    }))
  }

  /** 道具の呼び出しを記録しながら実行する */
  async call (tool, args) {
    const quiet = /^(observe|wait_chat|job)$/.test(tool)
    const c = { n: ++this.seq, at: Date.now(), tool, args: JSON.stringify(args || {}).slice(0, 160), state: '実行中' }
    if (!quiet) { this.calls.push(c); if (this.calls.length > 40) this.calls.shift() }
    const r = await this.tools.call(tool, args)
    c.ms = Date.now() - c.at
    if (r.job) { c.job = r.job; c.progress = r.progress } else this.finish(c, r)
    return r
  }

  finish (c, r) {
    c.state = r.ok ? '完了' : r.state === '中止' ? '中止' : '失敗'
    if (r.error) c.error = String(r.error).slice(0, 300)
    c.ms = Date.now() - c.at
  }

  scan () {
    const bot = this.body.bot
    const me = bot.entity.position.floored()
    const key = `${me} ${bot.game.dimension}`
    if (this.map && Date.now() - this.map.at < 2000 && this.map.key === key) return this.map
    const names = []; const index = new Map(); const rows = []
    const at = (x, y, z) => {
      const id = bot.world.getBlockStateId(new Vec3(x, y, z))
      return id == null ? null : bot.registry.blocksByStateId[id]
    }
    for (let z = me.z - R; z <= me.z + R; z++) {
      const row = []
      for (let x = me.x - R; x <= me.x + R; x++) {
        const loaded = bot.world.getColumn(x >> 4, z >> 4)
        let hit = null; let level = 0
        if (loaded) {
          for (const dy of [0, 1, -1, -2, -3]) {
            const b = at(x, me.y + dy, z)
            if (b && !AIR.test(b.name)) { hit = b; level = dy; break }
          }
        }
        if (!hit) { row.push(loaded ? 0 : -1); continue }
        if (!index.has(hit.name)) { index.set(hit.name, names.length); names.push([hit.name, this.body.pack.label(hit.name)]) }
        // 番号×2+1=床より下、×2+2=足元より上(壁や物)
        row.push(index.get(hit.name) * 2 + (level < 0 ? 1 : 2))
      }
      rows.push(row)
    }
    this.map = { key, at: Date.now(), x: me.x - R, z: me.z - R, y: me.y, names, rows }
    return this.map
  }

  async state () {
    const { body } = this
    const p = body.profile
    for (const c of this.calls.filter(c => c.job && c.state === '実行中')) {
      const r = await this.tools.call('job', { id: c.job, wait: 0 })
      if (r.state === '実行中') c.progress = r.progress
      else this.finish(c, r)
    }
    const out = {
      profile: p.name, username: p.username, online: body.online, now: Date.now(),
      chat: this.chat.slice(-40), calls: this.calls.slice(-15).reverse(), events: body.events.slice(-10).reverse(),
      edit: p.edit === 'all' ? 'どこでも可' : Array.isArray(p.edit) ? '決めた範囲だけ' : '禁止', rules: p.rules || []
    }
    if (!body.online) return { ...out, reason: body.fatal || '接続できていない', retry_in: Math.max(0, Math.ceil((body.nextTry - Date.now()) / 1000)) || undefined }
    const bot = body.bot; const e = bot.entity
    const xyz = v => [v.x, v.y, v.z].map(n => Math.round(n * 10) / 10)
    return {
      ...out,
      since: body.since, pos: xyz(e.position), yaw: e.yaw, dimension: bot.game.dimension,
      health: bot.health, food: bot.food, day: bot.time.isDay, time: bot.time.timeOfDay, rain: bot.isRaining,
      holding: bot.heldItem ? body.pack.label(bot.heldItem.name) : null, following: body.following,
      items: Object.entries(body.counts()).map(([n, c]) => [n, body.pack.label(n), c]).sort((a, b) => b[2] - a[2]),
      free: bot.inventory.emptySlotCount(),
      players: Object.values(bot.players).filter(q => q.username !== bot.username).map(q => ({ name: q.username, pos: q.entity ? xyz(q.entity.position) : null })),
      creatures: Object.values(bot.entities).filter(x => x !== e && x.type !== 'player' && !/^(item|experience_orb|item_display|armor_stand|item_frame)$/.test(x.name || '') && x.position.distanceTo(e.position) < R).slice(0, 80).map(x => ({ name: x.name, pos: xyz(x.position), hostile: x.type === 'hostile' })),
      places: Object.entries(p.places || {}).map(([name, o]) => ({ name, pos: o.pos })),
      map: this.scan()
    }
  }
}
module.exports = { View }
