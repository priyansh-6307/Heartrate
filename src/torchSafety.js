export const TORCH_SECONDS = 25
export const TORCH_STORAGE_KEY = 'ppg-active-torch-until'
let localDeadline = 0

export function reserveTorch(now = Date.now()) {
  let saved = 0
  try { saved = Number(localStorage.getItem(TORCH_STORAGE_KEY)) || 0 } catch { /* Memory fallback. */ }
  if (Math.max(saved, localDeadline) > now) return null
  localDeadline = now + TORCH_SECONDS * 1000
  try { localStorage.setItem(TORCH_STORAGE_KEY, String(localDeadline)) } catch { /* Memory fallback. */ }
  return localDeadline
}

export function releaseTorch(lease) {
  if (lease === null || lease !== localDeadline) return
  localDeadline = 0
  try {
    if (Number(localStorage.getItem(TORCH_STORAGE_KEY)) === lease) localStorage.removeItem(TORCH_STORAGE_KEY)
  } catch { /* Memory fallback. */ }
}
