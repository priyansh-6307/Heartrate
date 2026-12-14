import { FACE_REGIONS, summarizePixels } from './signal.js'

const rearCamera = {
  width: { ideal: 640 },
  height: { ideal: 480 },
  frameRate: { ideal: 30, max: 30 },
}

export async function openCamera(mode = 'contact') {
  if (!window.isSecureContext) throw new DOMException('Secure context required', 'InsecureContext')
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('Camera API unavailable', 'NotSupportedError')
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { ...rearCamera, facingMode: { exact: mode === 'face' ? 'user' : 'environment' } },
  })
}

function applyAdvanced(track, options) {
  const constraints = track.getConstraints?.() ?? {}
  const advanced = (constraints.advanced ?? []).map((entry) => {
    return Object.fromEntries(Object.entries(entry).filter(([key]) => !(key in options)))
  }).filter((entry) => Object.keys(entry).length)
  return track.applyConstraints({ ...constraints, advanced: [...advanced, options] })
}

export async function setTorch(track, on) {
  // Chromium exposes torch through the video track's advanced constraints.
  await applyAdvanced(track, { torch: on })
}

export function canTorch(track) {
  const torch = track.getCapabilities?.().torch
  return torch === true || Boolean(torch?.includes?.(true))
}

export async function enableTorch(track) {
  try {
    if (!canTorch(track)) return 'Unsupported'
    if (track.readyState !== 'live') return 'Off'
    await setTorch(track, true)
    return track.getSettings?.().torch === false ? 'Unavailable' : 'On'
  } catch {
    return 'Unavailable'
  }
}

const OPTICS = ['width', 'height', 'frameRate', 'facingMode', 'torch', 'exposureMode', 'exposureTime',
  'exposureCompensation', 'whiteBalanceMode', 'colorTemperature', 'focusMode', 'focusDistance', 'iso', 'brightness']

export function cameraOptics(track, capabilities = false) {
  const values = capabilities ? track.getCapabilities?.() : track.getSettings?.()
  return Object.fromEntries(OPTICS.filter((key) => values?.[key] !== undefined).map((key) => [key, values[key]]))
}

export function singleShotOptions(track) {
  const capabilities = track.getCapabilities?.()
  return Object.fromEntries(['exposureMode', 'whiteBalanceMode'].filter((key) =>
    capabilities?.[key]?.includes?.('single-shot')).map((key) => [key, 'single-shot']))
}

export async function requestSingleShot(track, options) {
  try {
    await applyAdvanced(track, options)
    return { requested: options, readback: cameraOptics(track) }
  } catch (error) {
    return { requested: options, error: error.name, readback: cameraOptics(track) }
  }
}

export function releaseCamera(stream, torchRequested = false) {
  for (const track of stream.getTracks()) {
    if (torchRequested && track.kind === 'video' && track.readyState === 'live') setTorch(track, false).catch(() => {})
    // Stop synchronously even if the browser delays or rejects the torch constraint.
    track.stop()
  }
}

export function cameraError(error, mode = 'contact') {
  switch (error.name) {
    case 'InsecureContext': return 'Camera access requires HTTPS. Open the secure address and try again.'
    case 'NotAllowedError':
    case 'SecurityError': return 'Camera permission was blocked. Allow camera access in your browser’s site settings, then try again.'
    case 'NotFoundError':
    case 'OverconstrainedError': return mode === 'face' ? 'No front camera was found. Open this page on a device with a user-facing camera.' : 'No rear camera was found. Open this page in Chrome on a phone with a rear camera.'
    case 'NotReadableError':
    case 'AbortError': return 'The camera could not start. Close other apps or tabs using it, then try again.'
    case 'NotSupportedError': return 'Camera access is unavailable in this browser. Open the page directly in Android Chrome.'
    default: return 'The camera preview could not start. Reopen the page in your browser and try again.'
  }
}

export function watchFrames(video, onFrame, onError, mode = 'contact') {
  const canvas = document.createElement('canvas')
  const size = 36
  canvas.width = size
  canvas.height = size * (mode === 'face' ? FACE_REGIONS.length : 1)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new DOMException('Canvas is unavailable', 'NotSupportedError')

  const usesVideoCallback = typeof video.requestVideoFrameCallback === 'function'
  let callbackId
  let lastTime = -Infinity
  let lastFrameNumber = -1
  let aspectRatio
  let stopped = false
  const contact = { x: 0.27, y: 0.27, width: 0.46, height: 0.46 }

  function drawRegion({ x, y, width, height }, index) {
    context.drawImage(video, x * video.videoWidth, y * video.videoHeight, width * video.videoWidth, height * video.videoHeight,
      0, index * size, size, size)
  }

  function schedule() {
    if (stopped) return
    callbackId = usesVideoCallback
      ? video.requestVideoFrameCallback(capture)
      : requestAnimationFrame(capture)
  }

  function capture(now, metadata) {
    try {
      const time = metadata?.mediaTime ?? video.currentTime
      const playback = metadata ? null : video.getVideoPlaybackQuality?.()
      const totalFrames = playback ? playback.totalVideoFrames - playback.droppedVideoFrames : 0
      const frameNumber = metadata?.presentedFrames ?? (totalFrames > 0 ? totalFrames : null)
      const advanced = frameNumber !== null ? frameNumber !== lastFrameNumber : time - lastTime >= 1 / 32

      if (video.readyState >= 2 && video.videoWidth && time > lastTime && advanced) {
        lastTime = time
        lastFrameNumber = frameNumber
        const ratio = video.videoWidth / video.videoHeight
        if (ratio !== aspectRatio) {
          aspectRatio = ratio
          video.parentElement.style.setProperty('--video-aspect', ratio)
        }
        let data
        if (mode === 'face') {
          FACE_REGIONS.forEach(drawRegion)
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
          const regionLength = size * size * 4
          const regions = FACE_REGIONS.map((_, index) => summarizePixels(pixels.subarray(index * regionLength, (index + 1) * regionLength), size))
          const average = (key, index) => regions.reduce((sum, region) => sum + (index === undefined ? region[key] : region[key][index]), 0) / regions.length
          const averageChannels = (key) => [0, 1, 2].map((index) => average(key, index))
          data = { regions, rgb: averageChannels('rgb'), clipped: averageChannels('clipped'),
            floor: averageChannels('floor'), ceiling: averageChannels('ceiling'), dark: average('dark'),
            spatial: regions.flatMap((region) => region.spatial) }
        } else {
          drawRegion(contact, 0)
          data = summarizePixels(context.getImageData(0, 0, size, size).data, size)
        }
        onFrame({ t: time, frameNumber, captureTime: metadata?.captureTime, ...data }, now)
      }
    } catch (error) {
      onError(error)
      return
    }
    schedule()
  }

  schedule()
  return () => {
    stopped = true
    if (usesVideoCallback) video.cancelVideoFrameCallback(callbackId)
    else cancelAnimationFrame(callbackId)
  }
}
