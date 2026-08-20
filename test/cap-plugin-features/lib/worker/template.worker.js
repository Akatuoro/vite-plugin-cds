import { Display } from 'virtual:cap-plugin-features:utils';

const ctx = self
ctx.addEventListener("message", async event => {
  try {
    const rpc = (name) => (...args) => ctx.postMessage({ display: { name, args } })
    Display.set = rpc('set')
    Display.add = rpc('add')
    await import('virtual:cds-feature:{{name}}.js')
  } catch (err) {
    console.error(err)
    const message = err instanceof Error ? err.message : err;
    const response = { error: message };
    ctx.postMessage(response);
  }
});
