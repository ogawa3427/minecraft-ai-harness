'use strict'
// 体: 接続・再接続・状態の観測・基本操作。どの操作も「送った」ではなく、
// 終わった後に世界や持ち物を読み直した実測で成否を返す。
const { EventEmitter } = require('events')
const mineflayer = require('mineflayer')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const { Vec3 } = require('vec3')
const { PackData, short, TOOL_ORDER } = require('./packdata')
const forge = require('./forge')
const { makeConnect } = require('./proxy')
const { MeTerminal } = require('./me')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const REACH = 4.2
const EYE = 1.62
const AIR = new Set(['air', 'cave_air', 'void_air'])
const fmt = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
const FACES = [new Vec3(0, 1, 0), new Vec3(0, -1, 0), new Vec3(0, 0, -1), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(1, 0, 0)]

class Cancelled extends Error {}

class Body extends EventEmitter {
  constructor (profile, log = () => {}) {
    super()
    this.profile = profile
    this.log = log
    this.pack = new PackData(profile.packdata)
    this.chat = [] // { n, at, from, text }
    this.chatSeq = 0
    this.events = [] // 被弾・死亡・切断など、AIが次に見るべきこと
    this.online = false
    this.stopping = false
    this.retry = 0
    this.following = null
    this.connects = 0
  }

  // ---- 接続 ----
  start () {
    if (this.stopping) return
    const { host, port = 25565, version = '1.20.1', forge: isForge = true } = this.profile.server
    let connect
    // 設定の間違いは、やり直しても直らない
    try { connect = makeConnect(this.profile.server) } catch (e) { this.stopping = true; this.fatal = e.message; this.log(e.message); return }
    this.abortConnect = connect?.abort
    const bot = mineflayer.createBot({
      host, port, version, username: this.profile.username, auth: 'offline', hideErrors: true, connect,
      fakeHost: isForge ? `${host}\0FML3\0` : undefined, checkTimeoutInterval: 45000
    })
    this.bot = bot
    let ended = false
    const end = reason => {
      if (ended) return
      ended = true
      clearTimeout(guard)
      const was = this.online
      this.online = false
      this.cancel?.('切断された')
      if (was) this.note(`切断: ${reason}`)
      this.log(`切断: ${reason}`)
      connect?.abort()
      try { bot.end() } catch {}
      if (this.stopping) return
      let wait = Math.min(60000, 5000 * 2 ** this.retry++)
      if (/duplicate_login|another location/.test(reason)) {
        // 同じ名前の別の体に追い出された。すぐ戻ると追い出し合いになるので間を置き、続くなら譲る
        const now = Date.now()
        this.dupes = [...(this.dupes || []).filter(t => now - t < 1800000), now]
        if (this.dupes.length >= 3) {
          this.fatal = `${this.profile.username} という名前の別の体が動いているので、譲って止まった。片方を止めてから quit して入り直すこと`
          this.log(this.fatal)
          return
        }
        wait = 90000
      }
      this.nextTry = Date.now() + wait
      this.timer = setTimeout(() => this.start(), wait)
    }
    const guard = setTimeout(() => end('90秒以内に入れなかった'), 90000)
    bot.on('kicked', r => end(typeof r === 'string' ? r : JSON.stringify(r)))
    bot.on('error', e => { if (!this.online) end(e.message); else this.log(`エラー: ${e.message}`) })
    bot.on('end', r => end(String(r)))
    const skipped = new Set()
    forge.installTolerantParser(bot._client, why => {
      const id = why.split(' ')[0]
      if (!skipped.has(id)) { skipped.add(id); this.log(`読めないパケットを飛ばした: ${why}`) }
    })
    if (isForge) {
      forge.installHandshake(bot._client, mods => { this.mods = mods })
      this.me = new MeTerminal(this)
      forge.installMenus(bot._client, {
        onOpen: type => { this.lastMenu = type },
        mine: () => bot.inventory.slots.slice(9, 45).map(i => i && [i.type, i.count]),
        me: this.me
      })
    }
    bot.once('inject_allowed', () => {
      try { this.pack.inject(bot.registry) } catch (e) { this.stopping = true; this.fatal = e.message; end(`パックのデータが合わない: ${e.message}`) }
    })
    // レジストリへの流し込みは、mineflayer の内蔵部品がブロック表を読むより先でなければならない
    const list = bot.listeners('inject_allowed')
    bot.removeAllListeners('inject_allowed')
    list.reverse().forEach(l => bot.on('inject_allowed', l))
    bot.loadPlugin(pathfinder)
    bot.once('spawn', () => {
      clearTimeout(guard)
      if (ended) return
      this.online = true
      this.retry = 0
      this.connects++
      this.since = Date.now()
      bot.pathfinder.setMovements(this.movements())
      bot.pathfinder.thinkTimeout = 8000
      bot.on('path_update', r => this.throughDoors(r.path))
      this.lastHealth = bot.health
      this.log(`入った ${fmt(bot.entity.position)}`)
      this.emit('online')
    })
    const heard = (from, text) => {
      this.chat.push({ n: ++this.chatSeq, at: Date.now(), from, text })
      if (this.chat.length > 200) this.chat.shift()
      this.emit('chat')
    }
    bot.on('chat', (from, text) => { if (from !== bot.username) heard(from, text) })
    // 自分だけに届いた /msg。みんなへの発言と区別がつくように印を付ける
    bot.on('whisper', (from, text) => { if (from !== bot.username) heard(`${from}(/msg)`, text) })
    bot.on('health', () => {
      if (this.lastHealth !== undefined && bot.health < this.lastHealth - 0.5) this.note(`ダメージ: 体力 ${this.lastHealth.toFixed(0)}→${bot.health.toFixed(0)}`)
      this.lastHealth = bot.health
    })
    bot.on('physicsTick', () => this.float())
    bot.on('death', () => { this.note(`死亡: ${fmt(bot.entity.position)} 付近`); this.following = null; this.cancel?.('死亡した') })
  }

