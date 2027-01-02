'use strict'
// 立つ場所と投げ方の計算。サーバーがなくても試せるように分けてある。
const { goals } = require('mineflayer-pathfinder')

/** 物を投げて渡すのにちょうどよい所: 相手から2〜3マス、高さの差は rise まで。ok(足元の中心) で見通しを確かめる */
class GoalThrow extends goals.Goal {
  constructor (to, ok = () => true, rise = 1.1) { super(); Object.assign(this, { to: to.clone(), ok, rise }) }
  heuristic (n) { return Math.abs(Math.hypot(n.x + 0.5 - this.to.x, n.z + 0.5 - this.to.z) - 2.5) }
  isEnd (n) {
    const d = Math.hypot(n.x + 0.5 - this.to.x, n.z + 0.5 - this.to.z)
    return d >= 2.1 && d <= 2.9 && Math.abs(n.y - this.to.y) <= this.rise && this.ok({ x: n.x + 0.5, y: n.y, z: n.z + 0.5 })
  }
}

/** 動物をはさんで from の反対側へ、dist マス以上離れた所。turn（ラジアン）だけ横へ回す。高さは動物と同じくらい */
class GoalBehind extends goals.Goal {
  constructor (animal, from, dist, turn = 0) {
    super()
    const x = animal.x - from.x; const z = animal.z - from.z; const len = Math.hypot(x, z) || 1
    const cos = Math.cos(turn) / len; const sin = Math.sin(turn) / len
    Object.assign(this, { a: animal.clone(), x: x * cos - z * sin, z: x * sin + z * cos, dist })
  }

  heuristic (n) { return Math.hypot(n.x + 0.5 - this.a.x - this.x * this.dist, n.z + 0.5 - this.a.z - this.z * this.dist) }
  isEnd (n) {
    const x = n.x + 0.5 - this.a.x; const z = n.z + 0.5 - this.a.z; const d = Math.hypot(x, z)
    return d >= this.dist && d <= this.dist + 1.3 && (x * this.x + z * this.z) / d > 0.7 && Math.abs(n.y - Math.floor(this.a.y + 0.1)) <= 1
  }
}

/** pitch（上が正、ラジアン）で投げた物が、自分から何マス先で止まるか。dy は落ちる床の、自分の足元からの高さ */
function throwDistance (pitch, dy = 0) {
  let x = 0; let y = 1.32; let vx = 0.3 * Math.cos(pitch); let vy = 0.3 * Math.sin(pitch) + 0.1
  for (let i = 0; i < 100 && vx > 0.003; i++) {
    vy -= 0.04
    x += vx; y += vy
    const ground = y <= dy && vy < 0
    if (ground) { y = dy; vy = 0 }
    vx *= ground ? 0.588 : 0.98; vy *= 0.98
  }
  return x
}

/** 相手の足元で止まる向き */
function throwPitch (distance, dy = 0) {
  let best = 0; let miss = Infinity
  for (let p = -1.4; p <= 0.6; p += 0.05) {
    const m = Math.abs(throwDistance(p, dy) - distance)
    if (m < miss) { miss = m; best = p }
  }
  return best
}

module.exports = { GoalThrow, GoalBehind, throwDistance, throwPitch }
