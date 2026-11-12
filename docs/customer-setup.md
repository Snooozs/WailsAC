# Wails Anti-Cheat — Customer Setup

This guide is for customers who received the finished Wails anti-cheat package (the `Wails`
directory as a ZIP file). There are **no convars** or configuration files to edit; all anti-cheat
behavior is configured in the web dashboard. Three FXServer permissions are required in
`server.cfg` so the resource can run commands, update itself and install its integration. The
full guide is on the docs page of the website.

## Requirements

- A FiveM server (FXServer artifact version **14317 or newer**).
- **OneSync enabled** (`set onesync on` in `server.cfg`, or the OneSync setting in txAdmin).
  FXServer does not start Wails without it.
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

1. The download ZIP contains a folder named `Wails` and a `READ-ME-FIRST.txt` with these same
   steps. Copy the `Wails` folder into your server's `resources/` directory, so that
   `resources/Wails/fxmanifest.lua` exists. Keep the folder named exactly `Wails` (capital W): not
   `wails`, not `Wails-main`, not the name of the ZIP, and not a `Wails` folder inside another one.
2. Add this to `server.cfg`, above `ensure Wails`:
   ```
   add_ace resource.Wails command allow
   add_unsafe_child_process_permission "Wails"
   add_unsafe_worker_permission "Wails"

   ensure Wails
   ```
3. Restart FXServer completely. The permissions are applied when the server process starts, so
   restarting only the resource is not sufficient after adding them.

When the connection succeeds, Wails prints `Anticheat started successfully.` to the console. If
something is missing, the console says what and how to fix it, and repeats that every few minutes
until it is fixed.

At any time, type `wails status` into the server console. It prints a checklist (folder name,
`server.cfg` lines, license server, ban list, script integration) and the one next step. Paste that
output into a support ticket if you need help.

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

- **Not sure what is wrong:** type `wails status` into the server console.
- **FXServer cannot find the resource `Wails`:** there is no folder `resources/Wails` with
  `fxmanifest.lua` directly inside. The folder has another name or sits inside a second `Wails`
  folder. Wails itself cannot print anything in this case, because it never starts.
- **FXServer reports a missing dependency of Wails (`/onesync` or `/server:14317`):** OneSync is
  off, or the FXServer artifact is older than 14317. FXServer does not start Wails until that is
  fixed.
- **The console says the folder has the wrong name / the resource was renamed:** rename the folder
  to exactly `Wails`, keep `ensure Wails`, and restart the server.
- **`no_license_for_ip` / "not linked to a license":** The server IP is missing or incorrect in the
  panel. Enter the IP printed in the console under **Server Details** for the license. Wails
  connects by itself a few seconds after you save; no restart is needed.
- **`Could not reach the license server`:** The server cannot reach the Wails backend. Allow
  outbound HTTPS and WebSocket connections to the Wails backend and give it a moment.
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
