'use strict'
// サーバーなしで動く試験
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const zlib = require('zlib')
const forge = require('../src/forge')
const { PackData } = require('../src/packdata')
const { load } = require('../src/profile')
const { Body } = require('../src/body')
const registry = () => require('prismarine-registry')('1.20.1')

test('VarIntの往復', () => {
  for (const v of [0, 1, 127, 128, 300, 2097151, 2147483647]) assert.equal(forge.readVarInt(forge.writeVarInt(v), 0).value, v)
  assert.throws(() => forge.readVarInt(Buffer.from([0x80]), 0))
})
test('MOD一覧への返事はMOD名とチャンネルを返す', () => {
  const s = forge.writeString; const n = forge.writeVarInt
  const { mods, reply } = forge.modListReply(Buffer.concat([n(2), s('a'), s('b'), n(1), s('ch'), s('1'), n(1), s('reg')]))
  assert.deepEqual(mods, ['a', 'b'])
  assert.deepEqual(reply, Buffer.concat([n(2), s('a'), s('b'), n(1), s('ch'), s('1'), n(1), s('reg'), s('')]))
})
test('Forgeの画面を open_window に直す', () => {
  const EventEmitter = require('events'); const c = new EventEmitter(); const got = []
  forge.installMenus(c, { mine: () => new Array(36).fill(null) })
  c.on('open_window', p => got.push(p)); c.on('window_items', () => got.push('items'))
  const data = Buffer.concat([Buffer.from([1]), forge.writeVarInt(200), forge.writeVarInt(3), forge.writeString('"x"'), forge.writeVarInt(0)])
  c.emit('custom_payload', { channel: 'fml:play', data })
  c.emit('window_items', { windowId: 3, items: new Array(41).fill({ present: false }) })
  assert.equal(got[0].slotCount, 5); assert.equal(got[0].windowId, 3); assert.equal(got[1], 'items')
})
test('パックなしでも名前と作り方を引ける', () => {
  const p = new PackData(); p.inject(registry())
  assert.equal(p.resolve('iron_ingot', 'item'), 'iron_ingot')
  assert.throws(() => p.resolve('そんな物はない', 'item'), /見つからない/)
  assert.ok(p.byResult.get(p.registry.itemsByName.chest.id).length)
})
test('MODのブロックとアイテムを足し、日本語名で引ける', () => {
  const r = registry(); const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mch-')), 'p.json.gz')
  fs.writeFileSync(f, zlib.gzipSync(JSON.stringify({
    blocks: [{ n: 'm:box', id: 5000, s: 30000, c: 2, d: 30001, p: [['on', ['true', 'false']]], sh: [0, 1], h: 2, t: 1, mt: 'pickaxe', l: ['機械の箱', 'Box', ''] }],
    shapes: [[], [[0, 0, 0, 1, 0.5, 1]]], items: [{ n: 'm:box', id: 6000, m: 64, l: ['機械の箱', 'Box', ''] }], entities: {}, itemTags: {}, recipes: [{ i: 'x', t: 'minecraft:crafting', r: 6000, c: 1, g: [[1]] }]
  })))
  const p = new PackData(f); p.inject(r)
  assert.equal(p.resolve('機械の箱', 'block'), 'm:box')
  const Block = require('prismarine-block')(r); const b = Block.fromStateId(30001, 0)
  assert.equal(b.name, 'm:box'); assert.deepEqual(b.shapes, [[0, 0, 0, 1, 0.5, 1]]); assert.equal(b.getProperties().on, false)
})
test('設定ファイルの間違いを起動前に断る', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mch-')), 'x.json')
  fs.writeFileSync(f, JSON.stringify({ username: 'だめ', server: { host: 'x' } })); assert.throws(() => load(f), /username/)
  fs.writeFileSync(f, JSON.stringify({ username: 'ok', server: { host: 'x' }, edit: 'どこでも' })); assert.throws(() => load(f), /edit/)
})

