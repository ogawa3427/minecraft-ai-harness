'use strict'
// 試験サーバー(tools/test-server.sh)とコース(test/course.sh)の上で、道具を一通り実際に使う。
//   node test/live.js <設定> [名前の一部]
const { Client } = require('../src/client')
const c = new Client(process.argv[2] || 'test')
const only = process.argv[3]
let calls = 0
const call = async (tool, args = {}) => { calls++; return c.call(tool, args) }
const ok = r => { if (!r.ok) throw new Error(r.error || JSON.stringify(r).slice(0, 300)); return r }
const need = (cond, r) => { if (!cond) throw new Error(`期待と違う: ${JSON.stringify(r).slice(0, 400)}`) }
const has = (o, k) => Object.entries(o || {}).find(([n]) => n.startsWith(k))?.[1] || 0
const CHEST = [1004, 201, 1000]

const tests = [
  ['箱から取る(IDと日本語名)', async () => {
    const r = ok(await call('container', { pos: CHEST, take: [{ item: 'オークの原木', count: 7 }, { item: 'iron_ingot', count: 20 }, { item: 'cobblestone' }, { item: 'パン', count: 2 }, { item: 'raw_iron' }, { item: 'wheat_seeds' }, { item: 'coal', count: 3 }] }))
    need(has(r.took, 'oak_log') === 7 && has(r.took, 'iron_ingot') === 20 && has(r.took, 'cobblestone') === 64 && has(r.took, 'raw_iron') === 10, r)
    const o = ok(await call('observe', { brief: true })); need(has(o.items, 'oak_log') === 7 && has(o.items, 'iron_ingot') === 20, o.items)
  }],
  ['無い物を取ると失敗と言う', async () => { const r = await call('container', { pos: CHEST, take: [{ item: 'diamond', count: 1 }] }); need(!r.ok && /0\/1/.test(r.error), r) }],
  ['途中の数だけ入れる', async () => { const r = ok(await call('container', { pos: CHEST, put: [{ item: 'cobblestone', count: 14 }] })); need(has(r.put, 'cobblestone') === 14 && r.contents.some(s => /cobblestone.*×14/.test(s)), r) }],
  ['手元で作る(板・棒)', async () => { ok(await call('craft', { item: 'oak_planks', count: 24 })); const r = ok(await call('craft', { item: '棒', count: 8 })); need(r.have >= 8, r) }],
  ['作業台で作る(鉄ツルハシ・クワ・バケツ)', async () => {
    const r = ok(await call('do', { steps: ['iron_pickaxe', 'iron_hoe', 'bucket', 'shears'].map(item => ({ tool: 'craft', args: { item } })) }))
    need(r.steps.length === 4 && r.steps.every(s => s.have === 1), r)
  }],
  ['MODの物を作る(鉄の歯車)', async () => { const q = ok(await call('recipe', { item: 'thermal:iron_gear' })); need(q.total > 0, q); const r = await call('craft', { item: 'thermal:iron_gear' }); need(r.ok || /足りない/.test(r.error), r); return r.ok ? 'できた' : r.error }],
  ['材料不足を数で言う', async () => { const r = await call('craft', { item: 'diamond_block' }); need(!r.ok && /diamond.*×9/.test(r.error), r) }],
  ['鉱石を掘って拾う', async () => { const r = ok(await call('dig', { box: [1010, 201, 1008, 1012, 202, 1010], only: 'iron_ore' })); need(r.done === 18 && has(r.gained, 'raw_iron') === 18, r) }],
  ['合わない道具では壊さない', async () => { const r = await call('dig', { at: [[1016, 201, 1003]] }); need(!r.ok && /道具/.test(r.error), r); return r.error }],
  ['置く(積む)', async () => { const r = ok(await call('place', { item: 'cobblestone', box: [992, 201, 1000, 992, 203, 1001] })); need(r.done === 6, r) }],
  ['扉を開けて家に入り樽を開ける', async () => { const r = ok(await call('container', { pos: [998, 201, 1010], take: [{ item: 'diamond' }] })); need(has(r.took, 'diamond') === 3, r) }],
  ['家から出る', async () => { const r = ok(await call('go', { to: [1000, 201, 1002] })); need(r.distance < 2.5, r) }],
  ['レバー', async () => { const r = ok(await call('use', { pos: [1018, 202, 1000] })); need(r.changed && r.state.powered === true, r) }],
  ['かまどに材料と燃料、待って取り出す', async () => {
    ok(await call('container', { pos: [1008, 201, 1000], put: [{ item: 'raw_iron', count: 2, slot: 0 }, { item: 'coal', count: 1, slot: 1 }] }))
    ok(await call('go', { to: [1005, 201, 1003] })); await new Promise(resolve => setTimeout(resolve, 19000))
    const r = ok(await call('container', { pos: [1008, 201, 1000], take: [{ item: 'iron_ingot' }] })); need(has(r.took, 'iron_ingot') === 2, r)
  }],
  ['畑を耕して種をまく', async () => {
    const at = [1014, 200, 1010]
    const r = ok(await call('do', { steps: [{ tool: 'use', args: { pos: at, item: 'iron_hoe' } }, { tool: 'use', args: { pos: at, item: 'wheat_seeds' } }] }))
    const b = ok(await call('look_block', { pos: [1014, 201, 1010] })); need(/^wheat/.test(b.block), [r, b])
  }],
  ['MOD機械(Mekanism)に入れて取り出す', async () => {
    const pos = [1010, 201, 1000]
    const a = ok(await call('container', { pos })); need(a.slots > 0, a)
    const r = ok(await call('container', { pos, put: [{ item: 'raw_iron', count: 3 }] })); need(r.contents.some(s => /raw_iron.*×3/.test(s)), r)
    const t = ok(await call('container', { pos, take: [{ item: 'raw_iron' }] })); need(has(t.took, 'raw_iron') === 3, t)
    return `${a.slots}枠`
  }],
  ['MOD機械(Thermal)に入れて取り出す', async () => {
    const pos = [1012, 201, 1000]
    const r = ok(await call('container', { pos, put: [{ item: 'raw_iron', count: 3 }] })); need(r.contents.some(s => /raw_iron.*×3/.test(s)), r)
    const t = ok(await call('container', { pos, take: [{ item: 'raw_iron' }] })); need(has(t.took, 'raw_iron') === 3, t)
    return `${r.slots}枠`
  }],
  ['チャットと探し物', async () => { ok(await call('chat', { text: 'テスト' })); const r = ok(await call('find_block', { block: 'チェスト' })); need(r.found.some(f => f.pos.join() === CHEST.join()), r) }],
  ['知らない引数・名前は候補つきで断る', async () => { const a = await call('go', { x: 1 }); const b = await call('recipe', { item: 'あいまいな棒' }); need(!a.ok && !b.ok, [a, b]) }],
  ['兎を連れて1段登る', async () => {
    ok(await call('go', { to: [1004, 201, 1017] }))
    const r = ok(await call('lead', { kind: 'rabbit', item: 'carrot', to: [1013, 202, 1017], wait: 150 })); need(r.gap < 3.7 && !r.note, r)
    return `戻った回数${r.went_back}`
  }],
  ['長い作業は番号を返し、止められる', async () => {
    const r = await call('go', { to: [1019, 201, 1019], wait: 0.3 }); need(r.ok && r.job && r.state === '実行中', r)
    const s = ok(await call('stop')); need(s.stopped, s)
    const j = await call('job', { id: r.job }); need(j.state === '中止', j)
  }]
]
;(async () => {
  let bad = 0
  for (const [name, fn] of tests) {
    if (only && !name.includes(only)) continue
    const t0 = Date.now()
    try { const note = await fn(); console.log(`合格 ${name} ${((Date.now() - t0) / 1000).toFixed(1)}秒${note ? ' — ' + note : ''}`) } catch (e) { bad++; console.log(`不合格 ${name} ${((Date.now() - t0) / 1000).toFixed(1)}秒\n     ${e.message.slice(0, 600)}`) }
  }
  console.log(`${bad ? bad + '件不合格' : '全部合格'}（呼び出し${calls}回）`)
  process.exit(bad ? 1 : 0)
})()
