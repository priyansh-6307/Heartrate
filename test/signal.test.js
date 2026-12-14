import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzePulse, exposureStep, frameProblem, pulseTrace, summarizePixels } from '../src/signal.js'
import { diagnosticCsv } from '../src/diagnostics.js'

function generator(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
}

function samples({ bpm = 72, seconds = 20, fps = 30, noise = 1, amplitudes = [0.35, 2.9, 0.44],
  start = 0, transform = (frame) => frame, seed = 27 } = {}) {
  const random = generator(seed)
  const frames = []
  let t = start
  while (t <= start + seconds) {
    const elapsed = t - start
    const phase = 2 * Math.PI * elapsed * bpm / 60
    const pulse = -Math.sin(phase) - 0.2 * Math.sin(phase * 2 - 0.52)
    const drift = 1.7 * Math.sin(elapsed * 0.8) + elapsed * 0.08
    const rgb = [201, 82, 49].map((baseline, channel) => baseline + amplitudes[channel] * pulse + random() * noise + drift)
    frames.push(transform({ t, rgb, clipped: [0, 0, 0], covered: 0.98, dark: 0.01 }, elapsed))
    t += (1 + random() * 0.8) / fps
  }
  return frames
}

for (const [bpm, fps, noise] of [[42, 30, 0.4], [58, 24, 1], [72, 29, 3.5], [108, 18, 3], [153, 26, 2.3], [205, 28, 2]]) {
  test(`measures ${bpm} BPM at ~${fps} fps with ${noise}-level noise and jitter`, () => {
    const result = analyzePulse(samples({ bpm, fps, noise, start: 100.123 }))
    assert.ok(Math.abs(result.bpm - bpm) <= 2, JSON.stringify(result))
    assert.ok(Math.abs(result.spectralBpm - bpm) <= 3, JSON.stringify(result))
    assert.equal(result.channel, 1)
    assert.ok(result.peaks.every((peak) => peak > 100.123))
  })
}

test('waits for 15 seconds of timestamped samples', () => {
  assert.deepEqual(analyzePulse(samples({ seconds: 14.98 })), { reason: 'collecting' })
  assert.equal(analyzePulse(samples({ seconds: 15.12 })).bpm, 72)
})

test('selects the strongest usable channel and ignores clipped channels', () => {
  const result = analyzePulse(samples({ bpm: 83, amplitudes: [0, 2.1, 3.6], transform: (frame) => ({
    ...frame, rgb: [254, frame.rgb[1], frame.rgb[2]], clipped: [1, 0, 0],
  }) }))
  assert.equal(result.channel, 2)
  assert.equal(result.bpm, 83)
  assert.equal(analyzePulse(samples({ amplitudes: [4, 0.1, 0.1] })).channel, 0)
})

test('a rolling window follows a change once the new pulse dominates', () => {
  const first = samples({ bpm: 66, seconds: 21 })
  const second = samples({ bpm: 97, seconds: 23, start: 21.01 })
  const history = [...first, ...second]
  assert.equal(analyzePulse(first.filter((frame) => frame.t >= 1)).bpm, 66)
  assert.equal(analyzePulse(history.filter((frame) => frame.t >= 24)).bpm, 97)
})

test('rejects flat, weak, very noisy or out-of-band inputs', () => {
  const cases = [
    { amplitudes: [0, 0, 0], noise: 0 }, { amplitudes: [0.025, 0.03, 0.025], noise: 0.24 },
    { noise: 11, amplitudes: [0, 0, 0] }, { bpm: 29 }, { bpm: 239 },
  ]
  for (const options of cases) assert.ok(!analyzePulse(samples(options)).bpm, JSON.stringify(options))
})

