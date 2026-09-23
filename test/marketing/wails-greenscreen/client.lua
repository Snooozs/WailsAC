-- /greenscreen [size]           toggle the booth around your character
-- /gscam full|half|close        framing
-- /gsside front|left|right      camera angle around the character
-- /gsanim <gesture>|idle|stop   hello point shrug why nope comehere bringiton
-- /gsauto                       toggle random gestures while you speak (default on)
-- /gstalk auto|on|off           mouth movement (auto = while you speak in voice chat)
-- /gslight                      toggle the front key light

local KEY_COLOR = { 0, 255, 0 }
local BOX_HEIGHT = 5.0

local FRAMES = {
    full = { distance = 3.0, targetZ = -0.1, fov = 50.0 },
    half = { distance = 1.6, targetZ = 0.35, fov = 40.0 },
    close = { distance = 0.9, targetZ = 0.62, fov = 35.0 },
}

local SIDES = { front = 0.0, left = 35.0, right = -35.0 }

local GESTURES = {
    hello = 'gesture_hello',
    point = 'gesture_point',
    shrug = 'gesture_shrug_hard',
    why = 'gesture_why',
    nope = 'gesture_no_way',
    comehere = 'gesture_come_here_hard',
    bringiton = 'gesture_bring_it_on',
}
local GESTURE_DICT = 'gestures@m@standing@casual'
local AUTO_GESTURES = { 'gesture_point', 'gesture_shrug_hard', 'gesture_why', 'gesture_no_way', 'gesture_hello' }
local IDLE_DICT, IDLE_ANIM = 'anim@heists@heist_corona@single_team', 'single_team_loop_boss'

local state = {
    active = false,
    frame = 'half',
    side = 'front',
    talk = 'auto',
    light = true,
    autoGesture = true,
    nextLookAt = 0,
    nextGestureAt = 0,
}

local function notify(text)
    BeginTextCommandThefeedPost('STRING')
    AddTextComponentSubstringPlayerName(text)
    EndTextCommandThefeedPostTicker(false, false)
end

local function loadDict(dict)
    RequestAnimDict(dict)
    local deadline = GetGameTimer() + 3000
    while not HasAnimDictLoaded(dict) do
        if GetGameTimer() > deadline then return false end
        Wait(0)
    end
    return true
end

local function quad(a, b, c, d)
    local r, g, bl = KEY_COLOR[1], KEY_COLOR[2], KEY_COLOR[3]
    -- both windings, DrawPoly is one-sided
    DrawPoly(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, r, g, bl, 255)
    DrawPoly(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z, r, g, bl, 255)
    DrawPoly(c.x, c.y, c.z, b.x, b.y, b.z, a.x, a.y, a.z, r, g, bl, 255)
    DrawPoly(d.x, d.y, d.z, c.x, c.y, c.z, a.x, a.y, a.z, r, g, bl, 255)
end

local function drawBox(center, half, floorZ)
    local x0, x1, y0, y1 = center.x - half, center.x + half, center.y - half, center.y + half
    local z0, z1 = floorZ, floorZ + BOX_HEIGHT
    local b1, b2, b3, b4 = vector3(x0, y0, z0), vector3(x1, y0, z0), vector3(x1, y1, z0), vector3(x0, y1, z0)
    local t1, t2, t3, t4 = vector3(x0, y0, z1), vector3(x1, y0, z1), vector3(x1, y1, z1), vector3(x0, y1, z1)
    quad(b1, b2, b3, b4)
    quad(t1, t2, t3, t4)
    quad(b1, b2, t2, t1)
    quad(b2, b3, t3, t2)
    quad(b3, b4, t4, t3)
    quad(b4, b1, t1, t4)
end

local function placeCamera()
    local frame = FRAMES[state.frame]
    local angle = math.rad(state.heading + SIDES[state.side])
    local target = state.origin + vector3(0.0, 0.0, frame.targetZ)
    local position = target + vector3(-math.sin(angle) * frame.distance, math.cos(angle) * frame.distance, 0.05)
    if not state.cam then
        state.cam = CreateCam('DEFAULT_SCRIPTED_CAMERA', true)
        RenderScriptCams(true, false, 0, true, true)
    end
    SetCamCoord(state.cam, position.x, position.y, position.z)
    PointCamAtCoord(state.cam, target.x, target.y, target.z)
    SetCamFov(state.cam, frame.fov)
    state.camPosition = position
end

local function playAnim(dict, anim, looped)
    if not loadDict(dict) then return notify('Animation not loaded: ' .. dict) end
    TaskPlayAnim(PlayerPedId(), dict, anim, 4.0, -4.0, -1, looped and 49 or 48, 0.0, false, false, false)
end

local function setMouth(talking)
    local now = GetGameTimer()
    if talking == state.mouthTalking and (not talking or now < state.mouthRefreshAt) then return end
    state.mouthTalking = talking
    if talking then
        state.mouthRefreshAt = now + 1000
        PlayFacialAnim(PlayerPedId(), 'mic_chatter', 'mp_facial')
    else
        PlayFacialAnim(PlayerPedId(), 'mood_normal_1', 'facials@gen_male@variations@normal')
    end
