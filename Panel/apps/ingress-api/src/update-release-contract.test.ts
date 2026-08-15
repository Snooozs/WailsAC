import { describe, expect, it } from "vitest";
import { isInstallableUpdateRelease, UPDATE_RUNTIME_PATHS } from "./update-release-contract.js";

const runtimeFiles = UPDATE_RUNTIME_PATHS.map((path) => ({ path, contentBase64: "" }));

describe("signed update release contract", () => {
  it("accepts the exact current nine-file runtime bundle", () => {
    expect(isInstallableUpdateRelease({
      version: "0.2.38",
      bundle: { files: runtimeFiles },
    })).toBe(true);
  });

  it("rejects the production failure shape with a packaging-only tenth file", () => {
    expect(isInstallableUpdateRelease({
      version: "0.2.38",
      bundle: {
        files: [...runtimeFiles, { path: "THIRD-PARTY-NOTICES.txt", contentBase64: "" }],
      },
    })).toBe(false);
  });

  it("rejects missing, duplicate and unknown runtime paths", () => {
    expect(isInstallableUpdateRelease({
      version: "0.2.38",
      bundle: { files: runtimeFiles.slice(1) },
    })).toBe(false);
    expect(isInstallableUpdateRelease({
      version: "0.2.38",
      bundle: { files: [...runtimeFiles.slice(1), runtimeFiles[1]] },
    })).toBe(false);
    expect(isInstallableUpdateRelease({
      version: "0.2.38",
      bundle: { files: [...runtimeFiles.slice(1), { path: "unknown.lua", contentBase64: "" }] },
    })).toBe(false);
  });

  it("keeps pre-contract bundled releases usable as historical references", () => {
    expect(isInstallableUpdateRelease({
      version: "0.2.21",
      bundle: { files: [{ path: "fxmanifest.lua", contentBase64: "" }] },
    })).toBe(true);
  });
});