test('rejects comparably strong channels that disagree about the pulse rate', () => {
  const result = analyzePulse(samples({ amplitudes: [0.18, 2.5, 0], noise: 0.5, transform: (frame, elapsed) => {
    frame.rgb[2] -= 2.8 * Math.sin(2 * Math.PI * 100 / 60 * elapsed)
    return frame
  } }))
  assert.deepEqual(result, { reason: 'weak' })
})

test('rejects movement artifacts, poor contact, darkness and saturation', () => {
  const cases = [
    ['motion', (frame, time) => ({ ...frame, rgb: frame.rgb.map((level) => level + (Math.floor(time) % 2) * 45) })],
    ['placement', (frame) => ({ ...frame, covered: 0.2 })],
    ['dark', (frame) => ({ ...frame, dark: 0.93 })],
    ['saturated', (frame) => ({ ...frame, clipped: [0.95, 0.97, 0.84] })],
  ]
  for (const [reason, transform] of cases) {
    assert.deepEqual(analyzePulse(samples({ transform })), { reason })
  }
})

test('withholds the estimate if frame timestamps show a stall or insufficient sampling', () => {
  assert.deepEqual(analyzePulse(samples({ fps: 9 })), { reason: 'frames' })
  assert.deepEqual(analyzePulse(samples().filter(({ t }) => t < 10 || t > 10.7)), { reason: 'frames' })
})

test('summarizes real-format RGBA pixels and measures red coverage and per-channel clipping', () => {
  const pixels = Uint8ClampedArray.from([255, 83, 26, 255, 255, 74, 35, 255, 255, 71, 31, 255, 3, 4, 5, 255])
  const data = summarizePixels(pixels)
  assert.deepEqual(data, { rgb: [192, 58, 24.25], clipped: [1, 0.25, 0], floor: [0.25, 0.25, 0], ceiling: [0.75, 0, 0], covered: 0.75, dark: 0.25,
    spatial: [364, 364, 357, 12].map((value) => value / 274.25) })
  assert.equal(frameProblem(data), null)
})

test('renders no pulse trace without a usable sequence and leaves gaps uninterpolated', () => {
  assert.deepEqual(pulseTrace([], 1), [])
  const frames = samples({ seconds: 4 }).filter(({ t }) => t < 1.6 || t > 2.4)
  const trace = pulseTrace(frames, 1)
  assert.ok(trace.length > 10)
  assert.ok(trace[0].t > 2.4)
})

function dimFinger({ noPulse = false, seconds = 20 } = {}) {
  const random = generator(309)
  return samples({ seconds, fps: 29.9, transform: (frame, elapsed) => {
    const pulse = noPulse ? 0 : Math.sin(2 * Math.PI * 76 / 60 * elapsed) + 0.32 * Math.sin(2 * Math.PI * 2 * 76 / 60 * elapsed - 0.6)
    const gain = 1 + 0.027 * Math.sin(1.2 * elapsed) + 0.006 * Math.sin(0.23 * elapsed)
    frame.rgb = [194.24, 32.82, 12.76].map((level, i) =>
      Math.round((level * gain - [0.09, 0.19, 0.05][i] * pulse + random() * [0.29, 0.10, 0.26][i]) * 32) / 32)
    return frame
  } })
}

test('accepts a sub-count pulse in a dim green channel with slow exposure drift and quantized ROI means', () => {
  const result = analyzePulse(dimFinger(), { diagnostics: true })
  assert.ok(Math.abs(result.bpm - 76) <= 2, JSON.stringify(result.details.sources.map(({ orientations, ...metrics }) => metrics)))
  assert.equal(result.source, 'Green')
  assert.ok(result.details.sources[1].amplitude * 32.82 < 0.2)
  assert.equal(result.details.gate, 'accepted')
})

test('withholds a reading for the same phone-like levels when only drift and quantization remain', () => {
  const result = analyzePulse(dimFinger({ noPulse: true }), { diagnostics: true })
  assert.equal(result.reason, 'weak')
  assert.equal(result.details.gate, 'no-source-passed')
  assert.ok(result.details.sources.every(({ reason }) => reason !== 'candidate'))
})