end

local function stop()
    state.active = false
    local ped = PlayerPedId()
    if state.cam then
        RenderScriptCams(false, false, 0, true, true)
        DestroyCam(state.cam, false)
        state.cam = nil
    end
    FreezeEntityPosition(ped, false)
    ClearPedTasks(ped)
    setMouth(false)
    ClearWeatherTypePersist()
    DisplayRadar(true)
    notify('Green screen off')
end

local function start(size)
    local ped = PlayerPedId()
    local coords = GetEntityCoords(ped)
    local found, groundZ = GetGroundZFor_3dCoord(coords.x, coords.y, coords.z + 1.0, false)
    state.origin = coords
    state.heading = GetEntityHeading(ped)
    state.floorZ = (found and groundZ or coords.z - 1.0) + 0.02
    state.half = math.max(tonumber(size) or 4.0, FRAMES.full.distance + 1.0)
    state.mouthTalking = nil
    state.active = true
    loadDict('mp_facial')
    loadDict('facials@gen_male@variations@normal')
    loadDict(GESTURE_DICT)

    SetCurrentPedWeapon(ped, `WEAPON_UNARMED`, true)
    FreezeEntityPosition(ped, true)
    ClearAreaOfPeds(coords.x, coords.y, coords.z, state.half + 5.0, 1)
    ClearAreaOfVehicles(coords.x, coords.y, coords.z, state.half + 5.0, false, false, false, false, false)
    SetWeatherTypeNowPersist('EXTRASUNNY')
    DisplayRadar(false)
    placeCamera()
    notify(('Green screen on (%.0fm box, %s, %s)'):format(state.half * 2, state.frame, state.side))

    CreateThread(function()
        while state.active do
            HideHudAndRadarThisFrame()
            NetworkOverrideClockTime(12, 0, 0)
            SetPedDensityMultiplierThisFrame(0.0)
            SetScenarioPedDensityMultiplierThisFrame(0.0, 0.0)
            SetVehicleDensityMultiplierThisFrame(0.0)
            drawBox(state.origin, state.half, state.floorZ)
            if state.light then
                local p = state.camPosition
                DrawLightWithRange(p.x, p.y, p.z + 0.4, 255, 255, 255, 5.0, 1.5)
            end
            if state.talk == 'auto' then
                setMouth(NetworkIsPlayerTalking(PlayerId()))
            elseif state.talk == 'on' then
                setMouth(true)
            end
            local now, ped = GetGameTimer(), PlayerPedId()
            if now >= state.nextLookAt then
                local p = state.camPosition
                TaskLookAtCoord(ped, p.x, p.y, p.z, 3000, 2048, 3)
                state.nextLookAt = now + 2000
            end
            if state.autoGesture and state.mouthTalking and now >= state.nextGestureAt
                and HasAnimDictLoaded(GESTURE_DICT) and not IsEntityPlayingAnim(ped, IDLE_DICT, IDLE_ANIM, 3) then
                local anim = AUTO_GESTURES[math.random(#AUTO_GESTURES)]
                TaskPlayAnim(ped, GESTURE_DICT, anim, 4.0, -4.0, -1, 48, 0.0, false, false, false)
                state.nextGestureAt = now + math.random(5000, 9000)
            end
            Wait(0)
        end
    end)
end

RegisterCommand('greenscreen', function(_, args)
    if state.active then stop() else start(args[1]) end
end, false)

RegisterCommand('gscam', function(_, args)
    if not FRAMES[args[1] or ''] then return notify('Use: /gscam full | half | close') end
    state.frame = args[1]
    if state.active then placeCamera() end
end, false)

RegisterCommand('gsside', function(_, args)
    if not SIDES[args[1] or ''] then return notify('Use: /gsside front | left | right') end
    state.side = args[1]
    if state.active then placeCamera() end
end, false)

RegisterCommand('gsanim', function(_, args)
    local name = args[1] or ''
    if name == 'stop' then return ClearPedTasks(PlayerPedId()) end
    if name == 'idle' then return playAnim(IDLE_DICT, IDLE_ANIM, true) end
    if not GESTURES[name] then return notify('Use: /gsanim hello point shrug why nope comehere bringiton idle stop') end
    playAnim(GESTURE_DICT, GESTURES[name], false)
end, false)

RegisterCommand('gstalk', function(_, args)
    local mode = args[1] or ''
    if mode ~= 'auto' and mode ~= 'on' and mode ~= 'off' then return notify('Use: /gstalk auto | on | off') end
    state.talk = mode
    if mode ~= 'auto' then setMouth(mode == 'on') end
end, false)

RegisterCommand('gsauto', function()
    state.autoGesture = not state.autoGesture
    notify('Auto gestures ' .. (state.autoGesture and 'on' or 'off'))
end, false)

RegisterCommand('gslight', function()
    state.light = not state.light
    notify('Key light ' .. (state.light and 'on' or 'off'))
end, false)

AddEventHandler('onResourceStop', function(resource)
    if resource == GetCurrentResourceName() and state.active then stop() end
end)
