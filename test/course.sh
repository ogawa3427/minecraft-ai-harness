#!/bin/bash
# 試験コース。試験サーバーの空中(1000,200,1000)に、箱・MOD機械・扉・壁・畑・鉱石を置く。
#   course.sh install <試験サーバーの置き場所>   一度だけ。/reload まで行う
#   course.sh run <置き場所>                     コースを作り直し、HarnessTest を開始地点へ戻す
set -euo pipefail
TS="$(dirname "$0")/../tools/test-server.sh"; D="$2/world/datapacks/mch"
if [ "$1" = run ]; then "$TS" cmd "$2" 'function mch:course'; exit; fi
mkdir -p "$D/data/mch/functions"
echo '{"pack":{"pack_format":15,"description":"harness test"}}' > "$D/pack.mcmeta"
cat > "$D/data/mch/functions/course.mcfunction" <<'F'
forceload add 984 984 1032 1032
gamemode survival HarnessTest
tp HarnessTest 1000 201 1000
clear HarnessTest
effect give HarnessTest minecraft:instant_health 1 10
time set 1000
weather clear
gamerule doMobSpawning false
fill 990 201 990 1020 206 1020 air
fill 990 200 990 1020 200 1020 stone
kill @e[type=item,x=1005,y=201,z=1005,distance=..60]
setblock 1004 201 1000 chest{Items:[{Slot:0b,id:"minecraft:oak_log",Count:20b},{Slot:1b,id:"minecraft:iron_ingot",Count:40b},{Slot:2b,id:"minecraft:cobblestone",Count:64b},{Slot:3b,id:"minecraft:bread",Count:5b},{Slot:4b,id:"minecraft:raw_iron",Count:10b},{Slot:5b,id:"minecraft:wheat_seeds",Count:8b},{Slot:6b,id:"minecraft:coal",Count:8b}]}
setblock 1006 201 1000 crafting_table
setblock 1008 201 1000 furnace
setblock 1010 201 1000 mekanism:enrichment_chamber
setblock 1012 201 1000 thermal:machine_furnace
fill 994 201 1006 1002 203 1012 stone hollow
fill 995 201 1007 1001 203 1011 air
fill 994 204 1006 1002 204 1012 glass
setblock 998 201 1006 oak_door[half=lower,facing=north]
setblock 998 202 1006 oak_door[half=upper,facing=north]
setblock 998 201 1010 barrel{Items:[{Slot:0b,id:"minecraft:diamond",Count:3b}]}
fill 1010 201 1008 1012 202 1010 iron_ore
fill 1014 200 1010 1016 200 1012 grass_block
setblock 1017 200 1011 water
setblock 1016 201 1003 obsidian
setblock 1018 201 1000 stone_bricks
setblock 1018 202 1000 lever[face=floor]
fill 1008 201 1015 1015 201 1019 stone
kill @e[type=rabbit,x=1005,y=201,z=1005,distance=..60]
summon rabbit 1002.5 201 1017.5 {Tags:["mch"]}
give HarnessTest carrot 16
say MCH_COURSE_OK
F
"$TS" cmd "$2" reload
