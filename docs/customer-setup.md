# Wails Anti-Cheat — Customer Setup

This guide is for customers who received the finished Wails anti-cheat package (the `Wails`
directory as a ZIP file). There are **no convars** or configuration files to edit; all anti-cheat
behavior is configured in the web dashboard. Three FXServer permissions are required in
`server.cfg` so the resource can run commands, update itself and install its integration. The
full guide is on the docs page of the website.

## Requirements

- A FiveM server (FXServer artifact version **14317 or newer**).
- **OneSync enabled** (`set onesync on` in `server.cfg`). Wails does not work without it.
- A Wails account with a redeemed license (see “Redeem a license” below).

## 1. Redeem a license

1. Sign in to the dashboard and enter your redemption code under **Redeem**.
2. A license is created for your server.

## 2. Enter the server IP in the panel (important)

Wails identifies your server by its public IP address — there is no key or secret. The public IP
of your FXServer must exactly match the IP stored on the license:

1. In the dashboard, open your license and go to **Server Details** → **Server IP**. Enter your
   server's IP address only, **without a port**.
2. If you do not know the IP, start the resource once (step 3). When no matching license exists,
   Wails prints the detected IP in the server console. Enter that exact IP in the panel.

> Wails does **not** connect until a license with the matching IP exists. There is no automatic
> binding.

## 3. Install the resource

1. Copy the `Wails` directory into your server's `resources/` directory. Keep the folder named
   exactly `Wails`.
2. Add this to `server.cfg`, above `ensure Wails`:
   ```
   add_ace resource.Wails command allow
   add_unsafe_child_process_permission "Wails"
   add_unsafe_worker_permission "Wails"

   ensure Wails
   ```
3. Restart FXServer completely. The permissions are applied when the server process starts, so
   restarting only the resource is not sufficient after adding them.

When the connection succeeds, Wails prints its version and connection state to the console. If the
resource does not connect, see **Troubleshooting** below.

## What happens automatically

- **Detections** are enabled or disabled per license in the dashboard. There is no local config.
- **Bans:** Banned players are rejected during connection and cannot simply rejoin. Manage bans
  and unbans in the dashboard.
- **Integration:** After a successful start, Wails adds a small managed block to the manifests of
  your other resources so their legitimate actions are not mistaken for cheating. If manifests
  changed, it restarts the server once (with txAdmin running) or asks you to restart it.
- **Automatic updates:** Wails keeps itself current. When a new version is available, it downloads
  it during server startup, replaces its own files, and restarts itself. No manual update is
  required.
- **Live status:** Connected players, locations on the map, bans, and logs appear live in the
  dashboard.

## Troubleshooting

- **`no_license_for_ip` / no connection:** The server IP is missing or incorrect in the panel.
  Enter the IP printed in the console under **Server Details** for the license.
- **`Could not reach the license server`:** The server cannot reach the Wails backend. Allow
  outbound HTTPS and WebSocket connections to the Wails backend and give it a moment.
- **Wails connects, but player data or the map remain empty:** OneSync is not enabled. Add
  `set onesync on` to `server.cfg`.
- **`required server.cfg permissions are missing`:** Add all three permission lines shown in
  step 3 before `ensure Wails`, then restart FXServer completely. Protection stays closed until
  they are in place.
- **License suspended:** A license can be suspended automatically if the Wails files are tampered
  with. Contact support if you believe this is a mistake — for example after a legitimate server
  IP change. The new IP must be stored and the suspension removed.

## Notes

- Wails runs **standalone**; ESX and QBCore are not required.
- Manual updates are **not** required. The panel and running versions are synchronized automatically.
- Support is available through a ticket on the Wails Discord.
