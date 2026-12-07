-- Window open / close / move as one elastic "cell division" (owner 2026-12-06): Apple-style springs
-- instead of beziers, the SAME spring for the window that opens and the neighbour that makes room, so
-- the split reads as one shape dividing; close merges back without bounce.
-- Overrides Panacea's lua/animations.lua (loaded later via custom/custom.lua). Undo: delete this file
-- and its require line in custom/custom.lua.
hl.curve("cell",    { type = "spring", mass = 1, stiffness = 170, dampening = 18 })  -- a little overshoot
hl.curve("cellOut", { type = "spring", mass = 1, stiffness = 230, dampening = 30 })  -- no bounce

hl.animation({ leaf = "windows",     enabled = true, speed = 6, spring = "cell",    style = "popin 86%" })
hl.animation({ leaf = "windowsIn",   enabled = true, speed = 6, spring = "cell",    style = "popin 86%" })
hl.animation({ leaf = "windowsOut",  enabled = true, speed = 6, spring = "cellOut", style = "popin 86%" })
hl.animation({ leaf = "windowsMove", enabled = true, speed = 6, spring = "cell" })
