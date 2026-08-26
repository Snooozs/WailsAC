fx_version 'cerulean'
game 'gta5'
lua54 'yes'

name 'wails_testbridge'
description 'DEVELOPMENT ONLY. Executes Lua sent by a local agent inside this game client. Never ship this, never run it on a production server.'
version '0.1.0'

ui_page 'nui.html'

client_script 'client.lua'

files {
    'nui.html',
    'nui.js',
}
