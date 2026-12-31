'use strict'
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')

/** 設定ファイルを読む。名前だけなら profiles/<名前>.json（.local.json を優先） */
function load (name) {
  if (!name) throw new Error('設定ファイルを指定する（MCH_PROFILE か引数）')
  const file = [name, path.join(ROOT, 'profiles', `${name}.local.json`), path.join(ROOT, 'profiles', `${name}.json`)].find(f => f.endsWith('.json') && fs.existsSync(f))
  if (!file) throw new Error(`設定ファイルがない: ${name}`)
  const p = JSON.parse(fs.readFileSync(file, 'utf8'))
  p.name = p.name || path.basename(file).replace(/(\.local)?\.json$/, '')
  if (!p.server?.host) throw new Error(`${file}: server.host が要る`)
  if (!/^\w{1,16}$/.test(p.username || '')) throw new Error(`${file}: username は英数字と _ で16文字まで`)
  if (p.packdata) {
    p.packdata = [path.resolve(path.dirname(file), p.packdata), path.join(ROOT, p.packdata)].find(f => fs.existsSync(f))
    if (!p.packdata) throw new Error(`${file}: packdata がない`)
  }
  for (const [k, o] of Object.entries(p.places || {})) if (!Array.isArray(o.pos) || o.pos.length !== 3) throw new Error(`${file}: places.${k}.pos は [x,y,z]`)
  if (p.edit !== undefined && p.edit !== 'all' && p.edit !== 'none' && !(Array.isArray(p.edit) && p.edit.every(b => Array.isArray(b) && b.length === 6))) throw new Error(`${file}: edit は "all"、"none"、[[x1,y1,z1,x2,y2,z2],…] のどれか`)
  p.file = path.resolve(file)
  return p
}
/** 動いている本体の連絡先（port と合言葉） */
const runtimeFile = p => path.join(ROOT, 'runtime', `${p.name}.json`)
module.exports = { load, runtimeFile, ROOT }
