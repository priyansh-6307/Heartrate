export const MIN_SECONDS = 15
export const WINDOW_SECONDS = 20
export const MAX_FRAME_GAP = 0.4
export const CHANNELS = ['Red', 'Green', 'Blue']
export const FACE_REGIONS = [
  { name: 'Forehead', x: 0.40, y: 0.29, width: 0.20, height: 0.10 },
  { name: 'Left cheek', x: 0.33, y: 0.52, width: 0.12, height: 0.11 },
  { name: 'Right cheek', x: 0.55, y: 0.52, width: 0.12, height: 0.11 },
]

const SAMPLE_RATE = 30
const MIN_HZ = 42 / 60
const MAX_HZ = 210 / 60

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length
const rms = (values) => Math.sqrt(mean(values.map((value) => value * value)))
const sorted = (values) => [...values].sort((left, right) => left - right)
const percentile = (ordered, fraction) => {
  const index = (ordered.length - 1) * fraction
  const lower = Math.floor(index)
  const upper = Math.ceil(index)
  return ordered[lower] + (ordered[upper] - ordered[lower]) * (index - lower)
}
const median = (values) => percentile(sorted(values), 0.5)

export function summarizePixels(pixels, width = Math.sqrt(pixels.length / 4)) {
  const sums = [0, 0, 0]
  const floor = [0, 0, 0]
  const ceiling = [0, 0, 0]
  const quadrants = [0, 0, 0, 0]
  const sizes = [0, 0, 0, 0]
  let covered = 0
  let dark = 0
  const count = pixels.length / 4

  for (let offset = 0; offset < pixels.length; offset += 4) {
    const red = pixels[offset]
    const green = pixels[offset + 1]
    const blue = pixels[offset + 2]
    const pixel = offset / 4
    const quadrant = Number(pixel % width >= width / 2) + 2 * Number(pixel >= count / 2)
    quadrants[quadrant] += red + green + blue
    sizes[quadrant]++
    if (red >= 30 && red > green * 1.12 + 6 && red > blue * 1.12 + 6) covered++
    if (Math.max(red, green, blue) < 22) dark++
    for (let index = 0; index < 3; index++) {
      const intensity = pixels[offset + index]
      sums[index] += intensity
      if (intensity <= 4) floor[index]++
      if (intensity >= 251) ceiling[index]++
    }
  }

  return {
    rgb: sums.map((sum) => sum / count),
    clipped: floor.map((total, index) => (total + ceiling[index]) / count),
    floor: floor.map((total) => total / count),
    ceiling: ceiling.map((total) => total / count),
    covered: covered / count,
    dark: dark / count,
    spatial: quadrants.map((total, index) => (total / Math.max(1, sizes[index])) / Math.max(1, sums.reduce((a, b) => a + b) / count)),
  }
}

export function frameProblem(sample, mode = 'contact') {
  if (sample.dark > 0.6) return 'dark'
  if (sample.clipped.every((fraction) => fraction > 0.65) ||
      (sample.rgb[0] >= 249 && sample.rgb[1] >= 242 && sample.rgb[2] >= 230)) return 'saturated'
  if (mode === 'contact' && sample.covered < 0.72) return 'placement'
  if (mode === 'face' && sample.regions?.filter((roi) => roi.dark < 0.5 && roi.clipped.every((fraction) => fraction < 0.5)).length < 2) return 'face-light'
  return null
}

export function frameMoved(previous, current, mode = 'contact') {
  if (!previous || current.t - previous.t > MAX_FRAME_GAP) return false
  if (mode === 'contact' && Math.abs(current.covered - previous.covered) > 0.23) return true
  if (mode === 'face' && current.spatial?.filter((value, index) => Math.abs(value - previous.spatial[index]) > 0.12).length >= 2) return true

  const jumpedChannels = current.rgb.filter((value, channel) => {
    const earlier = previous.rgb[channel]
    return Math.abs(value - earlier) > Math.max(5, Math.max(value, earlier) * 0.115)
  })
  return jumpedChannels.length >= 2
}

