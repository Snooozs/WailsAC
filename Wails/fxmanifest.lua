fx_version 'cerulean'
game 'gta5'
lua54 'yes'

author 'Wails'
description 'Wails Anticheat'
version '0.2.0'

ui_page 'web/ui.html'

files {
    'web/ui.html',
    'web/secure-transport.js',
    'web/ui.js',
}

client_scripts {
    'stuff/client/client.lua',
}

server_scripts {
    'stuff/server/ingress.js',
    'stuff/server/server.lua',
}

dependencies {
    '/server:14317',
    '/onesync',
}
