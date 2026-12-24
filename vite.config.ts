
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import { validateHostedEnvironment } from './config/deploymentEnvironment.ts'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ command, mode }) => {
  const target = process.env.VERCEL_ENV || process.env.VITE_VERCEL_ENV
  if (command === "build" && (process.env.VERCEL === "1" || target)) {
    const env = loadEnv(mode, process.cwd(), "VITE_")
    validateHostedEnvironment(target, env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY)
  }
  return {
  plugins: [
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  }
})