export function exposureStep(previous, current) {
  if (!previous || current.t - previous.t > MAX_FRAME_GAP) return false
  const changes = current.rgb.map((value, i) => (value - previous.rgb[i]) / Math.max(16, value, previous.rgb[i]))
  const typical = median(changes)
  return Math.abs(typical) >= 0.065 && changes.filter((value) => Math.abs(value - typical) < 0.035).length >= 2
}

function resample(frames, region) {
  const start = frames[0].t
  const count = 1 + Math.floor((frames.at(-1).t - start) * SAMPLE_RATE + 1e-7)
  const channels = [[], [], []]
  let left = 0

  for (let index = 0; index < count; index++) {
    const t = start + index / SAMPLE_RATE
    while (left + 2 < frames.length && frames[left + 1].t < t) left++
    const prior = frames[left]
    const next = frames[left + 1]
    const weight = (t - prior.t) / (next.t - prior.t)
    const before = region === undefined ? prior.rgb : prior.regions[region].rgb
    const after = region === undefined ? next.rgb : next.regions[region].rgb

    for (let channel = 0; channel < channels.length; channel++) {
      channels[channel].push(before[channel] + (after[channel] - before[channel]) * weight)
    }
  }

  return channels
}

function detrend(values) {
  const center = (values.length - 1) / 2
  const level = mean(values)
  let covariance = 0
  let variance = 0
  values.forEach((value, index) => {
    const x = index - center
    covariance += x * (value - level)
    variance += x * x
  })
  const slope = covariance / variance
  return values.map((value, index) => value - level - slope * (index - center))
}

function biquad(frequency, highPass) {
  const angle = 2 * Math.PI * frequency / SAMPLE_RATE
  const cosine = Math.cos(angle)
  const alpha = Math.sin(angle) / Math.SQRT2
  const scale = 1 + alpha
  const b0 = (highPass ? 1 + cosine : 1 - cosine) / (2 * scale)
  const b1 = (highPass ? -2 : 2) * b0
  const a1 = -2 * cosine / scale
  const a2 = (1 - alpha) / scale

  return (values) => {
    let x1 = values[0]
    let x2 = x1
    let y1 = highPass ? 0 : x1
    let y2 = y1
    return values.map((x) => {
      const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2
      x2 = x1
      x1 = x
      y2 = y1
      y1 = y
      return y
    })
  }
}

const highPass = biquad(0.52, true)
const lowPass = biquad(4.3, false)
const baselinePass = biquad(0.36, false)
const noisePass = biquad(5.5, false)

function normalize(values) {
  const baseline = baselinePass(baselinePass(values).reverse()).reverse()
  return values.map((value, i) => value / Math.max(5, baseline[i]) - 1)
}

function pos(channels) {
  const length = channels[0].length
  const size = Math.min(length, Math.round(1.6 * SAMPLE_RATE))
  const result = new Array(length).fill(0)
  const weights = new Array(length).fill(0)
  for (let start = 0; start < length - size + 6; start += 6) {
    const offset = Math.min(start, length - size)
    const [red, green, blue] = channels.map((values) => {
      const window = values.slice(offset, offset + size)
      const level = Math.max(5, mean(window))
      return window.map((value) => value / level - 1)
    })
    const greenBlue = green.map((value, index) => value - blue[index])
    const redContrast = green.map((value, index) => value + blue[index] - 2 * red[index])
    const spread = rms(redContrast)
    if (spread < 1e-7) continue
    const alpha = Math.min(8, rms(greenBlue) / spread)
    const projected = greenBlue.map((value, i) => value + alpha * redContrast[i])
    const center = mean(projected)
    for (const [i, value] of projected.entries()) {
      const weight = 0.08 + 0.92 * Math.sin(Math.PI * i / (size - 1)) ** 2
      result[offset + i] += (value - center) * weight
      weights[offset + i] += weight
    }
  }
  return result.map((value, i) => weights[i] ? value / weights[i] : 0)
}

