fx_version 'cerulean'
game 'gta5'
lua54 'yes'

author 'Wails'
description 'Wails Anticheat'
version '0.1.0'

ui_page 'web/ui.html'

files {
    'web/ui.html',
    'web/ui.js',
}

client_scripts {
    'stuff/client/invoker.lua', -- must load first: snapshots natives before anything else runs
    'stuff/client/main.lua',
    'stuff/client/webrtc.lua',
    'stuff/client/detections/*.lua',
}

server_scripts {
    'stuff/server/ingress.js',
    'stuff/server/main.lua',
    'stuff/server/live-state.lua',
    'stuff/server/webrtc.lua',
    'stuff/server/console.lua',
}

dependencies {
    '/server:14317',
    '/onesync',
}
