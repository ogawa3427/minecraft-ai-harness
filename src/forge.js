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

function installMenus (client, onOpen) {
  let waiting = null
  const emit = client.emit
  client.emit = function (event, packet, ...rest) {
    if (event === 'custom_payload' && packet?.channel === 'fml:play' && packet.data?.[0] === 1) {
      try {
        const type = readVarInt(packet.data, 1)
        const id = readVarInt(packet.data, type.next)
        const title = readString(packet.data, id.next)
        waiting = { windowId: id.value, inventoryType: type.value, windowTitle: title.value }
      } catch (e) { client.emit('error', new Error(`MODの画面を読めない: ${e.message}`)) }
    } else if (event === 'open_window' && packet.inventoryType >= VANILLA_MENUS) {
      waiting = { ...packet }
      return true
    } else if (event === 'window_items' && waiting && packet.windowId === waiting.windowId) {
      const w = waiting
      waiting = null
      onOpen?.(w.inventoryType)
      // 枠が36未満の画面（タンクだけ等）でも壊れないよう0で止める
      emit.call(client, 'open_window', { ...w, slotCount: Math.max(0, packet.items.length - 36) })
    }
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

module.exports = { installTolerantParser, installHandshake, installMenus, readVarInt, writeVarInt, wrap, unwrap, modListReply, writeString }
