<div align="center">

# @asterflow/multipart

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Fmultipart&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/multipart?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Parses `multipart/form-data` requests before your handler runs, with optional per-route field rules that are checked at runtime and enforced in the handler's types.

## 📦 Installation

```bash
bun add asterflow@next @asterflow/multipart@next
```

Register the plugin on an AsterFlow app:

```ts
import { AsterFlow } from 'asterflow'
import { multipartPlugin } from '@asterflow/multipart'

const app = new AsterFlow()
  .use(multipartPlugin, { limits: { fileSize: 10 * 1024 * 1024 } })
```

### ✨ Features

- **Automatic parsing** - a `multipart/form-data` request that matched a route is parsed with `busboy` before it reaches that route. Uploads to unknown URLs are not read, and neither are bodies of routes that own their raw body (`rawBody`, as `@asterflow/http-proxy` does).
- **Per-route criteria** - calling `.multipart({...})` on `new Method().type(...)` validates fields at runtime and narrows `getFile`/`getFiles` in that handler's types - a `required` field types as always-present, a declared `mimeTypes` list narrows `.mimeType`.
- **Request extensions** - `request.body`, `request.files`, `request.getFile()`, `request.getFiles()`, `request.hasFiles()`, `request.getFilesByType()`, `request.saveAll()` and `request.cleanupMultipart()` are attached directly onto `request`, no wrapper object.
- **Body ownership** - the plugin consumes the raw body (the stream) while parsing, so the core never re-reads it: the parsed fields are what the route's `schema` receives. A multipart request does not need `getBody()` to work.
- **Bounded by default** - the body, every field and the number of files, fields and parts have finite limits (see [Limits](#limits)).
- **Streaming storage** - files stream into memory or to disk (`fileHandling.keepInMemory`), never buffered twice.
- **Automatic cleanup** - temporary files are removed once the request is over, also when a handler throws, a plugin answers first or the client disconnects.
- **Standardized errors** - limit, MIME/extension and required-field failures all reject with the same `{ error, code, message }` shape before your handler runs.

## ❓ How to Use

With `@asterflow/fs` the route declares no path - it comes from the file. With `@asterflow/openapi` the route (including its multipart fields) is documented automatically; `.openapi({...})` is optional, only to enrich. The `.multipart()` fields are documented as a `multipart/form-data` request body (files as `binary` strings):

```ts
new Method().type(Method.POST)
  .multipart({ avatar: { required: true } })
  .openapi({ summary: 'Upload avatar', tags: ['users'] }) // optional
  .handler(/* ... */)
```

Declare a route's fields with `.multipart(schema)` - the handler only runs once the request passes that schema, and `getFile`/`getFiles` are typed to match it:

```ts
// routes/avatar.ts (mounted by @asterflow/fs: the path comes from the file)
import { Method } from '@asterflow/router'

export default new Method().type(Method.POST)
  .multipart({
    avatar: { mimeTypes: ['image/png', 'image/jpeg'], maxSize: 5 * 1024 * 1024, required: true }
  })
  .handler(({ request, response }) => {
    const avatar = request.getFile('avatar') // always present, mimeType narrowed
    return response.success({
      message: 'Upload done',
      data: { filename: avatar.filename, size: avatar.size }
    })
  })
```

| Criterion | Default | Meaning | Error |
| --- | --- | --- | --- |
| `required` | `false` | At least one file must be sent in the field | `422 FIELD_REQUIRED` |
| `multiple` | `false` | More than one file is accepted; by default a field takes a single file | `422 FIELD_TOO_MANY_FILES` |
| `mimeTypes` | any | Accepted `Content-Type` of the part. It is what the client declares, not what the file contains | `415 INVALID_MIME_TYPE` |
| `extensions` | any | Accepted extensions, with the dot (`['.png']`) | `415 INVALID_EXTENSION` |
| `maxSize` | `limits.fileSize` | Bytes per file; it can only lower `limits.fileSize` | `413 LIMIT_FILE_SIZE` |

Once a route declares a field, a file sent in any other field is refused with `422 FIELD_NOT_ALLOWED`, so `request.files` and `saveAll()` only hold files that passed the criteria. Text fields are never restricted: validate them with `.schema()`. `.multipart({})` only requires a multipart body and accepts files in any field.

An unknown criterion or an invalid value throws where the route is declared. A route with `.multipart()` in an app without `multipartPlugin` makes `listen()` fail.

Without a declared schema, the same methods are still there on `request` at runtime, but they are typed as optional (the route type does not know the plugin's mixin), hence the `?.` below:

```ts
// routes/upload.ts (mounted by @asterflow/fs: the path comes from the file)
import { Method } from '@asterflow/router'

export default new Method().type(Method.POST).handler(({ request, response }) => {
  if (!request.hasFiles?.()) {
    return response.badRequest({
      error: 'BAD_REQUEST',
      code: 'NO_FILES',
      message: 'No file was sent'
    })
  }
  return response.success({
    message: 'Upload done',
    data: { files: request.files, fields: request.body }
  })
})
```

### Order of execution

Multipart bodies are parsed in `onRequest`, before route middlewares. A plugin registered earlier can refuse the request before anything is read, so register authentication and rate limiting before `multipartPlugin`.

### Limits

```ts
app.use(multipartPlugin, {
  limits: { bodyBytes: 200 * 1024 * 1024, fileSize: 100 * 1024 * 1024, files: 2 },
  fileHandling: { keepInMemory: false, tempDir: '/var/tmp/uploads' }
})
```

| Limit | Default | Error (`413`) |
| --- | --- | --- |
| `bodyBytes` - the whole body | 50 MiB | `LIMIT_BODY_SIZE` |
| `fileSize` - each file | 10 MiB | `LIMIT_FILE_SIZE` |
| `files` - number of files | 10 | `LIMIT_FILE_COUNT` |
| `fieldSize` - each text value | 1 MiB | `LIMIT_FIELD_SIZE` |
| `fields` - number of text fields | 1000 | `LIMIT_FIELD_COUNT` |
| `parts` - fields and files together | 1000 | `LIMIT_PARTS` |

`bodyBytes` is independent of the app's `maxBodyBytes`, which does not apply to multipart bodies. It is checked against `Content-Length` first, then against the bytes actually received. Raise it together with `fileSize` and `files`: with the defaults, ten files of 10 MiB do not fit in one request. Pass `Infinity` to turn a limit off. An option set to `undefined` keeps its default. Anything that is not an integer `>= 0` or `Infinity` (`NaN`, `-1`, `'10mb'`) and any unknown option makes `listen()` fail.

With `keepInMemory: true` (the default) an upload can hold up to `bodyBytes` of memory per request. Use `keepInMemory: false` for large files.

### Saving files

```ts
const paths = await request.saveAll?.('./uploads')
const renamed = await request.saveAll?.('./uploads', { rename: (file) => `${crypto.randomUUID()}${file.extension}` })
```

`saveAll` returns the saved paths in the order of `request.files`. It never overwrites: when a name is taken, a random suffix is added (`image-3f9a01bc.jpg`). Only the base name is used, so a client cannot write outside the directory, and a name over 255 bytes is shortened, keeping its extension. `file.save(path)` saves one file to an exact path and replaces what is there; `file.save(path, { overwrite: false })` rejects with `EEXIST` instead.

### File inputs left empty

Browsers send a file input without a selection as a part with an empty file name. Such parts are ignored: they are not in `request.files`, do not count towards `files`, and a `required` field that only got one answers `FIELD_REQUIRED`.

### Errors

A rejected upload answers with the standard error body - `error` is the canonical
label of the status and `code` says what went wrong. It is logged at debug level; only a failure of the server is logged as an error:

```json
{
  "error": "UNSUPPORTED_MEDIA_TYPE",
  "code": "INVALID_MIME_TYPE",
  "message": "MIME type \"text/plain\" is not allowed",
  "details": { "field": "avatar", "mimeType": "text/plain" }
}
```

Besides the codes of the limits and of the field criteria, there are `422 VALIDATION_FAILED` (your `validation.validator` refused a file) and `400 PARSE_ERROR` (malformed body, or not a multipart one on a route with `.multipart()`).

If the server cannot write a file (disk full, directory not writable), the answer is a `500` with code `STORAGE_ERROR`. Its message has no paths; the original error is in the `cause` of the `MultipartError`.

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - built as a plugin with `Plugin.create()`
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - adds `.multipart(...)` to `Method` via declaration merging
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - extends `AsterRequest` via `.extend()` to attach parsed multipart data
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - returns `AsterResponse` errors for malformed or rejected multipart requests

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
