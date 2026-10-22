import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "@/lib/api/client";
import * as liveChannel from "@/lib/use-live-channel";
import { RemoteIceCandidateQueue } from "./use-stream-viewer";
import { useStreamViewer } from "./use-stream-viewer";

const TARGET = {
  playerId: 17,
  playerLicense: "license:test-player",
  connectionEpoch: 42,
  resourceBootId: "a".repeat(64),
};
const FIRST_STREAM_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_STREAM_ID = "22222222-2222-4222-8222-222222222222";
const THIRD_STREAM_ID = "33333333-3333-4333-8333-333333333333";
const FOURTH_STREAM_ID = "44444444-4444-4444-8444-444444444444";

function iceEvent(candidate: string | null): RTCPeerConnectionIceEvent {
  return {
    candidate: candidate === null
      ? null
      : { candidate, toJSON: () => ({ candidate, sdpMid: "0", sdpMLineIndex: 0 }) },
  } as unknown as RTCPeerConnectionIceEvent;
}

const RELAY_CANDIDATE = "candidate:1 1 udp 41885439 203.0.113.9 49170 typ relay raddr 0.0.0.0 rport 0";

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  static configs: RTCConfiguration[] = [];

  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  signalingState: RTCSignalingState = "stable";
  localDescription: RTCSessionDescription | null = null;
  remoteDescription: RTCSessionDescription | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onsignalingstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;

  constructor(config: RTCConfiguration = {}) {
    FakePeerConnection.instances.push(this);
    FakePeerConnection.configs.push(config);
  }

  addTransceiver() {}

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: "offer", sdp: "browser-offer" };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description as RTCSessionDescription;
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = description as RTCSessionDescription;
  }

  async addIceCandidate() {}

  getReceivers(): RTCRtpReceiver[] {
    return [];
  }

  close() {
    this.connectionState = "closed";
  }
}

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

