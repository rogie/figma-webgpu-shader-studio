import assert from "node:assert/strict";
import test from "node:test";
import { ShaderHost } from "./host.js";

function makeHost() {
  const host = new ShaderHost({
    addEventListener() {},
    removeEventListener() {},
  });
  host.ready = true;
  host.renderFn = () => {};
  return host;
}

test("export host can raise the dimension cap and lock 1x output", () => {
  const host = new ShaderHost(
    {
      addEventListener() {},
      removeEventListener() {},
    },
    {
      maxDimension: 4096,
      previewPixelRatioMode: "1x",
    }
  );
  assert.equal(host.maxDimension, 4096);
  assert.equal(host.previewPixelRatioMode, "1x");
});

test("host frame.audio is present and zeroed by default", () => {
  const host = makeHost();
  assert.equal(host.frame.audio.volume, 0);
  assert.deepEqual(host.frame.audio.bands, { bass: 0, mid: 0, treble: 0 });
  assert.equal(host.frame.audio.frequency.length, 64);
  assert.equal(host.frame.audio.playing, false);
  host.supportsAudio = false;
  host.writeExportAudio(
    { volume: 1, bands: { bass: 1, mid: 1, treble: 1 }, frequency: new Float32Array(64).fill(1) },
    { time: 12, playing: true },
  );
  assert.equal(host.frame.audio.volume, 0);
  assert.equal(host.frame.audio.playing, false);
});

test("clearAudio detaches the bus and zeros the live frame", () => {
  const host = makeHost();
  host.supportsAudio = true;
  host.frame.audio.volume = 0.8;
  host.frame.audio.playing = true;
  let cleared = 0;
  host.setAudioBus({
    clear() {
      cleared += 1;
    },
    tick(frame) {
      frame.volume = 1;
      frame.playing = true;
    },
  });
  host.frame.audio.volume = 0.8;
  host.frame.audio.playing = true;
  host.clearAudio();
  assert.equal(cleared, 1);
  assert.equal(host.frame.audio.volume, 0);
  assert.equal(host.frame.audio.playing, false);
});

test("compositionExportVideo prefers a file-backed composition fill", () => {
  const host = makeHost();
  const video = {
    src: "https://cdn.example.com/clip.mp4",
    currentSrc: "https://cdn.example.com/clip.mp4",
  };
  host.video = {
    src: "https://cdn.example.com/legacy.mp4",
    currentSrc: "https://cdn.example.com/legacy.mp4",
  };
  host.compositionLayers = [
    {
      role: "fill",
      enabled: true,
      sourceType: "image",
      source: { width: 8, height: 8 },
    },
    {
      role: "fill",
      enabled: true,
      sourceType: "video",
      source: video,
    },
  ];
  assert.equal(host.compositionExportVideo(), video);
});

test("compositionExportVideo ignores webcam fills and falls back to host.video", () => {
  const host = makeHost();
  host.video = {
    src: "https://cdn.example.com/legacy.mp4",
    currentSrc: "https://cdn.example.com/legacy.mp4",
  };
  host.compositionLayers = [
    {
      role: "fill",
      enabled: true,
      sourceType: "webcam",
      source: { srcObject: {}, src: "", currentSrc: "" },
    },
  ];
  assert.equal(host.compositionExportVideo(), host.video);
});

test("play schedules RAF even when animation source inference is false", () => {
  const originalRaf = globalThis.requestAnimationFrame;
  let rafCalls = 0;
  globalThis.requestAnimationFrame = () => {
    rafCalls += 1;
    return rafCalls;
  };
  try {
    const host = makeHost();
    host.start();
    assert.equal(host.running, true);
    assert.equal(rafCalls, 1);
    assert.equal(host.rafId, 1);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
  }
});

test("user pause keeps the current frame time", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    let redraws = 0;
    host.redraw = () => {
      redraws += 1;
    };
    host.frame.time = 1500;
    host.frame.deltaTime = 16;
    host.frame.frame = 90;
    host.running = true;
    host.rafId = 7;

    host.pause();

    assert.equal(host.running, false);
    assert.equal(host.rafId, 0);
    assert.equal(host.frame.time, 1500);
    assert.equal(host.frame.deltaTime, 16);
    assert.equal(host.frame.frame, 90);
    assert.equal(redraws, 0);
  } finally {
    raf.restore();
  }
});

test("stop resets the frame clock and redraws", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    let redraws = 0;
    host.redraw = () => {
      redraws += 1;
    };
    host.frame.time = 1500;
    host.frame.deltaTime = 16;
    host.frame.frame = 90;
    host.running = true;
    host.rafId = 7;

    host.stop();

    assert.equal(host.running, false);
    assert.equal(host.rafId, 0);
    assert.equal(host.frame.time, 0);
    assert.equal(host.frame.deltaTime, 0);
    assert.equal(host.frame.frame, 0);
    assert.equal(redraws, 1);
  } finally {
    raf.restore();
  }
});

test("seek jumps the frame clock and redraws when paused", () => {
  const originalNow = performance.now;
  try {
    const host = makeHost();
    let redraws = 0;
    host.redraw = () => {
      redraws += 1;
    };
    const now = 10_000;
    performance.now = () => now;

    host.seek(2500);

    assert.equal(host.frame.time, 2500);
    assert.equal(host.frame.deltaTime, 0);
    assert.equal(host.startTime, now - 2500);
    assert.equal(host.lastTime, now);
    assert.equal(redraws, 1);
  } finally {
    performance.now = originalNow;
  }
});

test("seek continues playback from the new time without redrawing", () => {
  const originalNow = performance.now;
  try {
    const host = makeHost();
    let redraws = 0;
    host.redraw = () => {
      redraws += 1;
    };
    host.running = true;
    const now = 10_000;
    performance.now = () => now;

    host.seek(500);

    assert.equal(host.running, true);
    assert.equal(host.frame.time, 500);
    assert.equal(host.startTime, now - 500);
    assert.equal(redraws, 0);
  } finally {
    performance.now = originalNow;
  }
});