test('作る物そのものを材料に選ばない（赤い看板を赤く染め直さない）', () => {
  const recipe = { t: 'minecraft:crafting', r: 1, c: 1, g: [[1, 2], [3]] }
  const me = {
    bot: { registry: { itemsByName: { red: { id: 1 } } }, inventory: { items: () => [{ type: 1, count: 16 }, { type: 2, count: 8 }, { type: 3, count: 8 }] } },
    pack: { byResult: new Map([[1, [recipe]]]), itemName: id => String(id) }
  }
  assert.deepEqual(Body.prototype.planCraft.call(me, 'red').cells, [[0, 2], [1, 3]])
})

test('水の中で止まっているときは浮き、歩いているときは手を出さない', () => {
  const set = []; let moving = false
  const me = { bot: { entity: { isInWater: true }, pathfinder: { isMoving: () => moving }, setControlState: (k, v) => set.push([k, v]) } }
  const tick = () => Body.prototype.float.call(me)
  tick(); assert.deepEqual(set, [['jump', true]])
  me.bot.entity.isInWater = false; tick(); assert.deepEqual(set[1], ['jump', false])
  tick(); assert.equal(set.length, 2)
  me.bot.entity.isInWater = true; moving = true; tick(); assert.equal(set.length, 2)
})

test('昆布の生えた海も、水面を泳いで渡る道が見つかる', () => {
  const { goals } = require('mineflayer-pathfinder')
  const AStar = require('mineflayer-pathfinder/lib/astar')
  const Move = require('mineflayer-pathfinder/lib/move')
  const reg = registry(); const Block = require('prismarine-block')(reg)
  const name = (x, y) => y < 40 ? 'stone' : y > 62 ? 'air' : x >= 3 && x <= 6 ? 'kelp_plant' : 'water'
  const me = Object.create(Body.prototype)
  me.bot = {
    registry: reg, game: { minY: -64, height: 384 }, entities: {}, inventory: { items: () => [] },
    blockAt (p) { p = p.floored(); const b = Block.fromStateId(reg.blocksByName[name(p.x, p.y)].defaultState, 0); b.position = p; return b }
  }
  const r = new AStar(new Move(0, 62, 0, 0, 0), me.movements(), new goals.GoalNearXZ(12, 0, 1), 5000, 5000, -1).compute()
  assert.equal(r.status, 'success')
  assert.ok(r.path.every(p => p.y >= 62))
})

// ---- give と lead。ゲームの代わりに、決まった動きをする小さな世界を使う ----
const { Vec3 } = require('vec3')
const { GoalThrow, GoalBehind, throwDistance, throwPitch } = require('../src/reach')
function world ({ floor = () => 0, onToss = () => {}, bag = 10 } = {}) {
  const EventEmitter = require('events')
  const inv = [{ name: 'bread', count: bag }, { name: 'carrot', count: 5 }]
  const bot = new EventEmitter()
  Object.assign(bot, {
    entity: { id: 1, position: new Vec3(0.5, 0, 0.5) },
    entities: {}, players: {}, username: 'me', _client: new EventEmitter(),
    registry: { itemsByName: { bread: { id: 1 }, carrot: { id: 2 } } },
    world: { raycast: () => null }, nearestEntity: f => Object.values(bot.entities).find(f) || null, clearControlStates () {}, lookAt: async () => {},
    toss: async (type, meta, n) => { inv[0].count -= n; onToss(n) }
  })
  bot.entities[1] = bot.entity
  const body = Object.assign(new EventEmitter(), {
    bot, profile: {}, events: [], chat: [], chatSeq: 0, online: true, need: () => bot, close () {},
    pack: { search: q => [q], resolve: q => q, show: n => n },
    counts: () => Object.fromEntries(inv.map(i => [i.name, i.count])),
    hold: async n => { bot.heldItem = { name: n } },
    // 近い順に探し、条件に合うマスへ一瞬で移る
    walk: async goal => {
      const me = bot.entity.position; let best = null
      for (let x = -15; x <= 15; x++) for (let z = -15; z <= 15; z++) { const n = new Vec3(x, floor(x), z); if (goal.isEnd(n) && (!best || n.distanceTo(me) < best.distanceTo(me))) best = n }
      if (!best) throw new Error('通れる道がない')
      bot.entity.position = best.offset(0.5, 0, 0.5)
    },
    goNear: async v => { bot.entity.position = v.offset(0.5, 0, 0.5) }
  })
  const drop = (id, count) => { bot.entities[id] = { id, name: 'item', position: new Vec3(3, 0, 0), getDroppedItem: () => ({ name: 'bread', count }) } }
  const collect = (id, who, n, gone = true) => { bot._client.emit('collect', { collectedEntityId: id, collectorEntityId: who, pickupItemCount: n }); if (who === 1) inv[0].count += n; if (gone) delete bot.entities[id] }
  bot.players.friend = { entity: bot.entities[2] = { id: 2, type: 'player', position: new Vec3(3.5, 0, 0.5) } }
  return { bot, body, inv, drop, collect, tools: require('../src/tools').make(body) }
}

