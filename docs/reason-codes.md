# Ban-Reason-Codes

Intern. Kein Kundendokument und keine Kontextdatei: nicht automatisch geladen, nie per `@` importieren.

Ein Ban-Reason verrät nichts über die Mechanik. Er lautet `Player tried to <Handlung> (V<Nummer>)`, was
dahintersteckt steht nur hier. Eine Handlung steht als Verb (`Player tried to spawn ped (V256)`,
`Player tried to tamper the anticheat (V172)`), ein Werkzeug oder eine Cheat-Art nach „use“
(`Player tried to use noclip (V26)`). Die Regeln dazu stehen in `AGENTS.md` (Coding-Konventionen),
`scripts/test-reason-codes.mjs` hält diese Tabelle und den Quelltext gegeneinander.

- Neue Nummer = höchste vergebene + 1. Eine Nummer wird nie wiederverwendet, auch nicht nach dem Entfernen.
- Eine neue Nummer und ihre Zeile hier kommen im selben Commit.
- Eine entfernte Nummer wandert in die Zeile „Retired“.

Retired: V3, V6, V10, V12, V16, V237

## NoClip

| Code | Prüfung |
| --- | --- |
| V1 | Kletter-Zustand bei deaktivierter Kollision, obwohl der Spieler nicht selbst klettert |
| V2 | Ped bewegt sich weg, während die Kamera an der letzten sicheren Position stehen bleibt |
| V4 | Ragdoll und Fallen bei deaktivierter Kollision, ohne laufende Ragdoll-Aufgabe |
| V5 | Schwimmen außerhalb von Wasser |
| V7 | Ragdoll-Aufgabe beim Fallen, obwohl Ragdoll abgeschaltet ist |
| V8 | Ragdoll und Fallen ohne Ragdoll-Aufgabe und ohne Aufstehen |
| V9 | Fallen auf der Stelle mit Geschwindigkeit null, zu Fuß |
| V11 | Ragdoll-Aufgabe beim Fallen, aber nicht in der Luft |
| V13 | Dritter Hochflug-Treffer beim Gehen, mehr als 10 m von der letzten Bodenposition entfernt |
| V14 | Dritter Hochflug-Treffer beim Gehen, nahe der letzten Bodenposition |
| V15 | Zu Fuß mit deaktivierter Kollision und mindestens 1 m/s Bewegung (Susano-Muster) |
| V17 | Ped-Ausrichtung folgt über drei Samples der Kamera |
| V18 | Kein Boden unter dem Ped auf zwei aufeinanderfolgenden Samples |
| V19 | Eingefrorener Ped bewegt sich über mehrere Samples in Folge |
| V20 | Bewegungszustand (Sprung, Fall, Ragdoll, Klettern, Überwinden, Aufstehen) länger gehalten als sein Limit |
| V21 | Höhe über Grund weicht von der gemessenen Bodenhöhe ab, dreimal im Fenster |
| V22 | Höhe über Grund bleibt eingefroren, während sich z ändert; der Server verlangt dafür eine OneSync-Bestätigung |
| V23 | Ped meldet Fahrzeug, aber kein Fahrzeug-Handle |
| V24 | Ped meldet Fahrzeug, `GetVehiclePedIsIn` liefert keines |
| V25 | Fallen ohne Fall-Aufgabe und ohne Ragdoll |
| V26 | Ragdoll-Aufgabe beim Fallen, obwohl Ragdoll abgeschaltet ist (Legacy-Spur) |
| V27 | Fallen im Ragdoll bei abgeschaltetem Ragdoll und ungesetztem Config-Flag 76 |
| V28 | Meldet „auf einem Fahrzeug“, aber kein Fahrzeug im Umkreis von 8 m |
| V29 | Verschiebung pro Sekunde passt nicht zur gemeldeten Geschwindigkeit |
| V30 | Gehen deutlich über dem Boden, dreimal |
| V31 | Bewegung über die Geschwindigkeits-Hülle hinaus |
| V32 | Ped an der Position des Entities eingefroren, an dem er hängt |
| V33 | Große Verschiebung zwischen Samples bei eingefrorenem oder kollisionslosem Zustand |

