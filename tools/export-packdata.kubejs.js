// パック内の全ブロック状態・アイテム・メニュー・レシピ・タグを kubejs/packdata.json へ書き出す。
// 使い捨てサーバーの kubejs/server_scripts/ に置いて起動する。本番には置かない。
function exportPackdata (server) {
  const BuiltIn = Java.loadClass('net.minecraft.core.registries.BuiltInRegistries')
  const Block = Java.loadClass('net.minecraft.world.level.block.Block')
  const BlockPos = Java.loadClass('net.minecraft.core.BlockPos')
  const level = server.overworld()
  const pos = new BlockPos(0, 319, 0)
  const out = { version: 1, blocks: [], shapes: [], items: [], menus: {}, blockEntities: {}, entities: {}, recipes: [], itemTags: {} }
  const shapeIds = {}
  const round = v => Math.round(v * 1000) / 1000
  function shapeId (state) {
    let boxes = []
    try {
      state.getCollisionShape(level, pos).toAabbs().forEach(b => {
        boxes.push([round(b.minX), round(b.minY), round(b.minZ), round(b.maxX), round(b.maxY), round(b.maxZ)])
      })
    } catch (e) { boxes = [[0, 0, 0, 1, 1, 1]] }
    const key = JSON.stringify(boxes)
    if (shapeIds[key] === undefined) { shapeIds[key] = out.shapes.length; out.shapes.push(boxes) }
    return shapeIds[key]
  }
  // 合う道具は mineable タグから。状態側の getTags() は Rhino から読めないので、登録簿から引く
  const toolFor = {}
  BuiltIn.BLOCK.getTags().forEach(pair => {
    const m = /^minecraft:mineable\/(pickaxe|axe|shovel|hoe)$/.exec(String(pair.getFirst().location()))
    if (m) pair.getSecond().forEach(h => { toolFor[BuiltIn.BLOCK.getId(h.value())] = String(m[1]) })
  })
  BuiltIn.BLOCK.forEach(block => {
    const states = block.getStateDefinition().getPossibleStates()
    const props = []
    block.getStateDefinition().getProperties().forEach(p => {
      const values = []
      p.getPossibleValues().forEach(v => { values.push(String(p.getName(v))) })
      props.push([String(p.getName()), values])
    })
    const shapes = []
    states.forEach(s => { shapes.push(shapeId(s)) })
    const same = shapes.every(s => s === shapes[0])
    const def = block.defaultBlockState()
    let hardness = 1
    try { hardness = def.getDestroySpeed(level, pos) } catch (e) {}
    out.blocks.push({
      n: String(BuiltIn.BLOCK.getKey(block)), id: BuiltIn.BLOCK.getId(block),
      s: Block.getId(states.get(0)), c: states.size(), d: Block.getId(def), p: props,
      sh: same ? [shapes[0]] : shapes, h: round(hardness), t: def.requiresCorrectToolForDrops() ? 1 : 0,
      k: String(block.getDescriptionId()), b: def.hasBlockEntity() ? 1 : 0, mt: toolFor[BuiltIn.BLOCK.getId(block)] || ''
    })
  })
  BuiltIn.ITEM.forEach(item => {
    const o = { n: String(BuiltIn.ITEM.getKey(item)), id: BuiltIn.ITEM.getId(item), m: item.getMaxStackSize(), k: String(item.getDescriptionId()) }
    const f = item.getFoodProperties()
    if (f) o.f = [f.getNutrition(), round(f.getSaturationModifier())]
    out.items.push(o)
  })
  BuiltIn.MENU.forEach(m => { out.menus[String(BuiltIn.MENU.getKey(m))] = BuiltIn.MENU.getId(m) })
  BuiltIn.BLOCK_ENTITY_TYPE.forEach(m => { out.blockEntities[String(BuiltIn.BLOCK_ENTITY_TYPE.getKey(m))] = BuiltIn.BLOCK_ENTITY_TYPE.getId(m) })
  BuiltIn.ENTITY_TYPE.forEach(m => { out.entities[String(BuiltIn.ENTITY_TYPE.getKey(m))] = [BuiltIn.ENTITY_TYPE.getId(m), round(m.getWidth()), round(m.getHeight())] })
  BuiltIn.ITEM.getTags().forEach(pair => {
    const ids = []
    pair.getSecond().forEach(h => { ids.push(BuiltIn.ITEM.getId(h.value())) })
    out.itemTags[String(pair.getFirst().location())] = ids
  })
  const CraftingRecipe = Java.loadClass('net.minecraft.world.item.crafting.CraftingRecipe')
  // try の中で const を使うと Rhino が2件目から「再宣言」で落ちるので、関数に分ける
  function recipe (r) {
    // getType() は KubeJS によって種類ではなく読み込み方の名前になる。作業台のレシピはクラスで見分ける
    const type = r instanceof CraftingRecipe ? 'minecraft:crafting' : String(r.getType())
    const result = r.getResultItem(server.registryAccess())
    const ing = []
    r.getIngredients().forEach(i => { ing.push(choices(i)) })
    const o = { i: String(r.getId()), t: type, r: BuiltIn.ITEM.getId(result.getItem()), c: result.getCount(), g: ing }
    if (type === 'minecraft:crafting') size(r, o)
    out.recipes.push(o)
  }
  function choices (ingredient) {
    const ids = []
    ingredient.getItemTypes().forEach(item => { // KubeJS が getItems() を隠している
      const id = BuiltIn.ITEM.getId(item)
      if (ids.indexOf(id) < 0) ids.push(id)
    })
    return ids
  }
  function size (r, o) {
    try { o.w = r.getWidth(); o.y = r.getHeight() } catch (e) {} // 形のないレシピには幅がない
  }
  let bad = 0
  server.getRecipeManager().getRecipes().forEach(r => {
    try { recipe(r) } catch (e) { if (bad++ < 3) console.error('PACKDATA_RECIPE ' + e) }
  })
  JsonIO.write('kubejs/packdata.json', out)
  console.info('PACKDATA_OK blocks=' + out.blocks.length + ' items=' + out.items.length + ' recipes=' + out.recipes.length + ' bad=' + bad)
}
ServerEvents.loaded(event => { exportPackdata(event.server) })
// 起動後のやり直し: /kubejs custom_command packdata
ServerEvents.customCommand('packdata', event => { exportPackdata(event.server) })
