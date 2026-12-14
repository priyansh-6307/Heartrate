import { filteredFrameSignals, MAX_FRAME_GAP } from './signal.js'

export const MAX_DIAGNOSTIC_FRAMES = 36000

const HEADERS = ['session_utc', 'mode', 'kind', 'captured_utc', 'media_time_s', 'callback_elapsed_ms',
  'capture_time_ms', 'presented_frame', 'observed_callback_fps', 'reported_camera_fps',
  'red', 'green', 'blue', 'red_clipped_fraction', 'green_clipped_fraction', 'blue_clipped_fraction',
  'red_floor_fraction', 'green_floor_fraction', 'blue_floor_fraction', 'red_ceiling_fraction', 'green_ceiling_fraction', 'blue_ceiling_fraction',
  'red_coverage', 'dark_fraction', 'filtered_red', 'filtered_green', 'filtered_blue',
  'filtered_forehead_pos', 'filtered_left_cheek_pos', 'filtered_right_cheek_pos', 'source', 'polarity',
  'reason', 'frame_gate', 'bpm', 'interval_bpm', 'spectral_bpm', 'band_snr_db', 'high_frequency_snr_db', 'details_json']

function cell(value) {
  if (value === undefined || value === null || (typeof value === 'number' && !Number.isFinite(value))) return ''
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value)
  return /[",\r\n]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str
}

const decimal = (value, digits) => Number.isFinite(value) ? value.toFixed(digits) : undefined
const timeKey = (item) => [item.elapsedMs, item.t]

function frameRows(session, output, emit) {
  const frames = session.frames
  // Overlapping replay blocks leave margin around each export point. Never filter across a capture gap.
  let groupStart = 0
  while (groupStart < frames.length) {
    let groupEnd = groupStart + 1
    while (groupEnd < frames.length && frames[groupEnd].t - frames[groupEnd - 1].t <= MAX_FRAME_GAP) groupEnd++
    for (let start = groupStart; start < groupEnd; start += 480) {
      const end = Math.min(groupEnd, start + 480)
      const paddedStart = Math.max(groupStart, start - 75)
      const paddedEnd = Math.min(groupEnd, end + 75)
      const trace = filteredFrameSignals(frames.slice(paddedStart, paddedEnd), session.mode)
      for (let i = start; i < end; i++) {
        const frame = frames[i]
        const band = trace[i - paddedStart] ?? []
        emit(output, ...timeKey(frame), { kind: 'frame', capture_time_ms: decimal(frame.captureTime, 3),
          presented_frame: frame.frameNumber, observed_callback_fps: decimal(frame.callbackFps, 3),
          reported_camera_fps: decimal(frame.fps, 3), red: decimal(frame.rgb[0], 5), green: decimal(frame.rgb[1], 5), blue: decimal(frame.rgb[2], 5),
          red_clipped_fraction: decimal(frame.clipped[0], 5), green_clipped_fraction: decimal(frame.clipped[1], 5), blue_clipped_fraction: decimal(frame.clipped[2], 5),
          red_floor_fraction: decimal(frame.floor?.[0], 5), green_floor_fraction: decimal(frame.floor?.[1], 5), blue_floor_fraction: decimal(frame.floor?.[2], 5),
          red_ceiling_fraction: decimal(frame.ceiling?.[0], 5), green_ceiling_fraction: decimal(frame.ceiling?.[1], 5), blue_ceiling_fraction: decimal(frame.ceiling?.[2], 5),
          red_coverage: decimal(frame.covered, 5), dark_fraction: decimal(frame.dark, 5),
          filtered_red: decimal(band[0], 8), filtered_green: decimal(band[1], 8), filtered_blue: decimal(band[2], 8),
          filtered_forehead_pos: decimal(band[3], 8), filtered_left_cheek_pos: decimal(band[4], 8), filtered_right_cheek_pos: decimal(band[5], 8),
          reason: frame.reason, frame_gate: frame.gate, bpm: frame.bpm,
          details_json: { spatial: frame.spatial, regions: frame.regions },
        })
      }
    }
    groupStart = groupEnd
  }
}

export function diagnosticCsv(sessions) {
  const output = [HEADERS.join(',')]
  for (const session of sessions) {
    function emit(target, elapsed, t, values) {
      const row = { ...values, session_utc: new Date(session.wallTime).toISOString(), mode: session.mode,
        captured_utc: Number.isFinite(elapsed) ? new Date(session.wallTime + elapsed).toISOString() : undefined,
        callback_elapsed_ms: decimal(elapsed, 3), media_time_s: decimal(t, 6) }
      target.push(HEADERS.map((key) => cell(row[key])).join(','))
    }
    frameRows(session, output, emit)
    for (const event of session.events) {
      emit(output, ...timeKey(event), { kind: event.kind, reason: event.reason, details_json: event.details })
    }
    for (const window of session.windows) {
      const { result, elapsedMs, t } = window
      const { sources, ...evidence } = result.details
      emit(output, elapsedMs, t, { kind: 'window', reason: result.reason ?? 'accepted', frame_gate: evidence.gate, bpm: result.bpm,
        interval_bpm: decimal(result.intervalBpm, 4), spectral_bpm: decimal(result.spectralBpm, 4), details_json: evidence })
      for (const source of sources) {
        const { orientations, ...metrics } = source
        const orientation = orientations?.find(({ polarity }) => polarity === source.chosenPolarity) ??
          orientations?.find(({ interval }) => Number.isFinite(interval.frequency))
        emit(output, elapsedMs, t, { kind: 'source', source: source.source, reason: source.reason,
          interval_bpm: decimal(60 * orientation?.interval.frequency, 4), spectral_bpm: decimal(source.spectralBpm, 4),
          band_snr_db: decimal(source.bandSnr, 4), high_frequency_snr_db: decimal(source.noiseSnr, 4),
          details_json: { windowEnd: t, ...metrics, intervals: orientations?.map(({ polarity, interval }) => ({ polarity, ...interval, bpm: Number.isFinite(interval.frequency) ? 60 * interval.frequency : undefined })) } })
        for (const orientation of orientations ?? []) {
          for (const { index, reason, ...peak } of orientation.peaks) {
            emit(output, undefined, evidence.start + index / 30, { kind: 'peak', source: source.source,
              polarity: orientation.polarity, reason, details_json: { ...peak, windowEnd: t } })
          }
        }
      }
    }
  }
  return output.join('\r\n') + '\r\n'
}
