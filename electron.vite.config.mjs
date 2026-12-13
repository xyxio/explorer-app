import { defineConfig } from "electron-vite"
import Vue from '@vitejs/plugin-vue'

export default defineConfig({
    main: {},
    preload:{},
    renderer:{
        plugins:[Vue()]
    }
})

