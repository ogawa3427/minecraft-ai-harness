'use strict'
// MCPの窓口を、AIの代わりに直接たたく。 node test/mcp-check.js <設定> '[["道具",{引数}],…]'
const { spawn } = require('child_process')
const path = require('path')
const p = spawn(process.execPath, [path.join(__dirname, '../src/mcp.js'), process.argv[2]], { stdio: ['pipe', 'pipe', 'inherit'] })
const waiting = new Map(); let seq = 0
require('readline').createInterface({ input: p.stdout }).on('line', l => { const m = JSON.parse(l); waiting.get(m.id)?.(m) })
const ask = (method, params) => new Promise(resolve => { const id = ++seq; waiting.set(id, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
;(async () => {
  const i = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } })
  console.log(i.result.serverInfo.name, i.result.instructions.length + '字の案内')
  const t = await ask('tools/list'); console.log(t.result.tools.length + '個の道具', JSON.stringify(t.result.tools).length + '字')
  for (const [name, args] of JSON.parse(process.argv[3] || '[]')) {
    const t0 = Date.now(); const r = await ask('tools/call', { name, arguments: args })
    console.log(`\n${name} ${JSON.stringify(args)} ${Date.now() - t0}ms${r.result.isError ? ' 失敗' : ''}\n  ${r.result.content[0].text.slice(0, 900)}`)
  }
  p.kill()
})()
