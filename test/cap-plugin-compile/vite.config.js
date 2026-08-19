import { defineConfig } from 'vite'
import { cap, node } from '../../index.js';

export default defineConfig({
  plugins: [ node(), cap() ],
  root: './',
})
