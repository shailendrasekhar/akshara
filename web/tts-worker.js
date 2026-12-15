// Runs Kokoro-82M (via kokoro-js) off the main thread. Jobs run strictly one
// at a time, in order; jobs from a cancelled generation are dropped.
//
// Every result is checked before it is sent: on some graphics chips the
// WebGPU path returns noise or NaNs instead of speech (measured on an AMD
// Vega iGPU in Edge, for fp32, fp16 and q8 alike), and fp16 can overflow to
// NaN on the CPU too. Faulty audio is never played.

const KOKORO_URL = "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js";
const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

let tts = null;
let ready = null;          // Promise resolved when the model is loaded
let queue = Promise.resolve();
let liveGeneration = 0;    // jobs tagged with an older generation are skipped

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === "load") {
    ready ||= load(msg);
  } else if (msg.type === "speak") {
    queue = queue.then(() => synthesize(msg)).catch((err) =>
      self.postMessage({ type: "error", id: msg.id, message: String(err?.message || err) }));
  } else if (msg.type === "cancel") {
    liveGeneration = Math.max(liveGeneration, msg.generation);
  }
};

/** Why these samples aren't speech, or null if they look like speech. */
function problemWith(samples) {
  let sum = 0, peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isFinite(s)) return "the voice produced invalid numbers";
    const a = Math.abs(s);
    if (a > peak) peak = a;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  if (peak > 1.5) return "the voice produced noise instead of speech";
  if (rms < 0.003) return "the voice produced silence";
  return null;
}

async function load({ device, dtype, voice }) {
  const t0 = performance.now();
  try {
    const { KokoroTTS } = await import(KOKORO_URL);
    const files = new Map();
    tts = await KokoroTTS.from_pretrained(MODEL_ID, {
      dtype,
      device,
      progress_callback: (p) => {
        if (p.status !== "progress" || !p.total) return;
        files.set(p.file, [p.loaded, p.total]);
        let loaded = 0, total = 0;
        for (const [l, t] of files.values()) { loaded += l; total += t; }
        self.postMessage({ type: "progress", loaded, total });
      },
    });
    // The first run is slow (WebGPU compiles its shaders, the voice file
    // downloads): pay that now, and check the voice sounds like speech.
    const t1 = performance.now();
    const test = await tts.generate("Hello, and welcome to Akshara.", { voice: voice || "af_heart" });
    const problem = problemWith(test.audio);
    if (problem) {
      self.postMessage({ type: "load-error", reason: "bad-output", device, message: `${problem} on ${device === "webgpu" ? "the graphics chip" : "the processor"}` });
      return;
    }
    self.postMessage({
      type: "ready", device, dtype,
      loadMs: performance.now() - t0,
      warmupMs: performance.now() - t1,
      isolated: self.crossOriginIsolated,
      threads: self.crossOriginIsolated ? Math.min(4, Math.ceil((navigator.hardwareConcurrency || 2) / 2)) : 1,
    });
  } catch (err) {
    self.postMessage({ type: "load-error", device, message: String(err?.message || err) });
  }
}

// Let waiting messages run. On WebAssembly a synthesis run blocks this thread, and the
// next queued job would otherwise start in a microtask before a "cancel" is ever read.
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

async function synthesize({ id, text, voice, speed, generation }) {
  await ready;
  if (!tts) throw new Error("the voice is not loaded");
  await nextTask();
  if (generation < liveGeneration) return;            // cancelled while queued
  const t0 = performance.now();
  const audio = await tts.generate(text, { voice, speed });
  const ms = performance.now() - t0;
  await nextTask();                                   // read any "cancel" that arrived meanwhile
  if (generation < liveGeneration) {                  // cancelled while generating: it can't be stopped midway
    self.postMessage({ type: "dropped", id, ms, chars: text.length });
    return;
  }
  const samples = audio.audio;
  self.postMessage(
    { type: "audio", id, generation, samples, sampleRate: audio.sampling_rate, ms, bad: problemWith(samples) },
    [samples.buffer],
  );
}