test("seek clamps negative time to zero", () => {
  const host = makeHost();
  host.redraw = () => {};
  host.seek(-100);
  assert.equal(host.frame.time, 0);
});

test("seek skips redraw when the clock is already at that time", () => {
  const host = makeHost();
  let redraws = 0;
  host.redraw = () => {
    redraws += 1;
  };
  host.seek(2500);
  host.seek(2500);
  assert.equal(redraws, 1);
});

test("seek can present the latest time on the next animation frame", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    let redraws = 0;
    host.redraw = () => {
      redraws += 1;
    };

    host.seek(100, { present: "frame" });
    host.seek(250, { present: "frame" });
    assert.equal(host.frame.time, 250);
    assert.equal(redraws, 0);

    raf.flush();
    assert.equal(redraws, 1);
    assert.equal(host.frame.time, 250);
  } finally {
    raf.restore();
  }
});

test("seek synchronizes video fills and redraws after the sought frame decodes", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    let redraws = 0;
    let onSeeked = null;
    const video = {
      currentTime: 0,
      duration: 4,
      addEventListener(type, listener) {
        if (type === "seeked") onSeeked = listener;
      },
      removeEventListener() {},
    };
    host.compositionLayers = [
      {
        role: "fill",
        enabled: true,
        sourceType: "video",
        source: video,
      },
    ];
    host.redraw = () => {
      redraws += 1;
    };

    host.seek(5500, { present: "frame" });
    assert.equal(video.currentTime, 1.5);
    raf.flush();
    assert.equal(redraws, 1);

    onSeeked();
    raf.flush();
    assert.equal(redraws, 2);
  } finally {
    raf.restore();
  }
});

test("play after pause continues from the paused time", () => {
  const raf = stubAnimationFrame();
  const originalNow = performance.now;
  try {
    const host = makeHost();
    host.frame.time = 1500;
    host.running = true;
    host.rafId = 7;
    host.pause();

    const now = 10_000;
    performance.now = () => now;
    host.play();

    assert.equal(host.running, true);
    assert.equal(host.startTime, now - 1500);
  } finally {
    performance.now = originalNow;
    raf.restore();
  }
});

test("internal stop keeps the current frame time", () => {
  const host = makeHost();
  let redraws = 0;
  host.redraw = () => {
    redraws += 1;
  };
  host.frame.time = 1500;
  host.frame.frame = 90;

  host.stop({ resetTime: false });

  assert.equal(host.frame.time, 1500);
  assert.equal(host.frame.frame, 90);
  assert.equal(redraws, 0);
});

test("video playback follows the shader play state", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    let plays = 0;
    let pauses = 0;
    host.video = {
      play() {
        plays += 1;
      },
      pause() {
        pauses += 1;
      },
      requestVideoFrameCallback() {
        return 1;
      },
      cancelVideoFrameCallback() {},
    };

    host.play();
    assert.equal(plays, 1);
    assert.equal(pauses, 0);

    host.pause();
    assert.equal(pauses, 1);
  } finally {
    raf.restore();
  }
});

