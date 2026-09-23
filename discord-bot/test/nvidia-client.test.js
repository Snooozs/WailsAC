const assert = require("node:assert/strict");
const test = require("node:test");
const { NvidiaApiError, NvidiaClient } = require("../src/nvidia-client");

function config() {
  return {
    enabled: true,
    baseUrl: "https://integrate.api.nvidia.com/v1",
    model: "nvidia/nemotron-3-ultra-550b-a55b",
    apiKey: "nvapi-test-secret",
    maxTokens: 8_192,
    maxContinuations: 2,
    maxRetries: 2,
    retryBaseMs: 1_000,
    maxConcurrentRequests: 3,
    timeoutMs: 120_000,
  };
}

test("Non-NVIDIA OpenAI-compatible endpoints get reasoning_effort instead of chat_template_kwargs", async () => {
  let body;
  const client = new NvidiaClient(
    { ...config(), baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.6-flash" },
    async (url, options) => {
      assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      body = JSON.parse(options.body);
      return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: "Hello" } }] }) };
    },
  );
  await client.chat([{ role: "user", content: "Hello" }], []);

  assert.equal(body.model, "gemini-3.6-flash");
  assert.equal(body.reasoning_effort, "minimal");
  assert.equal(Object.hasOwn(body, "chat_template_kwargs"), false);
});

test("NVIDIA requests use the fixed OpenAI-compatible endpoint and tool schema", async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { role: "assistant", content: "Hello" } }] }),
    };
  };
  const client = new NvidiaClient(config(), fetchImpl);
  const tools = [{ type: "function", function: { name: "request_human_support" } }];
  const result = await client.chat([{ role: "user", content: "Hello" }], tools);

  assert.equal(result.content, "Hello");
  assert.equal(request.url, "https://integrate.api.nvidia.com/v1/chat/completions");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.authorization, "Bearer nvapi-test-secret");
  const body = JSON.parse(request.options.body);
  assert.equal(body.model, "nvidia/nemotron-3-ultra-550b-a55b");
  assert.deepEqual(body.tools, tools);
  assert.equal(body.tool_choice, "auto");
  assert.equal(body.max_tokens, 8_192);
  assert.equal(Object.hasOwn(body, "reasoning_budget"), false);
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false, force_nonempty_content: true });
  assert.equal(body.stream, false);
});

test("NVIDIA length finishes continue the same answer with a bounded follow-up", async () => {
  const requests = [];
  const responses = [
    { choices: [{ finish_reason: "length", message: { role: "assistant", content: "First half" } }] },
    { choices: [{ finish_reason: "stop", message: { role: "assistant", content: " and second half." } }] },
  ];
  const client = new NvidiaClient(config(), async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return { ok: true, json: async () => responses.shift() };
  });

  const result = await client.chat([{ role: "user", content: "Explain this" }], []);

  assert.equal(result.content, "First half and second half.");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].messages.slice(-2), [
    { role: "assistant", content: "First half" },
    {
      role: "user",
      content: "Continue the same answer exactly where it stopped. Do not repeat earlier text or add a new introduction.",
    },
  ]);
});

test("NVIDIA failures expose bounded operational errors without response bodies or secrets", async () => {
  let calls = 0;
  const client = new NvidiaClient(config(), async () => {
    calls += 1;
    return {
      ok: false,
      status: 401,
      json: async () => ({ error: { code: "UNAUTHORIZED", message: "secret upstream detail" } }),
    };
  });
  await assert.rejects(
    () => client.chat([{ role: "user", content: "Hello" }], []),
    (error) => error instanceof NvidiaApiError
      && error.message === "NVIDIA support rejected the request (UNAUTHORIZED)."
      && !error.message.includes("nvapi-test-secret")
      && !error.message.includes("secret upstream detail"),
  );
  assert.equal(calls, 1);
});

test("transient NVIDIA network failures retry with exponential backoff", async () => {
  let calls = 0;
  const delays = [];
  const client = new NvidiaClient(config(), async () => {
    calls += 1;
    if (calls < 3) throw new TypeError("fetch failed with secret socket details");
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "Recovered" } }] }),
    };
  }, async (milliseconds) => delays.push(milliseconds));

  const result = await client.chat([{ role: "user", content: "Help" }], []);
  assert.equal(result.content, "Recovered");
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1_000, 2_000]);
});

test("NVIDIA retry exhaustion reports a safe machine-readable cause and attempt count", async () => {
  const client = new NvidiaClient(config(), async () => {
    throw new TypeError("fetch failed with secret socket details");
  }, async () => undefined);

  await assert.rejects(
    () => client.chat([{ role: "user", content: "Help" }], []),
    (error) => error instanceof NvidiaApiError
      && error.code === "network_error"
      && error.attempts === 3
      && error.message === "NVIDIA support could not be reached.",
  );
});

test("NVIDIA timeouts fail after a single attempt instead of multiplying the wait", async () => {
  let calls = 0;
  const client = new NvidiaClient(config(), async () => {
    calls += 1;
    const error = new Error("request expired");
    error.name = "TimeoutError";
    throw error;
  }, async () => undefined);

  await assert.rejects(
    () => client.chat([{ role: "user", content: "Help" }], []),
    (error) => error instanceof NvidiaApiError
      && error.code === "timeout"
      && error.attempts === 1
      && error.message === "NVIDIA support request timed out.",
  );
  assert.equal(calls, 1);
});

test("NVIDIA rate limits honor Retry-After before retrying", async () => {
  let calls = 0;
  const delays = [];
  const client = new NvidiaClient(config(), async () => {
    calls += 1;
    if (calls === 1) {
      return {
        ok: false,
        status: 429,
        headers: { get: (name) => name === "retry-after" ? "2" : null },
        json: async () => ({ error: { code: "RATE_LIMITED" } }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "Okay" } }] }),
    };
  }, async (milliseconds) => delays.push(milliseconds));

  const result = await client.chat([{ role: "user", content: "Help" }], []);
  assert.equal(result.content, "Okay");
  assert.deepEqual(delays, [2_000]);
});

test("reasoning without a final answer is retried and never treated as display content", async () => {
  let calls = 0;
  const limited = { ...config(), maxRetries: 1 };
  const client = new NvidiaClient(limited, async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          finish_reason: "stop",
          message: { content: "", reasoning_content: "private chain of thought" },
        }],
      }),
    };
  }, async () => undefined);

  await assert.rejects(
    () => client.chat([{ role: "user", content: "Help" }], []),
    (error) => error instanceof NvidiaApiError
      && error.code === "missing_final_answer"
      && error.attempts === 2,
  );
  assert.equal(calls, 2);
});

test("NVIDIA chat concurrency is capped across tickets", async () => {
  const limited = { ...config(), maxConcurrentRequests: 1, maxRetries: 0 };
  let active = 0;
  let maximumActive = 0;
  const releases = [];
  const client = new NvidiaClient(limited, async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => releases.push(resolve));
    active -= 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "Okay" } }] }),
    };
  });

  const first = client.chat([{ role: "user", content: "One" }], []);
  const second = client.chat([{ role: "user", content: "Two" }], []);
  while (releases.length < 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(releases.length, 1);
  releases.shift()();
  while (releases.length < 1) await new Promise((resolve) => setImmediate(resolve));
  releases.shift()();
  await Promise.all([first, second]);
  assert.equal(maximumActive, 1);
});
