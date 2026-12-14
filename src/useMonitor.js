import { useCallback, useEffect, useRef, useState } from 'react'
import { cameraError, cameraOptics, canTorch, enableTorch, openCamera, releaseCamera, requestSingleShot, singleShotOptions, watchFrames } from './camera.js'
import { diagnosticCsv, MAX_DIAGNOSTIC_FRAMES } from './diagnostics.js'
import { analyzePulse, exposureStep, frameMoved, frameProblem, MAX_FRAME_GAP, MIN_SECONDS, WINDOW_SECONDS } from './signal.js'
import { releaseTorch, reserveTorch, TORCH_SECONDS, TORCH_STORAGE_KEY } from './torchSafety.js'

const INITIAL = {
  phase: 'idle', notice: '', torch: 'Off', rgb: null, fps: null, elapsed: 0,
  reading: null, collected: 0, pulses: 0, records: 0, mode: 'contact', diagnosticFrames: 0,
  torchLeft: null, optics: '---',
}

export const SIGNAL_MESSAGES = {
  placement: 'Unreliable signal. Cover the rear lens and flash completely with your fingertip.',
  dark: 'Unreliable signal. Too little light reaches the camera. Check the flash and reposition your finger.',
  saturated: 'Unreliable signal. The camera image is clipped. Shift your fingertip slightly or ease the pressure.',
  motion: 'Unreliable signal. Rest your hand on a steady surface and keep your finger still.',
  'face-motion': 'Unreliable signal. Hold your head still and keep your forehead and cheeks inside the guides.',
  'face-light': 'Unreliable signal. Face even, steady light and keep your forehead and cheeks inside the guides.',
  'face-agreement': 'Unreliable signal. The face regions disagree. Hold still and use even light from in front of you.',
  exposure: 'Unreliable signal. The camera brightness changed. Hold still while exposure settles.',
  weak: 'Unreliable signal. Ease the pressure on your fingertip and hold it still.',
  'face-weak': 'Unreliable signal. Keep the three guides on bare skin and move to brighter, steady light.',
  frames: 'Unreliable signal. Camera frames are arriving too slowly or irregularly.',
}

function updateSignal(session, frame, previous) {
  const { t } = frame
  const missingFrames = previous && t - previous.t > MAX_FRAME_GAP
  if (missingFrames) {
    session.goodSince = null
    session.disruptionUntil = -Infinity
    session.lastAnalysis = -Infinity
  }
  const movement = frameMoved(previous, frame, session.mode)
  if (exposureStep(previous, frame)) {
    session.disruptionUntil = t + 0.75
    session.disruption = 'exposure'
  } else if (movement) {
    session.disruptionUntil = t + 0.72
    session.disruption = session.mode === 'face' ? 'face-motion' : 'motion'
  }
  const frameGate = frameProblem(frame, session.mode)
  const issue = frameGate ?? (t < session.disruptionUntil ? session.disruption : null)

  if (issue) {
    session.badSince ??= t
    if (t - session.badSince >= 0.22 || session.goodSince === null) session.goodSince = null
    session.collected = session.goodSince === null ? 0 : session.collected
    session.reading = { reason: issue }
    session.lastAnalysis = -Infinity
    return { frameGate: frameGate ?? (movement ? 'abrupt-image-change' : 'settling-after-change'), windowChanged: false }
  }

  session.badSince = null
  session.goodSince ??= t
  session.collected = Math.min(MIN_SECONDS, t - session.goodSince)
  if (session.collected < MIN_SECONDS) {
    session.reading = { reason: missingFrames ? 'frames' : 'collecting' }
    return { frameGate: missingFrames ? 'camera-gap-reset' : 'min-clean-window', windowChanged: false }
  }

  if (t - session.lastAnalysis < 0.68) return { windowChanged: false }
  session.lastAnalysis = t
  const windowStart = Math.max(session.goodSince, t - WINDOW_SECONDS)
  session.reading = analyzePulse(session.frames.filter((sample) => sample.t >= windowStart), { mode: session.mode, diagnostics: !!session.diag })
  if (!session.reading.bpm) return { windowChanged: true }

  // Analysis windows overlap. Count only new confirmed peaks, with a small timing tolerance.
  const sameBeat = 0.56 * 60 / session.reading.bpm
  for (const peak of session.reading.peaks) {
    if (peak > session.lastCounted + sameBeat) {
      session.pulses++
      session.lastCounted = peak
    }
  }

  session.traceChannel = session.reading.channel
  session.polarity = session.reading.polarity
  return { windowChanged: true }
}