test("reactivating a paused host waits for play before resuming video", () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const raf = stubAnimationFrame();
  globalThis.setInterval = () => 42;
  globalThis.clearInterval = () => {};
  try {
    const host = makeHost();
    let plays = 0;
    let pauses = 0;
    host.active = false;
    host.video = {
      play() {
        plays += 1;
      },
      pause() {
        pauses += 1;
      },
    };

    host.setActive(true);

    assert.equal(plays, 0);
    assert.equal(pauses, 0);
    assert.equal(host._videoPollId, 0);

    host.start();
    assert.equal(plays, 1);
    assert.equal(host._videoPollId, 42);
  } finally {
    raf.restore();
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

test("decoded video frames redraw only while playback is running", () => {
  const host = makeHost();
  let videoFrameCallback = null;
  let callbackId = 0;
  const video = {
    requestVideoFrameCallback(callback) {
      videoFrameCallback = callback;
      callbackId += 1;
      return callbackId;
    },
  };
  host.video = video;
  let redraws = 0;
  host.redraw = () => {
    redraws += 1;
  };

  host._watchVideoFrames();
  videoFrameCallback();
  assert.equal(host._videoFrameDirty, false);
  assert.equal(redraws, 0);

  host.running = true;
  host._watchVideoFrames();
  videoFrameCallback();
  assert.equal(redraws, 1);
});

test("video polling redraws only while playback is running", () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  let poll = null;
  let cleared = 0;
  globalThis.setInterval = (callback) => {
    poll = callback;
    return 42;
  };
  globalThis.clearInterval = (id) => {
    cleared = id;
  };
  try {
    const host = makeHost();
    host.video = { currentTime: 0 };
    let redraws = 0;
    host.redraw = () => {
      redraws += 1;
    };

    host._watchVideoFrames();
    poll();
    assert.equal(redraws, 0);

    host.running = true;
    host._lastVideoTime = 0;
    poll();
    assert.equal(redraws, 0);

    host.video.currentTime = 0.1;
    poll();
    assert.equal(redraws, 1);

    host._cancelVideoFrameCallback();
    assert.equal(cleared, 42);
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

test("replacing an input resets temporal shader state at the same size", () => {
  const host = makeHost();
  let destroyed = 0;
  let setupCalls = 0;
  let redraws = 0;
  host.context = { getCurrentTexture: () => ({}) };
  host.device = {};
  host.frame.state = {
    resources: [
      {
        destroy() {
          destroyed += 1;
        },
      },
      {
        destroy() {
          destroyed += 1;
        },
      },
    ],
  };
  host.setupFn = () => {
    setupCalls += 1;
  };
  host.frame.time = 100;
  host.frame.deltaTime = 16;
  host.frame.frame = 6;
  host.redraw = () => {
    redraws += 1;
  };

  host._rebindAfterInputChange(false, { resetState: true });

  assert.equal(destroyed, 2);
  assert.equal(setupCalls, 1);
  assert.equal(redraws, 1);
  assert.equal(host.frame.time, 0);
  assert.equal(host.frame.deltaTime, 0);
  assert.equal(host.frame.frame, 0);
});

test("resetShaderState can clear validation history without presenting", () => {
  const host = makeHost();
  host.context = { getCurrentTexture: () => ({}) };
  host.device = {};
  host.frame.state = { old: true };
  host.frame.time = 100;
  host.frame.deltaTime = 16;
  host.frame.frame = 6;
  host.frame.audio.volume = 1;
  host.frame.audio.playing = true;
  let setupCalls = 0;
  let presents = 0;
  host.setupFn = () => {
    setupCalls += 1;
  };
  host._present = () => {
    presents += 1;
  };

  assert.equal(host.resetShaderState({ present: false }), true);
  assert.equal(setupCalls, 1);
  assert.equal(presents, 0);
  assert.equal(host.frame.time, 0);
  assert.equal(host.frame.deltaTime, 0);
  assert.equal(host.frame.frame, 0);
  assert.equal(host.frame.audio.volume, 0);
  assert.equal(host.frame.audio.playing, false);
});

test("teardown preserves host textures cached in shader state", () => {
  const host = makeHost();
  let inputDestroyed = 0;
  let outputDestroyed = 0;
  let ownedDestroyed = 0;
  const input = {
    destroy() {
      inputDestroyed += 1;
    },
  };
  const output = {
    destroy() {
      outputDestroyed += 1;
    },
  };
  const owned = {
    destroy() {
      ownedDestroyed += 1;
    },
  };
  host.inputTexture = input;
  host.frame.input = input;
  host.frame.output = output;
  host.frame.state = {
    bindGroupInput: input,
    cachedOutput: output,
    ownedResources: [owned, owned],
  };

  host._teardownState();

  assert.equal(inputDestroyed, 0);
  assert.equal(outputDestroyed, 0);
  assert.equal(ownedDestroyed, 1);
  assert.deepEqual(host.frame.state, {});
});

test("updating image contents preserves input texture identity and state", () => {
  const host = makeHost();
  const texture = { width: 320, height: 180 };
  const state = { history: true };
  let copy = null;
  host.inputTexture = texture;
  host.frame.input = texture;
  host.frame.state = state;
  host.device = {
    queue: {
      copyExternalImageToTexture(source, destination, size) {
        copy = { source, destination, size };
      },
    },
  };
  const source = {};

  assert.equal(host.updateImageInput(source), true);
  assert.equal(host.frame.input, texture);
  assert.equal(host.frame.state, state);
  assert.deepEqual(copy.size, [320, 180]);
});

test("play advances time uniforms on every animation frame", () => {
  const originalRaf = globalThis.requestAnimationFrame;
  const callbacks = [];
  globalThis.requestAnimationFrame = (callback) => {
    callbacks.push(callback);
    return callbacks.length;
  };
  try {
    const host = makeHost();
    const presentedTimes = [];
    host._present = () => {
      presentedTimes.push(host.frame.time);
    };

    host.start();
    const t0 = host.startTime;
    callbacks[0](t0 + 50);

    assert.ok(Math.abs(host.frame.time - 50) < 1e-6);
    assert.equal(host.frame.frame, 1);
    assert.equal(presentedTimes.length, 1);
    assert.ok(Math.abs(presentedTimes[0] - 50) < 1e-6);
    assert.equal(callbacks.length, 2);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
  }
});

function makeMouseHost() {
  const host = makeHost();
  host.usesMouse = true;
  host.running = true;
  host.frame.time = 321;
  host.canvas.width = 200;
  host.canvas.height = 100;
  host.canvas.getBoundingClientRect = () => ({
    left: 10,
    top: 20,
    width: 100,
    height: 50,
  });
  return host;
}

function stubAnimationFrame() {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  const pending = new Map();
  let nextId = 0;
  globalThis.requestAnimationFrame = (callback) => {
    nextId += 1;
    pending.set(nextId, callback);
    return nextId;
  };
  globalThis.cancelAnimationFrame = (id) => {
    pending.delete(id);
  };
  return {
    flush() {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback(0);
    },
    restore() {
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancel;
    },
  };
}

test("mouse uniforms update only while playback is running", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeMouseHost();
    let redraws = 0;
    host.redraw = () => {
      redraws += 1;
    };

    host.running = false;
    host._onMouse({ clientX: 60, clientY: 45 });
    assert.deepEqual(host.frame.mousePosition, { x: 0, y: 0, down: false });
    assert.equal(host.frame.time, 321);
    assert.equal(redraws, 0);

    host._onMouseLeave();
    raf.flush();
    assert.deepEqual(host.frame.mousePosition, { x: 0, y: 0, down: false });
    assert.equal(host.frame.time, 321);
    assert.equal(redraws, 0);

    host.running = true;
    host.usesMouse = false;
    host._onMouse({ clientX: 60, clientY: 45, buttons: 1 });
    assert.deepEqual(host.frame.mousePosition, { x: 0, y: 0, down: false });
    host.usesMouse = true;
    host.rafId = 1;
    host._onMouse({ clientX: 35, clientY: 30 });
    assert.deepEqual(host.frame.mousePosition, { x: 50, y: 20, down: false });
    assert.equal(redraws, 0);
  } finally {
    raf.restore();
  }
});

test("moving between canvas and overlay handles keeps mousePosition", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeMouseHost();
    host.redraw = () => {};

    // Leaving the canvas for a control handle: the overlay move wins.
    host._onMouseLeave();
    host._onMouse({ clientX: 60, clientY: 45 });
    raf.flush();
    assert.deepEqual(host.frame.mousePosition, { x: 100, y: 50, down: false });

    // Leaving the preview entirely still clears the position.
    host._onMouseLeave();
    raf.flush();
    assert.deepEqual(host.frame.mousePosition, { x: 0, y: 0, down: false });
  } finally {
    raf.restore();
  }
});

test("mousePosition uses output pixels while supersampled", () => {
  const host = makeMouseHost();
  host.canvas.width = 400;
  host.canvas.height = 200;
  host.frame.renderScale = 2;
  host.redraw = () => {};

  host._onMouse({ clientX: 60, clientY: 45 });

  assert.deepEqual(host.frame.mousePosition, { x: 200, y: 100, down: false });
});