## Client (V34 bis V171)

Beschreibung = der frühere Klartext-Reason (`…` steht für einen entfernten Messwert). „Kennung angehängt“ heißt:
hinter dem Code steht ein Name, den der Server oder ein Kunde braucht (Resource, Event, Waffe, Modell).

| Code | Prüfung |
| --- | --- |
| V34 | AntiTriggerClientEvent: Triggered client honeypot event: |
| V35 | AntiSpoofedBullets: Repeated server/client-confirmed spoofed bullet payload=… current=… server=… |
| V36 | AntiDevTools: NUI developer tools inspected a protected console probe |
| V37 | AntiVanity: Legacy Citizen.Bongs executor marker was present |
| V38 | AntiResourceInjection: Repeated unexpected client resource start: (Kennung angehängt) |
| V39 | AntiResourceStop: Repeated client resource stop: (Kennung angehängt) |
| V40 | AntiResourceInjection: Unexpected client resource is running: (Kennung angehängt) |
| V41 | AntiResourceStop: Expected client resource stopped: (Kennung angehängt) |
| V42 | AntiResourceStop: Installed client resource heartbeat stopped: (Kennung angehängt) |
| V43 | AntiResourceHijack: Wails export |
| V44 | AntiResourceStop: Installed client resource lost its liveness export: (Kennung angehängt) |
| V45 | AntiTeleportInVehicle: Legacy vehicle-hijack event duplication detected |
| V46 | AntiAimlessHits: Bullet hit on a player while not aiming, locked on or shooting |
| V47 | AntiWallHits: Bullet hit on a player with the map blocking every line of sight |
| V48 | AntiKill: Bullet damage attributed to this player without a preceding gunshot event |
| V49 | SilentAim: Bullet impact coordinates were unavailable after a confirmed shot |
| V50 | SilentAim: Bullet impact coordinates were replaced with a zero vector |
| V51 | SilentAim: Invalid bullet trajectory deviation=…m screen=…px distance=…m samples=… |
| V52 | SilentAim: Impact deviated from camera ray with no bullet near the shooter (dot …) |
| V53 | SilentAim: Repeated impact deviation from camera ray (dot …) |
| V54 | AntiIllegalHits: Gunshot fired by this ped while it held no weapon |
| V55 | InfiniteAmmo: Weapon ammo did not decrease across three shots: (Kennung angehängt) |
| V56 | AntiNoReload: Weapon clip stayed unchanged while reserve ammo changed: (Kennung angehängt) |
| V57 | AntiCodeInjection: Injected code triggered server event … inside resource … (Kennung angehängt) |
| V58 | AntiCodeInjection: Code the provenance check rejects (…) triggered local event … inside resource … (Kennung angehängt) |
| V59 | AntiExecutorApi: Executor API … found in the … of resource … (Kennung angehängt) |
| V60 | AntiMonitorInjection: The txAdmin monitor resource locally triggered network event … of resource … (Kennung angehängt) |
| V61 | AntiCodeInjection: Network event … of resource … was triggered by resource … that is not running (Kennung angehängt) |
| V62 | AntiTxAdminSpoof: Locally triggered txAdmin event … (…) from … (Kennung angehängt) |
| V63 | StateBagCrashPayload: Replicated lib:progressProps exceeded bounded shape limits |
| V64 | StateBagCrashPayload: Replicated own state bag carried a function reference |
| V65 | AntiPlayerCrasher: Invalid task 67: TASK_HELI_PASSENGER_RAPPEL without helicopter or blimp context |
| V66 | AntiTeleportInVehicle: Entered a vehicle …m away after standing there …s ago (reachable …m) |
| V67 | Teleport: Player displacement …m exceeded the …m speed/time envelope |
| V68 | SpeedHack: Speed …m/s exceeded … limit …m/s |
| V69 | AntiFreeCam: FreeCam Phaze screen/occlusion contradiction |
| V70 | AntiFreeCam: Unexpected rendering camera remained active without a resource camera grant |
| V71 | AntiFreeCam: FreeCam cinematic camera contradiction |
| V72 | AntiFreeCam: Repeated occluded follow-camera contradiction |
| V73 | AntiFreeCam: Repeated detached, occluded gameplay camera |
| V74 | AntiFreeCam: Repeated detached gameplay camera outside the allowed distance |
| V75 | Invisible: Player entity stayed invisible or transparent without an appearance grant |
| V76 | AntiInvincible: Player invincibility native stayed enabled |
| V77 | AntiInvincible: Player entity remained non-damageable |
| V78 | AntiInvincible: Bullet-proof vest config flag was enabled |
| V79 | AntiOverrideHealthStats: Invalid health stats health=… max=… armour=… |
| V80 | AntiInfiniteRefill: Repeated health increase by … in one second (Kennung angehängt) |
| V81 | AntiInfiniteRefill: Repeated armour increase by … in one second |
| V82 | AntiAmmoGive: Reserve ammo rose by … without an instrumented giver |
| V83 | AntiNoCombatDamages: Bullet or melee combat proof is enabled |
| V84 | AntiNoRagdoll: Player could not ragdoll outside a protected gameplay state |
| V85 | AntiSpectate: Network spectator mode stayed active |
| V86 | AntiSuperJump: Beast-jump task was active |
| V87 | AntiInfiniteStamina: Sprint stamina remained full for eight seconds |
| V88 | AntiNightVisions: Night or thermal vision was active outside helicopter gameplay |
| V89 | AntiPedModelChange: Player ped generation changed model from … to … without an appearance grant |
| V90 | AntiPedModelChange: Player ped model changed from … to … without an appearance grant |
| V91 | AntiAFKBypass: WaveShield AFK/wander task active: |
| V92 | AntiInputBox: Onscreen keyboard opened without a UI authorization |
| V93 | WeaponBlacklist: Blacklisted weapon owned: (Kennung angehängt) |
| V94 | AntiWeaponSpawner: Unattributed weapon appeared: (Kennung angehängt) |
| V95 | AntiWeaponSpawner: Weapon state contradiction #7: invalid holding result |
| V96 | AntiWeaponSpawner: Weapon state contradiction #1: held weapon resolved as unarmed |
| V97 | AntiWeaponSpawner: Weapon state contradiction #3: armed state without held weapon |
| V98 | AntiWeaponSpawner: Weapon state contradiction #4: weapon selector mismatch |
| V99 | AntiWeaponSpawner: Weapon state contradiction #5: weapon object remained while unarmed |
| V100 | WeaponBlacklist: Blacklisted weapon equipped: (Kennung angehängt) |
| V101 | AntiNoRecoil: Weapon recoil amplitude was zero: (Kennung angehängt) |
| V102 | AntiAmmoCheating: Weapon ammo exceeded maximum (…/…) |
| V103 | AntiWeaponDamagesModifier: Weapon component … damage modifier … exceeded 1.10 |
| V104 | AntiWeaponComponentModifier: Weapon component … modifiers accuracy=… rangeDamage=… range=… |
| V105 | AntiWeaponDamagesModifier: Weapon damage … exceeded fixed default … for … (Kennung angehängt) |
| V106 | AntiWeaponDamagesModifier: Weapon damage multiplier exceeded 1.10 |
| V107 | AntiWeaponDamagesModifier: Player weapon damage multiplier exceeded 1.00 |
| V108 | AntiWeaponDamagesModifier: Player weapon defense multiplier exceeded 1.00 |
| V109 | AntiWeaponDamagesModifier: Player weapon defense multiplier 2 exceeded 1.00 |
| V110 | AntiWeaponDamagesModifier: Player melee defense multiplier exceeded 1.00 |
| V111 | AntiWeaponDamagesModifier: Player melee damage multiplier exceeded 1.00 |
| V112 | AntiWeaponDamagesModifier: Addon weapon damage repeatedly changed from … to … |
| V113 | AntiHitboxModifier: Freemode hitbox stayed changed (…/…) |
| V114 | AntiExecutorApi: Executor API … found in the Wails runtime |
| V115 | AntiNativeHookSpoof: GetEntitySpeed read 0.0 while GetEntityVelocity read …m/s |
| V116 | AntiNativeHookSpoof: HasPedGotWeapon denied WEAPON_UNARMED to the local ped |
| V117 | AntiEventBlock: A local gameEventTriggered probe never reached the handler three times in a row |
| V118 | AntiSoloSession: Tutorial session detected |
| V119 | AntiVoiceExploits: Voice range repeatedly exceeded limit (…/…) |
| V120 | AntiVehicleModifications: Vehicle top speed modifier … exceeded expected range |
| V121 | AntiVehicleModifications: Vehicle cheat power increase … exceeded expected range |
| V122 | AntiVehicleModifications: Vehicle gravity amount … exceeded expected range |
| V123 | AntiVehicleModifications: Vehicle modification: … (… km/h, model max … km/h, … m/s2) |
| V124 | AntiVehicleModifications: Vehicle modification: … (… km/h, model max … km/h, … m/s2) |
| V125 | AntiTeleportInVehicle: Vehicle repeatedly displaced …m in one second |
| V126 | AntiVehicleRepair: Occupied vehicle engine health rose by … without an instrumented repair |
| V127 | AntiVehicleGodmode: Occupied vehicle was repeatedly flagged as undamageable |
| V128 | NoClip: Occupied vehicle collision was disabled while displacing …m |
| V129 | NoClip: Occupied vehicle frozen height-above-ground (value …, dz …) |
| V130 | AntiVehicleFuel: Occupied vehicle fuel level was … |
| V131 | AntiVehicleParachute: Occupied vehicle repeatedly had an active parachute |
| V132 | AntiBulletproofTires: Occupied vehicle tyres stayed unburstable (class …) |
| V133 | AntiRainbowVehicle: Occupied vehicle custom colour changed five times within 10s |
| V134 | AntiVehiclePlateChanger: Occupied vehicle plate changed from … to … |
| V135 | AntiAttachVehicles: Occupied vehicle stayed attached to another entity |
| V136 | AntiVehicleExplode: Vehicle collapsed under the reporter netId=… (Kennung angehängt) |
| V137 | Magneto: Vehicles stayed attached to the local player ped |
| V138 | AntiSpawnIsolatedVehicles: Locally-owned isolated vehicle model=… script=… (Kennung angehängt) |
| V139 | AntiSpawnIsolatedVehicles: Vehicle without an owning script appeared at the player model=… netId=… (Kennung angehängt) |
| V140 | AntiMonitorInjection: Entity created by the txAdmin monitor resource type=2 model=… netId=… (Kennung angehängt) |
| V141 | Magneto: Locally-owned NPC vehicle stayed airborne |
| V142 | AntiAttachVehicles: Locally-owned NPC vehicle was transferred and attached to another player |
| V143 | AntiMonitorInjection: Entity created by the txAdmin monitor resource type=… model=… netId=… (Kennung angehängt) |
| V144 | AntiSpawnIsolatedVehicles: Driver vehicle model=… had isolated script=… (Kennung angehängt) |
| V145 | AimBot: Repeated camera snap without matching aim input (delta …) |
| V146 | AimBot: Repeated camera yaw changed without heading or input movement |
| V147 | AntiFreeCam: Camera moved with the movement keys while the player stood still ( |
| V148 | AntiFreeCam: Camera faced away from the player ( |
| V149 | AntiInternalCheatV1: NUI received a mouse click without a matching game fire input |
| V150 | AntiInternalCheatV3: Camera and cursor moved with mouse look input but the NUI saw no mouse movement |
| V151 | AntiInternalCheatV4: A cursor jump reached the game but the NUI saw no mouse movement |
| V152 | AntiLuaMenu: Blacklisted texture dictionary stayed loaded: (Kennung angehängt) |
| V153 | AntiTriggerClientEvent: Triggered a known cheat-menu event: |
| V154 | AntiCodeInjection: Code ohne erklärbaren Aufrufer ruft eine bewachte Native in einer Resource |
| V155 | AntiCodeInjection: Code unter einem Chunk-Namen, den das Manifest nicht deklariert, ruft eine bewachte Native |
| V156 | AntiCodeInjection: Code behauptet eine Zeile hinter dem Dateiende und ruft eine bewachte Native |
| V157 | AntiCodeInjection: Code behauptet eine Funktion, die seine Datei nicht enthält, und ruft eine bewachte Native |
| V158 | AntiCodeInjection: Code auf einer Zeile, die die Native nicht aufruft, ruft sie trotzdem |
| V159 | AntiThreadInjection: Code ohne erklärbaren Aufrufer startet einen Thread oder Timer in einer Resource |
| V160 | AntiCodeInjection: Fremder Code ersetzt einen bewachten Global (ohne erklärbaren Aufrufer) |
| V161 | AntiCodeInjection: Ersetzt einen bewachten Global unter einem nicht deklarierten Chunk-Namen |
| V162 | AntiCodeInjection: Ersetzt einen bewachten Global mit Zeile hinter dem Dateiende |
| V163 | AntiCodeInjection: Ersetzt einen bewachten Global mit Funktion, die die Datei nicht enthält |
| V164 | AntiExecutorApi: Executor-API in der JavaScript-Laufzeit einer Resource gefunden |
| V165 | AntiThreadInjection: Fremdes JavaScript startet einen Timer oder Tick in einer Resource |
| V166 | AntiExplosiveBullets: Unerwarteter Betäubungs-Schadenstyp bei einer Kugelwaffe |
| V167 | AntiExplosiveBullets: Unerwarteter Explosiv-Schadenstyp bei einer Kugelwaffe |
| V168 | AntiWeaponSpawner: Waffenzustands-Widerspruch: gehaltene Waffe gehört dem Ped nicht |
| V169 | AntiWeaponSpawner: Waffenzustands-Widerspruch: versteckte, nicht besessene aktuelle Waffe |
| V170 | AntiResourceHijack: Resource hat mehr Liveness-Handler, als ihr Manifest deklariert (Resourcename angehängt) |
| V171 | AntiChangeOutfit: Outfit geändert, ohne dass eine Resource es verlangt hat |

## Server (V172 bis V295)

| Code | Prüfung |
| --- | --- |
| V172 | AntiCheatTamper: Authenticated protected client runtime mutation (… via …) |
| V173 | AntiWeaponSpawner: Held weapon contradicts the client report: the client says …, OneSync shows an unattributed … held for …s (Kennung angehängt) |
| V174 | AntiWeaponSpoof: The client kept reporting empty hands while OneSync showed … held for …s (Kennung angehängt) |
| V175 | AntiRemoteSpawn: Spawned entities next to other players from …m away in … separate bursts (last model …) |
| V176 | AntiStateBagCrash: Replicated state bag … key … carried a function reference |
| V177 | AntiStateBagCrash: Replicated state bag … key … exceeded the … limit |
| V178 | AntiBlinkTeleport: Warped …m away and back within …s, … times |
| V179 | AntiTaskSpam: Switched scripted tasks … times in …s |
| V180 | AntiSelfRevive: Came back to life without any revive (health …) from a script, txAdmin or the server |
| V181 | AntiReplicatedPlayerFlags: Replicated player state stayed invincible |
| V182 | AntiReplicatedPlayerFlags: Replicated player state kept super jump enabled |
| V183 | AntiReplicatedPlayerFlags: Replicated damage modifier stayed at … |
| V184 | AntiReplicatedFreeCam: Replicated free camera stayed …m away from the player |
| V185 | AntiSkipStateSpoof: Hit peds with a hand weapon while reporting a …, … times |
| V186 | AntiVehicleStateSpoof: Client kept reporting a vehicle while the replicated ped was on foot |
| V187 | AntiDeathStateSpoof: Client kept reporting a dead ped while the replicated ped had … health |
| V188 | AntiSwimStateSpoof: Client kept reporting swimming while the replicated ped was not |
| V189 | AntiModelStateSpoof: Client kept reporting model … while the replicated ped was … |
| V190 | AntiAttachStateSpoof: Client kept reporting an attached ped while the replicated ped was free |
| V191 | AntiTelemetrySpoof: Reported camera heading …/pitch … contradicts replicated …/… |
| V192 | WeaponBlacklist: Server replicated blacklisted weapon … held … times (Kennung angehängt) |
| V193 | AntiPedModelChange: Client reported networked ped … while the server replicates ped … |
| V194 | AntiPedModelChange: Client reported ped model … while the server replicates … on the same ped |
| V195 | Teleport: Warped …m into a vehicle of player … |
| V196 | Teleport: Server confirmed repeated …m … -> … displacement |
| V197 | Teleport: Server confirmed … unexplained … -> … displacements within 120s (last …m) |
| V198 | Teleport: Server confirmed repeated …m on-foot displacement |
| V199 | Teleport: Server confirmed … unexplained …m on-foot displacements within 120s |
| V200 | SpeedHack: Server confirmed sustained on-foot speed …m/s |
| V201 | NoClip: Server confirmed movement/replication mismatch …m/s |
| V202 | AntiReplicatedFastRun: Server confirmed on-foot rate …m/s on … consecutive samples |
| V203 | NoClip: Server confirmed a … ped moving …m/s on … consecutive samples |
| V204 | NoClip: Server confirmed horizontal movement/replication mismatch …m/s |
| V205 | NoClip: Server confirmed vehicle movement/replication mismatch …m/s (vehicle) |
| V206 | SpeedHack: Client telemetry claims …m/s while OneSync replicates …m/s |
| V207 | SpeedHack: Client telemetry claims vehicle speed …m/s while OneSync replicates …m/s (vehicle) |
| V208 | AntiNativeHookSpoof: Client speed stayed exactly 0.0 for …s while OneSync replicates …m/s |
| V209 | Teleport: Client telemetry position persistently contradicts OneSync while the server shows the player stationary |
| V210 | AntiInfiniteRefill: Client telemetry claims healthy while OneSync shows …% health |
| V211 | AntiClearTasks: Attempted to clear player … tasks |
| V212 | AntiPedTaskHijack: Gave scripted task … to player … … times |
| V213 | AntiPedTaskHijack: Gave aggression tasks to … foreign NPCs within …ms |
| V214 | AntiForeignNetEvents: Requested vehicle components as player … … times |
| V215 | AntiWeaponSpawner: Attempted to give a weapon to the sender ped: (Kennung angehängt) |
| V216 | GiveWeapon: Attempted to give weapon … to player … (Kennung angehängt) |
| V217 | AntiRemoveWeapons: Attempted to remove a weapon from player … |
| V218 | ProjectileWhitelist: Projectile weapon was not allowlisted: (Kennung angehängt) |
| V219 | ProjectileLimiter: Created … projectiles in five seconds |
| V220 | AntiSpoofedBullets: Projectile carrier … fired while the server replicates …, … times |
| V221 | AntiRemoteDetonation: Set off explosion type … next to player … from …m without having thrown it there, … times |
| V222 | AntiFrameworkSpawnAbuse: Requested … vehicles next to other players from …m away in … separate bursts |
| V223 | ExplosionBlacklist: Blacklisted explosion type: (Kennung angehängt) |
| V224 | InvisibleExplosion: Invisible explosion type: (Kennung angehängt) |
| V225 | InaudibleExplosion: Inaudible explosion type: (Kennung angehängt) |
| V226 | ExplosionLimiter: Created … explosions in five seconds |
| V227 | AntiRemoteExplosions: Exploded type … next to player … from …m away … times |
| V228 | SpawnExplosion: Created an unattributed explosion: (Kennung angehängt) |
| V229 | AntiBurnPlayer: Ignited player … with a fire event … times without owning that ped |
| V230 | ParticleWhitelist: Particle was not allowlisted: (Kennung angehängt) |
| V231 | AttachedParticle: Particle was attached to an entity owned by another player |
| V232 | ParticleScale: Particle scale exceeded limit: … |
| V233 | SpawnParticle: Created an unattributed particle: (Kennung angehängt) |
| V234 | AntiRemoteKill: … against players, … times |
| V235 | AntiIllegalHits: More than … player hits per second with weapon …, … times |
| V236 | AntiIllegalHits: Killed … different players within …ms |
| V238 | AntiVehicleExplode: … against vehicles, … times |
| V239 | AntiVehicleExplode: Vehicle fell from … to … health after … hits, … times |
| V240 | AntiKill: Illegal damage payload weapon=… damage=… flags=… |
| V241 | AntiKill: Repeated legacy stealth-kill damage tuple |
| V242 | AntiKill: Repeated impossible-distance unarmed hits |
| V243 | AntiKill: Hit players with weapon … while holding …, … times |
| V244 | AntiSuperPunch: Unarmed impact exceeded the legacy entity threshold: |
| V245 | AntiLongRangeHits: Hit players at …m with a …m weapon … times |
| V246 | AntiReplicatedVehicleGodmode: Vehicle took … hits from … players without losing health |
| V247 | AntiSpoofedBullets: Owner-less shot without server free-aim, … times |
| V248 | AntiRemoteVehicleControl: Drove … empty vehicles at other players from far away |
| V249 | AntiVehicleTelekinesis: Launched … empty vehicles faster than physics allows (last +… m/s in … ms) |
| V250 | AntiVehicleTelekinesis: Dragged … empty vehicles by position without velocity (last … m/s) |
| V251 | AntiPedClipping: Teleported into player … and threw them …m at …m/s |
| V252 | AntiPedClipping: Put their ped inside other players and threw them away (… in …s, last: player …, …m) |
| V253 | AntiAttachToPlayer: Hung their ped on player …, who was thrown …m at …m/s |
| V254 | AntiAttachToPlayer: Attached … created by the player to player … (… in …s) |
| V255 | SpawnObject: Created an unattributed player-owned object: … (…) (Kennung angehängt) |
| V256 | SpawnPed: Created a ped and released it immediately without a script: … (…) (Kennung angehängt) |
| V257 | SpawnVehicle: Created a vehicle and released it immediately without a script (…): … (Kennung angehängt) |
| V258 | VehicleBlacklist: Blacklisted vehicle released immediately after creation: … (Kennung angehängt) |
| V259 | AntiThrowVehicles: Vehicle was created empty and already moving at …m/s |
| V260 | AntiPickupSpawn: Requested a network pickup: (Kennung angehängt) |
| V261 | VehicleBlacklist: Blacklisted vehicle: (Kennung angehängt) |
| V262 | VehicleWhitelist: Vehicle was not present in the legacy whitelist: (Kennung angehängt) |
| V263 | VehicleLimiter: Created … vehicles in five seconds |
| V264 | AntiThrowVehicles: Empty attributed vehicle repeatedly accelerated …m/s -> …m/s |
| V265 | SpawnVehicle: Created an unattributed player-owned vehicle: (Kennung angehängt) |
| V266 | PedBlacklist: Blacklisted ped: (Kennung angehängt) |
| V267 | PedWhitelist: Ped was not present in the legacy whitelist: (Kennung angehängt) |
| V268 | PedLimiter: Created … peds in five seconds |
| V269 | SpawnPed: Created an unattributed player-owned ped: (Kennung angehängt) |
| V270 | ObjectBlacklist: Blacklisted object: (Kennung angehängt) |
| V271 | ObjectWhitelist: Object was not present in the legacy whitelist: (Kennung angehängt) |
| V272 | ObjectLimiter: Created … objects in five seconds |
| V273 | AntiRequestControl: Blacklisted synced scene animation=… camera=… (Kennung angehängt) |
| V274 | AntiSoundExploits: Created … networked sounds in five seconds |
| V275 | AntiBombVehicles: Repeated vehicle phone-explosion request … times |
| V276 | AntiRagdollExploit: Repeated remote ragdoll request … times |
| V277 | AntiRequestControl: Repeated exclusive-driver state change … times |
| V278 | ChatCrashPayload: Legacy chat crash/XSS payload was blocked |
| V279 | AntiWeaponSpawner: Server-Schlichtung: Waffenmeldung ohne Zuordnung nach Ablauf der Gnadenfrist (Waffenname angehängt) |
| V280 | AntiTriggerServerEvent: Geschütztes Server-Event auf dem ungerouteten Klartext-Namen ausgelöst (Eventname angehängt) |
| V281 | AntiTriggerServerEvent: Geschütztes Server-Event ohne Routing-Signatur ausgelöst (Eventname angehängt) |
| V282 | AntiTriggerServerEvent: Geschütztes Server-Event mit fehlerhafter Routing-Signatur ausgelöst (Eventname angehängt) |
| V283 | AntiTriggerServerEvent: Routing-Signatur auf einem geschützten Server-Event wiederverwendet (Eventname angehängt) |
| V284 | AntiTriggerServerEvent: Geschütztes Server-Event auf einem Köder-Routing-Namen ausgelöst (Eventname angehängt) |
| V285 | AntiReplicatedInvisible: Replizierter Ped bleibt unsichtbar, während er an einem anderen Spieler hängt |
| V286 | AntiReplicatedInvisible: Replizierter Ped bewegt sich unsichtbar zu Fuß |
| V287 | AntiIllegalHits: Unzulässiger Treffer auf Spieler (anderer Bucket, außer Reichweite, toter, unsichtbarer oder ragdollender Schütze, Trefferrate, Mehrfachtod), mit Wiederholung |
| V288 | AntiAimlessHits: Treffer ohne Zielen, hinter dem Rücken oder mit unmöglichem Kamerawinkel, mit Wiederholung |
| V289 | Anti-Invincible V2: Vier schadende Ereignisse von mindestens zwei Schützen ohne Rückgang von Gesundheit oder Rüstung |
| V290 | AntiVehicleHijack: In ein Fahrzeug eines anderen Spielers gewarpt |
| V291 | AntiVehicleHijack: Ein Fahrzeug, in dem der Spieler zuvor saß, an einen anderen Spieler gehängt |
| V292 | AntiVehicleHijack: Kontrolle über ein Fahrzeug übernommen, das ein anderer Spieler fuhr |
| V293 | AntiVehicleHijack: Kontrolle über ein leeres Fahrzeug neben einem anderen Spieler aus der Ferne übernommen |
| V294 | AntiVehicleHijack: Ein Fahrzeug gelöscht, in dem ein anderer Spieler kurz zuvor saß |
| V295 | SuspiciousDropReason: Disconnect-Grund eines Spielers enthält einen Eintrag aus der Liste verdächtiger Drop-Gründe (Grund angehängt) |
| V296 | AntiLoadInjection: Mindestens drei vom Client gemeldete Aufrufstellen (Datei, Zeile, Funktionsstart, Native) passen nicht zur Server-Kopie der Datei; Datei seit Resource-Start unverändert, kein zweiter Spieler mit Abweichung in derselben Datei (Resource angehängt) |
| V297 | SilentAimV2: Von den letzten 8 Kugeltreffern auf Spieler (zu Fuß, ab 5 m, keine Schrotflinte) zielte das Fadenkreuz bei mindestens 6 weder beim Schuss (300 ms davor) noch beim Treffer auf das Opfer oder sein Fahrzeug und kein Lock-on lag darauf (30 s Fenster) |