  stop () {
    this.stopping = true
    clearTimeout(this.timer)
    this.cancel?.('終了')
    this.abortConnect?.()
    try { this.bot?.quit() } catch {}
  }

  note (text) {
    this.events.push({ at: Date.now(), text })
    if (this.events.length > 50) this.events.shift()
  }

  need () {
    if (!this.online) throw new Error(this.fatal || `サーバーに入れていない（${this.nextTry > Date.now() ? Math.ceil((this.nextTry - Date.now()) / 1000) + '秒後に再試行' : '接続中'}）`)
    return this.bot
  }

  movements () {
    const m = new Movements(this.bot)
    m.canDig = false
    m.allow1by1towers = false
    m.scafoldingBlocks = []
    m.allowParkour = false
    m.canOpenDoors = false // 扉は walk() が自分で開ける
    m.maxDropDown = 3
    // 昆布や海草の中も水。水と数えないと「段差を降りる」とみなして海底まで潜り、溺れる
    for (const name of ['kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'bubble_column']) {
      const block = this.bot.registry.blocksByName[name]
      if (block) m.liquids.add(block.id)
    }
    // 畑は踏み荒らすので、ほかに道があれば避ける
    // 読み込まれていない場所のブロックには position がない
    m.exclusionAreasStep.push(b => !b.position ? 0 : b.name === 'farmland' || this.bot.blockAt(b.position.offset(0, -1, 0), false)?.name === 'farmland' ? 25 : 0)
    // 開けられる扉は通り道とみなす
    const doors = this.bot.registry.blocksArray.filter(b => this.isDoor(b.name))
    const real = m.getBlock.bind(m)
    const ids = new Set(doors.map(b => b.id))
    m.getBlock = (pos, dx, dy, dz) => {
      const b = real(pos, dx, dy, dz)
      if (b && ids.has(b.type)) { b.safe = true; b.physical = false; b.height = pos.y + dy }
      return b
    }
    return m
  }

  /** 目のあたりが水か */
  under () { return /water|kelp|seagrass/.test(this.bot.blockAt(this.bot.entity.position.offset(0, 1.62, 0))?.name || '') }

  /** 水中の相手へまっすぐ泳ぐ。経路探索は潜れないため。息は10秒までにし、水面で吸い直す。届いたら true */
  async swimTo (target, reach, { signal, timeout = 15000 } = {}) {
    const bot = this.bot
    const end = Date.now() + timeout
    let dry = Date.now(); let breath = 0; let rising = false
    bot.pathfinder.setGoal(null)
    this.swimming = true
    try {
      while (Date.now() < end && target.isValid !== false) {
        signal?.throwIfAborted()
        const me = bot.entity.position
        const aim = target.position.offset(0, (target.height || 1) / 2, 0)
        const now = Date.now()
        if (this.under()) { breath = 0; if (now - dry > 10000) rising = true } else {
          breath ||= now
          if (!rising || now - breath > 2500) { rising = false; dry = now }
        }
        if (!rising && aim.distanceTo(me.offset(0, 1.62, 0)) <= reach) return true
        await bot.lookAt(aim, true)
        bot.setControlState('forward', !rising && Math.hypot(aim.x - me.x, aim.z - me.z) > 0.8)
        bot.setControlState('jump', rising || aim.y > me.y + 1.2)
        await sleep(50)
      }
      return false
    } finally { this.swimming = false; bot.clearControlStates() }
  }

  /** 水の中で歩いていないときは、沈んで溺れないように浮き続ける */
  float () {
    const bot = this.bot
    if (this.swimming) return
    const up = !!bot.entity?.isInWater && !bot.pathfinder.isMoving()
    if (up) bot.setControlState('jump', true)
    else if (this.floating && !bot.pathfinder.isMoving()) bot.setControlState('jump', false)
    this.floating = up
  }

  /** 経路探索は扉のマスを「扉の上に立つ」と直してしまうので、敷居の真ん中へ戻す */
  throughDoors (path) {
    for (const n of path) {
      const q = new Vec3(Math.floor(n.x), Math.floor(n.y), Math.floor(n.z))
      let foot = null
      for (let d = 0; d <= 2; d++) if (this.isDoor(this.bot.blockAt(q.offset(0, -d, 0))?.name || '')) foot = q.offset(0, -d, 0)
      if (foot) { n.x = foot.x + 0.5; n.y = foot.y; n.z = foot.z + 0.5 }
    }
  }

  isDoor (name) { return /(_door|_fence_gate)$/.test(name) && !/iron_door|trapdoor/.test(name) }

  // ---- 観測 ----
  name (block) { return block?.name || `unknown:${block?.stateId}` }

  at (p) {
    const b = this.bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)))
    if (!b) throw new Error(`${fmt(p)} は読み込まれていない（遠すぎる）。先に近づくこと`)
    return b
  }

  counts (items = this.bot.inventory.items()) {
    const out = {}
    for (const i of items) if (i) out[i.name] = (out[i.name] || 0) + i.count
    return out
  }

  /** 目から見えて手が届く点。無ければ null。壁越しの操作を防ぐ要 */
  aim (pos, eye = this.bot.entity.position.offset(0, EYE, 0), reach = REACH, only = null) {
    const block = this.bot.blockAt(pos)
    if (!block) return null
    // AE2のケーブルは、端末などの部品が面に付く。部品の形は届かないので、面そのものを狙う
    const boxes = block.name === 'ae2:cable_bus' ? [[0, 0, 0, 1, 1, 1]] : block.shapes?.length ? block.shapes : [[0.2, 0, 0.2, 0.8, 0.6, 0.8]]
    let best = null
    for (const [x1, y1, z1, x2, y2, z2] of boxes) {
      const mid = new Vec3((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2)
      for (const face of FACES) {
        if (only && !only.equals(face)) continue
        const local = new Vec3(
          face.x ? (face.x > 0 ? x2 : x1) : mid.x,
          face.y ? (face.y > 0 ? y2 : y1) : mid.y,
          face.z ? (face.z > 0 ? z2 : z1) : mid.z)
        const point = pos.plus(local)
        const ray = point.minus(eye)
        const dist = ray.norm()
        if (dist > reach || ray.dot(face) >= 0) continue // 遠い・裏側の面
        const hit = this.bot.world.raycast(eye, ray.scaled(1 / dist), dist + 0.05)
        if (hit && !hit.position.equals(pos) && hit.intersect.distanceTo(eye) < dist - 0.02) continue
        if (!best || dist < best.dist) best = { point, local, face, dist }
      }
    }
    return best
  }

  // ---- 移動 ----
  /** 寝ていたらベッドから出る。寝たままでは歩けない */
  async wakeUp () {
    if (!this.bot.isSleeping) return
    await this.bot.wake()
    for (let i = 0; i < 20 && this.bot.isSleeping; i++) await sleep(100)
    if (this.bot.isSleeping) throw new Error('ベッドから出られない')
  }

  /** goal へ歩く。signal で中断、固まったら1回だけやり直す */
  async walk (goal, { signal, timeout = 60000 } = {}) {
    const bot = this.need()
    await this.wakeUp()
    const deadline = Date.now() + timeout
    let failure = null
    for (let attempt = 0; attempt < 3 && Date.now() < deadline; attempt++) {
      signal?.throwIfAborted()
      if (bot.vehicle) { bot.dismount(); await sleep(400) }
      failure = null
      let settled = false
      const run = bot.pathfinder.goto(goal).then(() => { settled = true }, e => { settled = true; failure = e.message })
      let last = bot.entity.position.clone(); let still = Date.now()
      while (!settled) {
        await Promise.race([run, sleep(200)])
        if (settled) break
        if (signal?.aborted || Date.now() > deadline) break
        await this.openDoorAhead()
        const p = bot.entity.position
        // 水面での浮き沈みは、進んだうちに入れない
        if (Math.hypot(p.x - last.x, p.z - last.z) > 0.4 || Math.abs(p.y - last.y) > 1.2) { last = p.clone(); still = Date.now() }
        if (Date.now() - still > 6000) { failure = '6秒間進めなかった'; break }
      }
      if (!settled) { bot.pathfinder.setGoal(null); await Promise.race([run, sleep(1000)]) }
      bot.clearControlStates()
      signal?.throwIfAborted()
      const f = this.feet()
      if (this.opened) await this.closeDoorBehind(true)
      if (goal.isEnd(f)) return
      if (failure && /No path/i.test(failure)) break
      // 引っかかりをほどいてからやり直す
      bot.setControlState('back', true); bot.setControlState('jump', true)
      await sleep(350); bot.clearControlStates()
    }
    throw new Error(`たどり着けない（${/No path/i.test(failure || '') ? '通れる道がない' : failure || '時間切れ'}）。今 ${fmt(bot.entity.position)}`)
  }

  /** 足元のマス。土の道や畑は少し低いので、そのまま切り捨てると1段下になる */
  feet () { return this.bot.entity.position.offset(0, 0.15, 0).floored() }

  /** 扉のすぐ隣の感圧板。side を渡すと、扉から見てその側にある物だけ */
  plate (door, side = null) {
    const foot = door.getProperties().half === 'upper' ? door.position.offset(0, -1, 0) : door.position
    for (const face of [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) {
      const b = this.bot.blockAt(foot.plus(face))
      if (b && /_pressure_plate$/.test(b.name) && (!side || side.minus(foot.offset(0.5, 0, 0.5)).dot(face) > 0)) return b
    }
    return null
  }

  async openDoorAhead () {
    const bot = this.bot
    const p = bot.entity.position
    if (this.opened) await this.closeDoorBehind()
    const dir = new Vec3(-Math.sin(bot.entity.yaw), 0, -Math.cos(bot.entity.yaw))
    for (const d of [0.4, 0.9, 1.4]) {
      const b = bot.blockAt(p.plus(dir.scaled(d)).offset(0, 0.3, 0))
      if (!b || !this.isDoor(b.name) || b.getProperties().open === true) continue
      if (this.doorAt === fmt(b.position) && Date.now() - this.doorTime < 900) return
      // 手前に感圧板があれば、踏んで開くのを待つ。同時に手で押すと閉めてしまう。それでも開かなければ押す
      if (this.plate(b, p)) {
        if (this.plateAt !== fmt(b.position) || Date.now() - this.plateTime > 5000) { this.plateAt = fmt(b.position); this.plateTime = Date.now() }
        if (Date.now() - this.plateTime < 1500) return
      }
      this.doorAt = fmt(b.position); this.doorTime = Date.now()
      await bot.activateBlock(b)
      this.opened = b.position; this.openedFrom = p.clone()
      await sleep(150)
      return
    }
  }

  /** 自分で開けた扉は、通り終えたら閉める（元から開いていた扉には触らない） */
  async closeDoorBehind (arrived = false) {
    const pos = this.opened
    const d = pos.offset(0.5, 0, 0.5).distanceTo(this.bot.entity.position)
    if (d < 1.3) return
    // まだ手前にいるうちに閉めると、開け閉めを繰り返して通れない
    const mid = pos.offset(0.5, 0, 0.5)
    if (!arrived && d < 3 && this.bot.entity.position.minus(mid).dot(this.openedFrom.minus(mid)) > 0) return
    const block = this.bot.blockAt(pos)
    const plate = block && this.isDoor(block.name) && this.plate(block)
    if (plate && d < REACH && String(plate.getProperties().powered) === 'true') return // 感圧板が戻るときに閉まる
    const a = d < REACH && this.aim(pos)
    if (block && this.isDoor(block.name) && block.getProperties().open === true && a) {
      if (Object.values(this.bot.players).some(q => q.entity && q.username !== this.bot.username && q.entity.position.distanceTo(pos) < 2)) return // 人が通っている
      this.opened = null
      await this.bot.activateBlock(block, a.face, a.local)
    } else if (!block || block.getProperties().open !== true || d >= REACH) this.opened = null
  }

  async goNear (pos, range, opts) {
    await this.walk(new goals.GoalNear(pos.x, pos.y, pos.z, range), opts)
  }

  /** pos が見えて手が届く所へ動く */
  async approach (pos, opts = {}) {
    const bot = this.need()
    this.at(pos)
    if (this.aim(pos)) return
    const body = this
    const goal = new (class extends goals.Goal {
      heuristic (n) { return Math.max(0, Math.hypot(n.x - pos.x, n.z - pos.z) - 2) + Math.abs(n.y - pos.y) * 0.3 }
      isEnd (n) {
        const eye = new Vec3(n.x + 0.5, n.y + EYE, n.z + 0.5)
        if (eye.distanceTo(pos.offset(0.5, 0.5, 0.5)) > REACH + 0.8) return false
        if (n.x === pos.x && n.z === pos.z && n.y >= pos.y - 1 && n.y <= pos.y) return false
        return !!body.aim(pos, eye, REACH - 0.3)
      }
    })()
    try { await this.walk(goal, opts) } catch (e) {
      if (e instanceof Cancelled || opts.signal?.aborted) throw e
      if (!this.aim(pos)) throw new Error(`${this.pack.show(this.name(bot.blockAt(pos)))} ${fmt(pos)} が見えて届く場所へ行けない: ${e.message}`)
    }
    if (!this.aim(pos)) await sleep(300)
    if (!this.aim(pos)) throw new Error(`${fmt(pos)} は壁などに隠れて見えない`)
  }

  // ---- 道具と持ち物 ----
  findItem (name) { return this.bot.inventory.items().find(i => i.name === name) }

  async hold (name, dest = 'hand') {
    const item = this.findItem(name)
    if (!item) throw new Error(`${this.pack.show(name)} を持っていない`)
    await this.bot.equip(item, dest)
    await sleep(100)
  }

  async emptyHand () {
    if (!this.bot.heldItem) return
    const free = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(i => !this.bot.inventory.slots[36 + i])
    if (free !== undefined) this.bot.setQuickBarSlot(free)
    else await this.bot.unequip('hand')
    await sleep(100)
  }

  async tool (block) {
    const kind = (block.material || '').match(/mineable\/(\w+)/)?.[1]
    const list = this.bot.inventory.items()
    let pick = null
    if (kind) {
      const rank = i => TOOL_ORDER.findIndex(t => i.name === `${t}_${kind}`)
      pick = list.filter(i => i.name.endsWith('_' + kind)).sort((a, b) => rank(b) - rank(a))[0]
    }
    pick = pick || this.bot.pathfinder.bestHarvestTool(block)
    if (pick) await this.bot.equip(pick, 'hand')
    else if (this.bot.heldItem?.stackSize === 1) await this.emptyHand() // 道具を無駄に減らさない
    return pick
  }

  allowed (pos, what) {
    const edit = this.profile.edit ?? 'none'
    if (edit === 'all') return
    if (Array.isArray(edit) && edit.some(([a, b, c, d, e, f]) =>
      pos.x >= Math.min(a, d) && pos.x <= Math.max(a, d) && pos.y >= Math.min(b, e) && pos.y <= Math.max(b, e) && pos.z >= Math.min(c, f) && pos.z <= Math.max(c, f))) return
    throw new Error(`${fmt(pos)} は${what}を許された範囲の外（設定ファイルの edit）`)
  }

  async waitBlock (pos, ok, ms) {
    const end = Date.now() + ms
    for (;;) {
      if (ok(this.bot.blockAt(pos))) return true
      if (Date.now() > end) return false
      await sleep(50)
    }
  }

  async dig (pos, { signal } = {}) {
    const bot = this.need()
    this.allowed(pos, '掘ること')
    const block = this.at(pos)
    if (AIR.has(block.name)) return null
    if (!block.diggable) throw new Error(`${this.pack.show(block.name)} は壊せない`)
    await this.approach(pos, { signal })
    const tool = await this.tool(block)
    if (block.harvestTools && !block.harvestTools[tool?.type]) throw new Error(`${this.pack.show(block.name)} は今の道具で掘るとアイテムが落ちない（合う${block.material?.split('/')[1] || '道具'}が要る）`)
    const kind = (block.material || '').match(/mineable\/(\w+)/)?.[1]
    if (this.profile.proper_tool && kind && !tool?.name.endsWith('_' + kind)) throw new Error(`${this.pack.show(block.name)} に合う道具（${kind}）を持っていないので壊さない`)
    const state = block.stateId
    signal?.addEventListener('abort', () => bot.stopDigging(), { once: true })
    await bot.dig(block, true)
    signal?.throwIfAborted()
    await sleep(120)
    if (!await this.waitBlock(pos, b => b && b.stateId !== state, 1500)) throw new Error(`${fmt(pos)} の ${block.name} が壊れなかった`)
    return block.name
  }

  /** facing を渡すと、置く物の正面がその方角を向く（自分は反対を向いて置く） */
  async place (name, pos, { signal, against, facing } = {}) {
    const bot = this.need()
    this.allowed(pos, '置くこと')
    const now = this.at(pos)
    const soft = AIR.has(now.name) || /^(water|lava|grass|tall_grass|fern|snow|dead_bush)$/.test(now.name)
    if (!soft) throw new Error(`${fmt(pos)} にはもう ${this.pack.show(now.name)} がある`)
    const order = against ? FACES.filter(f => f.equals(against)) : FACES
    let lastError = '支えになるブロックが隣にない'
    for (const face of order) { // face: 支え側から見た、置く方向
      const base = pos.minus(face)
      const ref = bot.blockAt(base)
      if (!ref || AIR.has(ref.name) || !ref.shapes.length) continue
      try { await this.approach(base, { signal }) } catch (e) { lastError = e.message; signal?.throwIfAborted(); continue }
      if (this.inBody(pos)) await this.stepAway(pos, { signal })
      await this.hold(name)
      const before = now.stateId
      bot.setControlState('sneak', true)
      await sleep(80)
      const yaw = { south: 0, east: Math.PI / 2, north: Math.PI, west: -Math.PI / 2 }[facing]
      if (yaw !== undefined) { await bot.look(yaw, 0, true); await sleep(120) }
      try { await bot._genericPlace(ref, face, { swingArm: 'right', ...(yaw !== undefined && { forceLook: 'ignore' }) }) } catch (e) { lastError = e.message } finally { bot.setControlState('sneak', false) }
      if (await this.waitBlock(pos, b => b && b.stateId !== before, 1500)) {
        await sleep(100) // サーバーの取り消しが遅れて届くことがある
        const b = bot.blockAt(pos)
        if (b.stateId !== before) return b.name
      }
      lastError = 'サーバーが設置を受け付けなかった'
    }
    throw new Error(`${this.pack.show(name)} を ${fmt(pos)} に置けない: ${lastError}`)
  }

  inBody (pos) {
    const p = this.bot.entity.position
    return Math.abs(p.x - pos.x - 0.5) < 0.8 && Math.abs(p.z - pos.z - 0.5) < 0.8 && pos.y >= Math.floor(p.y) && pos.y <= Math.floor(p.y) + 1
  }

  async stepAway (pos, opts) {
    await this.walk(new goals.GoalInvert(new goals.GoalNear(pos.x, pos.y, pos.z, 1)), { ...opts, timeout: 8000 })
  }

  /** 右クリック。sneak で道具・設置を優先 */
  async use (pos, { item, sneak = false, local, signal } = {}) {
    const bot = this.need()
    await this.approach(pos, { signal })
    if (item) await this.hold(item)
    else if (item === null) await this.emptyHand()
    const a = this.aim(pos)
    if (local) { // パイプの腕など、同じブロックでも狙う場所で働きが変わる物。向きが届いてから押す
      a.local = new Vec3(...local); a.point = pos.plus(a.local)
      await bot.lookAt(a.point, true); await sleep(200)
    }
    if (sneak) { bot.setControlState('sneak', true); await sleep(80) }
    try {
      if (/^(bucket|glass_bottle)$|teapot$/.test(item || '') && /^(water|lava)$/.test(bot.blockAt(pos).name)) { // 液体は「ブロックを押す」では汲めない。見て、手の物を使う
        await bot.lookAt(a.point, true); await sleep(120)
        bot.activateItem()
      } else await bot.activateBlock(bot.blockAt(pos), a.face, a.local)
    } finally { if (sneak) bot.setControlState('sneak', false) }
    await sleep(350)
  }

  // ---- 箱・機械 ----
  async open (pos, { signal } = {}) {
    const bot = this.need()
    await this.approach(pos, { signal })
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
    // 手の道具が先に働く機械があるので素手で開く
    await this.emptyHand()
    this.lastMenu = undefined
    const a = this.aim(pos)
    const opened = new Promise(resolve => bot.once('windowOpen', resolve))
    await bot.activateBlock(bot.blockAt(pos), a.face, a.local)
    const window = await Promise.race([opened, sleep(4000)])
    if (!window) throw new Error(`${this.pack.show(this.name(bot.blockAt(pos)))} ${fmt(pos)} は画面を開かなかった（枠のない物か、使えない状態）`)
    await sleep(150)
    return window
  }

  close () {
    try { if (this.bot.currentWindow) this.bot.closeWindow(this.bot.currentWindow) } catch {}
  }

  /** 画面を開いて fn を実行し、必ず閉じる */
  async withWindow (pos, opts, fn) {
    const w = await this.open(pos, opts)
    try { return await fn(w) } finally { this.close(); await sleep(150) }
  }

  boxItems (w) {
    return w.slots.slice(0, w.inventoryStart).map((i, slot) => i && ({ slot, name: i.name, count: i.count })).filter(Boolean)
  }

  bagCount (w, name) {
    return w.slots.slice(w.inventoryStart, w.inventoryEnd).reduce((n, i) => n + (i?.name === name ? i.count : 0), w.selectedItem?.name === name ? w.selectedItem.count : 0)
  }

  /** 箱→自分。戻り値は実際に増えた数 */
  async take (w, name, count, { slot, signal } = {}) {
    const before = this.bagCount(w, name)
    const got = () => this.bagCount(w, name) - before
    for (let guard = 0; guard < 60 && got() < count; guard++) {
      signal?.throwIfAborted()
      const src = w.slots.slice(0, w.inventoryStart).find(i => i && i.name === name && (slot === undefined || i.slot === slot))
      if (!src) break
      const want = count - got(); const was = got()
      if (src.count <= want) await this.bot.clickWindow(src.slot, 0, 1)
      else {
        await this.bot.transfer({ window: w, itemType: src.type, metadata: null, count: want, sourceStart: src.slot, sourceEnd: src.slot + 1, destStart: w.inventoryStart, destEnd: w.inventoryEnd })
      }
      await sleep(180)
      if (got() <= was) break
    }
    return got()
  }

  /** 自分→箱。slot 指定なしなら、入る枠はサーバーに任せる */
  async put (w, name, count, { slot, signal } = {}) {
    const before = this.bagCount(w, name)
    const sent = () => before - this.bagCount(w, name)
    for (let guard = 0; guard < 60 && sent() < count; guard++) {
      signal?.throwIfAborted()
      const src = w.slots.slice(w.inventoryStart, w.inventoryEnd).find(i => i?.name === name)
      if (!src) break
      const want = count - sent(); const was = sent()
      if (slot !== undefined) {
        await this.bot.transfer({ window: w, itemType: src.type, metadata: null, count: Math.min(want, src.count), sourceStart: src.slot, sourceEnd: src.slot + 1, destStart: slot, destEnd: slot + 1 })
      } else if (src.count <= want) await this.bot.clickWindow(src.slot, 0, 1)
      else {
        // 必要な数だけの束を空き枠に作ってから送る
        const free = w.firstEmptySlotRange(w.inventoryStart, w.inventoryEnd)
        if (free === null) throw new Error('持ち物に空きがなく、数を分けられない')
        await this.bot.transfer({ window: w, itemType: src.type, metadata: null, count: want, sourceStart: src.slot, sourceEnd: src.slot + 1, destStart: free, destEnd: free + 1 })
        await this.bot.clickWindow(free, 0, 1)
      }
      await sleep(180)
      if (sent() <= was) break
    }
    return sent()
  }

  // ---- 作る ----
  /** 今の持ち物で作れるレシピ。作れなければ、足りない物を添える */
  planCraft (name) {
    const id = this.bot.registry.itemsByName[name].id
    const recipes = (this.pack.byResult.get(id) || []).filter(r => r.t === 'minecraft:crafting' && r.g.some(c => c.length))
    if (!recipes.length) return { recipes }
    const have = {}
    for (const i of this.bot.inventory.items()) have[i.type] = (have[i.type] || 0) + i.count
    let best = null
    for (const r of recipes) {
      const left = { ...have }; const cells = []; const missing = {}
      r.g.forEach((opts, i) => {
        if (!opts.length) return
        // 作る物そのものは材料にしない（染め直しなどで、材料だけ減って増えない）
        const pick = opts.filter(o => o !== id && left[o] > 0).sort((a, b) => left[b] - left[a])[0]
        if (pick === undefined) { const n = this.pack.itemName(opts.find(o => o !== id) ?? opts[0]); missing[n] = (missing[n] || 0) + 1 } else { left[pick]--; cells.push([i, pick]) }
      })
      const lack = Object.values(missing).reduce((a, b) => a + b, 0)
      if (!best || lack < best.lack) best = { recipe: r, cells, missing, lack }
      if (!lack) break
    }
    return { recipes, ...best }
  }

  async craft (name, count, { signal } = {}) {
    const bot = this.need()
    const start = this.counts()[name] || 0
    const made = () => (this.counts()[name] || 0) - start
    let retried = false
    while (made() < count) {
      signal?.throwIfAborted()
      const plan = this.planCraft(name)
      if (!plan.recipes.length) throw new Error(`${this.pack.show(name)} は作業台では作れない（recipe で作り方を調べること）`)
      if (plan.lack) {
        const lack = Object.entries(plan.missing).map(([n, c]) => `${this.pack.show(n)}×${c}`).join('、')
        throw new Error(`材料が足りない: ${lack}（${made()}個まで作った）`)
      }
      const r = plan.recipe
      const width = r.w || (plan.cells.length <= 4 && r.g.length <= 4 ? 2 : 3)
      const big = width > 2 || (r.y || Math.ceil(r.g.length / width)) > 2
      // 同じ材料の組で続けて何回作れるか
      const need = {}
      plan.cells.forEach(([, id]) => { need[id] = (need[id] || 0) + 1 })
      const have = {}
      bot.inventory.items().forEach(i => { have[i.type] = (have[i.type] || 0) + i.count })
      const stack = Math.min(...Object.keys(need).map(id => bot.registry.items[id].stackSize))
      const times = Math.min(Math.ceil((count - made()) / r.c), stack, ...Object.entries(need).map(([id, n]) => Math.floor(have[id] / n)))
      const before = made()
      if (big) {
        const table = bot.findBlock({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 32 })
        if (!table) throw new Error('3×3の作業が要るが、32マス以内に作業台がない')
        await this.withWindow(table.position, { signal }, w => this.fillGrid(w, 3, width, plan.cells, times, name))
      } else await this.fillGrid(bot.inventory, 2, width, plan.cells, times, name)
      await sleep(250)
      if (made() <= before && !retried) { // 並べた材料がサーバーとずれて完成品が出ないことがある。材料は戻っているので一度だけやり直す
        retried = true
        await sleep(500)
        continue
      }
      if (made() <= before) throw new Error(`${this.pack.show(name)} を作れなかった（レシピ ${r.i} を並べたが完成品が出ない）`)
    }
    return made()
  }

  async fillGrid (w, size, width, cells, times, name) {
    const bot = this.bot
    const [from, to] = w === bot.inventory ? [9, 45] : [w.inventoryStart, w.inventoryEnd]
    try {
      for (const [i, id] of cells) {
        const slot = 1 + Math.floor(i / width) * size + (i % width)
        await bot.transfer({ window: w, itemType: id, metadata: null, count: times, sourceStart: from, sourceEnd: to, destStart: slot, destEnd: slot + 1 })
      }
      for (let n = 0; n < times; n++) {
        const end = Date.now() + 2000
        while (w.slots[0]?.name !== name && Date.now() < end) await sleep(40)
        if (w.slots[0]?.name !== name) return
        await bot.clickWindow(0, 0, 0)
        await bot.putSelectedItemRange(from, to, w, null)
        await sleep(60)
      }
    } finally {
      // 残った材料を手元へ戻す
      for (let s = 1; s <= size * size; s++) if (w.slots[s]) await bot.clickWindow(s, 0, 1).catch(() => {})
      await sleep(100)
    }
  }
}

module.exports = { FACES, Body, Cancelled, sleep, fmt, AIR, Vec3, goals, short, REACH }
