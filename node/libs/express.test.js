import test from 'node:test';
import assert from 'node:assert';

import express from './express.js';

test('skips normal handlers while an error is active and resumes once cleared', async () => {
  const app = express();
  const calls = [];

  app.use((_req, _res, next) => {
    calls.push('before-error');
    next(new Error('bad'));
  });

  app.use((err, _req, _res, next) => {
    calls.push(`error:${err.message}`);
    next();
  });

  app.use((_req, _res, next) => {
    calls.push('after-error');
    next();
  });

  app.use((_req, res) => res.send('done'));

  await app.handle();

  assert.deepStrictEqual(calls, ['before-error', 'error:bad', 'after-error']);
});

test('propagates thrown errors to error middleware', async () => {
  const app = express();

  app.get('/fail', () => {
    throw new Error('thrown');
  });

  app.use((err, _req, res, _next) => {
    res.send(`caught:${err.message}`);
  });

  const res = await app.handle({ method: 'GET', path: '/fail' });

  assert.strictEqual(res.body, 'caught:thrown');
});

test('express.text converts body to string form', async () => {
  const app = express();

  app.use(express.text());
  app.post('/txt', (req, res) => {
    res.send(req.body);
  });

  const res = await app.handle({ method: 'POST', path: '/txt', body: Buffer.from('hello') });

  assert.strictEqual(res.body, 'hello');
  const empty = await app.handle({ method: 'POST', path: '/txt' });
  assert.strictEqual(empty.body, '');
});

test('express.send serializes objects to json', async () => {
  const app = express();

  app.get('/json', (_req, res) => {
    res.send({ value: [] });
  });

  const res = await app.handle({ method: 'GET', path: '/json' });

  assert.strictEqual(res.body, '{"value":[]}');
  assert.strictEqual(res.getHeader('content-type'), 'application/json');
});

test('middleware accepts alternative wildcard paths and preserves unrelated routes', async () => {
  const app = express();
  app.use(['/app/webapp/catalog/*splat', '/app/webapp/*splat/catalog/*splat'], (req, res) => {
    res.send([req.baseUrl, req.url, req.originalUrl].join(' '));
  });
  app.get('/catalog/Books', (_req, res) => res.send('books'));
  for (const prefix of ['/app/webapp', '/app/webapp/nested']) {
    const path = prefix + '/catalog/Books';
    const response = await app.handle({ method: 'GET', url: path });
    assert.strictEqual(response.body, path + ' / ' + path);
  }
  assert.strictEqual((await app.handle({ method: 'GET', url: '/catalog/Books' })).body, 'books');
});

test('JSON and text middleware preserve the selected body format', async () => {
  const app = express();
  app.use(express.json(), express.text());
  app.post('/', (req, res) => res.json(req.body));
  const post = (type, text) => app.handle({
    method: 'POST', path: '/', headers: { 'content-type': type }, body: Buffer.from(text),
  });
  assert.deepStrictEqual(JSON.parse((await post('application/json; charset=utf-8', '{"a":1}')).body), { a: 1 });
  assert.strictEqual(JSON.parse((await post('text/plain', 'hello')).body), 'hello');
  assert.strictEqual((await post('application/json', 'invalid')).statusCode, 400);
});

test('named middleware mounts expose decoded parameters only within the mount', async () => {
  const app = express();
  app.use(['/:entity/:id', '/:entity'], (req, res, next) => {
    req.found = { ...req.params, path: req.path };
    return next();
  });
  app.use((req, res) => res.json({ found: req.found, params: req.params, path: req.path }));
  const res = await app.handle({ url: '/Books/one%20two/more' });
  assert.deepStrictEqual(JSON.parse(res.body), {
    found: { entity: 'Books', id: 'one two', path: '/more' }, params: {}, path: '/Books/one%20two/more',
  });
});