test("primary button is held only while the pointer is inside the preview", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeMouseHost();
    const frames = [];
    host.redraw = () => frames.push(host.frame.mousePosition);
    const press = { isPrimary: true, pointerId: 1, button: 0, clientX: 60, clientY: 45 };
    host._onMouseDown({ ...press, button: 2 });
    assert.equal(frames.length, 0);

    host._onMouseDown(press);
    assert.deepEqual(frames.at(-1), { x: 100, y: 50, down: true });
    host._onMouseRelease({ type: "pointerup", pointerId: 2 });
    assert.equal(host.frame.mousePosition.down, true);

    const move = { ...press, type: "pointermove", buttons: 1, clientX: 85, clientY: 35 };
    host._onMouse(move);
    assert.deepEqual(frames.at(-1), { x: 150, y: 30, down: true });
    host._onMouseLeave(press);
    raf.flush();
    assert.deepEqual(frames.at(-1), { x: 0, y: 0, down: false });
    host._onMouse({ ...move, clientX: 125 });
    raf.flush();
    assert.deepEqual(frames.at(-1), { x: 0, y: 0, down: false });
    host._onMouse(move);
    assert.deepEqual(frames.at(-1), { x: 150, y: 30, down: true });
    host._onMouseRelease({ ...move, type: "pointerup", buttons: 0 });
    assert.deepEqual(frames.at(-1), { x: 150, y: 30, down: false });
    host._onMouse({ ...move, clientX: 60, clientY: 45, buttons: 0 });
    assert.deepEqual(frames.at(-1), { x: 100, y: 50, down: false });
    assert.equal(host.frame.time, 321);
  } finally {
    raf.restore();
  }
});

test("pointer interruptions and a move without the primary button clear the hold", () => {
  const host = makeMouseHost();
  host.redraw = () => {};
  const press = { isPrimary: true, pointerId: 1, button: 0, clientX: 60, clientY: 45 };
  const interruptions = [
    { type: "pointercancel", pointerId: 1 },
    { type: "lostpointercapture", pointerId: 1 },
    { type: "blur" },
  ];
  for (const event of interruptions) {
    host._onMouseDown(press);
    assert.deepEqual(host.frame.mousePosition, { x: 100, y: 50, down: true });
    host._onMouseRelease(event);
    assert.deepEqual(host.frame.mousePosition, { x: 100, y: 50, down: false });
  }
  host._onMouseDown(press);
  host._onMouse({ ...press, type: "pointermove", buttons: 0 });
  assert.equal(host.frame.mousePosition.down, false);
  host._onMouseRelease({ ...press, type: "pointerup", buttons: 0 });
  assert.deepEqual(host.frame.mousePosition, { x: 100, y: 50, down: false });
});

test("setPointerSurface tracks the overlay and detaches on destroy", () => {
  const raf = stubAnimationFrame();
  const listeners = [];
  const surface = {
    addEventListener: (type, handler) => listeners.push([type, handler]),
    removeEventListener: (type, handler) => {
      const index = listeners.findIndex(
        ([listenerType, listenerHandler]) =>
          listenerType === type && listenerHandler === handler
      );
      if (index >= 0) listeners.splice(index, 1);
    },
  };
  try {
    const host = makeMouseHost();
    host.redraw = () => {};
    host.setPointerSurface(surface);
    assert.deepEqual(
      listeners.map(([type]) => type),
      ["pointermove", "pointerleave", "pointerdown"]
    );

    // Repeat calls must not stack duplicate listeners.
    host.setPointerSurface(surface);
    assert.equal(listeners.length, 3);

    const move = listeners.find(([type]) => type === "pointermove")[1];
    move({ clientX: 60, clientY: 45 });
    assert.deepEqual(host.frame.mousePosition, { x: 100, y: 50, down: false });

    host.setPointerSurface(null);
    assert.equal(listeners.length, 0);
  } finally {
    raf.restore();
  }
});

test("animated shaders schedule RAF and pause while inactive", () => {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  let rafCalls = 0;
  let cancelled = 0;
  globalThis.requestAnimationFrame = () => {
    rafCalls += 1;
    return rafCalls;
  };
  globalThis.cancelAnimationFrame = (id) => {
    cancelled = id;
  };
  try {
    const host = makeHost();
    host.isAnimated = true;
    host.start();

    assert.equal(rafCalls, 1);
    assert.equal(host.rafId, 1);

    host.setActive(false);
    assert.equal(cancelled, 1);
    assert.equal(host.rafId, 0);
    assert.equal(host.running, true);

    host.setActive(true);
    assert.equal(rafCalls, 2);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancel;
  }
});

test("start restarts RAF when marked running but the loop stopped", () => {
  const originalRaf = globalThis.requestAnimationFrame;
  let rafCalls = 0;
  globalThis.requestAnimationFrame = () => {
    rafCalls += 1;
    return rafCalls;
  };
  try {
    const host = makeHost();
    host.isAnimated = true;
    host.running = true;
    host.rafId = 0;

    host.start();
    assert.equal(rafCalls, 1);
    assert.equal(host.rafId, 1);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
  }
});

test("thumbnail capture resumes play when a newer module left the host stopped", async () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    host.canvas.width = 4;
    host.canvas.height = 4;
    host.renderFn = () => {};
    host._present = () => null;
    host.start();
    assert.equal(host.running, true);

    const originalPause = host.pause.bind(host);
    host.pause = () => {
      originalPause();
      // Simulate compile overlapping the capture: generation advances and the
      // new module's start() has not run yet.
      host._playbackGeneration += 1;
    };

    await host.captureThumbnailBlob({
      shouldResume: () => true,
    });
    assert.equal(host.running, true);
    assert.ok(host.rafId);
  } finally {
    raf.restore();
  }
});