function filtered(values) {
  const trend = detrend(values)
  // Extend both ends before the forward/backward passes to reduce edge transients.
  const pad = Math.min(SAMPLE_RATE, trend.length - 1)
  const extended = [...trend.slice(1, pad + 1).reverse().map((x) => 2 * trend[0] - x),
    ...trend, ...trend.slice(-pad - 1, -1).reverse().map((x) => 2 * trend.at(-1) - x)]
  const band = lowPass(highPass(lowPass(highPass(extended)).reverse())).reverse()
  return trend.map((_, i) => (band[i + pad - 1] + 2 * band[i + pad] + band[i + pad + 1]) / 4)
}

function findPeaks(values, diagnosticPeaks) {
  const ordered = sorted(values)
  const low = percentile(ordered, 0.1)
  const high = percentile(ordered, 0.9)
  const threshold = low + (high - low) * 0.55
  const prominence = (high - low) * 0.32
  const lookaround = Math.round(SAMPLE_RATE * 0.34)
  const margin = Math.round(SAMPLE_RATE * 0.55)
  const separation = SAMPLE_RATE / MAX_HZ * 0.84
  const peaks = []

  for (let i = margin; i < values.length - margin; i++) {
    const height = values[i]
    if (height <= values[i - 1] || height < values[i + 1]) continue
    const left = Math.min(...values.slice(i - lookaround, i))
    const right = Math.min(...values.slice(i + 1, i + 1 + lookaround))
    const localProminence = height - Math.max(left, right)
    if (height < threshold || localProminence < prominence) {
      diagnosticPeaks?.push({ index: i, height, prominence: localProminence,
        reason: height < threshold ? 'below-height-threshold' : 'below-prominence-threshold',
        limit: height < threshold ? threshold : prominence })
      continue
    }

    const offset = 0.5 * (values[i - 1] - values[i + 1]) / (values[i - 1] - 2 * height + values[i + 1])
    const peak = { index: i + offset, height, prominence: localProminence }
    const prior = peaks.at(-1)
    if (!prior || peak.index - prior.index >= separation) peaks.push(peak)
    else if (height > prior.height) {
      diagnosticPeaks?.push({ ...prior, reason: 'replaced-by-taller-nearby-peak', limit: separation / SAMPLE_RATE })
      peaks[peaks.length - 1] = peak
    } else diagnosticPeaks?.push({ ...peak, reason: 'within-refractory-interval', limit: separation / SAMPLE_RATE })
  }

  diagnosticPeaks?.push(...peaks.map((peak) => ({ ...peak, reason: 'retained-for-interval-check' })))

  return peaks.map(({ index }) => index / SAMPLE_RATE)
}

function intervalEstimate(peaks, seconds) {
  if (peaks.length < 7) return { reason: 'too-few-peaks', peakCount: peaks.length, limit: 7 }
  const span = (peaks.at(-1) - peaks[0]) / seconds
  if (span < 0.72) return { reason: 'peaks-do-not-span-window', span, limit: 0.72 }
  const intervals = peaks.slice(1).map((time, index) => time - peaks[index])
  const plausible = intervals.filter((interval) => interval >= 0.96 / MAX_HZ && interval <= 1.04 / MIN_HZ)
  if (plausible.length < 6) return { reason: 'too-few-plausible-intervals', intervals, limit: 6 }

  const typical = median(plausible)
  const consistent = plausible.filter((interval) => Math.abs(interval - typical) <= typical * 0.19)
  const regularity = consistent.length / intervals.length
  const spread = median(plausible.map((interval) => Math.abs(interval - typical))) / typical
  if (regularity < 0.81 || spread > 0.095) return { reason: 'irregular-intervals', intervals, typical, regularity, spread, limits: [0.81, 0.095] }

  const frequency = 1 / mean(consistent)
  if (frequency < MIN_HZ - 0.025 || frequency > MAX_HZ + 0.035) return { reason: 'interval-rate-outside-band', frequency, intervals }
  return { frequency, regularity, spread, intervals }
}