test('投げる向きは、2〜3マス先の相手の足元で止まるように決まる', () => {
  for (const d of [2, 2.5, 3]) assert.ok(Math.abs(throwDistance(throwPitch(d)) - d) < 0.15)
})
test('渡す所は近すぎず遠すぎず、段差と見通しも見る', () => {
  const g = new GoalThrow(new Vec3(0.5, 0, 0.5), n => n.z < 1, 0.6)
  assert.ok(g.isEnd(new Vec3(2, 0, -1)))
  assert.ok(!g.isEnd(new Vec3(1, 0, 0))); assert.ok(!g.isEnd(new Vec3(4, 0, 0))); assert.ok(!g.isEnd(new Vec3(2, 1, -1))); assert.ok(!g.isEnd(new Vec3(0, 0, 2)))
})
test('引き戻す所は、動物をはさんで段と反対側', () => {
  const g = new GoalBehind(new Vec3(5.7, 0.3, 0.5), new Vec3(9.5, 1, 0.5), 3)
  assert.ok(g.isEnd(new Vec3(2, 0, 0))); assert.ok(!g.isEnd(new Vec3(4, 0, 0))); assert.ok(!g.isEnd(new Vec3(9, 1, 0)))
})
test('give: 相手が拾った数を返す。近すぎるときは離れてから投げる', async () => {
  let gap
  const w = world({ onToss: n => { gap = w.bot.entity.position.distanceTo(w.bot.entities[2].position); w.drop(9, n); setTimeout(() => w.collect(9, 2, n), 50) } })
  w.bot.entity.position = new Vec3(3, 0, 0.5)
  const r = await w.tools.call('give', { player: 'friend', item: 'bread', count: 4 })
  assert.equal(r.state, '完了'); assert.equal(r.received, 4); assert.ok(gap >= 2, String(gap))
})
test('give: 投げた物が全部自分に戻ったら、やり直したうえで失敗と言う', async () => {
  let n = 0
  const w = world({ onToss: c => { n++; w.drop(9, c); setTimeout(() => w.collect(9, 1, c), 50) } })
  const r = await w.tools.call('give', { player: 'friend', item: 'bread', count: 2 })
  assert.equal(r.ok, false); assert.equal(r.state, '失敗'); assert.match(r.error, /2個中0個/); assert.equal(n, 3)
})
test('give: 一部しか受け取られなければ、残りを拾い直して数え、失敗と言う', async () => {
  const w = world({ onToss: n => w.drop(9, n) })
  const near = w.body.goNear
  w.body.goNear = async v => { await near(v); w.collect(9, 1, 2) } // 5個のうち3個は、知らせなしに相手へ入っていた
  const r = await w.tools.call('give', { player: 'friend', item: 'bread', count: 5 })
  assert.equal(r.state, '失敗'); assert.match(r.error, /5個中3個/); assert.equal(w.inv[0].count, 7)
})
test('give: ほかの人や別の物を拾った知らせを、渡せた数に入れない', async () => {
  const w = world({
    onToss: n => {
      w.bot.entities[8] = { id: 8, name: 'item', position: new Vec3(3, 0, 0), getDroppedItem: () => ({ name: 'egg', count: 1 }) }
      w.drop(9, n); setTimeout(() => { w.collect(8, 2, 1); w.collect(9, 77, n) }, 50)
    }
  })
  const r = await w.tools.call('give', { player: 'friend', item: 'bread', count: 1 })
  assert.equal(r.state, '失敗'); assert.match(r.error, /1個中0個.*ほかの人/)
})

