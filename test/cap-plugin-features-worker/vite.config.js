import { createConfig } from '../cap-plugin-features/vite.config.js';

// use pages from cap-plugin-features
const root = '../cap-plugin-features/pages'
export default createConfig({ root, worker: true });
