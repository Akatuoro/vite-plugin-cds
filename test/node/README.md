# Node playground

Run `npm start -w node-playground` from the repository root and open the localhost URL printed by Vite.

## HTTP previews

When a process listens on a virtual port, the Preview panel lists its origin. Click a link to open the server in a new tab. Use `ports` in the playground terminal to list processes, `preview 4004` to switch the embedded preview, or `kill <pid>` to stop a process. Keep the playground tab open. Restarting a listener gives it a new origin, and old links return HTTP 410.

Processes run inside opaque sandbox workers. The browser loads each server's actual responses from a separate `<port>-<random-id>.localhost` hostname. The frontend can load external scripts and make network requests subject to browser policies. Treat a preview link as access to the running app and use test credentials only.

A Vite plugin forwards requests from loopback through a WebSocket to the owning tab's virtual port registry. Both `vite` and `vite preview` include the relay. Serving the build as static files alone does not provide it. Requests and responses are buffered, with a 16 MiB request limit. The relay supports HTTP, without application WebSocket upgrades or streaming. An editor service worker handles programmatic GET requests to the editor's own virtual servers so they can be queried offline.

## Tests

Run `npm test -w node-playground` for the browser suite. Set `PLAYGROUND_LIVE_UI5=1` to also wait for the UI5 app to load from the public CDN and display records from the sample database.
