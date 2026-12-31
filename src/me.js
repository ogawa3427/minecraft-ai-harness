'use strict'
// AE2の端末。中身は普通の枠ではなく専用の通信で届くので、mineflayer の画面とは別に扱う。
const { Reader, writeVarLong, int32 } = require('./forge')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const ME_INVENTORY_UPDATE = 3
const ME_INTERACTION = 4
const ACTION = { PLACE_ONE: 1, TAKE_STACK: 3, TAKE_ONE: 11 }
const EMPTY = { present: false }

class MeTerminal {
  constructor (body) { this.body = body; this.open = null; this.channel = 'ae2:main' }

  isTerminal (type) {
    if (!this.types) {
      const menus = this.body.pack.raw?.menus || {}
      this.types = new Set(['item_terminal', 'craftingterm', 'patternterm', 'wirelessterm', 'wirelesscraftingterm'].map(n => menus['ae2:' + n]))
    }
    return this.types.has(type)
  }

  // ---- 届いた通信 ----
  opened (w) { this.open = { windowId: w.windowId, stateId: 0, slots: [], cursor: EMPTY, entries: new Map() } }

  message ({ channel, data }) {
    const r = new Reader(data)
    if (r.int() !== ME_INVENTORY_UPDATE) return
    this.channel = channel
    if (r.varint() !== this.open?.windowId) return
    if (r.bool()) this.open.entries.clear()
    for (let n = r.short(); n > 0; n--) {
      const serial = r.varlong()
      const key = r.bool() ? { kind: r.varint(), id: r.varint(), nbt: r.nbt() } : this.open.entries.get(serial)?.key
      const count = Number(r.varlong()); r.varlong(); const craftable = r.bool()
      if (!count && !craftable) this.open.entries.delete(serial)
      else if (key) this.open.entries.set(serial, { serial, key, count, craftable })
    }
    this.open.listed = true
  }

  /** 端末あての普通の通信なら処理して true */
  packet (event, p) {
    const o = this.open
    if (event === 'set_slot' && p.windowId === -1) { o.cursor = p.item; return true }
    if (p.windowId !== o.windowId) return false
    if (event === 'close_window') { this.open = null; return true }
    o.stateId = p.stateId
    if (event === 'window_items') { o.slots = p.items; o.cursor = p.carriedItem } else o.slots[p.slot] = p.item
    return true
  }

  // ---- 使う ----
  async use (spots, signal, fn) {
    const { body } = this; const bot = body.need()
    const me = bot.entity.position
    spots.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
    let why = '32マス以内にAE2のケーブルや端末がない'
    for (const pos of spots.slice(0, 12)) {
      try { await body.approach(pos, { signal, timeout: 20000 }) } catch (e) { signal?.throwIfAborted(); why = e.message; continue }
      await body.emptyHand()
      for (const face of require('./body').FACES) {
        const a = body.aim(pos, undefined, undefined, face)
        if (!a) continue
        this.open = null
        await bot.activateBlock(bot.blockAt(pos), a.face, a.local)
        await this.until(() => this.open?.listed && this.open.slots.length, 1200)
        if (bot.currentWindow) body.close() // 端末ではない部品だった
        if (!this.open) { why = '近くのAE2の部品に、開ける端末がない'; continue }
        this.findBag()
        try { return await fn(this) } finally { await this.close() }
      }
    }
    throw new Error(why)
  }

  /** 端末の枠のうち、どこが持ち物か。並び順（手元の9枠が先か後か）は端末によって違う */
  findBag () {
    const inv = this.body.bot.inventory.slots; const main = inv.slice(9, 36); const bar = inv.slice(36, 45)
    const s = this.open.slots
    for (const mine of [[...bar, ...main], [...main, ...bar]]) {
      for (let o = 0; o + 36 <= s.length; o++) {
        if (mine.every((m, i) => m ? s[o + i].present && s[o + i].itemId === m.type && s[o + i].itemCount === m.count : !s[o + i].present)) { this.open.bagAt = o; return }
      }
    }
    throw new Error('端末の画面で持ち物の枠を見つけられない。少し待ってやり直すこと')
  }

  mine (n) { return n >= this.open.bagAt && n < this.open.bagAt + 36 }

