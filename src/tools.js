'use strict'
// AIに見せる道具。説明・引数・実行を1か所にまとめる。
// 体を動かすものは同時に1つだけ。長い作業は job 番号を返し、job で続きを見る。
const { GoalThrow, GoalBehind, throwPitch } = require('./reach')
const { Body, Cancelled, sleep, fmt, AIR, Vec3, goals } = require('./body')
void Body

const num = d => ({ type: 'number', description: d })
const str = d => ({ type: 'string', description: d })
const POS = { description: '[x,y,z] の配列、または設定ファイルの場所の名前', anyOf: [{ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, { type: 'string' }] }
const WAIT = num('何秒まで結果を待つか（既定45）。過ぎると job 番号を返し、作業は続く')
const ITEM = str('アイテム名。iron_ingot のようなIDでも、「鉄インゴット」のような表示名でもよい')
const STACKS = { type: 'array', items: { type: 'object', properties: { item: ITEM, count: num('個数。省略で全部'), slot: num('枠の番号。機械で入れる所を決めたいとき') }, required: ['item'] } }

// 建材や地形として、観測の一覧から省く
const DULL = /^(grass_block|dirt|stone|deepslate|cobblestone|sand|gravel|water|lava|.*(planks|_log|_leaves|_wood|_slab|_stairs|_ore|bricks?|glass|glass_pane|concrete|terracotta|wool|carpet|_wall|fence)|snow|clay|andesite|diorite|granite|tuff|bedrock|grass|tall_grass|fern|torch|wall_torch|ladder|smooth_stone)$/

function make (body) {
  const p = body.profile
  const jobs = new Map()
  let jobSeq = 0
  let current = null
  let chatRead = 0
  let eventRead = 0

  // ---- 引数の読み取り ----
  function pos (v, what = '場所') {
    if (typeof v === 'string') {
      const hit = Object.entries(p.places || {}).find(([k, o]) => k === v || (o.aliases || []).includes(v))
      if (hit) return new Vec3(...hit[1].pos)
      const m = v.match(/^\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s*$/)
      if (!m) throw new Error(`${what}「${v}」を知らない。使える名前: ${Object.keys(p.places || {}).join('、') || 'なし'}`)
      v = m.slice(1).map(Number)
    }
    if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error(`${what}は [x,y,z] か場所の名前で指定する`)
    return new Vec3(...v.map(Math.floor))
  }
  const item = q => {
    // 手元や箱にある物を優先して、曖昧な呼び名を1つに決める
    const found = body.pack.search(q, 'item')
    if (found.length > 1) {
      const w = body.bot?.currentWindow
      const seen = new Set([...(w ? w.slots : []), ...(body.bot?.inventory.slots || [])].filter(Boolean).map(i => i.name))
      const mine = found.filter(n => seen.has(n))
      if (mine.length === 1) return mine[0]
    }
    return body.pack.resolve(q, 'item')
  }
  const show = n => body.pack.show(n)
  const list = c => Object.entries(c).map(([n, k]) => `${show(n)}×${k}`).join('、') || 'なし'

  function player (name) {
    const e = body.bot.players[name]?.entity
    if (!e) throw new Error(`${name} は近くに見えない。オンライン: ${Object.keys(body.bot.players).filter(n => n !== body.bot.username).join('、') || 'なし'}`)
    return e
  }

  // ---- 作業の管理 ----
  function run (label, fn, wait = 45) {
    body.need()
    stroll?.abort(new Cancelled('頼まれごとが来た'))
    if (current) throw new Error(`作業中（job ${current.id}: ${current.label}）。終わりを待つか stop で止めること`)
    const ac = new AbortController()
    const job = { id: ++jobSeq, label, startedAt: Date.now(), state: '実行中' }
    current = job
    jobs.set(job.id, job)
    jobs.delete(job.id - 50)
    const wasFollowing = body.following
    if (wasFollowing) stopFollow()
    nextStroll = Date.now() + 40000
    body.cancel = why => ac.abort(new Cancelled(why))
    const progress = t => { job.progress = t }
    job.done = (async () => {
      try {
        await strolling // 散歩の後始末が、新しい移動を取り消さないように
        job.result = await fn({ signal: ac.signal, progress })
        job.state = '完了'
      } catch (e) {
        job.state = ac.signal.aborted ? '中止' : '失敗'
        job.error = ac.signal.aborted ? ac.signal.reason.message : e.message
      } finally {
        body.close()
        try { body.bot.clearControlStates() } catch {}
        if (current === job) { current = null; body.cancel = null; nextStroll = Date.now() + 40000 }
        if (wasFollowing && !body.following && body.online && job.state !== '中止') startFollow(wasFollowing)
        job.seconds = Math.round((Date.now() - job.startedAt) / 100) / 10
      }
    })()
    return waitJob(job, wait)
  }

  async function waitJob (job, seconds = 45) {
    let timer
    await Promise.race([job.done, new Promise(resolve => { timer = setTimeout(resolve, Math.min(Math.max(seconds, 0), 600) * 1000) })])
    clearTimeout(timer)
    const out = { ok: job.state === '完了' || job.state === '実行中', state: job.state, ...(job.result || {}) }
    if (job.error) out.error = job.error
    if (job.state === '実行中') Object.assign(out, { job: job.id, label: job.label, progress: job.progress, note: 'まだ続いている。job で結果を待てる' })
    const ev = body.events.filter(e => e.at >= job.startedAt)
    if (ev.length) out.events = ev.map(e => e.text)
    const unread = body.chat.filter(c => c.n > chatRead).length
    if (unread) out.unread_chat = unread
    return out
  }

  function startFollow (name) {
    body.following = name
    body.bot.pathfinder.setGoal(new goals.GoalFollow(player(name), 2), true)
    clearInterval(body.followTimer)
    body.followTimer = setInterval(() => {
      if (!body.online || !body.following) return clearInterval(body.followTimer)
      body.openDoorAhead().catch(() => {})
      const e = body.bot.players[name]?.entity
      const g = body.bot.pathfinder.goal
      if (e && (!g || g.entity !== e)) body.bot.pathfinder.setGoal(new goals.GoalFollow(e, 2), true)
    }, 500)
  }
  function stopFollow () {
    body.following = null
    clearInterval(body.followTimer)
    if (body.online) body.bot.pathfinder.setGoal(null)
  }

  // ---- 散歩 ----
  let wander = p.wander ? { radius: 16, ...(p.wander === true ? {} : p.wander) } : null
  let stroll = null
  let strolling = null
  let nextStroll = Date.now() + 30000
  async function strollOnce () {
    const bot = body.bot; const mine = stroll = new AbortController(); const signal = mine.signal
    try {
      const home = wander.center ? pos(wander.center) : (wander.from ||= bot.entity.position.floored())
      for (let i = 0; i < 12; i++) {
        const a = Math.random() * Math.PI * 2; const r = Math.sqrt(Math.random()) * wander.radius
        const v = home.offset(Math.round(Math.cos(a) * r), 0, Math.round(Math.sin(a) * r))
        const y = [0, 1, -1, 2, -2, 3, -3].map(d => v.y + d).find(h => {
          const [below, foot, head] = [-1, 0, 1].map(d => bot.blockAt(new Vec3(v.x, h + d, v.z)))
          return below?.boundingBox === 'block' && AIR.has(foot?.name) && AIR.has(head?.name) && !/farmland|magma|cactus|campfire|_leaves|fence|wall/.test(below.name)
        })
        if (y === undefined) continue
        await body.goNear(new Vec3(v.x, y, v.z), 1, { signal, timeout: 25000 })
        await bot.look(Math.random() * Math.PI * 2, 0)
        break
      }
    } catch (e) { /* 行けない所に当たっただけ。次の機会にまた選ぶ */ } finally {
      if (stroll === mine) stroll = null
      nextStroll = Date.now() + 8000 + Math.random() * 25000
    }
  }
  if (body.on) { // 一覧を作るだけのときは動かさない
    setInterval(() => {
      if (!wander || !body.online || current || stroll || body.following || Date.now() < nextStroll) return
      if (body.bot.isSleeping || !body.bot.time.isDay || body.bot.isRaining || body.bot.health < 12 || body.bot.food < 8) return // 夜・雨・弱っているときはじっとする
      strolling = strollOnce()
    }, 2000).unref()
  }

  // ---- 観測の部品 ----
  function nearbyBlocks (radius) {
    const bot = body.bot
    const c = bot.entity.position.floored()
    const groups = {}
    const q = new Vec3(0, 0, 0)
    for (let x = -radius; x <= radius; x++) {
      for (let y = -3; y <= 5; y++) {
        for (let z = -radius; z <= radius; z++) {
          q.x = c.x + x; q.y = c.y + y; q.z = c.z + z
          const b = bot.blockAt(q, false)
          if (!b || AIR.has(b.name) || DULL.test(b.name)) continue
          const g = (groups[body.name(b)] ||= [])
          g.push([q.x, q.y, q.z, Math.hypot(x, y, z)])
        }
      }
    }
    const out = {}
    Object.entries(groups).sort((a, b) => Math.min(...a[1].map(v => v[3])) - Math.min(...b[1].map(v => v[3]))).slice(0, 40).forEach(([n, l]) => {
      l.sort((a, b) => a[3] - b[3])
      out[show(n)] = l.slice(0, 3).map(v => v.slice(0, 3).join(',')).join(' ') + (l.length > 3 ? ` ほか${l.length - 3}` : '')
    })
    return out
  }

  function chatSince (n) {
    return body.chat.filter(c => c.n > n).map(c => `${c.from}: ${c.text}`)
  }

  const stacks = w => (items, only) => items.map(o => {
    const name = item(o.item)
    const have = only === 'box' ? body.boxItems(w).filter(i => i.name === name).reduce((a, i) => a + i.count, 0) : body.bagCount(w, name)
    return { name, count: o.count ?? have, slot: o.slot, have }
  })

  const steps = {} // do で使える名前
  const tools = {}
  function tool (name, description, props, required, fn, isStep = true) {
    tools[name] = { name, description, inputSchema: { type: 'object', properties: props, required, additionalProperties: false }, run: fn }
    if (isStep) steps[name] = true
  }
  // 体を使う道具: act(args, ctx) を書けば、単独でも do の中でも動く
  function action (name, description, props, required, label, act) {
    tool(name, description, { ...props, wait: WAIT }, required, a => run(label(a), ctx => act(a, ctx), a.wait))
    tools[name].act = act
  }

  // ---- 観測 ----
  tool('observe', '今の状況をまとめて読む。最初に呼ぶ。位置・体力・持ち物・周りの物と生き物・新しいチャット・出来事・この世界の決まりが入る。',
    { radius: num('周りのブロックを見る半径（既定8、最大16）'), brief: { type: 'boolean', description: 'true なら周りのブロックと決まりを省く' }, sight: num('生き物を探す距離（既定20）。遠くの動物を探すときに広げる') }, [], async a => {
      const base = { profile: p.name, online: body.online }
      if (!body.online) return { ...base, reason: body.fatal || '接続できていない', retry_in: Math.max(0, Math.ceil((body.nextTry - Date.now()) / 1000)) || undefined }
      const bot = body.bot
      const e = bot.entity
      const out = {
        ...base,
        pos: [e.position.x, e.position.y, e.position.z].map(v => Math.round(v * 10) / 10),
        dimension: bot.game.dimension,
        health: Math.round(bot.health * 10) / 10,
        food: bot.food,
        time: `${bot.time.isDay ? '昼' : '夜'} ${bot.time.timeOfDay}${bot.isRaining ? ' 雨' : ''}`,
        holding: bot.heldItem ? show(bot.heldItem.name) : null,
        items: Object.fromEntries(Object.entries(body.counts()).map(([n, c]) => [show(n), c])),
        free_slots: bot.inventory.emptySlotCount(),
        players: Object.values(bot.players).filter(q => q.username !== bot.username).map(q => q.entity ? `${q.username} ${fmt(q.entity.position)}` : `${q.username} (遠い)`),
        creatures: [...Object.values(bot.entities).filter(x => x !== e && x.type !== 'player' && x.position.distanceTo(e.position) < (a.sight || 20) && !/^(item|experience_orb|item_display|armor_stand|item_frame)$/.test(x.name || ''))
          .reduce((m, x) => { const d = x.position.distanceTo(e.position); const o = m.get(x.name) || { n: 0, d: Infinity }; o.n++; if (d < o.d) { o.d = d; o.p = fmt(x.position); o.id = x.id } return m.set(x.name, o) }, new Map())]
          .map(([n, o]) => `${n}×${o.n} 近い方 ${o.p} (id ${o.id}, ${o.d.toFixed(0)}マス)`)
      }
      if (bot.isSleeping) out.sleeping = true
      if (body.following) out.following = body.following
      if (wander) out.wander = stroll ? '散歩中' : '散歩の合間'
      if (current) out.job = { id: current.id, label: current.label, progress: current.progress }
      const ev = body.events.filter(x => x.at > eventRead)
      eventRead = Date.now()
      if (ev.length) out.events = ev.map(x => x.text)
      const c = chatSince(chatRead)
      chatRead = body.chatSeq
      if (c.length) out.chat = c
      if (!a.brief) {
        out.blocks = nearbyBlocks(Math.min(a.radius || 8, 16))
        if (p.places) out.places = Object.fromEntries(Object.entries(p.places).map(([k, o]) => [k, `${o.pos.join(',')}${o.note ? ' ' + o.note : ''}`]))
        if (p.rules?.length) out.rules = p.rules
        out.edit = p.edit === 'all' ? 'どこでも掘る・置くができる' : Array.isArray(p.edit) ? `掘る・置くは次の範囲だけ: ${p.edit.map(x => x.slice(0, 3).join(',') + '〜' + x.slice(3).join(',')).join(' / ')}` : '掘る・置くは禁止'
      }
      return out
    }, false)

  tool('map', '上から見た断面を文字で描く。道や部屋の形、どこに何があるかを知るとき。',
    { center: POS, radius: num('半径（既定10、最大24）'), y: num('高さ。省略で中心の足元') }, [], async a => {
      const bot = body.need()
      const c = a.center ? pos(a.center) : bot.entity.position.floored()
      const r = Math.min(a.radius || 10, 24)
      const y = a.y ?? c.y
      const legend = {}; const used = {}
      const marks = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
      const me = bot.entity.position.floored()
      const rows = []
      for (let z = c.z - r; z <= c.z + r; z++) {
        let row = ''
        for (let x = c.x - r; x <= c.x + r; x++) {
          if (x === me.x && z === me.z) { row += '@'; continue }
          const b = bot.blockAt(new Vec3(x, y, z), false)
          const up = bot.blockAt(new Vec3(x, y + 1, z), false)
          const down = bot.blockAt(new Vec3(x, y - 1, z), false)
          if (!b) { row += '?'; continue }
          const n = !AIR.has(b.name) ? b : up && !AIR.has(up.name) && up.shapes.length ? up : null
          if (!n) { row += down && (down.shapes.length || down.name === 'water') ? '.' : '_'; continue }
          if (!used[n.name]) { used[n.name] = marks[Object.keys(used).length] || '#'; legend[used[n.name]] = used[n.name] === '#' ? 'その他' : show(n.name) }
          row += used[n.name]
        }
        rows.push(`${String(z).padStart(6)} ${row}`)
      }
      return { y, x_from: c.x - r, x_to: c.x + r, note: '右が東(+x)、下が南(+z)。@=自分 .=歩ける床 _=床なし ?=未読込', map: rows.join('\n'), legend }
    }, false)

  tool('find_block', '周りから目当てのブロックを探し、近い順に座標を返す。',
    { block: str('ブロック名（IDか表示名。一部でもよい）'), radius: num('半径（既定32、最大96）'), count: num('最大数（既定10）') }, ['block'], async a => {
      const bot = body.need()
      const names = body.pack.search(a.block, 'block', 60)
      if (!names.length) throw new Error(`ブロック「${a.block}」は見つからない`)
      const ids = names.map(n => bot.registry.blocksByName[n].id)
      const found = bot.findBlocks({ matching: ids, maxDistance: Math.min(a.radius || 32, 96), count: Math.min(a.count || 10, 64) })
      return { found: found.map(v => ({ pos: [v.x, v.y, v.z], block: show(bot.blockAt(v).name), distance: Math.round(v.distanceTo(bot.entity.position)) })), searched: names.slice(0, 8).map(show) }
    }, false)

  tool('look_block', '1つのブロックを詳しく見る。種類・向きなどの状態・見えて手が届くか。', { pos: POS }, ['pos'], async a => {
    body.need()
    const v = pos(a.pos); const b = body.at(v)
    const holder = Object.entries(p.places || {}).find(([, o]) => fmt(new Vec3(...o.pos)) === fmt(v))
    return { block: show(body.name(b)), state: b.getProperties(), reachable_now: !!body.aim(v), tool: b.material?.startsWith('mineable/') ? b.material.slice(9) : undefined, place: holder?.[0] }
  }, false)

  tool('recipe', '作り方を調べる。サーバー本体のレシピなのでMODも正しい。uses を true にすると、その材料の使い道を返す。',
    { item: ITEM, uses: { type: 'boolean' }, limit: num('最大数（既定6）') }, ['item'], async a => {
      body.need()
      const name = item(a.item)
      const id = body.bot.registry.itemsByName[name].id
      const all = (a.uses ? body.pack.byInput : body.pack.byResult).get(id) || []
      const cell = o => o.length === 0 ? null : show(body.pack.itemName(o[0])) + (o.length > 1 ? `など${o.length}種` : '')
      const have = body.counts()
      return {
        item: show(name),
        total: all.length,
        recipes: all.slice(0, Math.min(a.limit || 6, 30)).map(r => {
          const g = {}
          r.g.forEach(o => { const c = cell(o); if (c) g[c] = (g[c] || 0) + 1 })
          const out = { type: r.t, makes: `${show(body.pack.itemName(r.r))}×${r.c}`, needs: g }
          if (!r.g.length) out.note = `材料を読み取れない種類。レシピID ${r.i}`
          if (r.w > 2 || r.y > 2 || (!r.w && r.g.length > 4)) out.table = '作業台が要る'
          return out
        }),
        have: have[name] || 0
      }
    }, false)

  // ---- 動く ----
  action('go', '歩いて行く。扉は自分で開ける。場所の名前・座標・プレイヤー名のどれか。', { to: POS, player: str('プレイヤー名'), range: num('どこまで近づくか（既定1）') }, [],
    a => `移動 ${a.player || a.to}`, async (a, { signal }) => {
      const t = a.player ? player(a.player).position.floored() : pos(a.to)
      await body.goNear(t, a.range ?? (a.player ? 2 : 1), { signal, timeout: 180000 })
      return { at: fmt(body.bot.entity.position), distance: Math.round(body.bot.entity.position.distanceTo(t.offset(0.5, 0, 0.5)) * 10) / 10 }
    })

  tool('follow', 'プレイヤーについて行き続ける。他の作業をしても、終わると戻る。やめるのは stop。', { player: str('プレイヤー名') }, ['player'], async a => {
    body.need()
    if (current) throw new Error(`作業中（${current.label}）`)
    stroll?.abort(new Cancelled('ついて行く'))
    await strolling
    startFollow(a.player)
    return { ok: true, following: a.player }
  }, false)

  tool('wander', '頼まれごとがない間、近くを気ままに歩く。作業や追従を頼むと自動でやめ、終わって40秒ほどで再開する。夜・雨・弱っているときは動かない。',
    { on: { type: 'boolean' }, center: POS, radius: num('中心からの半径（既定16、最大40）') }, ['on'], async a => {
      body.need()
      stroll?.abort(new Cancelled('散歩の設定が変わった'))
      wander = a.on ? { center: a.center, radius: Math.min(a.radius || 16, 40) } : null
      if (a.center) pos(a.center)
      nextStroll = Date.now()
      return { wander: a.on }
    }, false)

  tool('stop', '今の作業・追従・散歩を止める。', {}, [], async () => {
    wander = null
    stroll?.abort(new Cancelled('stop で止めた'))
    const was = current?.label || (body.following && `${body.following} の追従`)
    body.cancel?.('stop で止めた')
    if (body.online) stopFollow()
    if (current) await Promise.race([current.done, sleep(5000)])
    return { ok: !current, stopped: was || null }
  }, false)

  tool('job', '長い作業の続きを待つ、または様子を見る。', { id: num('job 番号'), wait: WAIT }, ['id'], async a => {
    const j = jobs.get(a.id)
    if (!j) throw new Error(`job ${a.id} はない`)
    return waitJob(j, a.wait ?? 45)
  }, false)

  // ---- 掘る・置く・使う ----
  function cells (a) {
    if (a.box) {
      const [x1, y1, z1, x2, y2, z2] = a.box
      const out = []
      for (let y = Math.max(y1, y2); y >= Math.min(y1, y2); y--) for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) out.push(new Vec3(x, y, z))
      if (out.length > 1024) throw new Error(`一度に扱えるのは1024マスまで（${out.length}マス）`)
      return out
    }
    if (!a.at?.length) throw new Error('at か box が要る')
    return a.at.map(v => pos(v))
  }
  const CELLS = { at: { type: 'array', items: POS, description: '座標の一覧' }, box: { type: 'array', items: { type: 'number' }, minItems: 6, maxItems: 6, description: '直方体 [x1,y1,z1,x2,y2,z2]' } }

  async function each (list, { signal, progress }, fn) {
    const failed = []; let done = 0; const got = {}
    const left = [...list]
    while (left.length) {
      signal.throwIfAborted()
      const me = body.bot.entity.position
      // 上から順、同じ高さなら近い順。足場を先に失わない
      left.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
      const v = left.shift()
      try { const r = await fn(v); if (r) { done++; got[r] = (got[r] || 0) + 1 } } catch (e) {
        if (signal.aborted) throw e
        failed.push({ pos: [v.x, v.y, v.z], why: e.message })
        if (failed.length >= 5 && done === 0) break // 全滅しそうなら早めに返す
      }
      progress(`${done + failed.length}/${list.length}`)
    }
    if (!done && failed.length) throw new Error(`1つもできなかった。例: ${failed[0].why}`)
    return { done, blocks: list_(got), failed: failed.length ? failed.slice(0, 5) : undefined, failed_total: failed.length || undefined }
  }
  const list_ = g => Object.fromEntries(Object.entries(g).map(([n, c]) => [show(n), c]))

  action('dig', '掘る・壊す。合う道具を自分で選び、落ちた物も拾う。合う道具がなければ壊さず失敗する。', { ...CELLS, only: str('このブロックだけ掘る') }, [],
    () => '掘る', async (a, ctx) => {
      const only = a.only && new Set(body.pack.search(a.only, 'block', 60))
      const before = body.counts()
      const todo = cells(a).filter(v => { const b = body.bot.blockAt(v); return b && !AIR.has(b.name) && (!only || only.has(b.name)) })
      if (!todo.length) return { done: 0, note: '掘る物がなかった' }
      const r = await each(todo, ctx, v => body.dig(v, ctx))
      await collect(todo[0], 12, ctx).catch(e => { if (ctx.signal.aborted) throw e })
      return { ...r, gained: diff(before) }
    })

  action('place', '持っているブロックを置く。隣に支えが要る。', { item: ITEM, ...CELLS }, ['item'],
    a => `${a.item} を置く`, async (a, ctx) => {
      const name = item(a.item)
      const todo = cells(a).reverse() // 下から積む
      return each(todo, ctx, v => body.place(name, v, ctx))
    })

  action('sign', '看板を置いて文字を書く。item を省くと、もうある看板を書き直す。', {
    pos: POS, text: str('書く文字。\\n で改行、4行まで'), item: str('置く看板。省くと置かない'), facing: str('正面の方角 north/south/east/west')
  }, ['pos', 'text'], a => `看板 ${a.text}`, async (a, ctx) => {
    const v = pos(a.pos); const bot = body.need(); const text = String(a.text)
    if (text.split('\n').length > 4 || text.split('\n').some(l => l.length > 45)) throw new Error('4行、1行45文字まで')
    if (a.facing && !['north', 'south', 'east', 'west'].includes(a.facing)) throw new Error('facing は north/south/east/west')
    if (a.item) await body.place(item(a.item), v, { ...ctx, facing: a.facing })
    else {
      if (!/sign/.test(body.at(v).name)) throw new Error('そこに看板がない')
      body.allowed(v, '書くこと')
      await body.use(v, { item: null, signal: ctx.signal }) // 書く権利は、開いた人にだけ渡る
    }
    await new Promise(resolve => setTimeout(resolve, 300))
    bot.updateSign(body.at(v), text)
    await new Promise(resolve => setTimeout(resolve, 400))
    const b = body.at(v)
    return { block: show(b.name), state: b.getProperties(), sent: text }
  })

  action('use', 'ブロックを右クリックする。レバー・扉・ボタン、道具を使う（クワで耕す、種をまく、鍋に入れる など）。画面のある箱や機械は container を使う。',
    { pos: POS, item: str('手に持つ物。省略で素手'), sneak: { type: 'boolean' }, times: num('回数（既定1）'), aim: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'ブロックの中の狙う位置 [x,y,z]（各0〜1）。パイプの腕など、狙う所で働きが変わる物だけに使う' } }, ['pos'],
    a => `使う ${a.pos}`, async (a, { signal }) => {
      const v = pos(a.pos); const name = a.item ? item(a.item) : null
      // 数でない向きを送ると、サーバーに「動きがおかしい」と切断される
      if (a.aim && !(Array.isArray(a.aim) && a.aim.length === 3 && a.aim.every(Number.isFinite))) throw new Error('aim は [x,y,z]（各0〜1の数）で指定する')
      const b = body.at(v); const above = body.bot.blockAt(v.offset(0, 1, 0))
      const s0 = [b.stateId, above?.stateId]; const inv = body.counts(); const c0 = body.chatSeq
      let opened = false
      const onOpen = () => { opened = true }
      body.bot.once('windowOpen', onOpen)
      const msgs = []; const onMsg = (m, where) => { msgs.push(String(m)); void where }
      body.bot.on('messagestr', onMsg)
      try {
        for (let i = 0; i < Math.min(a.times || 1, 64); i++) { signal.throwIfAborted(); await body.use(v, { item: name, sneak: a.sneak, local: a.aim, signal }) }
      } finally { body.bot.off('windowOpen', onOpen); body.bot.off('messagestr', onMsg) }
      const s1 = [body.bot.blockAt(v)?.stateId, body.bot.blockAt(v.offset(0, 1, 0))?.stateId]
      const after = body.at(v)
      const d = diff(inv)
      void c0
      return {
        changed: s0[0] !== s1[0] || s0[1] !== s1[1] || Object.keys(d).length > 0,
        block: show(after.name), state: after.getProperties(), items: d, messages: msgs.slice(0, 5),
        note: opened ? '画面が開いた。中身を扱うなら container を使う' : undefined
      }
    })

  // ---- 箱・機械・作る ----
  action('container', '箱や機械の画面を開き、取り出す・入れる・中を見るを1回で行う。順番は take → put。MODの機械にも使える。何も指定しなければ中を見るだけ。',
    { pos: POS, take: { ...STACKS, description: '取り出す物' }, put: { ...STACKS, description: '入れる物' } }, ['pos'],
    a => `箱 ${a.pos}`, async (a, { signal }) => {
      const v = pos(a.pos)
      const block = show(body.at(v).name)
      return body.withWindow(v, { signal }, async w => {
        const out = { block, slots: w.inventoryStart }
        const short_ = []
        const read = stacks(w)
        for (const o of read(a.take || [], 'box')) {
          const n = o.count ? await body.take(w, o.name, o.count, { slot: o.slot, signal }) : 0
          ;(out.took ||= {})[show(o.name)] = n
          if (n < o.count || !o.have) short_.push(`${show(o.name)} は ${n}/${o.count || 1} だけ取れた（中に ${o.have}）`)
        }
        for (const o of read(a.put || [], 'bag')) {
          const n = o.count ? await body.put(w, o.name, o.count, { slot: o.slot, signal }) : 0
          ;(out.put ||= {})[show(o.name)] = n
          if (n < o.count || !o.have) short_.push(`${show(o.name)} は ${n}/${o.count || 1} だけ入った（持っていたのは ${o.have}）`)
        }
        await sleep(150)
        out.contents = body.boxItems(w).map(i => `${i.slot}: ${show(i.name)}×${i.count}`)
        if (short_.length) throw new Error(short_.join('。') + `。今の中身: ${out.contents.join('、') || '空'}`)
        return out
      })
    })

  action('me', 'AE2の倉庫(ME)を端末から使う。探す・取り出す・しまう。端末は自動で探す（32マス以内）か pos で指定。何も指定しなければ多い順に一覧。',
    { search: str('探す物。名前の一部でよい'), take: { ...STACKS, description: '取り出す物。count は必ず書く' }, put: { ...STACKS, description: 'しまう物' }, pos: POS, limit: num('一覧の最大数（既定40）') }, [],
    () => 'ME倉庫', async (a, { signal }) => {
      const spots = a.pos ? [pos(a.pos)] : body.bot.findBlocks({ matching: b => b.name === 'ae2:cable_bus', maxDistance: 32, count: 40 })
      return body.me.use(spots, signal, async me => {
        const out = {}; const bad = []
        const pick = q => { // 倉庫にある物から選ぶ
          const all = body.pack.search(q, 'item', 200); const here = all.filter(n => me.count(n) > 0)
          if (here.length === 1) return here[0]
          if (!here.length) throw new Error(`「${q}」は倉庫にない${out.took ? '。ここまで取った: ' + JSON.stringify(out.took) : ''}`)
          throw new Error(`「${q}」は候補が複数: ${here.slice(0, 12).map(n => `${show(n)}×${me.count(n)}`).join('、')}`)
        }
        for (const o of a.take || []) {
          if (!(o.count > 0)) throw new Error('take には count が要る')
          const n = pick(o.item); const got = await me.take(n, o.count, signal)
          ;(out.took ||= {})[show(n)] = got
          if (got < o.count) bad.push(`${show(n)} は ${got}/${o.count} だけ取れた`)
        }
        for (const o of a.put || []) {
          const n = item(o.item); const want = o.count ?? me.bag(n); const sent = await me.put(n, want, signal)
          ;(out.put ||= {})[show(n)] = sent
          if (sent < want || !want) bad.push(`${show(n)} は ${sent}/${want || 1} だけしまえた`)
        }
        if (bad.length) throw new Error(bad.join('。'))
        if (a.search || !(a.take || a.put)) {
          const names = a.search && new Set(body.pack.search(a.search, 'item', 500))
          const list = me.list().filter(e => !names || names.has(e.name)).sort((x, y) => y.count - x.count)
          out.kinds = list.length
          out.stored = Object.fromEntries(list.slice(0, a.limit || 40).map(e => [show(e.name), e.count + (e.craftable ? '（自動で作れる）' : '')]))
        }
        return out
      })
    })

  action('craft', '作業台か手元で作る。3×3なら32マス以内の作業台まで歩く。材料が足りなければ、何がいくつ足りないかを返す。', { item: ITEM, count: num('欲しい個数（既定1）') }, ['item'],
    a => `作る ${a.item}`, async (a, { signal }) => {
      const name = item(a.item)
      const n = await body.craft(name, a.count || 1, { signal })
      return { made: `${show(name)}×${n}`, have: body.counts()[name] || 0 }
    })

  // ---- 暮らし ----
  function diff (before) {
    const now = body.counts(); const out = {}
    for (const n of new Set([...Object.keys(before), ...Object.keys(now)])) { const d = (now[n] || 0) - (before[n] || 0); if (d) out[show(n)] = d }
    return out
  }

  async function collect (center, radius, { signal }) {
    const bot = body.bot
    const drops = () => Object.values(bot.entities).filter(e => e.name === 'item' && e.position.distanceTo(center) < radius)
    await sleep(500)
    const skip = new Set()
    const end = Date.now() + 25000
    for (;;) {
      signal.throwIfAborted()
      const d = drops().filter(e => !skip.has(e.id)).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
      if (!d || Date.now() > end) break
      const wet = p => /water|kelp|seagrass/.test(bot.blockAt(p)?.name || '')
      const sunk = wet(d.position) && wet(d.position.offset(0, 1, 0)) // 水底。経路探索では潜れない
      try {
        if (sunk) await body.goNear(d.position.floored(), 4, { signal, timeout: 8000 }).catch(() => signal.throwIfAborted())
        if (sunk) await body.swimTo(d, 1.7, { signal, timeout: 12000 })
        else await body.goNear(d.position.floored(), 0, { signal, timeout: 8000 })
      } catch (e) { signal.throwIfAborted() }
      await sleep(400)
      skip.add(d.id)
    }
    return drops().length
  }

  action('collect', '落ちているアイテムを拾う。', { radius: num('半径（既定10）') }, [], () => '拾う', async (a, ctx) => {
    const before = body.counts()
    const left = await collect(body.bot.entity.position.clone(), a.radius || 10, ctx)
    return { gained: diff(before), left }
  })

  action('eat', '食べる。省略すると、持っている中で合う物を選ぶ。', { item: ITEM }, [], () => '食べる', async a => {
    const bot = body.bot
    if (bot.food >= 20) return { food: bot.food, note: '満腹' }
    const bad = /rotten_flesh|spider_eye|poisonous|pufferfish|suspicious|^chicken$/
    const foods = bot.registry.foodsByName
    const name = a.item ? item(a.item) : bot.inventory.items().filter(i => foods[i.name] && !bad.test(i.name)).sort((x, y) => Math.abs(foods[x.name].foodPoints - (20 - bot.food)) - Math.abs(foods[y.name].foodPoints - (20 - bot.food)))[0]?.name
    if (!name) throw new Error('食べ物を持っていない')
    const before = bot.food
    await body.hold(name)
    await bot.consume()
    await sleep(200)
    if (bot.food <= before) throw new Error(`${show(name)} を食べても満腹度が増えなかった`)
    return { ate: show(name), food: bot.food, health: bot.health }
  })

  action('sleep', 'ベッドで寝る。', { bed: POS }, [], () => '寝る', async (a, { signal }) => {
    const bot = body.bot
    const own = a.bed || p.bed // 設定の bed が自分のベッド
    const v = own ? pos(own) : bot.findBlock({ matching: b => /_bed$/.test(b.name), maxDistance: 32 })?.position
    if (!v) throw new Error('32マス以内にベッドがない')
    if (own && !/_bed$/.test(body.at(v).name)) throw new Error('そこにベッドがない')
    await body.wakeUp()
    // サーバーは3マスより遠いベッドを断る。まず隣まで寄る
    try { await body.goNear(v, 2, { signal, timeout: 15000 }) } catch (e) { signal.throwIfAborted() }
    await body.approach(v, { signal })
    try { await bot.sleep(bot.blockAt(v)) } catch (e) { throw new Error(`寝られない: ${e.message}`) }
    await sleep(500)
    if (!bot.isSleeping) throw new Error('ベッドに入ったが眠れていない')
    return { sleeping: true, note: '朝になると自動で起きる' }
  })

  action('give', 'プレイヤーのそばへ行き、アイテムを投げて渡す。相手が拾った数を確かめ、足りなければ失敗を返す。', { player: str('プレイヤー名'), item: ITEM, count: num('個数。省略で全部') }, ['player', 'item'], a => `渡す ${a.item}`, async (a, { signal }) => {
    const bot = body.bot; const name = item(a.item)
    player(a.player)
    const start = body.counts()[name] || 0
    if (!start) throw new Error(`${show(name)} を持っていない`)
    const want = Math.min(a.count ?? start, start)
    if (!(want >= 1)) throw new Error('個数は1以上にする')
    let received = 0; let others = 0; let left = []
    for (let tries = 0; tries < 3 && received + others < want; tries++) {
      signal.throwIfAborted()
      const r = await toss(a.player, name, want - received - others, signal)
      received += r.received; others += r.others; left = r.left
      if (!r.again) break // 投げた物を自分で拾ってしまった分だけ、もう一度投げる
    }
    if (received >= want) return { gave: received, received }
    const why = [
      left.length ? `${left.reduce((n, e) => n + e.count, 0)}個が ${fmt(left[0].at)} に落ちたまま` : received + others < want && '残りは手元に戻した（相手の持ち物がいっぱいか、拾える所にいない）',
      others && `${others}個はほかの人などが拾った`,
      `手元に${body.counts()[name] || 0}個`
    ].filter(Boolean).join('、')
    throw new Error(`${show(name)} を${want}個中${received}個しか渡せていない: ${why}`)
  })

  /** 1回投げて、誰が何個拾ったかをサーバーの知らせで数える */
  async function toss (who, name, count, signal) {
    const bot = body.bot
    // 近すぎると、拾えるようになった物（2秒後）を自分で拾い直してしまう。少し離れて投げる
    const t = player(who)
    const far = () => Math.hypot(t.position.x - bot.entity.position.x, t.position.z - bot.entity.position.z)
    const level = h => Math.abs(t.position.y - bot.entity.position.y) <= h
    if (far() < 2 || far() > 3 || !level(0.6) || !clear(bot.entity.position, t.position)) {
      // 段差があると角に当たって戻るので、同じ高さの所を先に探す
      const to = h => body.walk(new GoalThrow(t.position, n => clear(n, t.position), h), { signal, timeout: 30000 })
      try { await to(0.6).catch(e => { signal.throwIfAborted(); return to(1.1) }) } catch (e) {
        signal.throwIfAborted()
        if (far() < 1.7 || far() > 3.5 || !level(1.5)) throw new Error(`渡すのにちょうどよい所（相手から2〜3マス）へ行けない: ${e.message}`)
      }
    }
    if (!bot.players[who]?.entity) throw new Error(`${who} が見えなくなった`)
    const dy = t.position.y - bot.entity.position.y
    const pitch = throwPitch(far(), dy)
    await bot.lookAt(bot.entity.position.offset(0, 1.62, 0).plus(new Vec3(t.position.x - bot.entity.position.x, 0, t.position.z - bot.entity.position.z).normalize().scaled(Math.cos(pitch)).offset(0, Math.sin(pitch), 0)), true)
    await sleep(200) // 向きがサーバーに届く前に投げると、前の向きへ飛ぶ
    const old = new Set(Object.keys(bot.entities))
    const got = { target: 0, self: 0, others: 0 }; const mine = {}
    const onCollect = p => {
      const drop = bot.entities[p.collectedEntityId]?.getDroppedItem?.()
      if (drop ? drop.name !== name : old.has(String(p.collectedEntityId))) return
      const by = p.collectorEntityId === bot.entity.id ? 'self' : p.collectorEntityId === bot.players[who]?.entity?.id ? 'target' : 'others'
      got[by] += p.pickupItemCount
      if (by === 'self') mine[p.collectedEntityId] = p.pickupItemCount
    }
    const lying = () => Object.values(bot.entities).filter(e => !old.has(String(e.id)) && e.getDroppedItem?.()?.name === name)
      .map(e => ({ id: e.id, count: e.getDroppedItem().count, at: e.position.floored() }))
    bot._client.on('collect', onCollect)
    try {
      await bot.toss(bot.registry.itemsByName[name].id, null, count)
      for (let i = 0; i < 30 && got.target + got.self + got.others < count; i++) { signal.throwIfAborted(); await sleep(200) }
      const again = got.self > 0
      // 一部だけ拾われたとき、サーバーは何も知らせず、残りの数も古いまま。残りを自分で拾い、減った分を渡せた数とする
      for (const e of lying()) {
        try { await body.goNear(e.at, 0, { signal, timeout: 8000 }) } catch { signal.throwIfAborted() }
        for (let i = 0; i < 10 && bot.entities[e.id]; i++) await sleep(200)
        if (mine[e.id] !== undefined) got.target += Math.max(0, e.count - mine[e.id])
      }
      await sleep(200) // 持ち物の数が届くのを待つ
      return { received: Math.min(got.target, count), others: got.others, again, left: lying() }
    } finally { bot._client.off('collect', onCollect) }
  }

  /** a に立つ人から b に立つ人へ、胸の高さで遮る物がないか */
  function clear (a, b) {
    const from = new Vec3(a.x, a.y + 1.3, a.z); const d = new Vec3(b.x, b.y + 1, b.z).minus(from)
    return !body.bot.world.raycast(from, d.normalize(), d.norm())
  }

  action('attack', '生き物を倒す。プレイヤーは攻撃しない。', { id: num('observe に出る id'), kind: str('種類の名前。近い方から1体'), item: str('使う武器。省くと剣か斧') }, [], () => '戦う', async (a, { signal }) => {
    const bot = body.bot
    const t = a.id !== undefined ? bot.entities[a.id] : bot.nearestEntity(e => e.name === a.kind && e.type !== 'player')
    if (!t) throw new Error('相手が見えない')
    if (t.type === 'player' || t.username) throw new Error('プレイヤーは攻撃しない')
    const weapon = bot.inventory.items().filter(i => /_(sword|axe)$/.test(i.name)).sort((x, y) => /sword/.test(y.name) - /sword/.test(x.name))[0]
    if (a.item) await body.hold(a.item)
    else if (weapon) await bot.equip(weapon, 'hand')
    const end = Date.now() + 40000
    let dead = false
    const onDead = e => { if (e.id === t.id) dead = true }
    bot.on('entityDead', onDead)
    try {
      while (!dead && bot.entities[t.id] && t.isValid !== false) {
        signal.throwIfAborted()
        if (Date.now() > end) throw new Error('40秒で倒せなかった')
        if (bot.health < 7) throw new Error(`体力が ${bot.health.toFixed(0)} なのでやめた`)
        if (t.position.distanceTo(bot.entity.position) > 3) {
          if (bot.entity.isInWater && bot.blockAt(t.position)?.name === 'water') {
            if (!await body.swimTo(t, 2.8, { signal, timeout: Math.max(0, end - Date.now()) })) continue
          } else {
            // 相手は動くので、一度たどり着けなくても時間内なら追い直す
            try { await body.goNear(t.position.floored(), 2, { signal, timeout: 8000 }) } catch { signal.throwIfAborted(); await sleep(200) }
          }
          if (!bot.entities[t.id]) break
          if (t.position.distanceTo(bot.entity.position) > 3.5) continue
        }
        await bot.lookAt(t.position.offset(0, (t.height || 1) * 0.6, 0), true)
        bot.attack(t)
        await sleep(650)
      }
    } finally { bot.removeListener('entityDead', onDead) }
    // 遠くへ行っただけでも見えなくなるので、死んだのを見たときだけ倒したと言う
    if (!dead) throw new Error(`${t.name} を見失った（倒していない）`)
    return { defeated: t.name, health: bot.health }
  })

  action('use_on', '生き物に物を使う（牛にバケツで乳しぼり、餌をやる、羊の毛を刈るなど）。プレイヤーには使わない。', { id: num('observe に出る id'), kind: str('種類の名前。近い方から1体'), item: str('使う物。省くと素手') }, [], () => '生き物に使う', async (a, { signal }) => {
    const bot = body.bot
    const t = a.id !== undefined ? bot.entities[a.id] : bot.nearestEntity(e => e.name === a.kind && e.type !== 'player')
    if (!t) throw new Error('相手が見えない')
    if (t.type === 'player' || t.username) throw new Error('プレイヤーには使わない')
    if (a.item) await body.hold(item(a.item))
    else await bot.unequip('hand')
    const before = body.counts()
    const end = Date.now() + 40000
    while (t.position.distanceTo(bot.entity.position) > 3) {
      signal.throwIfAborted()
      if (!bot.entities[t.id]) throw new Error('相手を見失った')
      if (Date.now() > end) throw new Error('40秒で追いつけなかった')
      try { await body.goNear(t.position.floored(), 2, { signal, timeout: 15000 }) } catch { signal.throwIfAborted(); await sleep(200) }
    }
    await bot.lookAt(t.position.offset(0, (t.height || 1) * 0.6, 0), true)
    await bot.activateEntity(t)
    await sleep(500)
    return { target: t.name, items: diff(before) }
  })

  action('lead', '好物を手に持って、動物1匹を連れて歩く（兎にニンジン、羊や牛に小麦など）。離れたら止まって待ち、来なければ迎えに戻る。兎は1段ごとに続く階段が苦手で時間がかかる（Carry On があれば carry が速い）。', {
    id: num('observe に出る id'), kind: str('種類の名前。近い方から1体'), item: str('手に持つ好物'), to: POS, path: { type: 'array', items: POS, description: '途中の場所も順に通るとき。to の代わりに使う' }
  }, ['item'], () => '動物を連れて歩く', async (a, { signal }) => {
    const bot = body.bot
    const points = (a.path || (a.to ? [a.to] : [])).map(v => pos(v))
    if (!points.length) throw new Error('to か path で行き先を決める')
    const first = a.id !== undefined ? bot.entities[a.id] : bot.nearestEntity(e => e.name === a.kind && e.type !== 'player')
    if (!first) throw new Error('相手が見えない')
    if (first.type === 'player' || first.username) throw new Error('プレイヤーは連れて歩けない')
    const id = first.id
    const it = item(a.item)
    const gap = () => {
      const e = bot.entities[id]
      if (!e) throw new Error(`動物を見失った。今 ${fmt(bot.entity.position.floored())}`)
      return e.position.distanceTo(bot.entity.position)
    }
    // 近いほど動物は自分の通った所をなぞる。離れて呼ぶと、段差のある近道へ向かって引っかかる
    const FAR = 3.6; const NEAR = 2.9
    let back = 0; let fails = 0; let same = 0; let last = null; let i = 0
    const at = e => fmt(e.position.floored())
    const stuck = why => new Error(`${why}。${i}/${points.length} か所目まで通過。自分 ${at(bot.entity)}、動物 ${bot.entities[id] ? at(bot.entities[id]) : '不明'}`)
    // 動物が段の下にいるか（跳ねている分は数えない）
    const below = () => bot.entity.position.y - Math.floor(bot.entities[id].position.y + 0.1) > 0.4
    const arrived = () => bot.entity.position.distanceTo(points[i].offset(0.5, 0, 0.5)) <= 1.2
    // 2.5マスより近ければ動物は満足して止まる。最後の場所では、段の下に残して終わらない
    const far = () => gap() > (i === points.length - 1 && arrived() && below() ? 2.6 : FAR)
    // 近づいている間は待つ。1.6秒ほど横に動かなければ、来ないとみなす
    const wait = async () => {
      let p = bot.entities[id]?.position.clone(); let still = 0
      while ((gap() > NEAR || far()) && still < 8) {
        signal.throwIfAborted()
        await sleep(200)
        const q = bot.entities[id]?.position
        if (q && Math.hypot(q.x - p.x, q.z - p.z) > 0.3) { p = q.clone(); still = 0 } else still++
      }
      return !far()
    }
    while (true) {
      signal.throwIfAborted()
      if (bot.heldItem?.name !== it) await body.hold(it)
      const came = await wait()
      if (!came) {
        const e = bot.entities[id]; const p = e.position.clone()
        same = last && Math.hypot(last.x - p.x, last.z - p.z) < 1.5 ? same + 1 : 0
        last = p
        if (same >= 15) throw stuck('動物が同じ場所から動かない')
        if (++back > 60) throw stuck('動物が何度もついて来なくなった')
        // 兎は段のすぐ手前で止まると、低くしか跳べず登れなくなる（ゲーム側の癖）。
        // 上で待っても直らないので、動物の後ろまで下がって引き戻し、助走の位置を変えて登り直させる。
        // 下がる距離が決まっていると同じ所に着地し続けるので、毎回ばらけさせる
        let pulled = false
        if (below()) {
          // 続く階段では、まっすぐ引くと1段下まで落ちる。横へも引いて、同じ段の上で助走し直させる
          const from = bot.entity.position.clone()
          for (const turn of [(Math.random() - 0.5) * Math.PI, 0]) {
            if (pulled) break
            try { await body.walk(new GoalBehind(p, from, 2.8 + Math.random() * 1.7, turn), { signal, timeout: 15000 }); pulled = true } catch { signal.throwIfAborted() }
          }
        }
        if (!pulled) try { await body.goNear(p.floored(), 1, { signal, timeout: 15000 }) } catch { signal.throwIfAborted() }
        await wait()
        // 動物に一番近い途中の場所からやり直す
        const q = bot.entities[id]?.position || p
        i = points.reduce((m, v, k) => v.distanceTo(q) < points[m].distanceTo(q) ? k : m, 0)
        if (i < points.length - 1) i++
      }
      // 着いた所でも動物が来ているのを確かめてから、次へ進む
      if (arrived()) {
        if (far()) continue
        if (++i < points.length) continue
        return { animal: first.name, id, gap: +gap().toFixed(1), went_back: back, ...(below() && { note: '動物はすぐ横の段の下にいる。もう少し先まで歩けば登ってくる' }) }
      }
      const hop = new AbortController()
      const watch = setInterval(() => { const e = bot.entities[id]; if (!e || signal.aborted || e.position.distanceTo(bot.entity.position) > FAR) hop.abort(new Cancelled('動物を待つ')) }, 50)
      try { await body.goNear(points[i], 0, { signal: hop.signal, timeout: 15000 }); fails = 0 } catch (e) {
        signal.throwIfAborted()
        if (!hop.signal.aborted && ++fails > 3) throw stuck(`道を進めない: ${e.message}`)
      } finally { clearInterval(watch) }
    }
  })

  action('carry', '動物を両手で抱えて運ぶ（MOD「Carry On」が要る。子どもは持てない）。id か kind で抱え、at でその地面に下ろす。抱えている間は他の物を持てない。', {
    id: num('observe に出る id'), kind: str('種類の名前。近い方から1体'), at: POS
  }, [], () => '動物を抱える・下ろす', async (a, { signal }) => {
    const bot = body.bot
    const key = on => bot._client.write('custom_payload', { channel: 'carryon:carryonpackets', data: Buffer.from([0, on ? 1 : 0]) })
    if (a.at) {
      const v = pos(a.at)
      await body.approach(v, { signal })
      const near = () => new Set(Object.values(bot.entities).filter(e => e.type !== 'player' && e.position.distanceTo(v.offset(0.5, 1, 0.5)) < 3).map(e => e.id))
      const old = near()
      key(true); await sleep(200)
      await bot.activateBlock(bot.blockAt(v), new Vec3(0, 1, 0))
      await sleep(600); key(false)
      const e = Object.values(bot.entities).find(e => near().has(e.id) && !old.has(e.id))
      if (!e) throw new Error('下ろせたか確認できない。下ろす所の上が空いているか見る')
      return { put_down: e.name, id: e.id }
    }
    const t = a.id !== undefined ? bot.entities[a.id] : bot.nearestEntity(e => e.name === a.kind && e.type !== 'player')
    if (!t) throw new Error('相手が見えない')
    if (t.type === 'player' || t.username) throw new Error('プレイヤーは抱えない')
    if (bot.inventory.slots[45]) throw new Error('反対の手を空にする')
    await body.goNear(t.position.floored(), 1, { signal })
    await body.emptyHand()
    if (t.position.distanceTo(bot.entity.position) > 2.4) throw new Error('2.4マスより遠い。もう一度')
    key(true); await sleep(200)
    await bot.lookAt(t.position.offset(0, (t.height || 1) * 0.6, 0), true)
    await bot.activateEntity(t)
    await sleep(800); key(false)
    if (bot.entities[t.id]) throw new Error('抱えられなかった（子ども、大きすぎる、または Carry On が無い）')
    return { carrying: t.name }
  })

  tool('chat', 'ゲーム内チャットで話す。to を付けると、その人だけに /msg で送る（届いた /msg は「名前(/msg): 文」と出る）。', { text: str('話す文。1行'), to: str('この人だけに送る。省くと全員') }, ['text'], async a => {
    const bot = body.need()
    const text = String(a.text).replace(/\s*\n\s*/g, ' ').trim()
    if (!text) throw new Error('文が空')
    if (text.startsWith('/') && !p.allow_commands) throw new Error('コマンドは設定ファイルの allow_commands が要る')
    if (a.to !== undefined && !bot.players[a.to]) throw new Error(`${a.to} はオンラインにいない`)
    const head = a.to === undefined ? '' : `/msg ${a.to} `
    for (let i = 0; i < text.length; i += 220) { bot.chat(head + text.slice(i, i + 220)); await sleep(300) }
    return { ok: true }
  })

  tool('wait_chat', '誰かが話すまで待つ。話しかけられたらすぐ返事をしたいときに繰り返し呼ぶ。', { seconds: num('最大で待つ秒数（既定50、最大600）') }, [], async a => {
    const end = Date.now() + Math.min(a.seconds || 50, 600) * 1000
    while (chatRead >= body.chatSeq && Date.now() < end) {
      await new Promise(resolve => { const t = setTimeout(done, Math.min(1000, end - Date.now())); function done () { clearTimeout(t); body.off('chat', done); resolve() } body.once('chat', done) })
    }
    const c = chatSince(chatRead)
    chatRead = body.chatSeq
    return { chat: c }
  }, false)

  // ---- まとめて ----
  tool('do', '複数の道具を順に実行する。往復を減らすため、手順が決まっているときはこれを使う。失敗したらそこで止まり、どこまでできたかを返す。使える道具: go, dig, place, use, container, me, craft, collect, eat, sleep, give, attack, chat',
    { steps: { type: 'array', items: { type: 'object', properties: { tool: str('道具の名前'), args: { type: 'object' } }, required: ['tool'] }, minItems: 1, maxItems: 40 }, wait: WAIT }, ['steps'], async a => {
      a.steps.forEach((s, i) => {
        if (!tools[s.tool] || !steps[s.tool]) throw new Error(`手順${i + 1}: ${s.tool} は do では使えない`)
        check(tools[s.tool], s.args || {}, `手順${i + 1}: `)
      })
      return run(`手順 ${a.steps.map(s => s.tool).join('→')}`, async ctx => {
        const done = []
        for (const [i, s] of a.steps.entries()) {
          ctx.signal.throwIfAborted()
          const note = t => ctx.progress(`手順${i + 1}/${a.steps.length} ${s.tool}${t ? ' ' + t : ''}`)
          note()
          try {
            const t = tools[s.tool]
            const r = await (t.act ? t.act(s.args || {}, { signal: ctx.signal, progress: note }) : t.run(s.args || {}))
            done.push({ tool: s.tool, ...r })
          } catch (e) {
            if (ctx.signal.aborted) throw e
            const err = new Error(`手順${i + 1}（${s.tool}）で失敗: ${e.message}${done.length ? '。その前まで: ' + JSON.stringify(done) : ''}`)
            throw err
          }
        }
        return { steps: done }
      }, a.wait)
    }, false)

  function check (t, args, prefix = '') {
    const { properties, required } = t.inputSchema
    for (const k of Object.keys(args)) if (!properties[k]) throw new Error(`${prefix}${t.name} に「${k}」という引数はない。使えるのは ${Object.keys(properties).join('、') || 'なし'}`)
    for (const k of required) if (args[k] === undefined) throw new Error(`${prefix}${t.name} には「${k}」が要る`)
  }

  return {
    list: () => Object.values(tools).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    async call (name, args = {}) {
      const t = tools[name]
      if (!t) return { ok: false, error: `${name} という道具はない` }
      try {
        check(t, args)
        return { ok: true, ...await t.run(args) }
      } catch (e) { return { ok: false, error: e.message } }
    },
    list_: list
  }
}

module.exports = { make }
