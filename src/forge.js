'use strict'
// Forge 1.18〜1.20.1 (FML3) への接続と、MODの画面を開くための補い。
//  - ログイン: サーバーのMOD一覧をそのまま返し、他の問い合わせには受領だけ返す
//  - 画面: Forgeは open_window ではなく fml:play チャンネルで画面を開く。
//    続いて届く window_items の長さから枠数を知り、普通の open_window に直して渡す
function readVarInt (buf, pos) {
  let value = 0; let shift = 0
  for (;;) {
    const b = buf[pos++]
    if (b === undefined) throw new Error('VarIntが途中で切れている')
    value |= (b & 0x7f) << shift
    if (!(b & 0x80)) return { value, next: pos }
    shift += 7
    if (shift > 35) throw new Error('VarIntが長すぎる')
  }
}
function writeVarInt (v) {
  const out = []
  v >>>= 0
  do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b) } while (v)
  return Buffer.from(out)
}
function readString (buf, pos) {
  const n = readVarInt(buf, pos)
  return { value: buf.toString('utf8', n.next, n.next + n.value), next: n.next + n.value }
}
function writeString (s) {
  const b = Buffer.from(s, 'utf8')
  return Buffer.concat([writeVarInt(b.length), b])
}
function unwrap (data) {
  const ch = readString(data, 0)
  const len = readVarInt(data, ch.next)
  const inner = data.subarray(len.next, len.next + len.value)
  return { channel: ch.value, id: inner[0], payload: inner.subarray(1) }
}
function wrap (channel, id, payload = Buffer.alloc(0)) {
  const inner = Buffer.concat([Buffer.from([id]), payload])
  return Buffer.concat([writeString(channel), writeVarInt(inner.length), inner])
}
function modListReply (payload) {
  let pos = 0
  const list = read => {
    const n = readVarInt(payload, pos); pos = n.next
    return Array.from({ length: n.value }, read)
  }
  const str = () => { const s = readString(payload, pos); pos = s.next; return s.value }
  const mods = list(str)
  const channels = list(() => [str(), str()])
  const registries = list(str)
  const reply = Buffer.concat([
    writeVarInt(mods.length), ...mods.map(writeString),
    writeVarInt(channels.length), ...channels.flatMap(([a, b]) => [writeString(a), writeString(b)]),
    writeVarInt(registries.length), ...registries.flatMap(r => [writeString(r), writeString('')])
  ])
  return { mods, reply }
}

function installHandshake (client, onMods) {
  client.removeAllListeners('login_plugin_request') // 既定の「わからない」応答と二重になるため
  client.on('login_plugin_request', ({ messageId, channel, data }) => {
    if (channel !== 'fml:loginwrapper' || !data) return client.write('login_plugin_response', { messageId })
    const m = unwrap(data)
    let reply
    if (m.channel === 'fml:handshake' && m.id === 1) {
      const l = modListReply(m.payload)
      onMods?.(l.mods)
      reply = wrap(m.channel, 2, l.reply)
    } else {
      // 受領の番号はチャンネルごとに違う（framework は 1、fml は 99）
      reply = wrap(m.channel, m.channel === 'framework:handshake' ? 1 : 99)
    }
    client.write('login_plugin_response', { messageId, data: reply })
  })
}

const VANILLA_MENUS = 24 // 1.20.1 のバニラの画面は 0〜23
const nbt = require('prismarine-nbt')

/** 前から順に読む小さな読み取り器 */
class Reader {
  constructor (buf, pos = 0) { this.buf = buf; this.pos = pos }
  byte () { return this.buf[this.pos++] }
  bool () { return this.byte() !== 0 }
  short () { const v = this.buf.readInt16BE(this.pos); this.pos += 2; return v }
  int () { const v = this.buf.readInt32BE(this.pos); this.pos += 4; return v }
  varint () { const r = readVarInt(this.buf, this.pos); this.pos = r.next; return r.value }
  varlong () {
    let v = 0n; let shift = 0n
    for (;;) { const b = this.byte(); v |= BigInt(b & 0x7f) << shift; if (!(b & 0x80)) return BigInt.asIntN(64, v); shift += 7n }
  }
  nbt () {
    if (this.buf[this.pos] === 0) { this.pos++; return undefined }
    const r = nbt.protos.big.read(this.buf, this.pos, 'nbt', {}); this.pos += r.size; return r.value
  }
  /** 通常の通信のアイテム */
  item (count = () => this.buf.readInt8(this.pos++)) {
    if (!this.bool()) return { present: false }
    return { present: true, itemId: this.varint(), itemCount: count(), nbtData: this.nbt() }
  }
  /** Sophisticated 系は個数が4バイト */
  bigItem () { return this.item(() => this.int()) }
}
function writeVarLong (v) {
  const out = []; v = BigInt.asUintN(64, BigInt(v))
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b) } while (v)
  return Buffer.from(out)
}
const int32 = v => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b }

