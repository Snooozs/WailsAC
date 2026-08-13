const assert = require("node:assert/strict");
const test = require("node:test");
const { NvidiaApiError, NvidiaClient } = require("../src/nvidia-client");

function config() {
  return {
    enabled: true,
    baseUrl: "https://integrate.api.nvidia.com/v1",
    model: "nvidia/nemotron-3-ultra-550b-a55b",
    apiKey: "nvapi-test-secret",
    timeoutMs: 45_000,
  };
}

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
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true, force_nonempty_content: true });
  assert.equal(body.stream, false);
});

test("NVIDIA failures expose bounded operational errors without response bodies or secrets", async () => {
  const client = new NvidiaClient(config(), async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: { code: "UNAUTHORIZED", message: "secret upstream detail" } }),
  }));
  await assert.rejects(
    () => client.chat([{ role: "user", content: "Hello" }], []),
    (error) => error instanceof NvidiaApiError
      && error.message === "NVIDIA support rejected the request (UNAUTHORIZED)."
      && !error.message.includes("nvapi-test-secret")
      && !error.message.includes("secret upstream detail"),
  );
});
