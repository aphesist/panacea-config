-- Window and workspace motion: the same Apple spring as the island (Settings > Motion; the choice is in
-- panacea/custom/motion.json, ui/PkMotion.qml). Opening and the neighbour making room share one spring,
-- so a split reads as one shape dividing; closing never bounces.
-- Overrides Panacea's lua/animations.lua (loaded later via custom/custom.lua). Undo: delete this file
-- and its require line in custom/custom.lua.
local preset = "snappy"
local f = io.open(os.getenv("HOME") .. "/.config/panacea/custom/motion.json")
if f then preset = f:read("*a"):match('"preset"%s*:%s*"(%a+)"') or preset; f:close() end
local bounce = ({ smooth = 0, snappy = 0.15, bouncy = 0.3 })[preset] or 0.15

hl.curve("cell",    { type = "spring", mass = 1, stiffness = 158, dampening = 25.13 * (1 - bounce) })
hl.curve("cellOut", { type = "spring", mass = 1, stiffness = 230, dampening = 30 })

hl.animation({ leaf = "windows",     enabled = true, speed = 6, spring = "cell",    style = "popin 86%" })
hl.animation({ leaf = "windowsIn",   enabled = true, speed = 6, spring = "cell",    style = "popin 86%" })
hl.animation({ leaf = "windowsOut",  enabled = true, speed = 6, spring = "cellOut", style = "popin 86%" })
hl.animation({ leaf = "windowsMove", enabled = true, speed = 6, spring = "cell" })
hl.animation({ leaf = "workspaces",  enabled = true, speed = 6, spring = "cell",    style = "slide" })
