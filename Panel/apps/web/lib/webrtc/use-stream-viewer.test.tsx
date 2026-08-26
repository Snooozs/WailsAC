import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "@/lib/api/client";
import * as liveChannel from "@/lib/use-live-channel";
import { useStreamViewer } from "./use-stream-viewer";

const TARGET = {
  playerId: 17,
  playerLicense: "license:test-player",
  connectionEpoch: 42,
  resourceBootId: "a".repeat(64),
};
const STREAM_ID = "11111111-1111-4111-8111-111111111111";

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
  addedCandidates: RTCIceCandidateInit[] = [];

  constructor() {
    FakePeerConnection.instances.push(this);
  }

  addTransceiver() {}

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: "offer", sdp: "browser-offer" };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description as RTCSessionDescription;
    this.onicecandidate?.({
      candidate: {
        candidate: "candidate:browser",
        toJSON: () => ({ candidate: "candidate:browser", sdpMid: "0", sdpMLineIndex: 0 }),
      },
    } as RTCPeerConnectionIceEvent);
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = description as RTCSessionDescription;
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    this.addedCandidates.push(candidate);
  }

  close() {
    this.connectionState = "closed";
  }
}

describe("useStreamViewer signaling", () => {
  beforeEach(() => {
    FakePeerConnection.instances = [];
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(liveChannel, "waitForLiveChannelConnected").mockResolvedValue();
    vi.spyOn(api, "requestStream").mockResolvedValue({ streamId: STREAM_ID, iceServers: [] });
    vi.spyOn(api, "sendStreamIceCandidate").mockResolvedValue();
    vi.spyOn(api, "stopStream").mockResolvedValue();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("waits for the return channel and publishes the offer before local ICE", async () => {
    let publishOffer: (() => void) | undefined;
    vi.spyOn(api, "sendStreamOffer").mockReturnValue(new Promise<void>((resolve) => {
      publishOffer = resolve;
    }));

    const { unmount } = renderHook(() => useStreamViewer("license-1", TARGET, true));

    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(1));
    expect(liveChannel.waitForLiveChannelConnected).toHaveBeenCalledWith(
      "license-1",
      expect.any(AbortSignal)
    );
    expect(api.requestStream).toHaveBeenCalledTimes(1);
    expect(vi.mocked(liveChannel.waitForLiveChannelConnected).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(api.requestStream).mock.invocationCallOrder[0]);
    expect(api.sendStreamIceCandidate).not.toHaveBeenCalled();

    publishOffer?.();
    await waitFor(() => expect(api.sendStreamIceCandidate).toHaveBeenCalledWith(
      "license-1",
      STREAM_ID,
      expect.objectContaining({ candidate: "candidate:browser" })
    ));
    unmount();
  });

  it("keeps remote ICE until the matching answer has been installed", async () => {
    vi.spyOn(api, "sendStreamOffer").mockResolvedValue();
    const { unmount } = renderHook(() => useStreamViewer("license-1", TARGET, true));

    await waitFor(() => expect(api.sendStreamOffer).toHaveBeenCalledTimes(1));
    const pc = FakePeerConnection.instances[0];
    const remoteCandidate = { candidate: "candidate:fivem", sdpMid: "0", sdpMLineIndex: 0 };

    act(() => {
      liveChannel.webrtcEvents.dispatchEvent(new CustomEvent("webrtc:ice_candidate", {
        detail: { data: { streamId: STREAM_ID, candidate: remoteCandidate } },
      }));
    });
    expect(pc.addedCandidates).toEqual([]);

    act(() => {
      liveChannel.webrtcEvents.dispatchEvent(new CustomEvent("webrtc:answer", {
        detail: { data: { streamId: STREAM_ID, answer: { type: "answer", sdp: "fivem-answer" } } },
      }));
    });
    await waitFor(() => expect(pc.addedCandidates).toEqual([remoteCandidate]));
    expect(pc.remoteDescription).toEqual({ type: "answer", sdp: "fivem-answer" });
    unmount();
  });
});
