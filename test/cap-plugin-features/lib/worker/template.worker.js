import { Display } from '../lib/utils.js'; // import path relative to pages/

const ctx = self
ctx.addEventListener("message", async event => {
  try {
    const rpc = (name) => (...args) => ctx.postMessage({ display: { name, args } })
    Display.set = rpc('set')
    Display.add = rpc('add')
    await import('./{{name}}.js')
  } catch (err) {
    console.error(err)
    const message = err instanceof Error ? err.message : err;
    const response = { error: message };
    ctx.postMessage(response);
  }
});
