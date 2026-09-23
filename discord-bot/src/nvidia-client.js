class NvidiaApiError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "NvidiaApiError";
    this.code = options.code || "nvidia_error";
    this.retryable = Boolean(options.retryable);
    this.status = Number.isInteger(options.status) ? options.status : null;
    this.retryAfterMs = Number.isFinite(options.retryAfterMs) ? options.retryAfterMs : null;
    this.attempts = Number.isInteger(options.attempts) ? options.attempts : 1;
  }
}

class NvidiaClient {
  constructor(config, fetchImpl = globalThis.fetch, sleepImpl = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
    this.activeChats = 0;
    this.chatWaiters = [];
  }

  get configured() {
    return Boolean(this.config?.enabled && this.config.apiKey);
  }

  async acquireChatSlot() {
    const maximum = Number.isSafeInteger(this.config.maxConcurrentRequests)
      ? Math.max(1, this.config.maxConcurrentRequests)
      : 3;
    if (this.activeChats >= maximum) {
      await new Promise((resolve) => this.chatWaiters.push(resolve));
    }
    this.activeChats += 1;
  }

  releaseChatSlot() {
    this.activeChats = Math.max(0, this.activeChats - 1);
    this.chatWaiters.shift()?.();
  }

  retryAfterMs(response) {
    const value = response?.headers?.get?.("retry-after");
    if (!value) return null;
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(30_000, seconds * 1_000);
    const date = Date.parse(value);
    return Number.isFinite(date) ? Math.min(30_000, Math.max(0, date - Date.now())) : null;
  }

  safeUpstreamCode(body, status) {
    const code = body?.error?.code;
    return typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code)
      ? code
      : `HTTP_${status}`;
  }

  // Any OpenAI-compatible endpoint works (the NVIDIA_* env names are legacy); Gemini rejects
  // chat_template_kwargs with HTTP 400, NVIDIA does not understand reasoning_effort.
  thinkingParams() {
    return /(^|\.)nvidia\.com$/.test(new URL(this.config.baseUrl).hostname)
      ? { chat_template_kwargs: { enable_thinking: false, force_nonempty_content: true } }
      : { reasoning_effort: "minimal" };
  }

  async requestCompletion(messages, tools) {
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
          max_tokens: this.config.maxTokens,
          ...this.thinkingParams(),
          stream: false,
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      const timedOut = error?.name === "AbortError" || error?.name === "TimeoutError";
      throw new NvidiaApiError(
        timedOut ? "NVIDIA support request timed out." : "NVIDIA support could not be reached.",
        // A timed-out request already burned the whole timeout; retrying multiplies the user's wait.
        { code: timedOut ? "timeout" : "network_error", retryable: !timedOut },
      );
    }

    let body = null;
    try {
      body = await response.json();
    } catch {
      if (response.ok) {
        throw new NvidiaApiError("NVIDIA support returned an invalid response.", {
          code: "invalid_response",
          retryable: true,
          status: response.status,
        });
      }
    }

    if (!response.ok) {
      const status = Number.isInteger(response.status) ? response.status : 0;
      const code = this.safeUpstreamCode(body, status);
      const retryable = [408, 409, 425, 429].includes(status) || status >= 500;
      throw new NvidiaApiError(`NVIDIA support rejected the request (${code}).`, {
        code,
        retryable,
        status,
        retryAfterMs: this.retryAfterMs(response),
      });
    }

    const choice = body?.choices?.[0];
    const message = choice?.message;
    if (!message || typeof message !== "object") {
      throw new NvidiaApiError("NVIDIA support returned no assistant message.", {
        code: "missing_assistant_message",
        retryable: true,
        status: response.status,
      });
    }
    const hasFinalContent = typeof message.content === "string" && message.content.trim().length > 0;
    const hasToolCall = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
    if (!hasFinalContent && !hasToolCall) {
      throw new NvidiaApiError("NVIDIA support returned no final assistant answer.", {
        code: "missing_final_answer",
        retryable: true,
        status: response.status,
      });
    }
    return { message, finishReason: choice.finish_reason };
  }

  async completion(messages, tools) {
    const retries = Number.isSafeInteger(this.config.maxRetries)
      ? Math.max(0, this.config.maxRetries)
      : 2;
    const retryBaseMs = Number.isSafeInteger(this.config.retryBaseMs)
      ? Math.max(100, this.config.retryBaseMs)
      : 1_000;

    for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
      try {
        return await this.requestCompletion(messages, tools);
      } catch (error) {
        const failure = error instanceof NvidiaApiError
          ? error
          : new NvidiaApiError("NVIDIA support could not be reached.", {
              code: "network_error",
              retryable: true,
            });
        failure.attempts = attempt;
        if (!failure.retryable || attempt > retries) throw failure;
        const backoff = failure.retryAfterMs ?? retryBaseMs * (2 ** (attempt - 1));
        await this.sleepImpl(Math.min(30_000, backoff));
      }
    }

    throw new NvidiaApiError("NVIDIA support could not be reached.", {
      code: "retry_exhausted",
      attempts: retries + 1,
    });
  }

  async chat(messages, tools) {
    if (!this.configured) throw new NvidiaApiError("NVIDIA support is not configured.");

    await this.acquireChatSlot();
    try {
      return await this.chatWithContinuations(messages, tools);
    } finally {
      this.releaseChatSlot();
    }
  }

  async chatWithContinuations(messages, tools) {
    const conversation = [...messages];
    const contentParts = [];
    const maxContinuations = Number.isSafeInteger(this.config.maxContinuations)
      ? Math.max(0, this.config.maxContinuations)
      : 0;
    for (let continuation = 0; continuation <= maxContinuations; continuation += 1) {
      const { message, finishReason } = await this.completion(conversation, tools);
      const content = typeof message.content === "string" ? message.content : "";
      if (content) contentParts.push(content);

      if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
        return { ...message, content: contentParts.join("") };
      }
      if (finishReason !== "length" || !content || continuation === maxContinuations) {
        return { ...message, content: contentParts.join("") };
      }

      conversation.push({ role: "assistant", content });
      conversation.push({
        role: "user",
        content: "Continue the same answer exactly where it stopped. Do not repeat earlier text or add a new introduction.",
      });
    }

    throw new NvidiaApiError("NVIDIA support returned no assistant message.", {
      code: "missing_assistant_message",
    });
  }
}

module.exports = { NvidiaApiError, NvidiaClient };
