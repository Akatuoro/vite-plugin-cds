import { defineConfig } from 'vite'
import { cds } from '../../index.js';

export default defineConfig({
  plugins: [ cds() ],
  root: './',
})
