import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useCharts } from './charts.js'
import { CHANNELS, FACE_REGIONS, MIN_SECONDS } from './signal.js'
import { TORCH_SECONDS } from './torchSafety.js'
import { SIGNAL_MESSAGES, useMonitor } from './useMonitor.js'
import './style.css'

const DIGITS = ['abcfed', 'bc', 'abdeg', 'abcdg', 'bcfg', 'acdfg', 'acdefg', 'abc', 'abcdefg', 'abcdfg']

function PixelIcon({ name, className = '' }) {
  return <img alt="" className={`pixel-icon ${className}`} src={`${import.meta.env.BASE_URL}${name}.png`} />
}

function Panel({ title, meta, icon, id, className, children }) {
  return (
    <section className={`panel ${className}`} id={id} aria-labelledby={`${id}-title`}>
      <header className="panel-title">
        <h2 id={`${id}-title`}>{icon && <PixelIcon name={icon} />}{title}</h2>
        {meta && <span className="panel-meta">{meta}</span>}
      </header>
      {children}
    </section>
  )
}

function DigitalDisplay({ bpm }) {
  const digits = bpm ? `${bpm}`.padStart(3, ' ') : '---'
  return (
    <output className="digital" aria-label="Estimated heart rate" aria-live="off">
      <span className="visually-hidden">{bpm ? `${bpm} BPM` : '---'}</span>
      {[...digits].map((digit, index) => {
        const lit = digit === '-' ? 'g' : DIGITS[digit] ?? ''
        return <span className="digit" aria-hidden="true" key={index}>
          {[...'abcdefg'].map((segment) => <i className={`segment seg-${segment}${lit.includes(segment) ? ' lit' : ''}`} key={segment} />)}
        </span>
      })}
    </output>
  )
}

