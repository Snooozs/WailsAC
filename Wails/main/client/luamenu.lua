
    threadRuntime.create(function()
        while true do
            waitForGameplayDetection('luaMenu', Trusted.math.random(8500, 11500))
            local cycleOk, cycleError = true, nil
            if enabled('AntiLuaMenu') then
                cycleOk, cycleError = Trusted.pcall(function()
                    for i = 1, #suite.menuTextures do
                        local texture = suite.menuTextures[i]
                        local textureAllowed, textureStateIntact = textureBaselineAuthority(
                            'contains', suite.states, texture
                        )
                        if textureStateIntact ~= true and reportTamper then
                            reportTamper('wails-private-state-leak', 'texture-baseline-read')
                        end
                        if not textureAllowed
                            and not Trusted.IsInstalledTextureAllowed(texture)
                            and native('HasStreamedTextureDictLoaded', false, texture)
                        then
                            confirm(
                                'AntiLuaMenu', 'menu-texture:' .. texture, 2, 25000,
                                'Blacklisted texture dictionary stayed loaded: ' .. texture
                            )
                            break
                        end
                    end
                end)
            end
            commitGameplayDetection('luaMenu', cycleOk, cycleError)
        end
    end, 'luaMenu')
