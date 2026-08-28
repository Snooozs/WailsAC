import { describe, it, expect, vi } from "vitest";
import path from "node:path";
import { createPlatform, connectUrl, newestLogIn } from "./platform.js";

describe("platform", () => {
  it("builds a FiveM connect URL from an endpoint", () => {
    expect(connectUrl("127.0.0.1:30120")).toBe("fivem://connect/127.0.0.1:30120");
    expect(connectUrl("play.example.com:30120")).toBe("fivem://connect/play.example.com:30120");
  });

  it("refuses an endpoint that could smuggle anything into the URL", () => {
    expect(() => connectUrl("127.0.0.1:30120 && calc")).toThrow(/invalid_endpoint/);
    expect(() => connectUrl('a"b:1')).toThrow(/invalid_endpoint/);
    expect(() => connectUrl("")).toThrow(/invalid_endpoint/);
  });

  it("routes launching through the injected implementation", async () => {
    const launch = vi.fn(async () => {});
    await createPlatform({ launch }).launch("fivem://connect/127.0.0.1:30120");
    expect(launch).toHaveBeenCalledWith("fivem://connect/127.0.0.1:30120");
  });

  it("uses the injected log path", () => {
    const platform = createPlatform({ logPath: () => "C:/x/CitizenFX.log" });
    expect(platform.logPath()).toBe("C:/x/CitizenFX.log");
  });

  it("reports unsupported rather than pretending on a non-Windows host", async () => {
    const platform = createPlatform({ isWindows: false });
    await expect(platform.launch("fivem://connect/127.0.0.1:30120")).rejects.toThrow(/platform_unsupported/);
    expect(() => platform.logPath()).toThrow(/platform_unsupported/);
  });

  it("picks the newest rotated log, which is how current FiveM builds write them", () => {
    const readdir = () => [
      "CitizenFX_log_2026-08-28T181613.log",
      "CitizenFX_log_2026-08-28T193740.log",
      "CitizenFX_log_2026-08-28T190242.log",
      "crash.dmp",
    ];
    expect(newestLogIn("C:/logs", readdir)).toBe(path.join("C:/logs", "CitizenFX_log_2026-08-28T193740.log"));
  });

  it("reports no rotated log rather than guessing one", () => {
    expect(newestLogIn("C:/logs", () => ["crash.dmp"])).toBeNull();
    expect(newestLogIn("C:/logs", () => { throw new Error("ENOENT"); })).toBeNull();
  });
});