describe("useStreamViewer restart lifecycle", () => {
  beforeEach(() => {
    FakePeerConnection.instances = [];
    FakePeerConnection.configs = [];
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(liveChannel, "waitForLiveChannelConnected").mockResolvedValue();
    vi.spyOn(api, "sendStreamOffer").mockResolvedValue();
    vi.spyOn(api, "sendStreamIceCandidate").mockResolvedValue();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("connects through the relay the Panel issued and nothing else", async () => {
    const turn = [
      { urls: ["stun:turn.example.test:3478"] },
      { urls: ["turn:turn.example.test:3478"], username: "1:wails", credential: "secret" },
    ];
    vi.spyOn(api, "requestStream").mockResolvedValue({ streamId: FIRST_STREAM_ID, iceServers: turn });
    vi.spyOn(api, "stopStream").mockResolvedValue();

    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await waitFor(() => expect(FakePeerConnection.configs).toHaveLength(1));

    const [config] = FakePeerConnection.configs;
    expect(config).toMatchObject({ iceTransportPolicy: "relay", iceServers: turn });
    // A pool above zero opens that many TURN allocations when the connection is constructed.
    expect(config).toMatchObject({ iceCandidatePoolSize: 0 });
    const urls = (config!.iceServers ?? []).flatMap((server) => server.urls);
    expect(urls).toEqual(["stun:turn.example.test:3478", "turn:turn.example.test:3478"]);
    expect(JSON.stringify(config)).not.toMatch(/google|cloudflare|metered/);
    viewer.unmount();
  });

  it("uses the same relay-only configuration for the heartbeat probe's pre-authorized stream", async () => {
    vi.spyOn(api, "stopStream").mockResolvedValue();
    const probe = {
      streamId: FIRST_STREAM_ID,
      iceServers: [{ urls: ["turn:turn.example.test:3478"], username: "1:wails", credential: "secret" }],
    };

    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true, probe));
    await waitFor(() => expect(FakePeerConnection.configs).toHaveLength(1));
    expect(FakePeerConnection.configs[0]).toMatchObject({
      iceTransportPolicy: "relay",
      iceServers: probe.iceServers,
    });
    viewer.unmount();
  });

  it("waits for the realtime return channel before requesting a stream", async () => {
    vi.spyOn(api, "requestStream").mockResolvedValue({ streamId: FIRST_STREAM_ID, iceServers: [] });
    vi.spyOn(api, "stopStream").mockResolvedValue();

    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));

    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(1));
    expect(liveChannel.waitForLiveChannelConnected).toHaveBeenCalledWith(
      "license-1",
      expect.any(AbortSignal)
    );
    expect(vi.mocked(liveChannel.waitForLiveChannelConnected).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(api.requestStream).mock.invocationCallOrder[0]);
    viewer.unmount();
  });

  it("does not start a replacement until the previous stop has settled", async () => {
    let releaseFirstStop!: () => void;
    vi.spyOn(api, "requestStream")
      .mockResolvedValueOnce({ streamId: FIRST_STREAM_ID, iceServers: [] })
      .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] });
    vi.spyOn(api, "stopStream")
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        releaseFirstStop = resolve;
      }))
      .mockResolvedValue();

    const firstViewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(1));
    firstViewer.unmount();

    const replacementViewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await Promise.resolve();
    expect(api.requestStream).toHaveBeenCalledTimes(1);

    releaseFirstStop();
    await waitFor(() => expect(api.requestStream).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(2));
    replacementViewer.unmount();
  });

  it("also serializes a replacement when the first request was still pending at unmount", async () => {
    let releaseFirstRequest!: (value: api.StreamRequest) => void;
    let releaseFirstStop!: () => void;
    vi.spyOn(api, "requestStream")
      .mockImplementationOnce(() => new Promise((resolve) => {
        releaseFirstRequest = resolve;
      }))
      .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] });
    vi.spyOn(api, "stopStream")
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        releaseFirstStop = resolve;
      }))
      .mockResolvedValue();

    const firstViewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await waitFor(() => expect(api.requestStream).toHaveBeenCalledTimes(1));
    firstViewer.unmount();

    const replacementViewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await Promise.resolve();
    expect(api.requestStream).toHaveBeenCalledTimes(1);

    releaseFirstRequest({ streamId: FIRST_STREAM_ID, iceServers: [] });
    await waitFor(() => expect(api.stopStream).toHaveBeenCalledWith("license-1", FIRST_STREAM_ID));
    expect(api.requestStream).toHaveBeenCalledTimes(1);

    releaseFirstStop();
    await waitFor(() => expect(api.requestStream).toHaveBeenCalledTimes(2));
    replacementViewer.unmount();
  });

  it("automatically replaces a failed negotiation instead of staying on Connecting", async () => {
    vi.spyOn(api, "requestStream")
      .mockResolvedValueOnce({ streamId: FIRST_STREAM_ID, iceServers: [] })
      .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] });
    vi.spyOn(api, "stopStream").mockResolvedValue();

    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(1));

    act(() => {
      liveChannel.webrtcEvents.dispatchEvent(new CustomEvent("webrtc:stream_error", {
        detail: { data: { streamId: FIRST_STREAM_ID, error: "offer_failed" } },
      }));
    });

    await waitFor(() => expect(api.stopStream).toHaveBeenCalledWith("license-1", FIRST_STREAM_ID));
    await waitFor(() => expect(api.requestStream).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(2));
    viewer.unmount();
  });

  it("does not mark a visible stream live until the exact stream has rendered a frame", async () => {
    vi.spyOn(api, "requestStream").mockResolvedValue({ streamId: FIRST_STREAM_ID, iceServers: [] });
    vi.spyOn(api, "stopStream").mockResolvedValue();
    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(1));
    const pc = FakePeerConnection.instances[0];
    const stream = { getTracks: () => [] } as unknown as MediaStream;

    act(() => {
      pc.ontrack?.({ streams: [stream], track: { readyState: "live" } } as unknown as RTCTrackEvent);
      pc.connectionState = "connected";
      pc.onconnectionstatechange?.();
    });
    expect(viewer.result.current.stream).toBe(stream);
    expect(viewer.result.current.status).toBe("connecting");

    act(() => viewer.result.current.markVideoFrameReady({} as MediaStream));
    expect(viewer.result.current.status).toBe("connecting");
    act(() => viewer.result.current.markVideoFrameReady(stream));
    expect(viewer.result.current.status).toBe("connected");
    viewer.unmount();
  });

  it("retries a connected peer that never produces a decoded video frame", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "requestStream")
      .mockResolvedValueOnce({ streamId: FIRST_STREAM_ID, iceServers: [] })
      .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] });
    vi.spyOn(api, "stopStream").mockResolvedValue();
    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await act(async () => {
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
    });
    const pc = FakePeerConnection.instances[0];
    act(() => {
      pc.connectionState = "connected";
      pc.onconnectionstatechange?.();
    });
    await act(async () => vi.advanceTimersByTimeAsync(12_000));

    expect(api.stopStream).toHaveBeenCalledWith("license-1", FIRST_STREAM_ID);
    expect(api.requestStream).toHaveBeenCalledTimes(2);
    expect(viewer.result.current.status).toBe("connecting");
    viewer.unmount();
  });

  describe("relay failures", () => {
    const flush = () => act(async () => {
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
    });

    const streamError = (streamId: string) => act(() => {
      liveChannel.webrtcEvents.dispatchEvent(new CustomEvent("webrtc:stream_error", {
        detail: { data: { streamId, error: "offer_failed" } },
      }));
    });

    it("stops at once, without retrying, when gathering ends without a relay candidate", async () => {
      vi.useFakeTimers();
      vi.spyOn(api, "requestStream")
        .mockResolvedValueOnce({ streamId: FIRST_STREAM_ID, iceServers: [] })
        .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] });
      vi.spyOn(api, "stopStream").mockResolvedValue();
      const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
      await flush();

      act(() => FakePeerConnection.instances[0]!.onicecandidate?.(iceEvent(null)));
      await flush();

      // A retry cannot create a relay path; it would only repeat the wait.
      expect(viewer.result.current.status).toBe("error");
      expect(viewer.result.current.failure).toBe("no_relay");
      expect(api.requestStream).toHaveBeenCalledTimes(1);

      // retry() starts over with a fresh budget, no page refresh involved.
      act(() => viewer.result.current.retry());
      await flush();
      expect(viewer.result.current.status).toBe("connecting");
      expect(viewer.result.current.failure).toBeNull();
      expect(api.requestStream).toHaveBeenCalledTimes(2);
      viewer.unmount();
    });

    it("gives up after five seconds when the relay never hands out an address", async () => {
      vi.useFakeTimers();
      vi.spyOn(api, "requestStream").mockResolvedValue({ streamId: FIRST_STREAM_ID, iceServers: [] });
      vi.spyOn(api, "stopStream").mockResolvedValue();
      const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
      await flush();

      // Only a host candidate: a silent relay (UDP dropped) leaves gathering open for ~40 s.
      act(() => FakePeerConnection.instances[0]!.onicecandidate?.(iceEvent("candidate:1 1 udp 2122260223 192.0.2.10 50000 typ host")));
      await act(async () => vi.advanceTimersByTimeAsync(4_999));
      expect(viewer.result.current.status).toBe("connecting");

      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(viewer.result.current.status).toBe("error");
      expect(viewer.result.current.failure).toBe("no_relay");
      expect(api.requestStream).toHaveBeenCalledTimes(1);
      viewer.unmount();
    });

    it("does not give up when a relay candidate arrives in time", async () => {
      vi.useFakeTimers();
      vi.spyOn(api, "requestStream").mockResolvedValue({ streamId: FIRST_STREAM_ID, iceServers: [] });
      vi.spyOn(api, "stopStream").mockResolvedValue();
      const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
      await flush();

      await act(async () => vi.advanceTimersByTimeAsync(800));
      act(() => {
        const pc = FakePeerConnection.instances[0]!;
        pc.onicecandidate?.(iceEvent(RELAY_CANDIDATE));
        pc.onicecandidate?.(iceEvent(null));
      });
      await act(async () => vi.advanceTimersByTimeAsync(5_000));

      expect(viewer.result.current.status).toBe("connecting");
      expect(api.requestStream).toHaveBeenCalledTimes(1);
      viewer.unmount();
    });

    it("retries other failures twice, backing off before the last attempt, then offers retry()", async () => {
      vi.useFakeTimers();
      vi.spyOn(api, "requestStream")
        .mockResolvedValueOnce({ streamId: FIRST_STREAM_ID, iceServers: [] })
        .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] })
        .mockResolvedValueOnce({ streamId: THIRD_STREAM_ID, iceServers: [] })
        .mockResolvedValueOnce({ streamId: FOURTH_STREAM_ID, iceServers: [] });
      vi.spyOn(api, "stopStream").mockResolvedValue();
      const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
      await flush();
      expect(api.requestStream).toHaveBeenCalledTimes(1);

      streamError(FIRST_STREAM_ID);
      await flush();
      expect(api.requestStream).toHaveBeenCalledTimes(2);

      // The next attempt backs off so the failed attempt's allocations can go.
      streamError(SECOND_STREAM_ID);
      await flush();
      expect(api.requestStream).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTimeAsync(1_999));
      expect(api.requestStream).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      await flush();
      expect(api.requestStream).toHaveBeenCalledTimes(3);

      streamError(THIRD_STREAM_ID);
      expect(viewer.result.current.status).toBe("error");
      expect(viewer.result.current.failure).toBe("other");

      act(() => viewer.result.current.retry());
      await flush();
      expect(viewer.result.current.status).toBe("connecting");
      expect(api.requestStream).toHaveBeenCalledTimes(4);
      viewer.unmount();
    });

    it("never leaves the next mount waiting when it is unmounted during a backoff", async () => {
      vi.useFakeTimers();
      vi.spyOn(api, "requestStream")
        .mockResolvedValueOnce({ streamId: FIRST_STREAM_ID, iceServers: [] })
        .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] })
        .mockResolvedValue({ streamId: THIRD_STREAM_ID, iceServers: [] });
      vi.spyOn(api, "stopStream").mockResolvedValue();
      const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
      await flush();
      streamError(FIRST_STREAM_ID);
      await flush();
      streamError(SECOND_STREAM_ID);
      await flush();
      expect(api.requestStream).toHaveBeenCalledTimes(2);

      viewer.unmount();
      const replacement = renderHook(() => useStreamViewer("license-1", TARGET, true));
      await flush();

      expect(api.requestStream).toHaveBeenCalledTimes(3);
      replacement.unmount();
    });
  });

  it("preserves the transport-only contract of hidden heartbeat probes", async () => {
    vi.spyOn(api, "stopStream").mockResolvedValue();
    const probe = { streamId: FIRST_STREAM_ID, iceServers: [] };
    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true, probe));
    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(1));
    const pc = FakePeerConnection.instances[0];
    act(() => {
      pc.connectionState = "connected";
      pc.onconnectionstatechange?.();
    });
    expect(viewer.result.current.status).toBe("connected");
    viewer.unmount();
  });
});
