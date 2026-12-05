<div align="center">

# @asterflow/static

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fstatic&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/static?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Serves files from a directory under a URL prefix. It handles ETag/Last-Modified, conditional and Range requests, precompressed variants, cache headers and an optional SPA fallback, and streams every body without buffering it.

## 📦 Installation

```bash
bun add asterflow@next @asterflow/static@next
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { staticPlugin } from '@asterflow/static'

const app = new AsterFlow()
  .use(staticPlugin, { root: './public', prefix: '/assets', maxAge: 3600 })
```

### ✨ Features

- **Served before routing** - files are answered in `onRequest`, before the 404 check, so no route is needed. A miss falls through to your routes and the standard 404 (`fallthrough: true`).
- **Safe paths** - the path is decoded once. Malformed encoding, `..` segments (also `%2e%2e` and `%2f`), backslashes and NUL bytes are rejected, and the resolved path must stay inside `root`. Symlinks that leave `root` are refused unless `followSymlinks: true`.
- **Dotfiles policy** - `ignore` (a miss, the default), `deny` (403) or `allow`.
- **Index files and extensions** - `/dir/` serves `dir/index.html`; `/dir` redirects with 301 to `/dir/` (query kept) only when an index file exists. The `Location` is rebuilt from the normalized path, so `//evil.com` can never become a protocol-relative redirect; `extensions: ['html']` lets `/about` serve `about.html`.
- **Validators** - a weak `ETag` (size + mtime, from [`etag`](https://github.com/jshttp/etag)) by default, or a strong one with `etag: 'strong'`, and `Last-Modified`. `If-Match` (strong comparison) and `If-Unmodified-Since` answer `412`; `If-None-Match` (lists and `*`) and `If-Modified-Since` answer `304` (RFC 9110 §13.2.2 order). A `304` carries only cache metadata (`ETag`, `Cache-Control`, `Vary`), never `Content-Type`/`Content-Length`.
- **Range requests** - a single `bytes=` range gives `206` with `Content-Range`; an unsatisfiable one gives `416` with `bytes */size`. `If-Range` is supported; it uses strong comparison, so with the default weak ETag only the date form of `If-Range` works. Use `etag: 'strong'` for resumable downloads with entity-tags. Several ranges are answered with the full `200`, which RFC 9110 allows.
- **Precompressed assets** - with `precompressed: true`, `file.br`/`file.gz` are sent when `Accept-Encoding` allows them (the coding with the highest q-value wins, then your order), with `Content-Encoding`, `Vary: Accept-Encoding` and a separate ETag per variant.
- **Cache-Control** - `public, max-age=<maxAge>`, plus `immutable` when `maxAge > 0`. `maxAge` must be a finite number `>= 0` (otherwise `StaticError` `INVALID_MAX_AGE`).
- **Streaming** - the file is opened once and checked (`fstat`) against the inode validated during resolution; the body streams from that same descriptor (`fs.createReadStream({ fd })`, on Node and Bun), so swapping a file or symlink after the check never changes what is served, and length and body always agree. A file replaced between the lookup and the open is looked up again; a deleted one is a plain miss. `HEAD` sends the same headers without a body. Note: `Bun.serve` sends a stream chunked, without `Content-Length`.
- **SPA fallback** - `spa: 'index.html'` answers HTML navigations (an `Accept` with `text/html`, no file extension) that match no file. The fallback page gets `Cache-Control: no-cache` (`spaCacheControl`), never the `immutable` of your assets.

## ❓ How to Use

All options, with their defaults:

```ts
app.use(staticPlugin, {
  root: './public',          // required
  prefix: '/',
  index: ['index.html'],     // false disables
  extensions: false,         // e.g. ['html']
  dotfiles: 'ignore',        // 'ignore' | 'deny' | 'allow'
  followSymlinks: false,
  etag: true,                // true | 'weak' | 'strong' | false
  lastModified: true,
  maxAge: 0,                 // seconds
  immutable: false,
  cacheControl: true,
  acceptRanges: true,
  precompressed: false,      // true = ['br', 'gzip'], or your own order
  fallthrough: true,
  spa: false,                // e.g. 'index.html'
  spaCacheControl: 'no-cache',
  setHeaders: (response, filePath, stat) => { /* extra headers, also on 304/412 */ },
  cache: false,              // true, or { ttl, maxEntries, maxBytes, maxFileSize }
  mimeTypes: { glb: 'model/gltf-binary' }
})
```

An option set to `undefined` keeps its default, so conditional configs such as `{ maxAge: env.VALUE }` are safe. An unknown option, or a `spa` that is neither a file name nor `false`, makes `listen()` fail. A root that does not exist or is not a directory, and a `spa` file that is not there, are logged as warnings.

### In-memory cache

`cache: true` (or an object with your own values) keeps file lookups and small bodies in memory, which avoids most filesystem calls for files requested often:

| Option | Default | Description |
| --- | --- | --- |
| `ttl` | `1000` | Milliseconds an entry is reused before the file is checked again. |
| `maxEntries` | `1024` | Entries kept by each internal map. |
| `maxBytes` | `4194304` | Total bytes of file contents kept in memory. |
| `maxFileSize` | `65536` | Larger files are always streamed from disk. |

A change on disk can take up to `ttl` to be visible, for new, changed and removed files alike. Use it for assets that only change on deploy, and keep it off when files are written while the app serves them.

### Several directories

Each `use()` gets its own config, so you can mount several directories:

```ts
app
  .use(staticPlugin, { root: './public', prefix: '/assets', maxAge: 31536000, immutable: true })
  .use(staticPlugin, { root: './dist', spa: 'index.html' })
```

Precedence: the plugin runs in `onRequest`, before the route handler, so an **existing file** under the prefix takes precedence over an app route with the same path; give static files a distinct prefix (e.g. `/assets`) to avoid shadowing. When a route matched, the plugin never answers its own 404/405/400, the dotfile 403 or the directory 301, and never applies the SPA fallback, so `/dashboard` or `/api/me` routes keep working with `spa: 'index.html'`.

`lastModified: false` also disables the date-based conditionals (`If-Modified-Since`, `If-Unmodified-Since` and the date form of `If-Range`), since the client never received that validator. The date form of `If-Range` is only honored when the file was modified at least 1 s ago (a strong validator, RFC 9110 §8.8.2.2).

With `fallthrough: false` the plugin answers its own errors for paths under its prefix that match no app route (a matched route always wins over the 404/405/400 and the SPA fallback) with the standard error body: `404 FILE_NOT_FOUND`, `400 BAD_PATH`, and `405 METHOD_NOT_ALLOWED` (with `Allow: GET, HEAD`):

```json
{
  "error": "NOT_FOUND",
  "code": "FILE_NOT_FOUND",
  "message": "Unable to find file: /assets/missing.js"
}
```

With the default prefix `/`, that means every unmatched request gets the static 404/405, so the plugin logs a warning at startup; prefer a dedicated prefix.

A filesystem error that does not mean "no such file" (no permission, too many open files, a disk failure) is logged and answered with a `500`, so it cannot be mistaken for a missing file.

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - bodies are sent with `AsterResponse.stream()`
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - reads the path, method and headers from `AsterRequest`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
