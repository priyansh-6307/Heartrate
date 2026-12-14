import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ command }) => ({
  plugins: [react()],
  server: {
    https: command === 'serve' && process.env.PPG_HTTPS === '1'
      ? {
          key: readFileSync(new URL('./certs/dev-key.pem', import.meta.url)),
          cert: readFileSync(new URL('./certs/dev.pem', import.meta.url)),
        }
      : undefined,
  },
}))
