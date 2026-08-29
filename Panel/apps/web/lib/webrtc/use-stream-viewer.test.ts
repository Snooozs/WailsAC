import { describe, expect, it, vi } from "vitest";

import { RemoteIceCandidateQueue } from "./use-stream-viewer";

function candidate(value: string): RTCIceCandidateInit {
  return { candidate: value, sdpMid: "0", sdpMLineIndex: 0 };
}

describe("RemoteIceCandidateQueue", () => {
  it("waits for the remote description and then preserves candidate order", async () => {
    const queue = new RemoteIceCandidateQueue();
    const added: string[] = [];
    const addCandidate = vi.fn(async (value: RTCIceCandidateInit) => {
      added.push(value.candidate ?? "");
    });

    await queue.enqueue(candidate("first"), addCandidate);
    await queue.enqueue(candidate("second"), addCandidate);
    expect(addCandidate).not.toHaveBeenCalled();

    await queue.markRemoteDescriptionReady(addCandidate);
    expect(added).toEqual(["first", "second"]);

    await queue.enqueue(candidate("third"), addCandidate);
    expect(added).toEqual(["first", "second", "third"]);
  });

  it("bounds candidates received before an answer", async () => {
    const queue = new RemoteIceCandidateQueue();
    const added: string[] = [];
    const addCandidate = async (value: RTCIceCandidateInit) => {
      added.push(value.candidate ?? "");
    };

    for (let index = 0; index < 70; index += 1) {
      await queue.enqueue(candidate(String(index)), addCandidate);
    }
    await queue.markRemoteDescriptionReady(addCandidate);

    expect(added).toHaveLength(64);
    expect(added[0]).toBe("6");
    expect(added.at(-1)).toBe("69");
  });
});