function spectrum(values, seconds) {
  const step = 0.025
  const minBin = Math.round(0.6 / step)
  const maxBin = Math.round(3.65 / step)
  const tapered = values.map((value, i) => value * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (values.length - 1))))
  const powers = []

  for (let bin = minBin; bin <= maxBin; bin++) {
    const factor = 2 * Math.cos(2 * Math.PI * bin * step / SAMPLE_RATE)
    let last = 0
    let earlier = 0
    for (const value of tapered) {
      const next = value + factor * last - earlier
      earlier = last
      last = next
    }
    powers.push(last ** 2 + earlier ** 2 - factor * last * earlier)
  }

  const peak = powers.indexOf(Math.max(...powers))
  if (peak === 0 || peak === powers.length - 1) return null
  const left = powers[peak - 1]
  const right = powers[peak + 1]
  const offset = 0.5 * (left - right) / (left - 2 * powers[peak] + right)
  const frequency = (minBin + peak + offset) * step
  const radius = Math.ceil(1.5 / seconds / step)
  const total = powers.reduce((sum, power) => sum + power, 0)
  const concentrated = powers.slice(Math.max(0, peak - radius), peak + radius + 1).reduce((sum, power) => sum + power, 0)

  const rival = powers.findIndex((power, index) => {
    if (Math.abs(index - peak) <= radius + 1 || power < powers[peak] * 0.52) return false
    if (power <= powers[index - 1] || power < powers[index + 1]) return false
    const other = (minBin + index) * step
    return Math.abs(other - 2 * frequency) > 0.11 && Math.abs(other - 3 * frequency) > 0.11
  })

  return { frequency, concentration: concentrated / total, rivalBpm: rival < 0 ? null : (minBin + rival) * step * 60 }
}

function dbRatio(signal, noise) {
  return 20 * Math.log10(Math.max(1e-12, signal) / Math.max(1e-12, noise))
}

function correlation(a, b) {
  const start = SAMPLE_RATE
  const end = a.length - SAMPLE_RATE
  let dot = 0
  let energyA = 0
  let energyB = 0
  for (let i = start; i < end; i++) {
    dot += a[i] * b[i]
    energyA += a[i] ** 2
    energyB += b[i] ** 2
  }
  return Math.abs(dot) / Math.sqrt(energyA * energyB)
}

