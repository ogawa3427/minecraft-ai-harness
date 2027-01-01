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
