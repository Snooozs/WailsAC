fx_version 'cerulean'
game 'gta5'
lua54 'yes'

author 'Wails'
description 'Escrow debug-info probe (measurement only)'
version '1.0.0'

-- Pure measurement resource. No Wails dependency, no detection logic: it only prints what
-- debug.getinfo, LoadResourceFile and the event system report from inside an escrowed Lua file.
-- Escrow `probe.lua` (client + server key) like any other script; `plain.lua` stays readable.
escrow_ignore { 'plain.lua' }

shared_script 'plain.lua'
shared_script 'probe.lua'