test('diagnoses repeated common-mode exposure changes when the camera omits exposure metadata', () => {
  const frames = samples({ transform: (frame, elapsed) => ({ ...frame,
    rgb: frame.rgb.map((value) => value * (Math.floor(elapsed / 1.9) % 2 ? 1.09 : 1)) }) })
  assert.ok(frames.some((frame, i) => exposureStep(frames[i - 1], frame)))
  const result = analyzePulse(frames, { diagnostics: true })
  assert.equal(result.reason, 'exposure')
  assert.equal(result.details.gate, 'common-brightness-step-density')
})

test('rejects a stable pulse-like rate when all three contact channels show the same fractional brightness change', () => {
  const frames = samples({ transform: (frame, elapsed) => ({ ...frame,
    rgb: [194, 33, 13].map((level) => level * (1 + 0.014 * Math.sin(2 * Math.PI * 1.2 * elapsed))) }) })
  const result = analyzePulse(frames, { diagnostics: true })
  assert.equal(result.details.gate, 'achromatic-periodic-modulation')
  assert.equal(result.bpm, undefined)
})

function faceSamples(rates, noise = 0.13) {
  const random = generator(74)
  return samples({ transform: (frame, time) => {
    const gain = 1 + 0.024 * Math.sin(2 * Math.PI * 1.6 * time) + 0.048 * Math.sin(2 * Math.PI * 0.2 * time)
    const regions = rates.map((bpm, region) => {
      const wave = bpm ? Math.sin(2 * Math.PI * bpm / 60 * time + region * 0.10) : 0
      return { clipped: [0, 0, 0], dark: 0, rgb: [138, 99, 78].map((level, i) =>
        (level - 8 * region) * gain * (1 + [0.0008, 0.0038, 0.0011][i] * wave) + random() * noise) }
    })
    return { ...frame, rgb: [0, 1, 2].map((i) => regions.reduce((sum, roi) => sum + roi.rgb[i], 0) / regions.length), regions }
  } })
}

test('face POS extracts a shared pulse while rejecting stronger common-mode light flicker', () => {
  const result = analyzePulse(faceSamples([81, 81, 81]), { mode: 'face' })
  assert.ok(Math.abs(result.bpm - 81) <= 2, JSON.stringify(result))
})

test('face mode rejects single-region signals, conflicting regions and flicker without a pulse', () => {
  const single = analyzePulse(faceSamples([81, 0, 0]), { mode: 'face', diagnostics: true })
  assert.equal(single.details.gate, 'face-regions-do-not-agree')
  assert.ok(!analyzePulse(faceSamples([62, 85, 106]), { mode: 'face' }).bpm)
  assert.ok(!analyzePulse(faceSamples([0, 0, 0]), { mode: 'face' }).bpm)
})

test('diagnostic export includes every original timestamp and detailed window, source and rejected peak rows', () => {
  const frames = dimFinger().map((frame, index) => ({ ...frame, frameNumber: index + 1, elapsedMs: frame.t * 1000 }))
  const result = analyzePulse(frames, { diagnostics: true })
  const csv = diagnosticCsv([{ wallTime: 1760000000000, mode: 'contact', frames, events: [],
    windows: [{ result, t: frames.at(-1).t, elapsedMs: frames.at(-1).elapsedMs }] }])
  assert.equal(csv.split('\r\n').filter((line) => line.includes(',contact,frame,')).length, frames.length)
  assert.match(csv, /filtered_red,filtered_green,filtered_blue/)
  assert.match(csv, /band_snr_db,high_frequency_snr_db,details_json/)
  assert.match(csv, /,contact,window,/)
  assert.match(csv, /,contact,source,/)
  assert.match(csv, /,contact,peak,.*(below-height-threshold|below-prominence-threshold|within-refractory-interval)/)
})