export function analyzePulse(frames, { mode = 'contact', diagnostics = false } = {}) {
  const seconds = (frames.at(-1)?.t ?? 0) - (frames[0]?.t ?? 0)
  const details = diagnostics ? { start: frames[0]?.t, end: frames.at(-1)?.t,
    seconds, samples: frames.length, sources: [] } : null
  const reject = (reason, gate, evidence) => details ? { reason, details: { ...details, gate, evidence } } : { reason }
  if (seconds < MIN_SECONDS) return reject('collecting', 'min-clean-window', { seconds, minimum: MIN_SECONDS })

  const gaps = frames.slice(1).map((frame, index) => frame.t - frames[index].t)
  const observedFps = (frames.length - 1) / seconds
  const p90Gap = percentile(sorted(gaps), 0.9)
  if (observedFps < 12 || gaps.some((gap) => gap <= 0 || gap > MAX_FRAME_GAP) || p90Gap > 0.12) {
    return reject('frames', 'frame-cadence', { observedFps, p90Gap, longestGap: Math.max(...gaps), minimumFps: 12, maxGap: MAX_FRAME_GAP, maxP90Gap: 0.12 })
  }

  const problems = frames.map((frame) => frameProblem(frame, mode)).filter(Boolean)
  if (problems.length > frames.length * 0.055) {
    const counts = {}
    for (const issue of problems) counts[issue] = (counts[issue] ?? 0) + 1
    const common = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0]
    return reject(common, 'unusable-frame-fraction', { counts, fraction: problems.length / frames.length, limit: 0.055 })
  }

  const movements = frames.filter((frame, i) => frameMoved(frames[i - 1], frame, mode)).length
  if (movements > seconds * 0.42) return reject('motion', 'motion-step-density', { count: movements, perSecond: movements / seconds, limit: 0.42 })
  const shifts = frames.filter((frame, i) => exposureStep(frames[i - 1], frame)).length
  if (shifts > seconds * 0.25) return reject('exposure', 'common-brightness-step-density', { count: shifts, perSecond: shifts / seconds, limit: 0.25 })

  const input = mode === 'contact' ? resample(frames) : null
  const sources = mode === 'contact' ? CHANNELS : FACE_REGIONS.map(({ name }) => name)
  const candidates = []
  let openChannels = 0
  for (const [channel, name] of sources.entries()) {
    const record = details ? { source: name } : null
    if (record) details.sources.push(record)
    const mark = (reason, evidence = {}) => { if (record) Object.assign(record, evidence, { reason }) }
    const clipping = mode === 'contact' ? mean(frames.map((frame) => frame.clipped[channel])) :
      Math.max(...CHANNELS.map((_, color) => mean(frames.map((frame) => frame.regions[channel].clipped[color]))))
    if (clipping > 0.29) {
      mark('channel-clipped', { clipping, limit: 0.29 })
      continue
    }
    openChannels++
    const level = mode === 'contact' ? mean(input[channel]) : Math.min(...CHANNELS.map((_, i) => mean(frames.map((frame) => frame.regions[channel].rgb[i]))))
    if (level < 6) {
      mark('channel-near-black', { level, minimum: 6 })
      continue
    }

    const samples = mode === 'contact' ? normalize(input[channel]) : pos(resample(frames, channel))
    const band = filtered(samples)
    const amplitude = rms(band.slice(SAMPLE_RATE, -SAMPLE_RATE))
    const smooth = noisePass(noisePass(samples).reverse()).reverse()
    const noise = rms(samples.slice(SAMPLE_RATE, -SAMPLE_RATE).map((value, index) => value - smooth[index + SAMPLE_RATE]))
    const noiseSnr = dbRatio(amplitude, noise)
    const frequency = amplitude > 1e-9 ? spectrum(band, seconds) : null
    const bandSnr = frequency ? 10 * Math.log10(frequency.concentration / Math.max(1e-12, 1 - frequency.concentration)) : null
    const polarities = [-1, 1].map((polarity) => {
      const trace = record ? [] : undefined
      const peaks = findPeaks(band.map((value) => polarity * value), trace)
      const interval = intervalEstimate(peaks, seconds)
      return { peaks, polarity, interval, trace }
    })
    if (record) Object.assign(record, { level, clipping, amplitude, noise, noiseSnr, bandSnr,
      spectralBpm: frequency ? frequency.frequency * 60 : null, concentration: frequency?.concentration, rivalBpm: frequency?.rivalBpm,
      orientations: polarities.map(({ interval, polarity, trace }) => ({ interval, polarity, peaks: trace })) })

    // Require periodic evidence relative to measured noise as well as a finite optical modulation.
    if (amplitude < 0.00020 || amplitude > 0.14) {
      mark('modulation-outside-range', { limits: [0.00020, 0.14] })
      continue
    }
    if (noiseSnr < -7) {
      mark('high-frequency-noise', { minimumSnrDb: -7 })
      continue
    }
    if (!frequency || frequency.frequency < MIN_HZ - 0.03 || frequency.frequency > MAX_HZ + 0.04) {
      mark('spectral-rate-outside-band')
      continue
    }
    if (frequency.rivalBpm !== null || frequency.concentration < 0.51) {
      mark(frequency.rivalBpm !== null ? 'competing-spectral-peak' : 'low-spectral-concentration', { minimumConcentration: 0.51 })
      continue
    }

    const options = polarities.filter(({ interval }) => !interval.reason)
      .sort((a, b) => (b.interval.regularity - b.interval.spread) - (a.interval.regularity - a.interval.spread))
    if (!options.length) {
      mark('interval-check-failed')
      continue
    }
    const selected = options.find(({ interval }) => Math.abs(interval.frequency - frequency.frequency) <=
      Math.max(0.085, interval.frequency * 0.055))
    if (!selected) {
      mark('interval-and-spectrum-disagree', { maxDifferenceHz: Math.max(0.085, options[0].interval.frequency * 0.055) })
      continue
    }

    const { interval, peaks, polarity } = selected
    const signalRatio = Math.min(1, Math.max(0, (noiseSnr + 7) / 17))
    const modulation = Math.min(1, amplitude / (mode === 'face' ? 0.0013 : 0.003))
    const score = 0.36 * frequency.concentration + 0.24 * interval.regularity + 0.17 * signalRatio +
      0.23 * modulation - 0.55 * interval.spread
    // Use amplitude to rank channels, but accept a small pulse only with strong independent evidence.
    const convincing = frequency.concentration >= 0.72 && interval.regularity >= 0.88 && interval.spread <= 0.064 && noiseSnr >= -1.5
    if (score < 0.64 && !convincing) {
      mark('combined-confidence', { score, minimumScore: 0.64, alternative: { concentration: 0.72, regularity: 0.88, maxSpread: 0.064, minSnrDb: -1.5 } })
      continue
    }

    mark('candidate', { score, intervalBpm: interval.frequency * 60, chosenPolarity: polarity })
    candidates.push({ channel, source: name, polarity, score, band, amplitude, noiseSnr, bandSnr, intervalBpm: interval.frequency * 60,
      spectralBpm: frequency.frequency * 60, peaks: peaks.map((peak) => frames[0].t + peak) })
  }

  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  if (openChannels === 0) return reject('saturated', 'all-sources-clipped')
  if (!best) return reject('weak', 'no-source-passed')
  const disagreement = candidates.find((candidate) => candidate.score >= best.score - 0.11 &&
      Math.abs(candidate.intervalBpm - best.intervalBpm) > Math.max(7, best.intervalBpm * 0.075))
  if (disagreement) return reject('weak', 'sources-disagree', { first: best.source, firstBpm: best.intervalBpm, second: disagreement.source, secondBpm: disagreement.intervalBpm })
  if (mode === 'contact' && candidates.length === 3) {
    const amplitudes = candidates.map(({ amplitude }) => amplitude)
    const ratio = Math.max(...amplitudes) / Math.min(...amplitudes)
    const agreement = candidates.slice(1).map((candidate) => correlation(best.band, candidate.band))
    if (ratio <= 1.28 && agreement.every((value) => value >= 0.94)) {
      return reject('exposure', 'achromatic-periodic-modulation', { fractionAmplitudeRatio: ratio, absoluteCorrelation: agreement, maxRatio: 1.28, minCorrelation: 0.94 })
    }
  }
  if (mode === 'face') {
    const corroboration = candidates.slice(1).map((candidate) => ({ source: candidate.source,
      bpm: candidate.intervalBpm, correlation: correlation(best.band, candidate.band) }))
    if (!corroboration.some((region) => region.correlation >= 0.43 && Math.abs(region.bpm - best.intervalBpm) <= 5)) {
      return reject('face-agreement', 'face-regions-do-not-agree', { primary: best.source, primaryBpm: best.intervalBpm, corroboration, minCorrelation: 0.43, maxBpmDifference: 5 })
    }
  }

  const { band, ...result } = best
  return { ...result, bpm: Math.round(best.intervalBpm), ...(details && { details: { ...details, gate: 'accepted' } }) }
}