/**
 * 画面の枠のうち、持ち物36枠が始まる位置。機械によっては後ろに強化枠が付くので、
 * 今の持ち物と並びが合う所を探す（mine: 36枠の [番号,個数] か null）
 */
function playerStart (items, mine, step = 1) {
  const last = items.length - 36
  if (last <= 0) return Math.max(0, last)
  for (let o = last; o >= 0; o -= 1) {
    if (o % step) continue
    if (mine.every((m, i) => { const t = items[o + i]; return m ? t.present && t.itemId === m[0] && t.itemCount === m[1] : !t.present })) return o
  }
  return last
}

/** hooks: { mine(): 持ち物36枠, onOpen(type), me: AE2の端末 (me.js) } */
function installMenus (client, hooks = {}) {
  let waiting = null
  let cut = null // 開いている画面で mineflayer に見せる枠数
  const emit = client.emit
  const show = (w, items, packet) => {
    waiting = null
    const start = playerStart(items, hooks.mine?.() || [], w.step)
    cut = { windowId: w.windowId, size: Math.min(items.length, start + 36) }
    hooks.onOpen?.(w.inventoryType)
    emit.call(client, 'open_window', { windowId: w.windowId, inventoryType: w.inventoryType, windowTitle: w.windowTitle, slotCount: start })
    return emit.call(client, 'window_items', { ...packet, items: items.slice(0, cut.size) })
  }
  const sophisticated = data => {
    const r = new Reader(data); const id = r.byte()
    if (id === 3) { // SyncContainerStacks
      const windowId = r.byte(); const stateId = r.varint(); const n = r.short()
      const items = Array.from({ length: n }, () => r.bigItem())
      const packet = { windowId, stateId, items, carriedItem: r.item() }
      if (waiting?.windowId === windowId) show({ ...waiting, step: 9 }, items, packet)
      else if (cut?.windowId === windowId) emit.call(client, 'window_items', { ...packet, items: items.slice(0, cut.size) })
    } else if (id === 4) { // SyncSlotStack
      const windowId = r.byte(); const stateId = r.varint(); const slot = r.short(); const item = r.bigItem()
      if (cut?.windowId === windowId && slot < cut.size) emit.call(client, 'set_slot', { windowId, stateId, slot, item })
    }
  }
  client.emit = function (event, packet, ...rest) {
    try {
      if (event === 'custom_payload' && packet?.channel === 'fml:play' && packet.data?.[0] === 1) {
        const r = new Reader(packet.data, 1)
        const w = { inventoryType: r.varint(), windowId: r.varint() }
        w.windowTitle = readString(packet.data, r.pos).value
        if (hooks.me?.isTerminal(w.inventoryType)) hooks.me.opened(w)
        else waiting = w
      } else if (event === 'custom_payload' && packet?.channel === 'sophisticatedcore:channel') sophisticated(packet.data)
      else if (event === 'custom_payload' && packet?.channel?.startsWith('ae2:')) hooks.me?.message(packet)
      else if (hooks.me?.open && ['window_items', 'set_slot', 'close_window'].includes(event) && hooks.me.packet(event, packet)) return true
      else if (event === 'open_window' && packet.inventoryType >= VANILLA_MENUS) { waiting = { ...packet }; return true } else if (event === 'window_items' && waiting && packet.windowId === waiting.windowId) return show(waiting, packet.items, packet)
      else if (event === 'window_items' && cut?.windowId === packet.windowId) packet = { ...packet, items: packet.items.slice(0, cut.size) }
      else if (event === 'set_slot' && cut?.windowId === packet.windowId && packet.slot >= cut.size) return true
    } catch (e) { return emit.call(client, 'error', new Error(`MODの画面を読めない: ${e.message}`)) }
    return emit.call(client, event, packet, ...rest)
  }
}

const DECLARE_RECIPES = 0x6d // 1.20.1 (プロトコル763)

/**
 * 読めないパケットを1つ捨てるだけにする。素のままだと例外で接続ごと切れる。
 * 特にレシピ一覧は、MODの独自形式が並ぶ順によって読めたり落ちたりする（1.3MB。packdata があるので不要）
 */
function installTolerantParser (client, onSkip) {
  const wrap = d => {
    if (!d || d.tolerant) return
    d.tolerant = true
    const parse = d.parsePacketBuffer.bind(d)
    d.parsePacketBuffer = buf => {
      if (client.state !== 'play') return parse(buf)
      const skip = Object.assign(new Error('読み飛ばし'), { partialReadError: true })
      if (client.version === '1.20.1' && buf[0] === DECLARE_RECIPES) throw skip
      try { return parse(buf) } catch (e) {
        onSkip?.(`0x${buf[0].toString(16)} (${buf.length}バイト) ${e.message}`)
        throw skip
      }
    }
  }
  const set = client.setSerializer.bind(client)
  client.setSerializer = state => { set(state); wrap(client.deserializer) }
  wrap(client.deserializer)
}

module.exports = { Reader, writeVarLong, int32, playerStart, installTolerantParser, installHandshake, installMenus, readVarInt, writeVarInt, wrap, unwrap, modListReply, writeString }