  async until (ok, ms) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (ok()) return true
    return ok()
  }

  async close () {
    const bot = this.body.bot; const id = this.open?.windowId
    this.open = null
    if (id === undefined) return
    bot._client.write('close_window', { windowId: id })
    // 端末で動かした持ち物を mineflayer は知らない。古い状態番号の空クリックで全部送り直してもらう
    const fresh = new Promise(resolve => {
      const on = p => { if (p.windowId === 0) { bot._client.off('window_items', on); resolve() } }
      bot._client.on('window_items', on)
      setTimeout(() => { bot._client.off('window_items', on); resolve() }, 2000)
    })
    await sleep(100)
    bot._client.write('window_click', { windowId: 0, stateId: -1, slot: -999, mouseButton: 0, mode: 0, changedSlots: [], cursorItem: EMPTY })
    await fresh
    await sleep(100)
  }

  id (name) { return this.body.bot.registry.itemsByName[name].id }
  list () {
    const sum = new Map()
    for (const e of this.open.entries.values()) {
      if (e.key.kind !== 0) continue
      const name = this.body.pack.itemName(e.key.id); const o = sum.get(name) || { name, count: 0, craftable: false }
      o.count += e.count; o.craftable ||= e.craftable; sum.set(name, o)
    }
    return [...sum.values()]
  }

  count (name) { return this.list().find(e => e.name === name)?.count || 0 }
  bag (name) { const id = this.id(name); return this.open.slots.reduce((n, i, at) => n + (this.mine(at) && i?.present && i.itemId === id ? i.itemCount : 0), 0) }

  act (serial, action) {
    this.body.bot._client.write('custom_payload', { channel: this.channel, data: Buffer.concat([int32(ME_INTERACTION), int32(this.open.windowId), writeVarLong(serial), Buffer.from([action])]) })
  }

  click (slot, mouseButton, mode) {
    // 変化の予想は書かない。違いはサーバーが送り返してくれる
    this.body.bot._client.write('window_click', { windowId: this.open.windowId, stateId: this.open.stateId, slot, mouseButton, mode, changedSlots: [], cursorItem: this.open.cursor })
  }

  need () { if (!this.open) throw new Error('端末が閉じた') }

  async take (name, count, signal) {
    const id = this.id(name); const max = this.body.bot.registry.items[id].stackSize; const before = this.bag(name)
    const got = () => { this.need(); return this.bag(name) - before }
    const plain = () => [...this.open.entries.values()].filter(e => e.key.kind === 0 && e.key.id === id && e.count > 0).sort((a, b) => !!a.key.nbt - !!b.key.nbt || b.count - a.count)[0]
    while (count - got() >= max) {
      signal?.throwIfAborted()
      const e = plain(); const was = got()
      if (!e || e.count < max) break
      this.act(e.serial, ACTION.TAKE_STACK)
      if (!await this.until(() => got() > was, 1500)) return got()
    }
    const left = Math.min(count - got(), max, plain()?.count || 0)
    if (left > 0) {
      const e = plain(); const free = this.open.slots.findIndex((i, n) => this.mine(n) && !i.present); const was = got()
      if (free < 0) throw new Error('持ち物に空きがない')
      for (let i = 0; i < left; i++) this.act(e.serial, ACTION.TAKE_ONE)
      await this.until(() => this.open.cursor?.present && this.open.cursor.itemCount >= left, 2500)
      this.click(free, 0, 0)
      await this.until(() => got() > was, 1500)
    }
    return got()
  }

  async put (name, count, signal) {
    const id = this.id(name); const before = this.bag(name)
    const sent = () => { this.need(); return before - this.bag(name) }
    while (sent() < count) {
      signal?.throwIfAborted()
      const slot = this.open.slots.findIndex((i, n) => this.mine(n) && i?.present && i.itemId === id)
      if (slot < 0) break
      const was = sent(); const want = count - was; const n = this.open.slots[slot].itemCount
      if (n <= want) this.click(slot, 0, 1)
      else { // 必要な数だけ1個ずつ
        this.click(slot, 0, 0)
        await this.until(() => this.open.cursor?.present, 1500)
        for (let i = 0; i < want; i++) this.act(-1n, ACTION.PLACE_ONE)
        await this.until(() => !this.open.cursor?.present || this.open.cursor.itemCount <= n - want, 2500)
        this.click(slot, 0, 0)
        await this.until(() => !this.open.cursor?.present, 1500)
      }
      if (!await this.until(() => sent() > was, 1500)) break
      if (n > want) break
    }
    return sent()
  }
}
module.exports = { MeTerminal }
