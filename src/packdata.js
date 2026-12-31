'use strict'
// パックの全ブロック・アイテム・レシピ。mineflayer のレジストリへ流し込み、
// MODのブロックもバニラと同じように名前・形・持ち方が分かる状態にする。
const fs = require('fs')
const zlib = require('zlib')

const short = n => n.startsWith('minecraft:') ? n.slice(10) : n
const TOOL_ORDER = ['wooden', 'golden', 'stone', 'iron', 'diamond', 'netherite']

class PackData {
  constructor (file) {
    this.raw = file ? JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')) : null
    this.names = new Map() // 表示名 → 名前の集合
    this.labels = new Map() // 名前 → 表示名
  }

  inject (registry) {
    if (this.raw) {
      this._blocks(registry)
      this._items(registry)
      this._entities(registry)
    }
    this.registry = registry
    this._index()
  }

  _blocks (reg) {
    const { blocks, shapes } = this.raw
    const vanillaMax = reg.blocksArray.length
    const col = reg.blockCollisionShapes
    // 形の表は番号参照。パック側の番号を後ろに足して衝突を避ける
    const base = Object.keys(col.shapes).length
    shapes.forEach((s, i) => { col.shapes[base + i] = s })
    for (const b of blocks) {
      const name = short(b.n)
      const known = reg.blocksByName[name]
      if (known) {
        if (known.minStateId !== b.s || known.maxStateId !== b.s + b.c - 1) throw new Error(`状態番号がバニラと合わない: ${name}`)
        continue
      }
      const solid = b.sh.some(i => shapes[i].length)
      const tools = b.mt
        ? reg.itemsArray.filter(i => i.name.endsWith('_' + b.mt)).map(i => [i.id, true])
        : []
      const o = {
        id: b.id,
        name,
        displayName: b.l[1] || name,
        hardness: b.h,
        resistance: b.h,
        stackSize: 64,
        diggable: b.h >= 0,
        material: b.mt ? 'mineable/' + b.mt : 'default',
        transparent: true,
        emitLight: 0,
        filterLight: 0,
        defaultState: b.d,
        minStateId: b.s,
        maxStateId: b.s + b.c - 1,
        states: b.p.map(([n, v]) => v.join() === 'true,false' // 値の一覧を付けると、真偽値ではなく文字列で読まれる
          ? { name: n, type: 'bool', num_values: 2 }
          : { name: n, type: 'enum', num_values: v.length, values: v }),
        harvestTools: b.t && tools.length ? Object.fromEntries(tools) : undefined,
        drops: [],
        boundingBox: solid ? 'block' : 'empty',
        mod: true
      }
      col.blocks[name] = b.sh.length === 1 ? base + b.sh[0] : b.sh.map(i => base + i)
      reg.blocks[o.id] = o
      reg.blocksByName[name] = o
      reg.blocksArray.push(o)
      for (let s = o.minStateId; s <= o.maxStateId; s++) reg.blocksByStateId[s] = o
    }
    this.modBlocks = reg.blocksArray.length - vanillaMax
  }

  _items (reg) {
    for (const i of this.raw.items) {
      const name = short(i.n)
      const known = reg.itemsByName[name]
      if (known) {
        if (known.id !== i.id) throw new Error(`アイテム番号がバニラと合わない: ${name}`)
      } else {
        const o = { id: i.id, name, displayName: i.l[1] || name, stackSize: i.m, mod: true }
        reg.items[i.id] = o
        reg.itemsByName[name] = o
        reg.itemsArray.push(o)
      }
      if (i.f && !reg.foodsByName[name]) {
        const f = { id: i.id, name, stackSize: i.m, displayName: i.l[1] || name, foodPoints: i.f[0], saturation: i.f[0] * i.f[1] * 2, effectiveQuality: i.f[0], saturationRatio: i.f[1] }
        reg.foods[i.id] = f
        reg.foodsByName[name] = f
        reg.foodsArray.push(f)
      }
    }
  }

