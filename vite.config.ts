import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg)$/i
const virtualId = 'virtual:product-images'
const resolvedVirtualId = `\0${virtualId}`

function scanProductImages(rootDir: string) {
  const productsDir = path.join(rootDir, 'public', 'products')
  const map: Record<string, string[]> = {}

  if (!fs.existsSync(productsDir)) return map

  for (const entry of fs.readdirSync(productsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue

    const folder = path.join(productsDir, entry.name)
    const files = fs
      .readdirSync(folder)
      .filter((file) => IMAGE_EXT.test(file))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((file) => `/products/${entry.name}/${encodeURIComponent(file)}`)

    if (files.length > 0) map[entry.name] = files
  }

  return map
}

function productImagesPlugin(): Plugin {
  let rootDir = process.cwd()

  return {
    name: 'product-images',
    configResolved(config) {
      rootDir = config.root
    },
    configureServer(server) {
      const watchDir = path.join(rootDir, 'public', 'products')
      server.watcher.add(watchDir)
      server.watcher.on('all', (_event, file) => {
        if (file.replaceAll('\\', '/').includes('/public/products/')) {
          const module = server.moduleGraph.getModuleById(resolvedVirtualId)
          if (module) server.moduleGraph.invalidateModule(module)
          server.ws.send({ type: 'full-reload' })
        }
      })
    },
    resolveId(id) {
      if (id === virtualId) return resolvedVirtualId
    },
    load(id) {
      if (id === resolvedVirtualId) {
        return `export default ${JSON.stringify(scanProductImages(rootDir))}`
      }
    },
  }
}

export default defineConfig({
  plugins: [productImagesPlugin(), react(), tailwindcss()],
})