test("thumbnail capture does not resume when play preference is off", async () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    host.canvas.width = 4;
    host.canvas.height = 4;
    host.renderFn = () => {};
    host._present = () => null;
    host.start();

    await host.captureThumbnailBlob({
      shouldResume: () => false,
    });
    assert.equal(host.running, false);
    assert.equal(host.rafId, 0);
  } finally {
    raf.restore();
  }
});

test("setSize defers canvas resize while a capture is in progress", async () => {
  const host = makeHost();
  host.canvas.width = 8;
  host.canvas.height = 8;

  host._beginCapture();
  const changed = host.setSize(16, 16);
  assert.equal(changed, false);
  assert.equal(host.canvas.width, 8);
  assert.equal(host.canvas.height, 8);

  host._endCapture();
  assert.equal(host.canvas.width, 16);
  assert.equal(host.canvas.height, 16);
});

test("native fill sizing is not clamped by the editor 2048 cap", () => {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { devicePixelRatio: 2 },
  });
  try {
    const host = new ShaderHost(
      {
        addEventListener() {},
        removeEventListener() {},
        style: { width: "", height: "" },
      },
      { previewPixelRatioMode: "native", maxDimension: 8192 }
    );
    const size = host.setFillSize(1280, 800);
    assert.equal(host.logicalOutputSize.width, 2560);
    assert.equal(host.logicalOutputSize.height, 1600);
    assert.equal(size, true);
  } finally {
    if (previousWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = previousWindow;
    }
  }
});

test("native preview pixel ratio uses the display instead of 1x/2x", () => {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { devicePixelRatio: 3 },
  });
  try {
    const host = new ShaderHost(
      {
        addEventListener() {},
        removeEventListener() {},
      },
      { previewPixelRatioMode: "native" }
    );
    host.ready = true;
    assert.equal(host.previewPixelRatioMode, "native");
    assert.equal(host._previewPixelRatio(), 3);
    host.setPreviewPixelRatioMode("1x");
    assert.equal(host.previewPixelRatioMode, "1x");
    assert.equal(host._previewPixelRatio(), 1);
    host.setPreviewPixelRatioMode("native");
    assert.equal(host.previewPixelRatioMode, "native");
    assert.equal(host._previewPixelRatio(), 3);
  } finally {
    if (previousWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = previousWindow;
    }
  }
});

test("preview pixel ratio changes resize fill previews", () => {
  const host = makeHost();
  host.ready = true;
  host.isFill = true;
  host.stageCssSize = { width: 800, height: 600 };
  let resized = null;
  host.resizeFill = (width, height) => {
    resized = { width, height };
    return true;
  };

  assert.equal(host.setPreviewPixelRatioMode("1x"), true);
  assert.equal(host.previewPixelRatioMode, "1x");
  assert.deepEqual(resized, { width: 800, height: 600 });
  assert.equal(host.setPreviewPixelRatioMode("1x"), false);
});

test("supported shaders supersample after zoom settles without replacing input", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  let resize = null;
  globalThis.setTimeout = (callback) => {
    resize = callback;
    return 7;
  };
  globalThis.clearTimeout = () => {};
  try {
    const host = makeHost();
    host.canvas.width = 1000;
    host.canvas.height = 500;
    host.canvas.style = {
      values: {},
      removeProperty(name) {
        delete this.values[name];
      },
      set width(value) {
        this.values.width = value;
      },
      set height(value) {
        this.values.height = value;
      },
    };
    host.canvas.dataset = {};
    host.logicalOutputSize = { width: 1000, height: 500 };
    host.supportsRenderScale = true;
    host.device = { limits: { maxTextureDimension2D: 8192 } };
    const input = {};
    host.inputTexture = input;
    host.frame.input = input;
    let resets = 0;
    host.resetShaderState = () => {
      resets += 1;
    };

    host.setPreviewZoom(2);
    assert.equal(host.canvas.width, 1000);
    resize();

    assert.equal(host.canvas.width, 2000);
    assert.equal(host.canvas.height, 1000);
    assert.equal(host.canvas.style.values.width, "1000px");
    assert.equal(host.canvas.style.values.height, "500px");
    assert.equal(host.frame.renderScale, 2);
    assert.equal(host.canvas.dataset.renderScale, "2");
    assert.equal(host.frame.input, input);
    assert.equal(resets, 1);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("playback disables supersampling and stop restores it", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    host.canvas.width = 1000;
    host.canvas.height = 500;
    host.canvas.style = { removeProperty() {} };
    host.canvas.dataset = {};
    host.logicalOutputSize = { width: 1000, height: 500 };
    host.supportsRenderScale = true;
    host.previewZoom = 2;
    host.device = { limits: { maxTextureDimension2D: 8192 } };
    let resets = 0;
    host.resetShaderState = () => {
      resets += 1;
    };

    host._applyAdaptiveOutputSize();
    assert.equal(host.canvas.width, 2000);
    assert.equal(host.frame.renderScale, 2);

    host.start();
    assert.equal(host.canvas.width, 1000);
    assert.equal(host.frame.renderScale, 1);
    assert.equal(resets, 1);

    host.pause();
    assert.equal(host.canvas.width, 1000);
    assert.equal(host.frame.renderScale, 1);

    host.stop();
    assert.equal(host.canvas.width, 2000);
    assert.equal(host.frame.renderScale, 2);
    assert.equal(resets, 2);
  } finally {
    raf.restore();
  }
});

test("capture lock defers adaptive size and shader reset together", () => {
  const host = makeHost();
  host.canvas.width = 1000;
  host.canvas.height = 500;
  host.canvas.style = { removeProperty() {} };
  host.canvas.dataset = {};
  host.logicalOutputSize = { width: 1000, height: 500 };
  host.supportsRenderScale = true;
  host.previewZoom = 2;
  host.device = { limits: { maxTextureDimension2D: 8192 } };
  let resets = 0;
  host.resetShaderState = () => {
    resets += 1;
  };

  host._beginCapture();
  assert.equal(host._applyAdaptiveOutputSize(), false);
  assert.equal(host.canvas.width, 1000);
  assert.equal(host.frame.renderScale, 1);
  assert.equal(resets, 0);

  host._endCapture();
  assert.equal(host.canvas.width, 2000);
  assert.equal(host.frame.renderScale, 2);
  assert.equal(resets, 1);
});