  _entities (reg) {
    for (const [n, [id, width, height]] of Object.entries(this.raw.entities)) {
      const name = short(n)
      if (reg.entitiesByName[name]) continue
      const o = { id, internalId: id, name, displayName: name, width, height, type: 'other', category: 'mod', metadataKeys: [], mod: true }
      reg.entities[id] = o
      reg.entitiesByName[name] = o
      reg.entitiesArray.push(o)
    }
  }

  _index () {
    const add = (name, labels) => {
      for (const l of labels) {
        if (!l) continue
        const k = l.toLowerCase()
        if (!this.names.has(k)) this.names.set(k, new Set())
        this.names.get(k).add(name)
      }
      if (!this.labels.has(name)) this.labels.set(name, labels.find(Boolean) || name)
    }
    if (this.raw) {
      for (const o of [...this.raw.items, ...this.raw.blocks]) add(short(o.n), o.l)
      this.itemTags = this.raw.itemTags
      this.recipes = this.raw.recipes
    } else {
      for (const o of [...this.registry.itemsArray, ...this.registry.blocksArray]) add(o.name, [o.displayName])
      this.itemTags = {}
      this.recipes = this._vanillaRecipes()
    }
    this.byResult = new Map()
    this.byInput = new Map()
    for (const r of this.recipes) {
      if (!this.byResult.has(r.r)) this.byResult.set(r.r, [])
      this.byResult.get(r.r).push(r)
      for (const id of new Set(r.g.flat())) {
        if (!this.byInput.has(id)) this.byInput.set(id, [])
        this.byInput.get(id).push(r)
      }
    }
  }

  _vanillaRecipes () {
    const out = []
    for (const [id, list] of Object.entries(this.registry.recipes || {})) {
      list.forEach((r, n) => {
        const cell = c => c == null ? [] : [typeof c === 'object' ? c.id : c]
        const o = { i: `${id}#${n}`, t: 'minecraft:crafting', r: Number(id), c: r.result.count || 1 }
        if (r.inShape) {
          o.w = Math.max(...r.inShape.map(x => x.length)); o.y = r.inShape.length
          o.g = r.inShape.flatMap(row => Array.from({ length: o.w }, (_, i) => cell(row[i])))
        } else o.g = (r.ingredients || []).map(cell)
        out.push(o)
      })
    }
    return out
  }

  label (name) { return this.labels.get(short(name)) || name }

  show (name) {
    const l = this.label(name)
    return l === name ? name : `${name}(${l})`
  }

  /** 名前・表示名・一部分から候補を返す。kind: 'item' | 'block' */
  search (query, kind, limit = 12) {
    const table = kind === 'item' ? this.registry.itemsByName : this.registry.blocksByName
    const q = short(String(query).trim().toLowerCase())
    if (table[q]) return [q]
    const exact = [...(this.names.get(q) || [])].filter(n => table[n])
    if (exact.length) return exact
    const tail = Object.keys(table).filter(n => n.split(':').pop() === q)
    if (tail.length) return tail
    const words = q.split(/\s+/)
    const hits = new Set()
    for (const n of Object.keys(table)) if (words.every(w => n.includes(w))) hits.add(n)
    for (const [l, ns] of this.names) if (words.every(w => l.includes(w))) for (const n of ns) if (table[n]) hits.add(n)
    return [...hits].sort((a, b) => a.length - b.length).slice(0, limit)
  }

  /** 1つに決まらなければ、候補つきで失敗する */
  resolve (query, kind) {
    const found = this.search(query, kind)
    if (found.length === 1) return found[0]
    const what = kind === 'item' ? 'アイテム' : 'ブロック'
    if (!found.length) throw new Error(`${what}「${query}」は見つからない`)
    throw new Error(`${what}「${query}」は候補が複数: ${found.map(n => this.show(n)).join('、')}`)
  }

  itemName (id) { return this.registry.items[id]?.name || `unknown:${id}` }
}

module.exports = { PackData, short, TOOL_ORDER }
