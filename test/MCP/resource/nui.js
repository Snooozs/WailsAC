// Transport half of the development bridge.
//
// Client Lua cannot open a socket, but this NUI page can reach loopback with fetch(). It long-polls
// the local MCP server for commands, hands each one to Lua through an NUI callback, and posts the
// result back. The same shape the anticheat uses between web/ui.js and client.lua.
//
// Everything here is loopback-only by construction: the base URL is built from 127.0.0.1 and a
// port the resource passes in, and no other origin is ever contacted.

(() => {
  const RESOURCE = typeof GetParentResourceName === "function" ? GetParentResourceName() : "wails_testbridge";
  let base = null;
  let token = null;
  let running = false;

  const callLua = async (name, body) => {
    const response = await fetch(`https://${RESOURCE}/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify(body),
    });
    return response.json();
  };

  const post = (path, body) => fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-wails-bridge-token": token },
    body: JSON.stringify(body),
  });

  const hello = async () => {
    try {
      const info = await callLua("bridge_hello", {});
      await post("/hello", info);
    } catch (_) {
      // Same condition the poll loop swallows: no agent is running. Without this catch the
      // rejection is unhandled and CEF prints a "Failed to fetch" line every 5 seconds into
      // CitizenFX.log - the very log fivem_console exists to read.
    }
  };

  const loop = async () => {
    while (running) {
      try {
        const polled = await fetch(`${base}/commands`, { headers: { "x-wails-bridge-token": token } });
        if (polled.status === 204) continue;
        if (!polled.ok) {
          // A wrong token or a restarted server: back off rather than spin.
          await new Promise((resolve) => setTimeout(resolve, 2000));
          continue;
        }
        const command = await polled.json();
        let result;
        try {
          result = await callLua("bridge_command", command);
        } catch (error) {
          result = { ok: false, error: `nui_failed: ${error}` };
        }
        await post("/result", { id: command.id, result });
      } catch (_) {
        // The MCP server is not running yet, or was restarted. Keep trying quietly.
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  };

  window.addEventListener("message", (event) => {
    const data = event.data || {};
    if (data.type !== "bridge_config") return;
    base = `http://127.0.0.1:${Number(data.port)}`;
    token = String(data.token);
    if (running) return;
    running = true;
    void loop();
    void hello();
    setInterval(() => { void hello(); }, 5000);
  });
})();