test("standalone shader setup and first render receive the revision's gradient params", async () => {
  const host = makeHost();
  host.frame.params = { fromPreviousRevision: true };
  host.device = {
    limits: { maxTextureDimension2D: 8192 },
    pushErrorScope() {},
    async popErrorScope() { return null; },
  };
  host.context = { getCurrentTexture() { return {}; } };
  host._present = () => host.renderFn(host.device, host.frame);
  const stops = [{ position: 0 }, { position: 1 }];
  const seen = [];

  const ok = await host.setModule(
    {
      setup(_device, frame) { seen.push(frame.params.ramp.stops); },
      render(_device, frame) { seen.push(frame.params.ramp.stops); },
    },
    { params: { ramp: { stops } } },
  );

  assert.equal(ok, true);
  assert.deepEqual(seen, [stops, stops]);
});

test("shader compilation diagnostics replace generic command buffer errors", async () => {
  const host = makeHost();
  let reportedError = null;
  host.onError = (message) => {
    reportedError = message;
  };
  host.device = {
    limits: { maxTextureDimension2D: 8192 },
    pushErrorScope() {},
    async popErrorScope() {
      return {
        message:
          "[Invalid CommandBuffer] is invalid. - While calling [Queue].Submit([[Invalid CommandBuffer]])",
      };
    },
  };
  host.context = {
    getCurrentTexture() {
      return {};
    },
  };
  host._present = () => {};

  const ok = await host.setModule({
    setup(_device, frame) {
      frame.state.shaderModule = {
        async getCompilationInfo() {
          return {
            messages: [
              {
                type: "error",
                message: "'active' is a reserved keyword",
                lineNum: 37,
                linePos: 11,
              },
            ],
          };
        },
      };
    },
    render() {},
  });

  assert.equal(ok, false);
  assert.equal(
    reportedError,
    "Shader compilation error at WGSL line 37, column 11: 'active' is a reserved keyword"
  );
});

test("fill mode drops leftover effect input and sizes to the stage", () => {
  const host = makeHost();
  host.stageCssSize = { width: 800, height: 600 };
  host.logicalOutputSize = { width: 128, height: 96 };
  host.frame.input = { width: 128, height: 96 };
  host.inputTexture = host.frame.input;
  let fillSize = null;
  host.clearInput = () => {
    host.frame.input = null;
    host.inputTexture = null;
  };
  host.setFillSize = (width, height) => {
    fillSize = { width, height };
    return true;
  };
  let adaptive = 0;
  host._applyAdaptiveOutputSize = () => {
    adaptive += 1;
    return false;
  };

  host.isFill = true;
  host._syncOutputSizeForMode();
  assert.equal(host.frame.input, null);
  assert.deepEqual(fillSize, { width: 800, height: 600 });
  assert.equal(adaptive, 0);

  host.isFill = false;
  host.frame.input = { width: 128, height: 96 };
  fillSize = null;
  host._syncOutputSizeForMode();
  assert.equal(fillSize, null);
  assert.equal(adaptive, 1);
});

test("presentedFrames counts GPU presents and survives a shader clock reset", () => {
  const host = makeHost();
  host.context = {
    getCurrentTexture() {
      return { width: 1, height: 1 };
    },
  };
  host.device = {};
  let renders = 0;
  host.renderFn = () => {
    renders += 1;
  };

  host._present();
  host._present();
  assert.equal(renders, 2);
  assert.equal(host.presentedFrames, 2);

  host.frame.frame = 0;
  host._present();
  assert.equal(host.presentedFrames, 3);
});

test("composition presents increment presentedFrames once per preview frame", () => {
  const host = makeHost();
  host.context = {
    getCurrentTexture() {
      return { width: 4, height: 4 };
    },
  };
  host.compositionLayers = [];
  host.logicalOutputSize = { width: 4, height: 4 };
  host._presentPassthrough = () => "passthrough";

  assert.equal(host._present(), "passthrough");
  assert.equal(host.presentedFrames, 1);
});

test("composition reuses a static image pass until its texture or settings change", () => {
  const host = makeHost();
  const output = { width: 8, height: 8 };
  const sourceTexture = { width: 8, height: 8 };
  let fillTexture = { width: 8, height: 8 };
  let imagePasses = 0;
  let submissions = 0;
  let effectFrames = 0;
  let canvasTextures = 0;
  host.context = { getCurrentTexture: () => { canvasTextures += 1; return output; } };
  host.device = {
    createCommandEncoder: () => ({ finish() {} }),
    queue: { submit() { submissions += 1; } },
  };
  host._prepareSourceFill = (layer) => ({ layer, fillTexture, sourceTexture });
  host._encodeSourceFill = () => { imagePasses += 1; };
  const image = { role: "fill", enabled: true, source: {}, sourceType: "image", sourceUploaded: true };
  host.compositionLayers = [image, {
    role: "effect", enabled: true,
    render(_device, frame) {
      assert.equal(frame.input, fillTexture);
      effectFrames += 1;
    },
  }];

  for (let index = 0; index < 100; index += 1) host._present();
  assert.equal(imagePasses, 1);
  assert.equal(submissions, 1);
  assert.equal(effectFrames, 100);
  assert.equal(canvasTextures, 100);

  image.sourceOpacity = 0.5;
  host._present();
  image.sourceScaleMode = "fit";
  host._present();
  fillTexture = { width: 16, height: 16 };
  host._present();
  host._present();
  assert.equal(imagePasses, 4);
  image.sourceType = "video";
  host._present();
  host._present();
  assert.equal(imagePasses, 6);
});

