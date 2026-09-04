fx_version 'cerulean'
game 'gta5'
lua54 'yes'

author 'Wails'
description 'NUI-Mikrofon-Capability-Probe -- Pegel in F8, Kick bei ausdruecklicher Ablehnung, keine Detection, kein Ban-Pfad, nicht in Wails/ integriert'
version '0.1.0'

ui_page 'web/ui.html'

files {
    'web/ui.html',
}

client_scripts {
    'client/client.lua',
}

server_scripts {
    'server/server.lua',
}
