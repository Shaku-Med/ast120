import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Production builds get a strict CSP. Dev is left alone because the React refresh
// preamble is an inline script. 'wasm-unsafe-eval' is what WebAssembly needs.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const csp = (): Plugin => ({
  name: 'orbital-csp',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
})

// The multiplayer server (server/) listens here; the proxy keeps the socket same origin.
const wsProxy = { target: 'ws://127.0.0.1:8090', ws: true }

export default defineConfig({
  plugins: [react(), tailwindcss(), csp()],
  server: { port: 5173, strictPort: true, host: '127.0.0.1', proxy: { '/ws': wsProxy } },
  preview: { port: 4173, strictPort: true, host: '127.0.0.1', proxy: { '/ws': wsProxy } },
})
