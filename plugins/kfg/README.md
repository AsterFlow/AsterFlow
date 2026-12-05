<div align="center">

# @asterflow/kfg

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)

</div>

> Validate AsterFlow routes with the `c` schemas of [kfg](https://www.npmjs.com/package/kfg).

## 📦 Installation

```bash
bun add @asterflow/kfg@next kfg
```

## 💡 Usage

`@asterflow/router` validates [Standard Schemas](https://standardschema.dev). A `c` schema is a TypeBox schema, so wrap it with `kfg()`:

```ts
import { Method } from '@asterflow/router'
import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'

export default new Method({ path: '/servers' })
  .type('post')
  .schema(kfg(c.object({ host: c.string(), port: c.number({ default: 8080 }) })))
  .handler(({ schema, response }) => response.created(schema))
```

`kfg()` returns the same schema object, marked as a Standard Schema of vendor `kfg`, so `@asterflow/openapi` still documents it as JSON Schema. It works wherever a schema is accepted: `.schema()`, `.query()`, `.params()`, `.cookies()` and `.ws({ schema })`.

Validation uses the `kfg` the application installed: its string formats, defaults and conversions apply as they do in a `Kfg` config (`"8080"` becomes `8080`), and the `refines` of every node run, also inside arrays and records. Unknown keys are kept unless the object has `{ additionalProperties: false }`. Each issue has the `path`, `message` and a zod-like `code` (`invalid_type`, `too_small`...) of the 422 body.
