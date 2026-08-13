const WAILS_SUPPORT_KNOWLEDGE = `Approved WailsAC support facts:
- Wails is a standalone FiveM anticheat with a web dashboard. It is not an ESX or QBCore framework resource.
- Keep the resource folder name exactly Wails and avoid a nested resources/Wails/Wails directory.
- server.cfg must load these lines before ensure Wails: add_ace resource.Wails command allow; add_unsafe_child_process_permission "Wails"; add_unsafe_worker_permission "Wails".
- Permission changes require a complete FXServer restart, not only restart Wails.
- Current installations authenticate by the public IP assigned to the license in Server Details. Customers do not paste a license key, ingress URL, or permanent ingress secret into server.cfg.
- An IP mismatch, expired license, banned license, required signed update, or missing runtime permission can keep protection closed. Ask for the exact Wails console error before diagnosing which case applies.
- Detection configuration comes from the authenticated dashboard policy. Do not advise creating a local config.lua or weakening protection to work around an error.
- Never promise an unban, license change, payment decision, account transfer, or manual exception. Those require human support.
- Ask users to redact tokens, API secrets, bot tokens, database URLs, private keys, and unrelated personal data from logs or screenshots.`;

module.exports = { WAILS_SUPPORT_KNOWLEDGE };
