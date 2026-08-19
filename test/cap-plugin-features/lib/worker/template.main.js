import { Display } from '../lib/utils'; // import path relative to pages/

const worker = new Worker(new URL('./{{name}}.worker.js', import.meta.url), { type: 'module' });
worker.postMessage({ id: 1 });

worker.addEventListener('message', event => {
    const { result, display, error } = event.data;
    const resultPre = document.createElement('pre');
    if (error) {
        Display.add(`Worker Error:\n\n${error}`);
    }
    else if (display) {
        const { name, args } = display
        Display[name](...args)
    }
    else {
        Display.add(`Unrecognized message`)
    }
});
