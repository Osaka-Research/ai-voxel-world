import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  base: "/ai-voxel-world/",
  worker: {
    format: "es"
  },
  build: {
    rollupOptions: {
      // Multi-page build: city.html is a separate entry point (the WebGPU/TSL city-generator
      // mode), not part of the voxel game's own module graph — kept that way deliberately so
      // upgrading three.js for it can't silently change behavior inside the voxel game bundle.
      input: {
        main: resolve(__dirname, "index.html"),
        city: resolve(__dirname, "city.html")
      }
    }
  }
});
