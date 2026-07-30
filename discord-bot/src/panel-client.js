class PanelApiError extends Error {
  constructor(message) {
    super(message);
    this.name = "PanelApiError";
  }
}

class PanelClient {
  constructor(config) {
    this.config = config ? { ...config, baseUrl: config.baseUrl.replace(/\/+$/, "") } : null;
  }

  get configured() {
    return Boolean(this.config);
  }

  async stats() {
    return this.request("/v1/stats");
  }

  async recentBans(limit) {
    return this.request(`/v1/bans/recent?limit=${encodeURIComponent(limit)}`);
  }

  async searchBans(query) {
    return this.request(`/v1/bans/search?q=${encodeURIComponent(query)}`);
  }

  async searchPlayer(query) {
    return this.request(`/v1/player/search?q=${encodeURIComponent(query)}`);
  }

  async apiUsage() {
    return this.request("/v1/keys/usage");
  }

  async request(path) {
    if (!this.config) throw new PanelApiError("The Wails API is not configured for this bot.");

    let response;
    try {
      response = await fetch(`${this.config.baseUrl}${path}`, {
        headers: {
          "x-api-key": this.config.key,
          "x-api-secret": this.config.secret,
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new PanelApiError("The Wails API could not be reached.");
    }

    let body;
    try {
      body = await response.json();
    } catch {
      throw new PanelApiError("The Wails API returned an invalid response.");
    }

    if (!response.ok) {
      const code = typeof body?.code === "string" ? body.code : `HTTP_${response.status}`;
      throw new PanelApiError(`The Wails API rejected this request (${code}).`);
    }

    return body;
  }
}

module.exports = { PanelApiError, PanelClient };
