# Internet Heart Rate Monitor v1.0

A retro, mobile-responsive optical pulse monitor built with Vite, React, plain CSS, and browser camera APIs. Fingertip mode uses the rear camera and a time-limited torch when available. Face Camera uses the front camera and ambient light. Frame processing and CSV export run locally, and the app discards video frames after sampling.

## Run locally

Use Node.js 20.19+ or 22.12+ and npm. Run these commands from `internet-heart-rate-monitor`.

```sh
npm ci
npm run dev
npm test
npm run build
npm run preview
```

`npm test` runs the Node test runner. Synthetic camera signals are confined to `test/` and are excluded from the production application. The development server defaults to `http://localhost:5173`, and the production preview defaults to `http://localhost:4173`. Localhost can access the camera in supported browsers.

## Test on Android over HTTPS

Open the site as a top-level tab in a current version of Android Chrome. An ordinary `http://192.168.x.x` address is not a secure camera origin. Chrome must trust the certificate for a LAN address. [MDN camera access requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

### Vercel preview

Open the HTTPS URL from a preview deployment using the steps below. No local certificates or USB cable are needed.

### Trusted LAN HTTPS

1. Install [mkcert](https://github.com/FiloSottile/mkcert) and run `mkcert -install` on the computer. Put the phone and computer on the same network.
2. From the website project, create a certificate that includes the computer’s actual LAN address. The following PowerShell example uses `192.168.1.25`.

   ```powershell
   New-Item -ItemType Directory -Force certs | Out-Null
   mkcert -cert-file certs/dev.pem -key-file certs/dev-key.pem 192.168.1.25 localhost 127.0.0.1
   $env:PPG_HTTPS = '1'
   npm run dev -- --host 0.0.0.0 --port 5173 --strictPort
   ```

3. Use `mkcert -CAROOT` to locate the development CA. Install its public `rootCA.pem` certificate as a user CA on the test phone. Android may require a `.crt` extension and offers certificate installation in its security settings. Keep the CA private key and the server private key on the computer.
4. Open `https://192.168.1.25:5173` using the real IP address and confirm that Chrome trusts the origin. If the phone cannot reach the address, check the computer firewall and wireless network isolation. After testing, remove the test CA from the phone if it is no longer needed.

### Android Debug Bridge over USB

Alternatively, with USB debugging enabled and the device authorized, run the ordinary development server and forward the local port with `adb reverse tcp:5173 tcp:5173`. On the phone, open `http://localhost:5173`. This uses Chrome’s secure-context exception for localhost. [Chrome Android remote debugging](https://developer.chrome.com/docs/devtools/remote-debugging)

## Deploy to Vercel

1. Commit the project and import the repository into Vercel. If the website is in a larger repo, set **Root Directory** to `internet-heart-rate-monitor`. If the website is its own repo, use the repository root.
2. Select the **Vite** framework preset. Use `npm run build` as the build command and `dist` as the output directory. No environment variables are required.
3. Deploy, then open the Vercel-provided HTTPS URL in Android Chrome and grant camera access when prompted. [Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite)

## What the CMF Phone 1 export shows

The phone averaged 29.90 FPS over 129.44 seconds, so a persistently low frame rate is unlikely. Average RGB of 194.24, 32.82 and 12.76 indicates a strongly red-lit image. The lower green and blue levels leave less room above the black level and make quantization or clipping plausible. Averages alone cannot reveal clipped pixels, dropped-frame bursts, drift, motion, or whether any color carried a usable pulse. The previous `weak` result combined several rejection paths, and its roughly one-second CSV samples were too sparse to reconstruct the pulse waveform. Camera auto-exposure, white balance and compression can alter smartphone PPG signals. [Smartphone camera PPG calibration study](https://pmc.ncbi.nlm.nih.gov/articles/PMC10705321/)

The earlier tests used regularly shaped synthetic pulses and, in most cases, a much brighter green channel. The new cases use the reported color levels with timing jitter, quantized ROI means, low modulation and exposure drift. They test both a recoverable pulse and an otherwise comparable no-pulse input. They are engineering test cases based on the report. A fresh per-frame recording is needed to identify the gate that failed on the phone.

## How readings work

- Both modes request up to 30 fps and retain each sampled frame’s own media timestamp. Fingertip mode samples a central patch. Face Camera samples the forehead and two cheeks using on-screen guides. Face alignment is manual and the best usable region must agree in frequency and waveform with at least one other region.
- After at least 15 seconds of usable data, the estimator resamples a rolling window of up to 20 seconds. Fingertip signals are divided by a slowly varying per-channel brightness baseline before filtering. Face Camera uses overlap-add Plane-Orthogonal-to-Skin (POS) projection across normalized red, green and blue to reduce shared brightness changes. Both modes use a zero-phase bandpass, robust peak interval checks, and an independent spectral estimate. The estimate range is approximately 42–210 BPM. [Original POS paper](https://sstuijk.estue.nl/publications/tbme16-algorithmic-rppg.pdf)
- Supported cameras are asked once for `single-shot` exposure or white balance after stable placement. The app waits for the optics to settle and checks settings readback. Readback indicates the mode Chromium reports. Exposure and white-balance locking depend on the hardware and browser. The diagnostic log records available settings, image-based brightness steps, motion and clipping even when the device exposes little metadata. [MediaStream Image Capture specification](https://w3c.github.io/mediacapture-image/)
- A small signal needs strong interval regularity, spectral concentration and measured SNR. Clipping, periods of irregular frame delivery, illumination steps, competing spectral peaks, strong achromatic oscillation and inconsistent sources can suppress the BPM. The raw graphs show an eight-second view with individual scales. The session CSV records about once per second and at reliability transitions.

## Record a diagnostic run

1. Choose **Fingertip** or **Face Camera** and enable **Record diagnostic log** before starting.
2. Start the measurement and leave it steady as long as comfortable. For Face Camera, keep your forehead and both cheeks in the targets in diffuse front lighting. Keep the phone still and avoid flickering lamps or moving shadows.
3. Stop, then select **Download diagnostics CSV**. Keep the downloaded file if you want to compare it with a later run. Reset clears the frame and summary logs in memory. Diagnostic capture stops at 36,000 recorded frames across runs until reset.

The diagnostic CSV contains several row types. Filter its `kind` column to view a single type. Each run has its own `session_utc` and `mode`.

| Kind | Data |
| --- | --- |
| `frame` | One row per callback analyzed, with original media timestamp, callback time, optional capture time, presented frame number, callback FPS and presented FPS, RGB, per-channel black-level and highlight clipping, coverage, and current gate. Face rows also have regional RGB and spatial statistics in `details_json`. |
| `window` | Exact decision and evidence for each estimation window, including cadence, a failed quality gate, disagreement or accepted rates. |
| `source` | Per-channel or per-face-region modulation, noise, SNR, competing frequencies, interval features by polarity, and the first criterion that excluded that source. |
| `peak` | Candidate timestamp and polarity with the reason it was rejected, replaced, or retained for interval analysis. `details_json.windowEnd` identifies the associated analysis window. |
| `camera`, `event` | Exposed camera settings and capability changes, exposure adjustment requests and readback, torch state, watchdog stalls and shutdown. Device identifiers are excluded. |

Filtered columns on `frame` rows are reconstructed with the app’s filters in overlapping blocks and mapped back to original frame timestamps. They restart across camera gaps. They are relative intensity for RGB and projection units for facial POS, with no display polarity applied. They can differ near edges from the values in an individual live analysis window. `band_snr_db` compares power near the dominant frequency to the rest of the analysis band. `high_frequency_snr_db` compares pulse-band RMS with the RMS removed by a 5.5 Hz low-pass. The approximate UTC timestamps map the browser callback clock to wall time. Media timestamps are the preferred time axis for signal analysis. Diagnostic files contain physiological information and should be shared only with an intended recipient.

## Torch cutoff

The torch request starts a 25-second timer before the browser tries to switch it on. At the limit, the app releases the camera and turns off the torch. You can start a new measurement as soon as capture stops. Face Camera uses ambient light.

The mobile browser cannot measure the phone’s surface temperature, and the timer is a software limit. If the phone becomes uncomfortable sooner, tap **Too warm? Stop now** immediately and wait until the phone is comfortable before starting a new fingertip measurement. The emergency stop remains visible while the torch timer is running. Stop, Reset, tab hiding and page exit also release camera tracks. [Web Sensor APIs](https://developer.mozilla.org/en-US/docs/Web/API/Sensor_APIs) · [Android native temperature API](https://developer.android.com/reference/android/os/HardwarePropertiesManager)

Photoplethysmography measures the change in light returning from tissue as blood volume changes through the pulse cycle. Hemoglobin absorbs light, which changes the brightness recorded by the camera. This is an experimental optical pulse monitor and is **not a certified medical device**. Periodic motion and device-specific exposure can still affect results. [Smartphone contact PPG study](https://pmc.ncbi.nlm.nih.gov/articles/PMC3476722/)

## Physical-device checklist

- [ ] Start in Android Chrome on a CMF Phone 1. Grant permission and confirm the preview comes from the rear lens near the flash. Confirm that no microphone permission is requested.
- [ ] Confirm the torch visibly turns on and the status agrees. Confirm it shuts off by the displayed time limit and that Start Measurement becomes available again. End the run immediately if the phone feels uncomfortable. On a camera without torch controls, verify the unsupported warning.
- [ ] Cover the lens and flash gently, rest your hand on a steady surface, and verify the raw readings and FPS change with the live camera. The BPM should remain `---` until at least 15 seconds of usable data are available.
- [ ] Verify that a stable finger position produces a waveform, BPM, selected channel and increasing pulse count. For a basic engineering comparison, record the same resting period with a separate reference device or count your pulse manually for a full minute. Repeat with different finger positions and record any discrepancies.
- [ ] Remove the finger, move it, or change the pressure enough to darken or clip the camera image. Check for an unreliable-signal warning and cleared BPM. Restore a steady position and verify a fresh estimate can appear.
- [ ] Press **Too warm? Stop now**, Stop, or Reset, and background the tab or navigate away in separate runs. Confirm the flashlight goes out and Android’s camera indicator clears each time.
- [ ] Choose **Face Camera** and check that the correct front lens is used, the flashlight stays off, and moving away from the guides or strong lighting changes suppress the BPM. Record a steady-window comparison against a reference.
- [ ] Deny camera access, block it in site settings, and retry with a browser/device that has no rear camera. Confirm that each case shows usable instructions.
- [ ] Export both CSVs after a diagnostic run. Confirm unreliable summary rows have blank BPM and diagnostic `frame` rows have timestamps and RGB at about the camera cadence. Inspect `window`, `source`, and `peak` rows for the rejection reasons. Verify the layout in portrait and landscape.
