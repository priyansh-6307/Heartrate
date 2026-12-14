import { useEffect, useRef } from 'react'
import { MAX_FRAME_GAP, pulseTrace } from './signal.js'

const SECONDS = 8
const RAW_COLORS = ['#fa6469', '#66eb85', '#759dff']

function draw(canvas, data, channel) {
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (!width || !height) return
  const ratio = Math.min(devicePixelRatio || 1, 2)
  const pixelWidth = Math.round(width * ratio)
  const pixelHeight = Math.round(height * ratio)
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
  }

  const context = canvas.getContext('2d')
  if (!context) return
  const pulse = channel === undefined
  const right = width - (pulse ? 12 : 25)
  const left = pulse ? 12 : 0
  const top = pulse ? 8 : 4
  const bottom = height - (pulse ? 23 : 4)
  const plotHeight = bottom - top
  const plotWidth = right - left
  const frames = data.frames
  const t = frames.at(-1)?.t ?? 0
  const start = t - SECONDS
  const view = frames.filter((frame) => frame.t >= start)

  context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0)
  context.fillStyle = pulse ? '#07100c' : '#0b100e'
  context.fillRect(0, 0, width, height)
  context.lineWidth = 1

  const divisions = width < 360 && pulse ? 8 : 16
  context.strokeStyle = pulse ? '#1d3a28' : '#232f2a'
  context.beginPath()
  for (let i = 0; i <= divisions; i++) {
    const x = Math.round(left + (i / divisions) * plotWidth) + 0.5
    context.moveTo(x, top)
    context.lineTo(x, bottom)
  }
  const rows = pulse ? 6 : 2
  for (let i = 0; i <= rows; i++) {
    const y = Math.round(top + (i / rows) * plotHeight) + 0.5
    context.moveTo(left, y)
    context.lineTo(right, y)
  }
  context.stroke()

  let points = []
  let min = 0
  let max = 255
  context.font = '10px "Courier New", monospace'
  context.fillStyle = '#85a390'
  if (pulse) {
    for (let second = 0; second <= SECONDS; second += SECONDS / 4) {
      context.textAlign = second === SECONDS ? 'left' : second === 0 ? 'right' : 'center'
      context.fillText(second ? `−${second}s` : 'NOW', right - (second / SECONDS) * plotWidth, height - 7)
    }
    const selected = data.channel ?? (data.mode === 'face' ? 0 : [1, 0, 2].find((index) => view.length && view.at(-1).clipped[index] < 0.36) ?? 1)
    points = pulseTrace(frames.filter((frame) => frame.t >= start - 1), selected, data.polarity, data.mode)
      .filter((point) => point.t >= start)
    const abs = points.map(({ value }) => Math.abs(value)).sort((a, b) => a - b)
    max = Math.max(0.00028, (abs[Math.floor(abs.length * 0.97)] ?? 0) * 1.26)
    min = -max
  } else {
    points = view.map((frame) => ({ t: frame.t, value: frame.rgb[channel] }))
    if (points.length) {
      const values = points.map(({ value }) => value)
      const low = Math.min(...values)
      const high = Math.max(...values)
      const padding = Math.max(1.5, (7 - high + low) / 2)
      min = Math.max(0, Math.floor(low - padding))
      max = Math.min(255, Math.ceil(high + padding))
    }
    context.textAlign = 'right'
    context.fillText(String(max), width - 3, top + 8)
    context.fillText(String(min), width - 3, bottom - 1)
  }

  if (!points.length) return
  context.save()
  context.beginPath()
  context.rect(left, top, plotWidth + 1, plotHeight + 1)
  context.clip()
  context.strokeStyle = pulse ? '#7dff91' : RAW_COLORS[channel]
  context.lineWidth = pulse ? 1.6 : 1.2
  context.beginPath()
  let previous
  for (const point of points) {
    const x = left + ((point.t - start) / SECONDS) * plotWidth
    const y = bottom - (point.value - min) / (max - min) * plotHeight
    if (!previous || point.t - previous.t > MAX_FRAME_GAP) context.moveTo(x, y)
    else context.lineTo(x, y)
    previous = point
  }
  context.stroke()
  context.restore()
}

export function useCharts(graphRef, phase) {
  const pulse = useRef(null)
  const red = useRef(null)
  const green = useRef(null)
  const blue = useRef(null)

  useEffect(() => {
    const canvases = [red.current, green.current, blue.current]
    function redraw() {
      const data = graphRef.current
      draw(pulse.current, data)
      canvases.forEach((canvas, channel) => draw(canvas, data, channel))
    }
    const observer = new ResizeObserver(redraw)
    for (const canvas of [pulse.current, ...canvases]) observer.observe(canvas)
    redraw()
    const interval = phase === 'running' ? setInterval(redraw, 75) : null
    return () => {
      clearInterval(interval)
      observer.disconnect()
    }
  }, [graphRef, phase])

  return { pulse, channels: [red, green, blue] }
}