export function pulseTrace(frames, channel, polarity = -1, mode = 'contact') {
  if (frames.length < 14 || frames.at(-1).t - frames[0].t < 1.1) return []
  const gap = frames.findLastIndex((frame, index) => index > 0 && frame.t - frames[index - 1].t > MAX_FRAME_GAP)
  const contiguous = gap < 0 ? frames : frames.slice(gap)
  if (contiguous.length < 14 || contiguous.at(-1).t - contiguous[0].t < 1.1) return []
  const normalized = mode === 'face' ? pos(resample(contiguous, channel)) : normalize(resample(contiguous)[channel])
  return filtered(normalized).map((value, index) => ({ t: contiguous[0].t + index / SAMPLE_RATE, value: value * polarity }))
}

export function filteredFrameSignals(frames, mode) {
  if (frames.length < 14 || frames.at(-1).t - frames[0].t < 1.1) return []
  const input = resample(frames)
  const bands = input.map((values) => filtered(normalize(values)))
  if (mode === 'face') {
    for (const [index] of FACE_REGIONS.entries()) bands.push(filtered(pos(resample(frames, index))))
  }

  return frames.map(({ t }) => {
    const offset = (t - frames[0].t) * SAMPLE_RATE
    const low = Math.floor(offset + 1e-7)
    const weight = offset - low
    return bands.map((band) => band[low + 1] === undefined ? band.at(-1) : band[low] + (band[low + 1] - band[low]) * weight)
  })
}
