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

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];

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

  constructor() {
    FakePeerConnection.instances.push(this);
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

  it("replaces a reconnect stuck after ICE succeeds without waiting for the full video timeout", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "requestStream")
      .mockResolvedValueOnce({ streamId: FIRST_STREAM_ID, iceServers: [] })
      .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] })
      .mockResolvedValueOnce({ streamId: "33333333-3333-4333-8333-333333333333", iceServers: [] });
    vi.spyOn(api, "stopStream").mockResolvedValue();
    const first = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const firstPc = FakePeerConnection.instances[0];
    const firstStream = { getTracks: () => [] } as unknown as MediaStream;
    act(() => {
      firstPc.ontrack?.({ streams: [firstStream], track: { readyState: "live" } } as unknown as RTCTrackEvent);
      firstPc.connectionState = "connected";
      firstPc.onconnectionstatechange?.();
      first.result.current.markVideoFrameReady(firstStream);
    });
    expect(first.result.current.status).toBe("connected");
    first.unmount();

    const replacement = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const stalledPc = FakePeerConnection.instances[1];
    act(() => {
      stalledPc.iceConnectionState = "connected";
      stalledPc.oniceconnectionstatechange?.();
      stalledPc.connectionState = "connecting";
      stalledPc.onconnectionstatechange?.();
    });
    await act(async () => vi.advanceTimersByTimeAsync(3_999));
    expect(api.requestStream).toHaveBeenCalledTimes(2);
    // ICE may go from connected to completed; this must not restart the stall deadline.
    act(() => {
      stalledPc.iceConnectionState = "completed";
      stalledPc.oniceconnectionstatechange?.();
    });
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stalledPc.connectionState).toBe("closed");
    expect(api.stopStream).toHaveBeenCalledWith("license-1", SECOND_STREAM_ID);
    expect(api.requestStream).toHaveBeenCalledTimes(3);
    const recoveredPc = FakePeerConnection.instances[2];
    const recoveredStream = { getTracks: () => [] } as unknown as MediaStream;
    act(() => {
      recoveredPc.ontrack?.({ streams: [recoveredStream], track: { readyState: "live" } } as unknown as RTCTrackEvent);
      recoveredPc.connectionState = "connected";
      recoveredPc.onconnectionstatechange?.();
      replacement.result.current.markVideoFrameReady(recoveredStream);
    });
    expect(replacement.result.current.status).toBe("connected");
    replacement.unmount();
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
      pc.iceConnectionState = "connected";
      pc.connectionState = "connecting";
      pc.oniceconnectionstatechange?.();
      pc.connectionState = "connected";
      pc.onconnectionstatechange?.();
    });
    await act(async () => vi.advanceTimersByTimeAsync(11_999));
    expect(api.requestStream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));

    expect(api.stopStream).toHaveBeenCalledWith("license-1", FIRST_STREAM_ID);
    expect(api.requestStream).toHaveBeenCalledTimes(2);
    expect(viewer.result.current.status).toBe("connecting");
    viewer.unmount();
  });

  it("preserves the transport-only contract of hidden heartbeat probes", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "stopStream").mockResolvedValue();
    const probe = { streamId: FIRST_STREAM_ID, iceServers: [] };
    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true, probe));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(api.sendStreamOffer).toHaveBeenCalledTimes(1);
    const pc = FakePeerConnection.instances[0];
    act(() => {
      pc.iceConnectionState = "connected";
      pc.connectionState = "connecting";
      pc.onconnectionstatechange?.();
    });
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(viewer.result.current.status).toBe("connecting");
    expect(api.stopStream).not.toHaveBeenCalled();
    act(() => {
      pc.connectionState = "connected";
      pc.onconnectionstatechange?.();
    });
    expect(viewer.result.current.status).toBe("connected");
    viewer.unmount();
  });

  it("keeps the full connection deadline while ICE is still checking", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "requestStream")
      .mockResolvedValueOnce({ streamId: FIRST_STREAM_ID, iceServers: [] })
      .mockResolvedValueOnce({ streamId: SECOND_STREAM_ID, iceServers: [] });
    vi.spyOn(api, "stopStream").mockResolvedValue();
    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const pc = FakePeerConnection.instances[0];
    act(() => {
      pc.iceConnectionState = "checking";
      pc.connectionState = "connecting";
      pc.onconnectionstatechange?.();
    });
    await act(async () => vi.advanceTimersByTimeAsync(11_999));
    expect(api.requestStream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(api.requestStream).toHaveBeenCalledTimes(2);
    viewer.unmount();
  });

  it("cancels the transport deadline when the viewer is stopped", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "requestStream").mockResolvedValue({ streamId: FIRST_STREAM_ID, iceServers: [] });
    vi.spyOn(api, "stopStream").mockResolvedValue();
    const viewer = renderHook(() => useStreamViewer("license-1", TARGET, true));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const pc = FakePeerConnection.instances[0];
    act(() => {
      pc.iceConnectionState = "connected";
      pc.connectionState = "connecting";
      pc.oniceconnectionstatechange?.();
    });
    viewer.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(api.requestStream).toHaveBeenCalledTimes(1);
    expect(api.stopStream).toHaveBeenCalledExactlyOnceWith("license-1", FIRST_STREAM_ID);
    expect(vi.getTimerCount()).toBe(0);
  });
});