test("composition composites enabled fills bottom-to-top before ordered effects", () => {
  const host = makeHost();
  const calls = [];
  const texture = (id) => ({
    id,
    width: 8,
    height: 8,
    format: "rgba8unorm",
    createView: () => ({ id: `${id}-view` }),
  });
  const swapchain = texture("swapchain");
  const transparent = texture("transparent");
  const ping = [texture("ping-0"), texture("ping-1")];
  const effectTexture = texture("effect-0");
  host.context = { getCurrentTexture: () => swapchain };
  host.device = {
    createCommandEncoder: () => ({ finish: () => "commands" }),
    queue: { submit() {} },
  };
  host.logicalOutputSize = { width: 8, height: 8 };
  host._ensureTransparentTexture = () => transparent;
  host._ensureLayerTexture = (layer) => {
    layer.fillTexture ||= texture(`${layer.id}-fill`);
    return layer.fillTexture;
  };
  host._prepareSourceFill = (layer) => ({
    layer,
    fillTexture: texture(`${layer.id}-fill`),
    sourceTexture: texture(`${layer.id}-source`),
  });
  host._ensureCompositorTexture = (index) => ping[index];
  host._ensureCompositionTexture = () => effectTexture;
  host._encodeComposite = (_encoder, base, overlay, target) => {
    calls.push(`composite:${base.id}+${overlay.id}->${target.id}`);
  };
  host._encodeSourceFill = (_encoder, layer, source, target) => {
    calls.push(`source:${layer.id}:${source.id}->${target.id}`);
  };
  host.compositionLayers = [
    {
      id: "bottom",
      role: "fill",
      enabled: true,
      state: {},
      render(_device, frame) {
        assert.equal(frame.input, null);
        calls.push(`render:bottom->${frame.output.id}`);
      },
    },
    {
      id: "media",
      role: "fill",
      enabled: true,
      source: { width: 8, height: 8 },
      sourceType: "image",
      state: {},
    },
    {
      id: "disabled-fill",
      role: "fill",
      enabled: false,
      state: {},
      render() {
        assert.fail("disabled fill rendered");
      },
    },
    {
      id: "top",
      role: "fill",
      enabled: true,
      state: {},
      render(_device, frame) {
        assert.equal(frame.input, null);
        calls.push(`render:top->${frame.output.id}`);
      },
    },
    {
      id: "effect-a",
      role: "effect",
      enabled: true,
      state: {},
      render(_device, frame) {
        calls.push(`effect:a:${frame.input.id}->${frame.output.id}`);
      },
    },
    {
      id: "disabled-effect",
      role: "effect",
      enabled: false,
      state: {},
      render() {
        assert.fail("disabled effect rendered");
      },
    },
    {
      id: "effect-b",
      role: "effect",
      enabled: true,
      state: {},
      render(_device, frame) {
        calls.push(`effect:b:${frame.input.id}->${frame.output.id}`);
      },
    },
  ];

  assert.equal(host._presentComposition(), swapchain);
  assert.deepEqual(calls, [
    "render:bottom->bottom-fill",
    "render:top->top-fill",
    "source:media:media-source->media-fill",
    "composite:bottom-fill+media-fill->ping-0",
    "composite:ping-0+top-fill->ping-1",
    "effect:a:ping-1->effect-0",
    "effect:b:effect-0->swapchain",
  ]);
});

test("source fill transforms preserve aspect ratio for cover and fit", () => {
  const host = makeHost();
  assert.deepEqual(
    host._sourceFillTransform(
      { sourceScaleMode: "fill", sourceOpacity: 0.75 },
      { width: 400, height: 200 },
      { width: 200, height: 400 }
    ),
    { scale: [0.25, 1], offset: [0.375, 0], opacity: 0.75 }
  );
  assert.deepEqual(
    host._sourceFillTransform(
      { sourceScaleMode: "fit", sourceOpacity: 50 },
      { width: 400, height: 200 },
      { width: 200, height: 400 }
    ),
    { scale: [1, 4], offset: [0, -1.5], opacity: 0.5 }
  );
  assert.deepEqual(
    host._sourceFillTransform(
      { sourceScaleMode: "crop" },
      { width: 200, height: 400 },
      { width: 400, height: 200 }
    ),
    { scale: [1, 0.25], offset: [0, 0.375], opacity: 1 }
  );
});

test("source fills upload static images once and dynamic media every present", () => {
  const host = makeHost();
  const copies = [];
  const texture = (width, height) => ({ width, height, format: host.format });
  host.device = {
    queue: {
      copyExternalImageToTexture(source, destination, size) {
        copies.push({ source, destination, size });
      },
    },
  };
  host._ensureLayerTexture = (layer, key, width, height) => {
    layer[key] ||= texture(width, height);
    return layer[key];
  };
  const image = {
    id: "image",
    role: "fill",
    sourceType: "image",
    source: { width: 320, height: 180 },
    sourceUploaded: false,
  };
  const video = {
    id: "video",
    role: "fill",
    sourceType: "video",
    source: { videoWidth: 320, videoHeight: 180, readyState: 2 },
    sourceUploaded: false,
  };

  host._prepareSourceFill(image, 640, 360);
  host._prepareSourceFill(image, 640, 360);
  host._prepareSourceFill(video, 640, 360);
  host._prepareSourceFill(video, 640, 360);

  assert.equal(copies.length, 3);
  assert.equal(copies[0].source.source, image.source);
  assert.equal(copies[1].source.source, video.source);
  assert.equal(copies[2].source.source, video.source);
  assert.deepEqual(copies.map((copy) => copy.size), [
    [320, 180],
    [320, 180],
    [320, 180],
  ]);
});

test("HTML source fills use element snapshots and refresh every present", () => {
  const host = makeHost();
  const copies = [];
  host.device = {
    queue: {
      copyElementImageToTexture(source, destination) {
        copies.push({ source, destination });
      },
    },
  };
  host._ensureLayerTexture = (layer, key, width, height) => {
    layer[key] ||= { width, height, format: host.format };
    return layer[key];
  };
  const element = {
    offsetWidth: 960,
    offsetHeight: 720,
  };
  const layer = {
    id: "html",
    role: "fill",
    sourceType: "html",
    source: element,
    sourceUploaded: false,
  };

  host._prepareSourceFill(layer, 960, 720);
  host._prepareSourceFill(layer, 960, 720);

  assert.equal(copies.length, 2);
  assert.equal(copies[0].source.source, element);
  assert.deepEqual(host._sourceDimensions(element), {
    width: 960,
    height: 720,
  });
});

