
    local function repairLegacyLocal(name)
        if reportTamper then reportTamper('legacy-local', name) end
    end
    threadRuntime.create(function()
        while true do
            waitForGameplayDetection('legacyLocalGuard', 1250)
            if suite ~= trustedLegacyLocalGuard.suite then
                suite = trustedLegacyLocalGuard.suite
                repairLegacyLocal('suite')
            end
            if suite.states ~= trustedLegacyLocalGuard.states then
                suite.states = trustedLegacyLocalGuard.states
                repairLegacyLocal('suite.states')
            end
            if suite.menuTextures ~= trustedLegacyLocalGuard.menuTextures then
                suite.menuTextures = trustedLegacyLocalGuard.menuTextures
                repairLegacyLocal('suite.menuTextures')
            end
            if suite.vmenuTextures ~= trustedLegacyLocalGuard.vmenuTextures then
                suite.vmenuTextures = trustedLegacyLocalGuard.vmenuTextures
                repairLegacyLocal('suite.vmenuTextures')
            end
            if suite.afkTasks ~= trustedLegacyLocalGuard.afkTasks then
                suite.afkTasks = trustedLegacyLocalGuard.afkTasks
                repairLegacyLocal('suite.afkTasks')
            end
            if suite.standardWeaponNames ~= trustedLegacyLocalGuard.standardWeaponNames then
                suite.standardWeaponNames = trustedLegacyLocalGuard.standardWeaponNames
                repairLegacyLocal('suite.standardWeaponNames')
            end
            if suite.standardWeaponDamages ~= trustedLegacyLocalGuard.standardWeaponDamages then
                suite.standardWeaponDamages = trustedLegacyLocalGuard.standardWeaponDamages
                repairLegacyLocal('suite.standardWeaponDamages')
            end
            if suite.weaponComponentNames ~= trustedLegacyLocalGuard.weaponComponentNames then
                suite.weaponComponentNames = trustedLegacyLocalGuard.weaponComponentNames
                repairLegacyLocal('suite.weaponComponentNames')
            end
            if suite.extraPickupNames ~= trustedLegacyLocalGuard.extraPickupNames then
                suite.extraPickupNames = trustedLegacyLocalGuard.extraPickupNames
                repairLegacyLocal('suite.extraPickupNames')
            end
            local enabledAuthorities = {
                trustedLegacyLocalGuard.enabledAuthorityA,
                trustedLegacyLocalGuard.enabledAuthorityB,
                trustedLegacyLocalGuard.enabledAuthorityC,
                trustedLegacyLocalGuard.enabledAuthorityD,
                trustedLegacyLocalGuard.enabledAuthorityE,
            }
            local expectedEnabled, enabledVotes = enabledAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if enabledAuthorities[comparisonIndex] == enabledAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > enabledVotes then
                    expectedEnabled, enabledVotes = enabledAuthorities[candidateIndex], votes
                end
            end
            if enabledVotes < 3 then repairLegacyLocal('enabled-authority-majority') end
            if trustedLegacyLocalGuard.enabledAuthorityA ~= expectedEnabled
                or trustedLegacyLocalGuard.enabledAuthorityB ~= expectedEnabled
                or trustedLegacyLocalGuard.enabledAuthorityC ~= expectedEnabled
                or trustedLegacyLocalGuard.enabledAuthorityD ~= expectedEnabled
                or trustedLegacyLocalGuard.enabledAuthorityE ~= expectedEnabled
            then
                trustedLegacyLocalGuard.enabledAuthorityA = expectedEnabled
                trustedLegacyLocalGuard.enabledAuthorityB = expectedEnabled
                trustedLegacyLocalGuard.enabledAuthorityC = expectedEnabled
                trustedLegacyLocalGuard.enabledAuthorityD = expectedEnabled
                trustedLegacyLocalGuard.enabledAuthorityE = expectedEnabled
                repairLegacyLocal('enabled-authority')
            end
            trustedLegacyLocalGuard.enabled = expectedEnabled
            if enabled ~= expectedEnabled then
                enabled = expectedEnabled
                repairLegacyLocal('enabled')
            end
            if waitForGameplayDetection ~= trustedLegacyLocalGuard.waitForGameplayDetection then
                waitForGameplayDetection = trustedLegacyLocalGuard.waitForGameplayDetection
                repairLegacyLocal('waitForGameplayDetection')
            end
            if commitGameplayDetection ~= trustedLegacyLocalGuard.commitGameplayDetection then
                commitGameplayDetection = trustedLegacyLocalGuard.commitGameplayDetection
                repairLegacyLocal('commitGameplayDetection')
            end
            if native ~= trustedLegacyLocalGuard.native then
                native = trustedLegacyLocalGuard.native
                repairLegacyLocal('native')
            end
            local reportAuthorities = {
                trustedLegacyLocalGuard.reportAuthorityA,
                trustedLegacyLocalGuard.reportAuthorityB,
                trustedLegacyLocalGuard.reportAuthorityC,
                trustedLegacyLocalGuard.reportAuthorityD,
                trustedLegacyLocalGuard.reportAuthorityE,
            }
            local expectedReport, reportVotes = reportAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if reportAuthorities[comparisonIndex] == reportAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > reportVotes then
                    expectedReport, reportVotes = reportAuthorities[candidateIndex], votes
                end
            end
            if reportVotes < 3 then repairLegacyLocal('report-authority-majority') end
            if trustedLegacyLocalGuard.reportAuthorityA ~= expectedReport
                or trustedLegacyLocalGuard.reportAuthorityB ~= expectedReport
                or trustedLegacyLocalGuard.reportAuthorityC ~= expectedReport
                or trustedLegacyLocalGuard.reportAuthorityD ~= expectedReport
                or trustedLegacyLocalGuard.reportAuthorityE ~= expectedReport
            then
                trustedLegacyLocalGuard.reportAuthorityA = expectedReport
                trustedLegacyLocalGuard.reportAuthorityB = expectedReport
                trustedLegacyLocalGuard.reportAuthorityC = expectedReport
                trustedLegacyLocalGuard.reportAuthorityD = expectedReport
                trustedLegacyLocalGuard.reportAuthorityE = expectedReport
                repairLegacyLocal('report-authority')
            end
            trustedLegacyLocalGuard.report = expectedReport
            if report ~= expectedReport then
                report = expectedReport
                repairLegacyLocal('report')
            end
            if hasGrant ~= trustedLegacyLocalGuard.hasGrant then
                hasGrant = trustedLegacyLocalGuard.hasGrant
                repairLegacyLocal('hasGrant')
            end
            if confirm ~= trustedLegacyLocalGuard.confirm then
                confirm = trustedLegacyLocalGuard.confirm
                repairLegacyLocal('confirm')
            end
            if resetRuntimeState ~= trustedLegacyLocalGuard.resetRuntimeState then
                resetRuntimeState = trustedLegacyLocalGuard.resetRuntimeState
                repairLegacyLocal('resetRuntimeState')
            end
            if syncLegacyPolicyRevision ~= trustedLegacyLocalGuard.syncLegacyPolicyRevision then
                syncLegacyPolicyRevision = trustedLegacyLocalGuard.syncLegacyPolicyRevision
                repairLegacyLocal('syncLegacyPolicyRevision')
            end
            if pedGenerationState ~= trustedLegacyLocalGuard.pedGenerationState then
                pedGenerationState = trustedLegacyLocalGuard.pedGenerationState
                repairLegacyLocal('pedGenerationState')
            end
            if teleportContinuityState ~= trustedLegacyLocalGuard.teleportContinuityState then
                teleportContinuityState = trustedLegacyLocalGuard.teleportContinuityState
                repairLegacyLocal('teleportContinuityState')
            end
            if spoofedBulletChallengeState ~= trustedLegacyLocalGuard.spoofedBulletChallengeState then
                spoofedBulletChallengeState = trustedLegacyLocalGuard.spoofedBulletChallengeState
                repairLegacyLocal('spoofedBulletChallengeState')
            end
            if spoofedBulletChallengeMutation ~= trustedLegacyLocalGuard.spoofedBulletChallengeMutation then
                spoofedBulletChallengeMutation = trustedLegacyLocalGuard.spoofedBulletChallengeMutation
                repairLegacyLocal('spoofedBulletChallengeMutation')
            end
            if weaponInventoryBaselineLatch ~= trustedLegacyLocalGuard.weaponInventoryBaselineLatch then
                weaponInventoryBaselineLatch = trustedLegacyLocalGuard.weaponInventoryBaselineLatch
                repairLegacyLocal('weaponInventoryBaselineLatch')
            end
            if strikeLedger ~= trustedLegacyLocalGuard.strikeLedger then
                strikeLedger = trustedLegacyLocalGuard.strikeLedger
                repairLegacyLocal('strikeLedger')
            end
            if strikeLedgerMutation ~= trustedLegacyLocalGuard.strikeLedgerMutation then
                strikeLedgerMutation = trustedLegacyLocalGuard.strikeLedgerMutation
                repairLegacyLocal('strikeLedgerMutation')
            end
            if allowedWeaponsAuthority ~= trustedLegacyLocalGuard.allowedWeaponsAuthority then
                allowedWeaponsAuthority = trustedLegacyLocalGuard.allowedWeaponsAuthority
                repairLegacyLocal('allowedWeaponsAuthority')
            end
            if allowedWeaponsMutation ~= trustedLegacyLocalGuard.allowedWeaponsMutation then
                allowedWeaponsMutation = trustedLegacyLocalGuard.allowedWeaponsMutation
                repairLegacyLocal('allowedWeaponsMutation')
            end
            if allowedWeaponsBatch ~= trustedLegacyLocalGuard.allowedWeaponsBatch then
                allowedWeaponsBatch = trustedLegacyLocalGuard.allowedWeaponsBatch
                repairLegacyLocal('allowedWeaponsBatch')
            end
            if textureBaselineAuthority ~= trustedLegacyLocalGuard.textureBaselineAuthority then
                textureBaselineAuthority = trustedLegacyLocalGuard.textureBaselineAuthority
                repairLegacyLocal('textureBaselineAuthority')
            end
            if textureBaselineMutation ~= trustedLegacyLocalGuard.textureBaselineMutation then
                textureBaselineMutation = trustedLegacyLocalGuard.textureBaselineMutation
                repairLegacyLocal('textureBaselineMutation')
            end
            if normalizedWeaponHash ~= trustedLegacyLocalGuard.normalizedWeaponHash then
                normalizedWeaponHash = trustedLegacyLocalGuard.normalizedWeaponHash
                repairLegacyLocal('normalizedWeaponHash')
            end
            if buildWeaponCatalog ~= trustedLegacyLocalGuard.buildWeaponCatalog then
                buildWeaponCatalog = trustedLegacyLocalGuard.buildWeaponCatalog
                repairLegacyLocal('buildWeaponCatalog')
            end
            if stateBagPayloadExceedsBounds ~= trustedLegacyLocalGuard.stateBagPayloadExceedsBounds then
                stateBagPayloadExceedsBounds = trustedLegacyLocalGuard.stateBagPayloadExceedsBounds
                repairLegacyLocal('stateBagPayloadExceedsBounds')
            end
            if hasAuthorizedLegacyDevtoolsBrowser ~= trustedLegacyLocalGuard.hasAuthorizedLegacyDevtoolsBrowser then
                hasAuthorizedLegacyDevtoolsBrowser = trustedLegacyLocalGuard.hasAuthorizedLegacyDevtoolsBrowser
                repairLegacyLocal('hasAuthorizedLegacyDevtoolsBrowser')
            end
            if togglePickupForPlayer ~= trustedLegacyLocalGuard.togglePickupForPlayer then
                togglePickupForPlayer = trustedLegacyLocalGuard.togglePickupForPlayer
                repairLegacyLocal('togglePickupForPlayer')
            end
            if deleteVehicle ~= trustedLegacyLocalGuard.deleteVehicle then
                deleteVehicle = trustedLegacyLocalGuard.deleteVehicle
                repairLegacyLocal('deleteVehicle')
            end
            if markEntityAsMission ~= trustedLegacyLocalGuard.markEntityAsMission then
                markEntityAsMission = trustedLegacyLocalGuard.markEntityAsMission
                repairLegacyLocal('markEntityAsMission')
            end
            if removeWeaponFromPed ~= trustedLegacyLocalGuard.removeWeaponFromPed then
                removeWeaponFromPed = trustedLegacyLocalGuard.removeWeaponFromPed
                repairLegacyLocal('removeWeaponFromPed')
            end
            if clearLastWeaponDamage ~= trustedLegacyLocalGuard.clearLastWeaponDamage then
                clearLastWeaponDamage = trustedLegacyLocalGuard.clearLastWeaponDamage
                repairLegacyLocal('clearLastWeaponDamage')
            end
            if setWeaponDamageModifier ~= trustedLegacyLocalGuard.setWeaponDamageModifier then
                setWeaponDamageModifier = trustedLegacyLocalGuard.setWeaponDamageModifier
                repairLegacyLocal('setWeaponDamageModifier')
            end
            if detachAndDeleteEntity ~= trustedLegacyLocalGuard.detachAndDeleteEntity then
                detachAndDeleteEntity = trustedLegacyLocalGuard.detachAndDeleteEntity
                repairLegacyLocal('detachAndDeleteEntity')
            end
            if not verifySecurityCoroutineContext('legacy-local-guard')
                or not clearCurrentDebugHook('legacy-local-guard')
            then
                repairLegacyLocal('execution-context')
            end
            commitGameplayDetection('legacyLocalGuard', true)
        end
    end, 'legacyLocalGuard')
