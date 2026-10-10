fx_version 'cerulean'
game 'gta5'
lua54 'yes'

author 'Wails'
description 'Prueft bei laufender Session, ob sich Identifier, Player-Tokens, Endpoint, GUID oder Client-Fingerabdruck aendern, und nennt jede Aenderung -- keine Detection, kein Ban-Pfad, nicht in Wails/ integriert'
version '0.1.0'

ui_page 'nui/index.html'

files {
    'nui/index.html',
    'nui/script.js',
}

client_scripts {
    'client/client.lua',
}

server_scripts {
    'server/server.lua',
}
