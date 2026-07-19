# Wails Anti-Cheat — Customer Setup

This guide is for customers who received the finished, obfuscated Wails anti-cheat package
(the `Wails` directory as a ZIP file). There are **no convars** or configuration files to edit;
all anti-cheat behavior is configured in the web dashboard. Two FXServer permissions are required
in `server.cfg` so the resource can run commands and its server-side process integrity checks.

## Requirements

- A FiveM server (FXServer artifact version **14317 or newer**).
- **OneSync enabled** (`set onesync on` in `server.cfg`). The anti-cheat reads authoritative player
  state through OneSync and will not work without it.
- A Wails account with a redeemed license (see “Redeem a license” below).

## 1. Redeem a license

1. Sign in to the dashboard and enter your redemption code under **Redeem**.
2. A license is created for your server.

## 2. Enter the server IP in the panel (important)

The anti-cheat authenticates **only through your server's IP address**—there is no key or secret.
The public IP of your FXServer must exactly match the IP stored on the license:

1. In the dashboard, open your license and go to **Server Details** → **Server IP**. Enter your
   server's IP address only, **without a port**.
2. If you do not know the IP, start the resource once (step 3). When no matching license exists,
   the anti-cheat prints the detected IP in the server console. Enter that exact IP in the panel.

> The anti-cheat intentionally does **not** connect until a license with the matching IP exists.
> This protects against hijacking. There is no automatic binding.

## 3. Install the resource

1. Copy the `Wails` directory into your server's `resources/` directory.
2. Add this to `server.cfg`:
   ```
   add_ace resource.Wails command allow
   add_unsafe_child_process_permission "Wails"
   ensure Wails
   ```
   Keep both permission lines before `ensure Wails`.
3. Restart FXServer. The unsafe child-process permission is applied at server startup, so restarting
   only the resource is not sufficient after adding it.

When the connection succeeds, a banner appears in the console:

```
==============================================
  WAILS ANTICHEAT   v1.0.0   * Protected
  Server:     My FiveM Server
  Detections: 17 active
==============================================
```

If the resource does not connect, see **Troubleshooting** below.

## What happens automatically

- **Detections** are enabled or disabled per license in the dashboard. There is no local config.
- **Bans:** Banned players are rejected during connection and cannot simply rejoin. Manage bans
  and unbans in the dashboard.
- **Automatic updates:** The anti-cheat keeps itself current. When a new version is available, it
  downloads it during server startup, replaces its own files, and restarts itself. No manual update
  is required.
- **Live status:** Connected players, locations on the map, bans, and logs appear live in the
  dashboard. The dashboard also shows whether the server is current and whether health checks pass.

## Troubleshooting

- **`no_license_for_ip` / no connection:** The server IP is missing or incorrect in the panel.
  Enter the IP printed in the console under **Server Details** for the license.
- **No banner / `Could not reach the license server`:** The server cannot reach the Wails backend.
  Allow outbound network connections to the Wails backend.
- **The anti-cheat connects, but player data or the map remain empty:** OneSync is not enabled.
  Add `set onesync on` to `server.cfg`.
- **`required server.cfg permissions are missing`:** Add both permission lines shown in step 3
  before `ensure Wails`, then restart FXServer. Wails intentionally keeps its protection gate
  closed until both checks pass.
- **License suspended:** The license is suspended automatically when tampering with the
  authentication or ingress path is detected. Contact support if you believe this is a false
  positive—for example, after a legitimate server IP change. The new IP must be stored and the
  suspension removed.

## Notes

- The anti-cheat runs **standalone**; ESX and QBCore are not required.
- Manual updates are **not** required. The panel and running versions are synchronized automatically.
- Use the dashboard or contact your Wails representative for support and new redemption codes.