function number(value, digits) {
  return Number.isFinite(value) ? value.toFixed(digits) : ''
}

function makeRecord(session, elapsed, frame) {
  const reading = session.reading ?? {}
  return [
    new Date(session.startedAt + elapsed * 1000).toISOString(), elapsed.toFixed(2),
    number(reading.bpm, 0), reading.bpm ? 'reliable' : reading.reason ?? 'collecting',
    reading.bpm ? reading.source : '', number(reading.intervalBpm, 2), number(reading.spectralBpm, 2),
    ...frame.rgb.map((value) => number(value, 2)), number(session.fps, 2), session.torch, session.pulses,
  ].join(',')
}

const CSV_HEADER = 'timestamp_utc,elapsed_s,bpm,quality,channel,interval_bpm,spectral_bpm,red,green,blue,camera_fps,flashlight,detected_pulses,mode'

function saveCsv(csv, name) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function event(session, kind, reason, details, t) {
  session.diag?.events.push({ kind, reason, details, t, elapsedMs: performance.now() - session.started })
}

function readCameraSettings(session, frame, now) {
  if (now - session.lastOptics < 500) return
  session.lastOptics = now
  const next = cameraOptics(session.track)
  const before = session.cameraSettings ?? {}
  if (JSON.stringify(next) !== JSON.stringify(before)) {
    event(session, 'camera', 'track-settings-changed', next, frame.t)
  }
  const shifted = ['exposureTime', 'iso', 'colorTemperature'].filter((key) => Number.isFinite(next[key]) && Number.isFinite(before[key]))
    .some((key) => Math.abs(next[key] - before[key]) > Math.abs(before[key]) * (key === 'colorTemperature' ? 0.075 : 0.22))
  if (shifted) {
    session.disruptionUntil = frame.t + 0.75
    session.disruption = 'exposure'
    event(session, 'camera', 'exposure-metadata-step', { previous: before, current: next }, frame.t)
  }
  session.cameraSettings = next
}

