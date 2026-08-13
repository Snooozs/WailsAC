class NvidiaApiError extends Error {
  constructor(message) {
    super(message);
    this.name = "NvidiaApiError";
  }
}

class NvidiaClient {
  constructor(config, fetchImpl = globalThis.fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  get configured() {
    return Boolean(this.config?.enabled && this.config.apiKey);
  }

  async chat(messages, tools) {
    if (!this.configured) throw new NvidiaApiError("NVIDIA support is not configured.");

    let response;
    try {
      response = await this.fetchImpl(`${this.config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: this.config.model,
          messages,
          tools,
          tool_choice: "auto",
          temperature: 1,
          top_p: 0.95,
          max_tokens: 2048,
          chat_template_kwargs: {
            enable_thinking: true,
            force_nonempty_content: true,
          },
          reasoning_budget: 1024,
          stream: false,
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch {
      throw new NvidiaApiError("NVIDIA support could not be reached.");
    }

    let body;
    try {
      body = await response.json();
    } catch {
      throw new NvidiaApiError("NVIDIA support returned an invalid response.");
    }

    if (!response.ok) {
      const code = typeof body?.error?.code === "string" ? body.error.code : `HTTP_${response.status}`;
      throw new NvidiaApiError(`NVIDIA support rejected the request (${code}).`);
    }

    const message = body?.choices?.[0]?.message;
    if (!message || typeof message !== "object") throw new NvidiaApiError("NVIDIA support returned no assistant message.");
    return message;
  }
}

module.exports = { NvidiaApiError, NvidiaClient };