test("source fill dimensions seed an otherwise unsized composition", () => {
  const host = makeHost();
  host.isFill = false;
  host.logicalOutputSize = { width: 1, height: 1 };
  host.compositionLayers = [
    {
      id: "image",
      role: "fill",
      enabled: true,
      sourceType: "image",
      source: { width: 640, height: 360 },
    },
  ];
  let outputSize = null;
  host._setLogicalOutputSize = (width, height) => {
    outputSize = { width, height };
    return true;
  };

  assert.equal(host._syncOutputSizeForMode(), true);
  assert.deepEqual(outputSize, { width: 640, height: 360 });
});

test("live composition edits retain layer state and the frame clock until the document changes", async () => {
  const host = makeHost();
  host.context = { getCurrentTexture: () => ({ width: 8, height: 8 }) };
  host.device = { pushErrorScope() {}, popErrorScope: async () => null };
  host._syncOutputSizeForMode = () => false;
  host._present = () => {};
  let setups = 0;
  let disposals = 0;
  const effect = {
    role: "effect",
    setup(device, frame) {
      setups++;
      frame.state.buffer = { destroy() { disposals++; } };
    },
    render() {},
  };
  const first = { ...effect, id: "first" };
  const second = { ...effect, id: "second", enabled: false };
  const session = { sessionId: "composition-one" };
  await host.setComposition([first, second], session);
  const originalState = host.compositionLayers[0].state;
  host.frame.frame = 75;
  await host.setComposition([{ ...second, enabled: true }, { ...first, enabled: false }], session);
  await host.setComposition([first], session);
  assert.equal(host.compositionLayers[0].state, originalState);
  assert.equal(host.frame.frame, 75);
  assert.equal(setups, 2);
  assert.equal(disposals, 1);
  await host.setComposition([first], { sessionId: "composition-two" });
  assert.notEqual(host.compositionLayers[0].state, originalState);
  assert.equal(host.frame.frame, 0);
  assert.equal(setups, 3);
  assert.equal(disposals, 2);
});

test("composition teardown destroys GPU resources without closing app sources", () => {
  const host = makeHost();
  const destroyed = [];
  const resource = (id) => ({
    destroy() {
      destroyed.push(id);
    },
  });
  let sourceCloses = 0;
  const source = {
    width: 8,
    height: 8,
    close() {
      sourceCloses += 1;
    },
  };
  const fillTexture = resource("fill");
  const sourceTexture = resource("source");
  const sourceFillUniform = resource("uniform");
  host.compositionLayers = [
    {
      id: "media",
      role: "fill",
      source,
      sourceType: "image",
      state: {
        cachedFill: fillTexture,
        owned: resource("state"),
      },
      fillTexture,
      sourceTexture,
      sourceFillUniform,
    },
  ];
  host._compositionTextures = [resource("effect")];
  host._compositorTextures = [resource("ping")];
  host._compositorTransparentTexture = resource("transparent");
  host._compositorPipelines.set("rgba8unorm", {});
  host._compositorSampler = {};
  host._compositorBindLayout = {};
  host._sourceFillPipelines.set("rgba8unorm", {});
  host._sourceFillSampler = {};
  host._sourceFillBindLayout = {};

  host._teardownCompositionResources();

  assert.deepEqual(
    destroyed.sort(),
    [
      "effect",
      "fill",
      "ping",
      "source",
      "state",
      "transparent",
      "uniform",
    ].sort()
  );
  assert.equal(sourceCloses, 0);
  assert.deepEqual(host._compositionTextures, []);
  assert.deepEqual(host._compositorTextures, []);
  assert.equal(host._compositorTransparentTexture, null);
  assert.equal(host._compositorPipelines.size, 0);
  assert.equal(host._sourceFillPipelines.size, 0);
});

test("composition video and webcam sources follow the host play state", () => {
  const raf = stubAnimationFrame();
  try {
    const host = makeHost();
    const source = () => {
      const state = { plays: 0, pauses: 0 };
      return {
        state,
        play() {
          state.plays += 1;
        },
        pause() {
          state.pauses += 1;
        },
      };
    };
    const video = source();
    const webcam = source();
    const disabledVideo = source();
    host.compositionLayers = [
      {
        id: "video",
        role: "fill",
        enabled: true,
        source: video,
        sourceType: "video",
      },
      {
        id: "webcam",
        role: "fill",
        enabled: true,
        source: webcam,
        sourceType: "webcam",
      },
      {
        id: "disabled-video",
        role: "fill",
        enabled: false,
        source: disabledVideo,
        sourceType: "video",
      },
    ];

    host.start();
    assert.deepEqual(video.state, { plays: 1, pauses: 0 });
    assert.deepEqual(webcam.state, { plays: 1, pauses: 0 });
    assert.deepEqual(disabledVideo.state, { plays: 0, pauses: 1 });

    host.setActive(false);
    assert.deepEqual(video.state, { plays: 1, pauses: 1 });
    assert.deepEqual(webcam.state, { plays: 1, pauses: 1 });
    host.setActive(true);
    assert.deepEqual(video.state, { plays: 2, pauses: 1 });
    assert.deepEqual(webcam.state, { plays: 2, pauses: 1 });

    host.pause();
    assert.deepEqual(video.state, { plays: 2, pauses: 2 });
    assert.deepEqual(webcam.state, { plays: 2, pauses: 2 });
    assert.deepEqual(disabledVideo.state, { plays: 0, pauses: 4 });
  } finally {
    raf.restore();
  }
});

test("waitForPresentedFrame waits for submitted GPU work", async () => {
  const host = makeHost();
  let waited = 0;
  host.device = {
    queue: {
      async onSubmittedWorkDone() {
        waited += 1;
      },
    },
  };
  await host.waitForPresentedFrame();
  assert.equal(waited, 1);

  host.ready = false;
  await host.waitForPresentedFrame();
  assert.equal(waited, 1);
});