export function useMonitor() {
  const [state, setState] = useState(INITIAL)
  const sessionRef = useRef(null)
  const videoRef = useRef(null)
  const graphRef = useRef({ frames: [], channel: null, polarity: -1 })
  const recordsRef = useRef([])
  const diagRef = useRef({ sessions: [], count: 0 })

  const finish = useCallback((notice = '', phase = 'stopped', publish = true) => {
    const session = sessionRef.current
    if (!session) return
    sessionRef.current = null
    session.cancelFrames?.()
    clearInterval(session.watchdog)
    clearTimeout(session.torchTimer)
    if (session.track) session.track.removeEventListener('ended', session.onEnded)
    if (session.stream) releaseCamera(session.stream, session.lease !== null)
    releaseTorch(session.lease)
    const video = videoRef.current
    session.cancelPreview?.()
    if (video) {
      video.pause()
      video.srcObject = null
    }

    if (publish) {
      setState((prior) => ({ ...prior, phase, torch: 'Off', notice,
        elapsed: session.started ? (performance.now() - session.started) / 1000 : 0,
        reading: phase === 'error' || !session.reading?.bpm ? null : session.reading,
        torchLeft: null, diagnosticFrames: diagRef.current.count,
      }))
    }
    event(session, 'event', 'capture-stopped', { phase, notice }, session.frames.at(-1)?.t)
  }, [])

  useEffect(() => {
    function backgrounded() {
      finish('Measurement stopped because the page was hidden.')
    }
    function visibility() {
      if (document.visibilityState === 'hidden') backgrounded()
    }
    function storageChanged(change) {
      if (change.key !== TORCH_STORAGE_KEY) return
      const running = sessionRef.current
      if (running?.lease && Number(change.newValue) !== running.lease) {
        finish('Measurement stopped when another tab changed the flashlight safety lock.')
      }
    }
    window.addEventListener('pagehide', backgrounded)
    window.addEventListener('storage', storageChanged)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('pagehide', backgrounded)
      window.removeEventListener('storage', storageChanged)
      document.removeEventListener('visibilitychange', visibility)
      finish('', 'stopped', false)
    }
  }, [finish])

  const start = useCallback(async (mode, diagnostics) => {
    if (sessionRef.current) return
    if (diagnostics && diagRef.current.count >= MAX_DIAGNOSTIC_FRAMES) {
      setState((prior) => ({ ...prior, phase: 'error', notice: 'The diagnostic log is full. Download it and reset to record another diagnostic session.' }))
      return
    }
    const session = {
      frames: [], mode, goodSince: null, badSince: null, disruptionUntil: -Infinity, lastAnalysis: -Infinity,
      lastCounted: -Infinity, lastPublish: -Infinity, lastRecord: -Infinity,
      lastOptics: -Infinity, traceChannel: null, polarity: -1, pulses: 0, collected: 0,
      torch: mode === 'contact' ? 'Checking' : 'Off', lease: null, optics: 'Browser-managed',
    }
    sessionRef.current = session
    graphRef.current = { frames: session.frames, channel: null, polarity: -1, mode }
    setState({ ...INITIAL, mode, phase: 'requesting', torch: session.torch,
      records: recordsRef.current.length, diagnosticFrames: diagRef.current.count })

    try {
      const stream = await openCamera(mode)
      if (sessionRef.current !== session) {
        releaseCamera(stream)
        return
      }

      session.stream = stream
      const track = stream.getVideoTracks()[0]
      const facing = track?.getSettings?.().facingMode
      if (!track || facing === (mode === 'face' ? 'environment' : 'user')) throw new DOMException('Requested camera missing', 'NotFoundError')
      session.track = track
      session.onEnded = () => finish('The camera disconnected. Start a new measurement to reconnect.', 'error')
      track.addEventListener('ended', session.onEnded)

      const video = videoRef.current
      video.srcObject = stream
      let torchPromise = Promise.resolve(mode === 'face' ? 'Off' : 'Unsupported')
      const torchLimitMessage = 'Flashlight limit reached. Camera stopped. Let the phone cool if it feels warm.'
      if (mode === 'contact' && canTorch(track)) {
        session.lease = reserveTorch()
        if (session.lease === null) {
          finish('Another tab is using the flashlight. Stop that measurement first.')
          return
        }
        session.torchDeadline = performance.now() + TORCH_SECONDS * 1000
        session.torchTimer = setTimeout(() => finish(torchLimitMessage), TORCH_SECONDS * 1000)
        torchPromise = enableTorch(track)
      }
      let previewTimer
      try {
        const previewTimeout = new Promise((_, reject) => {
          previewTimer = setTimeout(() => reject(new DOMException('Preview timed out', 'AbortError')), 8000)
          session.cancelPreview = () => reject(new DOMException('Preview cancelled', 'AbortError'))
        })
        await Promise.race([video.play(), previewTimeout])
      } finally {
        clearTimeout(previewTimer)
        session.cancelPreview = null
      }
      if (sessionRef.current !== session) return

      session.started = performance.now()
      session.startedAt = Date.now()
      session.lastFrameAt = session.started
      session.opticsOptions = singleShotOptions(track)
      if (diagnostics) {
        session.diag = { wallTime: session.startedAt, mode, frames: [], windows: [], events: [] }
        diagRef.current.sessions.push(session.diag)
        event(session, 'camera', 'initial-capabilities', { capabilities: cameraOptics(track, true), settings: cameraOptics(track),
          singleShot: session.opticsOptions, torchLimitSeconds: session.lease ? TORCH_SECONDS : null })
      }
      setState((prior) => ({ ...prior, phase: 'running', optics: session.optics }))
      torchPromise.then((torch) => {
        if (sessionRef.current !== session) return
        session.torch = torch
        event(session, 'event', 'torch-status', { torch })
        setState((prior) => ({ ...prior, torch }))
      })

      session.cancelFrames = watchFrames(video, (frame, now) => {
        if (sessionRef.current !== session) return
        session.lastFrameAt = now
        session.frameStall = false
        if (session.torchDeadline && now >= session.torchDeadline) {
          finish(torchLimitMessage)
          return
        }
        const { frames } = session
        const previous = frames.at(-1)
        frames.push(frame)
        while (frames[0].t < frame.t - WINDOW_SECONDS - 2) frames.shift()
        readCameraSettings(session, frame, now)
        if (!session.opticsAttempted && session.torch !== 'Checking' && Object.keys(session.opticsOptions).length && session.goodSince !== null &&
            frame.t - session.goodSince > 1.65 && !frameProblem(frame, mode)) {
          session.opticsAttempted = true
          session.disruption = 'exposure'
          session.disruptionUntil = frame.t + 0.80
          requestSingleShot(track, session.opticsOptions).then((result) => {
            if (sessionRef.current !== session) return
            const confirmed = Object.entries(result.requested).filter(([key, value]) => result.readback[key] === value).map(([key]) => key)
            session.optics = confirmed.length ? 'Single-shot' : 'Browser-managed'
            event(session, 'camera', 'single-shot-request', { ...result, confirmed }, session.frames.at(-1)?.t)
          })
        }
        const { frameGate, windowChanged } = updateSignal(session, frame, previous)
        graphRef.current.channel = session.traceChannel
        graphRef.current.polarity = session.polarity

        const elapsed = (now - session.started) / 1000
        const firstIndex = frames.findIndex((sample) => sample.t >= frame.t - 2)
        const first = frames[firstIndex]
        const span = frame.t - first.t
        const callbacks = frames.length - 1 - firstIndex
        const count = frame.frameNumber !== null && first.frameNumber !== null
          ? frame.frameNumber - first.frameNumber
          : callbacks
        session.fps = span > 0.35 && count > 0 ? count / span : null
        if (session.diag) {
          const sampling = { t: frame.t, elapsedMs: elapsed * 1000 }
          if (windowChanged) session.diag.windows.push({ ...sampling, result: session.reading })
          session.diag.frames.push({ ...frame, ...sampling, fps: session.fps, callbackFps: span > 0.35 ? callbacks / span : null,
            reason: session.reading?.reason ?? 'accepted', gate: frameGate ?? session.reading?.details?.gate, bpm: session.reading?.bpm })
          if (++diagRef.current.count >= MAX_DIAGNOSTIC_FRAMES) {
            finish('Diagnostic capture stopped at the frame limit. Download the log and reset to continue.')
            return
          }
        }

        if (now - session.lastPublish < 125) return
        session.lastPublish = now
        const reliable = Boolean(session.reading?.bpm)
        const qualityChanged = reliable !== (session.loggedReliable ?? false)
        if (elapsed >= 1 && (now - session.lastRecord >= 1000 || qualityChanged)) {
          session.lastRecord = now
          session.loggedReliable = reliable
          recordsRef.current.push(`${makeRecord(session, elapsed, frame)},${mode}`)
        }

        setState({ phase: 'running', notice: '', mode, torch: session.torch, elapsed, fps: session.fps, optics: session.optics,
          rgb: frame.rgb, reading: session.reading, pulses: session.pulses,
          collected: session.collected, records: recordsRef.current.length, diagnosticFrames: diagRef.current.count,
          torchLeft: session.torchDeadline ? Math.max(0, Math.ceil((session.torchDeadline - now) / 1000)) : null })
      }, (error) => finish(cameraError(error, mode), 'error'), mode)

      session.watchdog = setInterval(() => {
        const stalled = performance.now() - session.lastFrameAt
        if (stalled < 750) return
        if (stalled > 5000) {
          finish('The camera stopped sending frames. Start a new measurement to reconnect.', 'error')
          return
        }
        if (!session.frameStall) event(session, 'event', 'frame-watchdog', { stalledMs: stalled, staleAfterMs: 750 }, session.frames.at(-1)?.t)
        session.frameStall = true
        session.goodSince = null
        session.reading = { reason: 'frames' }
        session.collected = 0
        setState((prior) => ({ ...prior, reading: session.reading, fps: null, collected: 0,
          elapsed: (performance.now() - session.started) / 1000 }))
      }, 300)
    } catch (error) {
      if (sessionRef.current === session) finish(cameraError(error, mode), 'error')
    }
  }, [finish])

  const reset = useCallback(() => {
    finish('', 'idle', false)
    recordsRef.current = []
    diagRef.current = { sessions: [], count: 0 }
    graphRef.current = { frames: [], channel: null, polarity: -1 }
    setState({ ...INITIAL })
  }, [finish])

  function download() {
    if (!recordsRef.current.length) return
    saveCsv([CSV_HEADER, ...recordsRef.current].join('\r\n') + '\r\n', 'heart-rate')
  }

  function downloadDiagnostics() {
    if (!sessionRef.current && diagRef.current.count) saveCsv(diagnosticCsv(diagRef.current.sessions), 'ppg-diagnostics')
  }

  return { state, videoRef, graphRef, start, stop: () => finish(), reset, download, downloadDiagnostics,
    tooWarm: () => finish('Flashlight and camera stopped. Let the phone cool before trying the fingertip mode again.') }
}
