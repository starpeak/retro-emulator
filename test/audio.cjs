// Simulation of audio playback: emulator clocked by requestAnimationFrame, sound card with its own
// crystal. Checks AudioQueue for underruns, drops and clicks.
// Run: npm run test:audio (builds first).
'use strict';
const assert = require('assert/strict');
const { AudioQueue } = require('../out/audio/AudioQueue');

/**
 * @param {object} s
 * @param {number} s.drift     sound card faster (+) or slower (−) than the clock of the webview
 * @param {number} s.display   refresh rate of the monitor in Hz
 * @param {number} s.outRate   sample rate of the sound card
 * @param {number} [s.maxAdjust] control range of the AudioQueue
 * @param {number} [s.deviceDelay] startup time of the sound card in s, samples pile up
 * @param {number} [s.stallAt] time of a main thread stall in s
 * @param {number} [s.stallFor] duration of the stall in s
 */
function simulate(s) {
  const inRate = 48000;
  const fps = 50.125; // VICE PAL
  const seconds = s.seconds ?? 120;
  const q = new AudioQueue({ inRate, outRate: s.outRate, maxAdjust: s.maxAdjust, tuning: s.tuning });

  let phase = 0;
  let sampleAcc = 0;
  let emuAcc = 0;
  let lastTick = 0;
  let rng = 12345;
  const rand = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  let nextTick = 0;
  let nextQuantum = s.deviceDelay ?? 0; // the sound card starts pulling later
  const quantum = 128;
  const outL = new Float32Array(quantum);
  const outR = new Float32Array(quantum);
  let prev = null;
  let clicks = 0;
  let started = false;
  let underrunsAfterStart = 0;
  let maxFill = 0;
  let minFillPlaying = Infinity;
  let minAdj = Infinity;
  let maxAdj = -Infinity;
  // Variation within 0.5 s: window of two consecutive buckets of 0.25 s.
  let bucket = { start: 0, min: Infinity, max: -Infinity };
  let prevBucket = null;
  let fastWobble = 0;

  // Largest step of a 440 Hz sine with amplitude 0.5 between two samples, with some margin.
  const maxStep = 2 * Math.PI * 440 / s.outRate * 0.5 * 1.5;

  while (Math.min(nextTick, nextQuantum) < seconds) {
    if (nextTick <= nextQuantum) {
      const now = nextTick;
      // Main thread: catch up with frames as in src/webview/main.ts (at most 4 per tick).
      const stalled = s.stallAt !== undefined && now >= s.stallAt && now < s.stallAt + s.stallFor;
      if (!stalled) {
        emuAcc += now - lastTick;
        let n = 0;
        while (emuAcc >= 1 / fps && n < 4) {
          sampleAcc += inRate / fps;
          const count = Math.floor(sampleAcc);
          sampleAcc -= count;
          const pcm = new Int16Array(count * 2);
          for (let i = 0; i < count; i++) {
            const v = Math.round(Math.sin(phase) * 0.5 * 32767);
            pcm[i * 2] = pcm[i * 2 + 1] = v;
            phase += 2 * Math.PI * 440 / inRate;
          }
          q.push(pcm);
          emuAcc -= 1 / fps;
          n++;
        }
        if (emuAcc > 4 / fps) emuAcc = 0;
        lastTick = now;
      }
      nextTick = now + 1 / s.display + (rand() - 0.5) * 0.004;
    } else {
      q.pull(outL, outR);
      const st = q.stats();
      if (!started && st.fill > 0 && outL.some((v) => v !== 0)) started = true;
      if (started) {
        maxFill = Math.max(maxFill, st.fill);
        if (nextQuantum > 10) {
          minFillPlaying = Math.min(minFillPlaying, st.fill);
          // After settling: how far does the pitch wander?
          if (nextQuantum > 30) {
            minAdj = Math.min(minAdj, st.adjust); maxAdj = Math.max(maxAdj, st.adjust);
            if (nextQuantum - bucket.start >= 0.25) {
              if (prevBucket) fastWobble = Math.max(fastWobble, Math.max(bucket.max, prevBucket.max) - Math.min(bucket.min, prevBucket.min));
              prevBucket = bucket;
              bucket = { start: nextQuantum, min: Infinity, max: -Infinity };
            }
            bucket.min = Math.min(bucket.min, st.adjust); bucket.max = Math.max(bucket.max, st.adjust);
          }
        }
        for (let i = 0; i < quantum; i++) {
          if (prev !== null && Math.abs(outL[i] - prev) > maxStep) clicks++;
          prev = outL[i];
        }
      }
      underrunsAfterStart = st.underruns;
      nextQuantum += quantum / (s.outRate * (1 + s.drift));
    }
  }
  const st = q.stats();
  return { underruns: underrunsAfterStart, dropped: st.dropped, clicks, fill: st.fill, maxFill, minFillPlaying, adjust: st.adjust, drift: maxAdj - minAdj, wobble: fastWobble };
}

