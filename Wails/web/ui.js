// FiveM NUI page (the in-game CEF browser overlay, loaded via fxmanifest.lua's ui_page) —
// this is the actual video SOURCE + WebRTC answer side for multistream/live spectate.
//
// The core trick (createGameView below) is a reverse-engineered FiveM NUI quirk, not an
// official/documented feature: a WebGL context created with specific parameters, fed a
// specific sequence of texParameterf calls on a placeholder texture, ends up having that
// texture populated with FXServer's own live game framebuffer instead of the placeholder
// pixel — no compiled native component, no external resource dependency needed. Confirmed
// working in a real prior project (source reviewed directly, not guessed) — ported close to
// verbatim since this exact incantation is an empirical discovery, not something to redesign.
// Everything else here (WebRTC signaling, NUI<->Lua glue) is written fresh for this project.
//
// Talks to stuff/client/webrtc.lua via:
//   - RegisterNUICallback('webrtc_event', ...) on the Lua side <- fetch('https://<resource>/webrtc_event')
//   - SendNUIMessage({type, data}) on the Lua side -> window 'message' events here

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // GameView: the WebGL hook that turns this NUI page's canvas into a live mirror
  // of the actual rendered game frame.
  // ---------------------------------------------------------------------------

  const vertexShaderSrc = `
    attribute vec2 a_position;
    attribute vec2 a_texcoord;
    varying vec2 textureCoordinate;
    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
      textureCoordinate = a_texcoord;
    }
  `;

  const fragmentShaderSrc = `
    varying highp vec2 textureCoordinate;
    uniform sampler2D external_texture;
    void main() {
      gl_FragColor = texture2D(external_texture, textureCoordinate);
    }
  `;

  function makeShader(gl, type, src) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    const infoLog = gl.getShaderInfoLog(shader);
    if (infoLog) console.error(infoLog);
    return shader;
  }

  function createTexture(gl) {
    const tex = gl.createTexture();
    const texPixels = new Uint8Array([0, 0, 255, 255]);

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, texPixels);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);

    // The magic hook sequence — this exact order is what makes FiveM's NUI compositor start
    // feeding the real game framebuffer into this texture. Do not "simplify" this sequence.
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    return tex;
  }

  function createBuffers(gl) {
    const vertexBuff = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuff);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const texBuff = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, texBuff);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

    return { vertexBuff, texBuff };
  }

  function createProgram(gl) {
    const vertexShader = makeShader(gl, gl.VERTEX_SHADER, vertexShaderSrc);
    const fragmentShader = makeShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSrc);

    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.useProgram(program);

    const vloc = gl.getAttribLocation(program, 'a_position');
    const tloc = gl.getAttribLocation(program, 'a_texcoord');

    return { program, vloc, tloc };
  }

  function createGameView(canvas) {
    const gl = canvas.getContext('webgl', {
      antialias: false,
      depth: false,
      stencil: false,
      alpha: false,
      desynchronized: true, // key parameter for the hook to work
      failIfMajorPerformanceCaveat: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('Failed to create WebGL context');

    let isSetup = false;
    let renderInterval = null;

    function setupWebGL() {
      if (isSetup) return;
      const tex = createTexture(gl);
      const { program, vloc, tloc } = createProgram(gl);
      const { vertexBuff, texBuff } = createBuffers(gl);

      gl.useProgram(program);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(gl.getUniformLocation(program, 'external_texture'), 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuff);
      gl.vertexAttribPointer(vloc, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(vloc);

      gl.bindBuffer(gl.ARRAY_BUFFER, texBuff);
      gl.vertexAttribPointer(tloc, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(tloc);

      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      isSetup = true;
    }

    function renderFrame() {
      if (!isSetup) setupWebGL();
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    setupWebGL();

    return {
      renderOnce: renderFrame,
      startContinuousRender(fps) {
        this.stopContinuousRender();
        renderInterval = setInterval(renderFrame, 1000 / (fps || 24));
      },
      stopContinuousRender() {
        if (renderInterval) {
          clearInterval(renderInterval);
          renderInterval = null;
        }
      },
      destroy() {
        this.stopContinuousRender();
        isSetup = false;
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Capture: lazily-started canvas + GameView + captureStream(), shared by every
  // concurrent viewer (one game, potentially many spectators).
  // ---------------------------------------------------------------------------

  const CAPTURE_FPS = 24;

  let captureCanvas = null;
  let gameView = null;
  let mediaStream = null;

  let capturingPromise = null;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Sets up the canvas + hook and waits for it to actually start receiving real game frames
   *  before handing back the MediaStream. The hook doesn't attach instantly — grabbing
   *  captureStream() immediately after creating the WebGL context produced a black frame in
   *  first-round real-world testing (the canvas defaults to opaque black until something is
   *  actually drawn to it, and the very first render tick can land before the hook is live). */
  async function ensureCapturing() {
    if (mediaStream) return mediaStream;
    if (capturingPromise) return capturingPromise;

    capturingPromise = (async () => {
      captureCanvas = document.createElement('canvas');
      captureCanvas.width = 1280;
      captureCanvas.height = 720;

      gameView = createGameView(captureCanvas);
      await sleep(500);

      gameView.startContinuousRender(CAPTURE_FPS);
      await sleep(150);

      const stream = captureCanvas.captureStream(CAPTURE_FPS);

      // Validate real content actually made it through — a canvas that's still solid black or
      // solid placeholder-blue produces a tiny/empty encoded blob. Doesn't block the stream
      // (still returns it either way), just makes a hook failure visible instead of silent.
      captureCanvas.toBlob(
        (blob) => {
          if (!blob || blob.size < 1000) {
            console.error('[Wails] GameView hook may not be capturing real game content — test blob size:', blob && blob.size);
          } else {
            console.log('[Wails] GameView hook capturing OK, test blob size:', blob.size);
          }
        },
        'image/webp',
        0.5
      );

      mediaStream = stream;
      capturingPromise = null;
      return stream;
    })();

    return capturingPromise;
  }

  function stopCapturingIfIdle() {
    if (activeConnections.size > 0) return;

    if (gameView) {
      gameView.destroy();
      gameView = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop());
      mediaStream = null;
    }
    if (captureCanvas) {
      captureCanvas.remove();
      captureCanvas = null;
    }
  }

  // ---------------------------------------------------------------------------
  // WebRTC: one RTCPeerConnection per streamId (one per active spectator). Connection config
  // and the bitrate/framerate encoding caps are carried over from the prior project's proven
  // settings (wails-pkg/ui/src/ScreenRecorder.ts) rather than re-derived.
  // ---------------------------------------------------------------------------

  const activeConnections = new Map(); // streamId -> RTCPeerConnection
  const streamIceServers = new Map(); // streamId -> RTCIceServer[]

  function log(...args) {
    console.log('[Wails]', ...args);
  }

  function sendToClientScript(eventType, data) {
    log('-> client script:', eventType, JSON.stringify(data).slice(0, 200));
    fetch(`https://${GetParentResourceName()}/webrtc_event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ eventType, data }),
    })
      .then((res) => log('<- client script ack for', eventType, ':', res.status))
      .catch((err) => console.error('[Wails] Failed to send webrtc_event to client script:', err));
  }

  function createPeerConnection(streamId, iceServers) {
    const stunServers = [
      {
        urls: [
          'stun:stun1.l.google.com:19302',
          'stun:stun2.l.google.com:19302',
          'stun:stun.cloudflare.com:3478',
          'stun:openrelay.metered.ca:80',
        ],
      },
    ];
    const finalIceServers = iceServers && iceServers.length ? [...stunServers, ...iceServers] : stunServers;
    log('Creating RTCPeerConnection for', streamId, 'with ice servers:', JSON.stringify(finalIceServers));

    const pc = new RTCPeerConnection({
      iceServers: finalIceServers,
      iceTransportPolicy: 'all',
      iceCandidatePoolSize: 10,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        log('local ICE candidate for', streamId, ':', event.candidate.candidate);
        sendToClientScript('ice_candidate', { candidate: event.candidate.toJSON(), streamId });
      } else {
        log('ICE gathering complete for', streamId);
      }
    };

    pc.oniceconnectionstatechange = () => log('ICE connection state for', streamId, '->', pc.iceConnectionState);
    pc.onsignalingstatechange = () => log('signaling state for', streamId, '->', pc.signalingState);

    pc.onconnectionstatechange = () => {
      log('connection state for', streamId, '->', pc.connectionState);
      if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
        stopStream(streamId, `connection_${pc.connectionState}`);
      }
    };

    return pc;
  }

  /** Carries over ScreenRecorder.ts's bandwidth caps on the outgoing sender — not the cause of
   *  the "no video" issue (that's negotiation, not bitrate), kept for parity with the proven
   *  config since there's no reason to diverge. */
  function addVideoTrack(pc, stream) {
    const videoTracks = stream.getVideoTracks();
    if (videoTracks.length === 0) {
      log('No video tracks available on capture stream');
      return false;
    }

    const track = videoTracks[0].clone();
    log('Adding video track:', track.id, 'readyState:', track.readyState, 'enabled:', track.enabled);
    const sender = pc.addTrack(track, stream);

    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
    params.encodings[0].maxBitrate = 2500000;
    params.encodings[0].maxFramerate = Math.min(CAPTURE_FPS, 20);
    params.encodings[0].scaleResolutionDownBy = 1.0;
    sender.setParameters(params).catch((err) => console.warn('[Wails] setParameters failed:', err));

    return true;
  }

  async function handleStartStream(streamId, iceServers) {
    if (iceServers && iceServers.length) streamIceServers.set(streamId, iceServers);
    log('start_stream for', streamId, '- warming up capture');
    await ensureCapturing();
    sendToClientScript('stream_started', { streamId });
  }

  async function handleOffer(offer, streamId) {
    log('webrtc_offer received for', streamId, 'sdp type:', offer && offer.type);
    try {
      const stream = await ensureCapturing();
      log('capture ready, video tracks on stream:', stream.getVideoTracks().length);

      const pc = createPeerConnection(streamId, streamIceServers.get(streamId));
      if (!addVideoTrack(pc, stream)) throw new Error('No video track available from capture');
      activeConnections.set(streamId, pc);

      await pc.setRemoteDescription(offer);
      log('remote description (offer) set for', streamId);

      const answer = await pc.createAnswer({ offerToReceiveVideo: false, offerToReceiveAudio: false });
      await pc.setLocalDescription(answer);
      log('local description (answer) set for', streamId);

      sendToClientScript('answer', { answer: { type: answer.type, sdp: answer.sdp }, streamId });
    } catch (err) {
      console.error('[Wails] Failed to handle WebRTC offer:', err);
      stopStream(streamId, 'offer_failed');
    }
  }

  async function handleIceCandidate(candidate, streamId) {
    const pc = activeConnections.get(streamId);
    if (!pc) {
      log('Got ICE candidate for unknown stream', streamId, '- ignoring');
      return;
    }
    try {
      await pc.addIceCandidate(candidate);
      log('remote ICE candidate added for', streamId);
    } catch (err) {
      console.warn('[Wails] Failed to add ICE candidate:', err);
    }
  }

  function stopStream(streamId, reason) {
    log('stopping stream', streamId, 'reason:', reason);
    const pc = activeConnections.get(streamId);
    if (pc) {
      pc.getSenders().forEach((sender) => sender.track && sender.track.stop());
      pc.close();
      activeConnections.delete(streamId);
    }
    streamIceServers.delete(streamId);
    sendToClientScript('stream_stopped', { streamId, reason: reason || 'stopped' });
    stopCapturingIfIdle();
  }

  // ---------------------------------------------------------------------------
  // NUI message dispatch (Lua -> here, via SendNUIMessage in stuff/client/webrtc.lua)
  // ---------------------------------------------------------------------------

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || !message.type) return;
    const data = message.data || {};

    switch (message.type) {
      case 'start_stream':
        handleStartStream(data.streamId, data.iceServers);
        break;
      case 'webrtc_offer':
        handleOffer(data.offer, data.streamId);
        break;
      case 'webrtc_ice_candidate':
        handleIceCandidate(data.candidate, data.streamId);
        break;
      case 'stop_stream':
        stopStream(data.streamId, 'requested');
        break;
      default:
        break;
    }
  });
})();
