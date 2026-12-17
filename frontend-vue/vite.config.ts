import tailwind from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue(), tailwind()],
  server: {
    port: 5174, strictPort: true,
    fs: { allow: ['.', '../frontend/src/api.ts'] },
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
})