const fmt = (r) =>
  `underruns ${r.underruns}, dropped ${r.dropped}, clicks ${r.clicks}, ` +
  `fill level ${(r.fill * 1000).toFixed(0)} ms (min ${(r.minFillPlaying * 1000).toFixed(0)}, max ${(r.maxFill * 1000).toFixed(0)}), ` +
  `correction ${(r.adjust * 100).toFixed(2)} %, variation in 0.5 s ${(r.wobble * 100).toFixed(3)} %, drift ${(r.drift * 100).toFixed(3)} %`;

const cases = [
  ['60 Hz, same clock', { drift: 0, display: 60, outRate: 48000 }],
  ['60 Hz, sound card +0.3 %', { drift: 0.003, display: 60, outRate: 48000 }],
  ['60 Hz, sound card −0.3 %', { drift: -0.003, display: 60, outRate: 48000 }],
  ['120 Hz (ProMotion)', { drift: 0.001, display: 120, outRate: 48000 }],
  ['Sound card 44.1 kHz', { drift: 0.001, display: 60, outRate: 44100 }],
];

// Tuning: TUNING='{"kp":0.5}' npm run test:audio
const tuning = process.env.TUNING ? JSON.parse(process.env.TUNING) : undefined;
for (const c of cases) c[1].tuning = tuning;

let failed = 0;
for (const [name, s] of cases) {
  const r = simulate(s);
  try {
    assert.equal(r.underruns, 0, 'underrun');
    assert.equal(r.dropped, 0, 'dropped');
    assert.equal(r.clicks, 0, 'clicks');
    assert.ok(r.fill > 0.03 && r.fill < 0.12, 'fill level outside of 30–120 ms');
    // Fast variation (vibrato) is audible from a few cents on; 0.1 % is 1.7 cents.
    // Slow wandering over seconds is inaudible up to about 0.3 % (5 cents).
    assert.ok(r.wobble < 0.001, 'pitch varies by more than 0.1 % within 0.5 s');
    assert.ok(r.drift < 0.003, 'pitch drifts by more than 0.3 %');
    console.log(`ok   ${name}: ${fmt(r)}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}; ${fmt(r)}`);
  }
}

// Main thread stall (GC, tab in the background): one underrun with fade-out (counts as one click),
// clean again afterwards.
{
  const r = simulate({ drift: 0.001, display: 60, outRate: 48000, stallAt: 30, stallFor: 0.2, tuning });
  const ok = r.underruns === 1 && r.dropped === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} Hang of 200 ms: ${fmt(r)}`);
}

// Sound card starts late (seen in the browser): drop the backlog at once, without clicks.
{
  const r = simulate({ drift: 0.001, display: 60, outRate: 48000, deviceDelay: 1.6, seconds: 5, tuning });
  const ok = r.underruns === 0 && r.clicks === 0 && r.dropped > 0 && r.fill < 0.12;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} Sound card starts 1.6 s late: ${fmt(r)}`);
}

// Cross-check without correction (behaviour before AudioQueue): drift must lead to errors.
{
  const r = simulate({ drift: 0.003, display: 60, outRate: 48000, maxAdjust: 0 });
  const ok = r.underruns > 0 || r.dropped > 0;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} Counter-check without correction, +0.3 %: ${fmt(r)}`);
}

process.exit(failed ? 1 : 0);
