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
    'stuff/client/client.lua', -- fused: invoker (must run first) + main + webrtc
    'stuff/client/detections/*.lua', -- user-authored detections (CLAUDE.md rule 2); load after client.lua so Wails.* exists
}

server_scripts {
    'stuff/server/ingress.js', -- JS, must stay separate (provides the exports)
    'stuff/server/server.lua', -- fused: main (defines Wails.CallIngress) + live-state + webrtc + console
}

dependencies {
    '/server:14317',
    '/onesync',
}