function formatTime(seconds) {
  const whole = Math.floor(seconds)
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`
}

function Monitor() {
  const { state, videoRef, graphRef, start, stop, reset, download, downloadDiagnostics, tooWarm } = useMonitor()
  const [mode, setMode] = useState('contact')
  const [diagnostics, setDiagnostics] = useState(false)
  const charts = useCharts(graphRef, state.phase)
  const { phase, reading, torch } = state
  const active = phase === 'running'
  const busy = active || phase === 'requesting'
  const face = (busy ? state.mode : mode) === 'face'
  const reason = reading?.reason
  const faceIssues = { weak: 'face-weak', motion: 'face-motion', dark: 'face-light', saturated: 'face-light' }
  const issue = face ? faceIssues[reason] ?? reason : reason
  const warning = active && SIGNAL_MESSAGES[issue]
  const unsupported = torch === 'Unsupported' || torch === 'Unavailable'
  const notice = state.notice || (warning ? warning : {
    idle: face ? 'Ready. Start a measurement to activate your front camera.' : 'Ready. Start a measurement to activate your rear camera.',
    requesting: 'Waiting for camera permission and preview…',
    running: reading?.bpm ? (face ? 'Pulse detected. Keep your face in the guides.' : 'Pulse detected. Keep your fingertip steady to continue measuring.') :
      face ? 'Face a steady light. Align bare skin on your forehead and cheeks with the guides and hold still.' :
        'Cover the rear lens and flash gently. Hold still for at least 15 seconds.',
    stopped: state.records ? 'Measurement stopped. You can download the session log below.' : 'Measurement stopped.',
  }[phase])
  const quality = reading?.bpm ? 'Reliable' : warning ? 'Unreliable' : active ? 'Collecting' : 'Standby'
  const statusTone = reading?.bpm ? 'good' : warning ? 'bad' : busy ? 'wait' : 'off'
  const cameraStatus = active ? 'CAMERA ACTIVE' : busy ? 'CONNECTING' : 'CAMERA OFF'
  const graphHint = phase === 'idle' || phase === 'requesting' ? 'Waiting for camera input' :
    !state.rgb ? 'No samples recorded' : active && state.elapsed < 1.2 ? 'Acquiring optical samples' : ''

  return (
    <>
      <div className="site-bar" id="top">
        <div className="container site-bar-inner">
          <span><PixelIcon name="computer" /> OPTICAL PULSE LABORATORY</span>
          <span className="privacy-tag"><i className="lamp good" /> LOCAL PROCESSING</span>
        </div>
      </div>
      <div className="container">
        <header className="masthead">
          <div className="brand">
            <PixelIcon name="heart" className="brand-heart" />
            <div>
              <h1>Internet Heart Rate Monitor <span>v1.0</span></h1>
              <p>Measure your pulse with your phone’s camera, using your fingertip or face.</p>
            </div>
          </div>
          <nav aria-label="Page sections">
            <div className="nav-links">
              <a href="#monitor" aria-current="location">Monitor</a>
              <a href="#instructions">How to measure</a>
              <a href="#technology">Technical information</a>
            </div>
            <span className="camera-state"><i className={`lamp ${active ? 'good' : busy ? 'wait' : 'off'}`} /> {cameraStatus}</span>
          </nav>
        </header>

        <main id="monitor">
          <div className={`notice ${warning || phase === 'error' ? 'notice-warning' : ''}`}>
            <span className="notice-icon" aria-hidden="true">{warning || phase === 'error' ? '!' : 'i'}</span>
            <div>
              <div role="status">{notice}</div>
              {unsupported && <div className="torch-warning" role="status">
                {torch === 'Unsupported' ? 'This camera or browser does not support flashlight control.' : 'The camera flashlight could not be turned on.'} A usable signal still requires light through the fingertip.
              </div>}
            </div>
          </div>

          <div className={`dashboard${face ? ' dashboard-face' : ''}`}>
            <div className="dashboard-left">
              <Panel id="pulse" className="pulse-panel" title="Pulse waveform" meta="8-SECOND VIEW" icon="scope">
                <div className="pulse-screen">
                  <div className="pulse-readouts">
                    <div className="bpm-block">
                      <span className="instrument-label">HEART RATE</span>
                      <div className="bpm-line"><DigitalDisplay bpm={reading?.bpm} /><span>BPM</span></div>
                    </div>
                    <div className="quality-block">
                      <span className="instrument-label" id="quality-label">SIGNAL QUALITY</span>
                      <div className="quality-value" aria-labelledby="quality-label"><i className={`lamp ${statusTone}`} /> {quality}</div>
                      <div className="quality-detail">{reading?.bpm ? `${reading.source}${state.mode === 'face' ? ' · POS' : ' channel'}` :
                        active && !warning ? `${Math.floor(state.collected)} / ${MIN_SECONDS} s collected` : busy ? 'Awaiting clean signal' : 'Awaiting measurement'}</div>
                    </div>
                  </div>
                  <div className="wave-wrap">
                    <canvas className="pulse-canvas" ref={charts.pulse} role="img" aria-label="Filtered pulse waveform over the last eight seconds" />
                    {graphHint && <span className="screen-hint">{graphHint}</span>}
                  </div>
                </div>
                <div className="panel-foot"><span><i className="trace-key" /> Filtered optical signal</span><span>Relative amplitude</span></div>
              </Panel>

              <Panel id="rgb" className="rgb-panel" title="Raw RGB intensity" meta="0–255 PIXEL VALUES" icon="channels">
                <div className="rgb-list">
                  {CHANNELS.map((channel, index) => (
                    <div className={`rgb-row rgb-${channel.toLowerCase()}`} key={channel}>
                      <div className="rgb-label"><span><i className="color-tile" /> {channel}</span>
                        <output aria-label={`${channel} intensity`} aria-live="off">{state.rgb ? state.rgb[index].toFixed(1) : '---'}</output>
                      </div>
                      <canvas className="rgb-canvas" ref={charts.channels[index]} role="img" aria-label={`${channel} camera intensity over the last eight seconds`} />
                    </div>
                  ))}
                </div>
                <div className="panel-foot"><span>{(state.rgb ? state.mode === 'face' : face) ? 'Average of three face regions' : 'Central region of each video frame'}</span><span>Auto-scaled</span></div>
              </Panel>
            </div>

            <div className="dashboard-right">
              <Panel id="controls" className="control-panel" title="Measurement controls" icon="computer">
                <fieldset className="mode-options" disabled={busy}>
                  <legend>Measurement mode</legend>
                  <label><input type="radio" name="mode" value="contact" checked={mode === 'contact'} onChange={() => setMode('contact')} /> Fingertip</label>
                  <label><input type="radio" name="mode" value="face" checked={mode === 'face'} onChange={() => setMode('face')} /> Face Camera</label>
                </fieldset>
                <div className="buttons">
                  <button type="button" className="start-button" onClick={() => start(mode, diagnostics)} disabled={busy}><span className="play-arrow" aria-hidden="true" /> Start Measurement</button>
                  <button type="button" onClick={stop} disabled={!busy}><span className="stop-square" aria-hidden="true" /> Stop Measurement</button>
                  <button type="button" onClick={reset} disabled={phase === 'idle' && !state.records && !state.diagnosticFrames}>Reset</button>
                  <button className="download-button" type="button" onClick={download} disabled={!state.records}><span aria-hidden="true">↓</span> Download CSV</button>
                  {busy && !face && state.torchLeft === null && <button className="warm-button" type="button" onClick={tooWarm}>Too warm? Stop now</button>}
                </div>
                {face ? <p className="heat-note">Face Camera uses ambient light with the flashlight off.</p> :
                  <p className="heat-note">{busy && state.torchLeft !== null ? `Automatic shutdown in ${state.torchLeft} s. ` : `Flashlight limit: ${TORCH_SECONDS} s. `}
                  Stop as soon as the phone feels uncomfortable.</p>}
                <div className="diagnostic-controls">
                  <label><input type="checkbox" checked={diagnostics} onChange={(event) => setDiagnostics(event.target.checked)} disabled={busy} /> Record diagnostic log</label>
                  {state.diagnosticFrames > 0 && <span className="diagnostic-count">{state.diagnosticFrames.toLocaleString()} frames</span>}
                  <button className="diagnostic-button" type="button" onClick={downloadDiagnostics} disabled={busy || !state.diagnosticFrames}>↓ Download diagnostics CSV</button>
                </div>
              </Panel>

              <Panel id="camera" className="camera-panel" title="Camera preview" icon="camera" meta={face ? 'FRONT LENS' : 'REAR LENS'}>
                <div className="camera-screen">
                  <video ref={videoRef} autoPlay muted playsInline aria-label={face ? 'Live front camera preview' : 'Live rear camera preview'} className={`${active ? 'video-live' : ''}${face ? ' mirrored' : ''}`} />
                  {(!active || !state.rgb) && <div className="camera-placeholder">
                    <PixelIcon name="camera" />
                    <span>{busy ? 'Opening camera…' : 'Camera is off'}</span>
                  </div>}
                  {active && !!state.rgb && (face ? <div className="face-guide" aria-hidden="true">
                    <span className="face-outline" />
                    {FACE_REGIONS.map((region) => <span key={region.name} className="face-sample" style={{
                      left: `${100 * region.x}%`, top: `${100 * region.y}%`, width: `${100 * region.width}%`, height: `${100 * region.height}%`,
                    }} />)}
                  </div> : <span className="reticle" aria-hidden="true" />)}
                </div>
                <div className="panel-foot"><span><i className="aim-mark" aria-hidden="true" /> {face ? 'Forehead and cheek guides' : 'Central sampling area'}</span><span>Live only</span></div>
              </Panel>

              <Panel id="session" className="session-panel" title="Session readings" icon="table">
                <table className="session-table">
                  <tbody>
                    <tr><th scope="row">Camera frame rate</th><td>{active || phase === 'stopped' ? state.fps?.toFixed(1) ?? '---' : '---'} <span>FPS</span></td></tr>
                    <tr><th scope="row">Flashlight</th><td className={unsupported ? 'torch-unavailable' : ''}><i className={`lamp ${torch === 'On' ? 'good' : torch === 'Off' ? 'off' : 'wait'}`} /> {torch}</td></tr>
                    <tr><th scope="row">Camera exposure / color</th><td>{state.optics}</td></tr>
                    <tr><th scope="row">Measurement duration</th><td>{formatTime(state.elapsed)}</td></tr>
                    <tr><th scope="row">Detected pulses</th><td>{state.pulses}</td></tr>
                  </tbody>
                </table>
              </Panel>
            </div>
          </div>

          <div className="information">
            <Panel id="instructions" className="info-panel" title="How to measure" icon="table">
              <ol>
                <li>Open this page over HTTPS in Chrome on your phone.</li>
                <li>Tap <strong>Start Measurement</strong> and allow camera access.</li>
                <li><strong>Fingertip.</strong> Gently cover the active rear lens and flash. Hold still for at least 15 seconds.</li>
                <li><strong>Face Camera.</strong> Place the phone at eye level in steady front lighting. Fit your forehead and cheeks into the preview guides and stay still for at least 15 seconds. Keep the flashlight off.</li>
              </ol>
              <p>The browser cannot read phone surface temperature. Fingertip mode turns the torch off automatically after {TORCH_SECONDS} seconds. Use <strong>Too warm? Stop now</strong> as soon as the phone feels uncomfortable.</p>
            </Panel>
            <Panel id="technology" className="info-panel" title="Technical information" icon="scope">
              <p>Photoplethysmography (PPG) measures how light returning from the fingertip changes with each pulse. Blood absorbs light, so as blood volume rises and falls, the camera sees small changes in colour intensity.</p>
              <p>Fingertip mode compares normalized red, green and blue. Face Camera combines the colors in three skin regions and requires agreement across at least two. Both compare pulse intervals with an independent frequency estimate.</p>
              <p>Enable diagnostic logging before starting and export after stopping. The CSV contains frame-level color and signal metrics. Camera footage stays on this device.</p>
              <p><a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC3476722/" target="_blank" rel="noreferrer">Read about smartphone PPG</a></p>
            </Panel>
          </div>
          <p className="disclaimer"><strong>Experimental optical pulse monitor.</strong> This website is not a certified medical device.</p>
          {active && !face && state.torchLeft !== null && <aside className="heat-strip" aria-label="Flashlight safety">
            <span>FLASHLIGHT LIMIT · {state.torchLeft} s</span>
            <button type="button" className="warm-button" onClick={tooWarm}>Too warm? Stop now</button>
          </aside>}
        </main>

        <footer><span><PixelIcon name="computer" /> Best viewed at 800 × 600 resolution.</span><a href="#top">Back to top ↑</a></footer>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')).render(<Monitor />)
