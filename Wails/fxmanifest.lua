fx_version 'cerulean'
game 'gta5'
lua54 'yes'
node_version '22'

author 'Wails'
description 'Wails Anticheat'
version '0.2.49'

ui_page 'web/ui.html'

files {
    'web/ui.html',
    'web/ui.js',
    'stuff/clientloader/clientloader.lua',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'web/logo.png',
}

client_scripts {
    'stuff/client/client.lua',
    -- Runs only the AntiNativeSpoof runtime parity probe inside Wails (see the file's tail).
    'stuff/shared/shared.js',
}

server_scripts {
    'stuff/server/ingress.js',
    'stuff/server/server.lua',
}

dependencies {
    '/server:14317',
    '/onesync',
}
