fx_version 'cerulean'
game 'gta5'
lua54 'yes'
node_version '22'

author 'Wails'
description 'Wails Anticheat'
version '0.2.43'

ui_page 'web/ui.html'

files {
    'web/ui.html',
    'web/ui.js',
    'stuff/clientloader/clientloader.lua',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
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