/** 待ち時間を8分の1にして動かす */
async function fast (fn) {
  const real = { setTimeout, setInterval }
  globalThis.setTimeout = (f, ms, ...a) => real.setTimeout(f, ms / 8, ...a)
  globalThis.setInterval = (f, ms, ...a) => real.setInterval(f, ms / 8, ...a)
  try { await fn() } finally { Object.assign(globalThis, real) }
}
/** 段(x=6)の手前で止まると、手前へ引き戻されるまで登れない兎。climbs=false なら、ずっと登れない */
function rabbit (climbs) {
  const floor = x => x >= 6 ? 1 : 0
  const w = world({ floor }); let run = false
  const r = w.bot.entities[5] = { id: 5, name: 'rabbit', type: 'animal', position: new Vec3(-1.5, 0, 0.5) }
  const timer = setInterval(() => {
    const d = w.bot.entity.position.x - r.position.x
    if (w.bot.entity.position.distanceTo(r.position) < 2.5) return
    let x = r.position.x + Math.sign(d) * 0.5
    if (d < 0) run = climbs
    if (x > 5.7 && r.position.y === 0 && !run) x = 5.7
    r.position = new Vec3(x, floor(Math.floor(x)), 0.5)
  }, 100)
  // 人は1マスずつ歩き、途中でやめられる
  w.body.goNear = async (v, range, { signal }) => {
    for (;;) {
      const p = w.bot.entity.position; const d = v.x + 0.5 - p.x
      if (signal.aborted) throw signal.reason
      if (Math.abs(d) < 0.6) return
      const x = p.x + Math.sign(d); w.bot.entity.position = new Vec3(x, floor(Math.floor(x)), v.z + 0.5)
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  return { w, r, end: () => clearInterval(timer) }
}
test('lead: 段の下で止まった動物を、後ろへ引き戻して登らせる', () => fast(async () => {
  const { w, r, end } = rabbit(true)
  try {
    const q = await w.tools.call('lead', { kind: 'rabbit', item: 'carrot', to: [10, 1, 0], wait: 600 })
    assert.equal(q.state, '完了', q.error); assert.ok(q.went_back >= 1); assert.equal(r.position.y, 1)
  } finally { end() }
}))
test('lead: どうしても登れない動物を置いて「完了」と言わない', () => fast(async () => {
  const { w, end } = rabbit(false)
  try {
    const q = await w.tools.call('lead', { kind: 'rabbit', item: 'carrot', to: [10, 1, 0], wait: 600 })
    assert.equal(q.state, '失敗'); assert.match(q.error, /動かない/)
  } finally { end() }
}))

// ---- プロキシ ----
const net = require('net')
const { makeConnect, proxyTarget } = require('../src/proxy')
/** answer(socket, 頼みの文) で返事をする偽のプロキシへつなぎ、起きたことを返す */
async function viaProxy (answer, { timeout = 2000, auth = '', after } = {}) {
  const sockets = []; const asked = []
  const srv = net.createServer(s => { sockets.push(s); s.on('error', () => {}); s.once('data', d => { asked.push(String(d)); answer(s, String(d)) }) })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  const client = new (require('events'))(); const errors = []; let socket = null
  client.setSocket = s => { socket = s; s.on('error', e => client.emit('error', e)) }
  const connect = makeConnect({ host: 'mc.example', port: 25565, proxy: `http://${auth}127.0.0.1:${srv.address().port}` }, { timeout })
  const result = await new Promise(resolve => {
    client.on('error', e => { errors.push(e.message); resolve('error') }); client.on('connect', () => resolve('connect'))
    connect(client); after?.(connect, resolve)
  })
  return { result, errors, asked, socket, sockets, connect, close: () => { sockets.forEach(s => s.destroy()); socket?.destroy(); srv.close() } }
}
test('プロキシ: 指定がなければ直接つなぐ。設定ファイルが環境変数より優先', () => {
  assert.equal(makeConnect({ host: 'x' }, { env: {} }), undefined)
  assert.equal(proxyTarget({ host: 'x' }, { MCH_PROXY: 'http://a:3' }).port, 3)
  assert.equal(proxyTarget({ host: 'x', proxy: 'http://b:4' }, { MCH_PROXY: 'http://a:3' }).host, 'b')
  assert.equal(proxyTarget({ host: 'x', proxy: false }, { MCH_PROXY: 'http://a:3' }), null)
})
test('プロキシ: 間違ったURLは断り、合言葉を文に出さない', () => {
  for (const proxy of ['https://me:himitsu@a:1', 'socks5://me:himitsu@a:1', 'http://me:himitsu@a:bad', 'http://me:himitsu%zz@a:1']) assert.throws(() => proxyTarget({ proxy }), e => !/himitsu/.test(e.message + e.stack) && /http:/.test(e.message))
  const logs = []; const b = new Body({ username: 'x', server: { host: 'x', proxy: 'https://me:himitsu@a:1' } }, m => logs.push(m))
  b.start() // 例外で落ちず、やり直しもしない
  assert.match(b.fatal, /server\.proxy/); assert.ok(!/himitsu/.test(logs.join() + b.fatal)); assert.equal(b.timer, undefined)
  assert.throws(() => b.need(), /server\.proxy/)
})
test('プロキシ: つながったら、ヘッダー直後のデータも渡す。分かれて届いてもよい', async () => {
  const r = await viaProxy(s => { s.write('HTTP/1.1 200 OK\r\nX: 1\r'); setTimeout(() => s.write('\n\r\nabc'), 30) }, { auth: 'me:himitsu@' })
  try {
    assert.equal(r.result, 'connect'); assert.match(r.asked[0], /^CONNECT mc\.example:25565 HTTP\/1\.1\r\n/)
    assert.ok(r.asked[0].includes(`Basic ${Buffer.from('me:himitsu').toString('base64')}`))
    let got = ''; r.socket.pipe(new (require('stream').PassThrough)()).on('data', d => { got += d }); r.sockets[0].write('def')
    await new Promise(resolve => setTimeout(resolve, 60)); assert.equal(got, 'abcdef')
    r.socket.emit('error', new Error('あと')); assert.deepEqual(r.errors, ['あと']) // 二重に出さない
  } finally { r.close() }
})
test('プロキシ: 断られた・切れた・遅い・長すぎるときは、理由を1回だけ言う', async () => {
  const drip = s => { const t = setInterval(() => s.write('a'), 20); s.on('close', () => clearInterval(t)) }
  for (const [answer, why, opt] of [
    [s => s.write('HTTP/1.1 403 Forbidden\r\n\r\n'), /断られた.*403/],
    [s => s.end(), /切断/],
    [drip, /秒以内/, { timeout: 200 }],
    [s => s.write('a'.repeat(20000)), /長すぎる/]
  ]) {
    const r = await viaProxy(answer, opt)
    try { await new Promise(resolve => setTimeout(resolve, 50)); assert.equal(r.errors.length, 1); assert.match(r.errors[0], why); assert.equal(r.socket, null) } finally { r.close() }
  }
})
test('プロキシ: 返事を待つ間にやめたら閉じ、あとからつながらない', async () => {
  let closed = false
  const r = await viaProxy(s => { s.on('close', () => { closed = true }); setTimeout(() => { if (!s.destroyed) s.write('HTTP/1.1 200 OK\r\n\r\n') }, 100) }, { after: (c, resolve) => setTimeout(() => { c.abort(); resolve('やめた') }, 50) })
  try { await new Promise(resolve => setTimeout(resolve, 150)); assert.equal(r.result, 'やめた'); assert.equal(r.socket, null); assert.ok(closed); assert.deepEqual(r.errors, []) } finally { r.close() }
})
