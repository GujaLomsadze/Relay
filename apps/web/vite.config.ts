import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Dev: the dashboard runs on Vite, the API on the relay server.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': { target: 'http://127.0.0.1:7777', ws: true } } },
})
