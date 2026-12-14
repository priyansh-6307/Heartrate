import assert from 'node:assert/strict'
import test from 'node:test'
import { releaseTorch, reserveTorch, TORCH_SECONDS, TORCH_STORAGE_KEY } from '../src/torchSafety.js'

test('torch lease protects active capture and permits restart immediately after shutdown', () => {
  const storage = new Map()
  globalThis.localStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key) }
  storage.set('ppg-torch-blocked-until', '999999')
  const now = 100000
  const until = reserveTorch(now)
  assert.equal(TORCH_SECONDS, 25)
  assert.equal(until, now + TORCH_SECONDS * 1000)
  assert.equal(Number(storage.get(TORCH_STORAGE_KEY)), until)
  assert.equal(reserveTorch(now + 1000), null)
  releaseTorch(until)
  assert.equal(storage.has(TORCH_STORAGE_KEY), false)
  const restarted = reserveTorch(now + 1000)
  assert.equal(restarted, until + 1000)
  releaseTorch(until)
  assert.equal(reserveTorch(restarted - 1), null)
  assert.equal(reserveTorch(restarted), restarted + TORCH_SECONDS * 1000)
})
