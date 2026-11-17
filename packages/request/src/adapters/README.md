# Request Adapters - AsterFlow

This directory holds standardized adapters for different web server runtimes, following the Adapter Pattern to guarantee compatibility and consistency across platforms.

## Implemented Pattern

Every adapter follows the same structural pattern:

### 1. **Consistent Interface**
- All implement `RequestAbstract`
- Return an `AsterRequest<Runtime>` instance
- Follow the standardized naming: `create{Runtime}Request`

### 2. **Input Validation**
```typescript
if (!request) {
  throw new Error('[{Runtime}Adapter] Request object is required')
}
```

### 3. **Standardized Header Handling**
- Always lowercases keys
- Joins value arrays with `', '`
- Handles undefined values properly

### 4. **Asynchronous `getBody()` Method**
- Always returns `Promise<unknown>`
- Implements consistent error handling
- Uses a cache where applicable (Node.js)

### 5. **Standardized `getPathname()` Method**
- For Bun: extracts pathname + search from the URL
- For Express: uses `originalUrl` or `url`
- For Fastify: uses `url`
- For Node.js: uses `url`
- Falls back to `'/'` on error

### 6. **Standardized `getMethod()` Method**
- Always returns UPPERCASE
- Falls back to `'GET'`

### 7. **Standardized Error Handling**
- `[{Runtime}Adapter]` prefix in error messages
- Try-catch around operations that can fail
- Descriptive error messages

### 8. **JSDoc Documentation**
- Function description
- Documented parameters
- Specified return value
- Documented exceptions

## Available Adapters

### Bun (`bun.ts`)
- **Runtime**: `Runtime.Bun`
- **Input**: `Request` (Bun native)
- **Characteristics**: Clones the request to read the body

### Express (`express.ts`)
- **Runtime**: `Runtime.Express`
- **Input**: `Request` (Express)
- **Characteristics**: Body already parsed by middleware

### Fastify (`fastify.ts`)
- **Runtime**: `Runtime.Fastify`
- **Input**: `FastifyRequest`
- **Characteristics**: Body already parsed by the framework
- **Body limit**: with `request.raw` (a real Fastify request) the declared `Content-Length` is checked against `maxBodyBytes`, as in Express. Structural requests without `raw` skip that check for already-parsed bodies (enabling it breaks the csrf plugin fixture `test/csrf.test.ts`, tracked in `.handoff/core-fixes-queue.md`); `getBody({ maxBytes })` still checks `Content-Length` and the size of `string`/`Buffer` bodies.

### Node.js (`node.ts`)
- **Runtime**: `Runtime.Node`
- **Input**: `IncomingMessage`
- **Characteristics**: Implements manual parsing with a cache

## Usage Example

```typescript
import { createBunRequest } from './adapters/bun'
import { createExpressRequest } from './adapters/express'
import { createFastifyRequest } from './adapters/fastify'
import { createNodeRequest } from './adapters/node'

// Bun
const bunRequest = createBunRequest(request)

// Express
const expressRequest = createExpressRequest(req)

// Fastify
const fastifyRequest = createFastifyRequest(request)

// Node.js
const nodeRequest = createNodeRequest(req)
```

## Advantages of the Pattern

1. **Consistency**: Every adapter follows the same structure
2. **Maintainability**: Standardized code is easier to maintain
3. **Extensibility**: New adapters can follow the same pattern
4. **Reliability**: Consistent error handling
5. **Documentation**: Standardized JSDoc makes the code easier to understand
6. **Interoperability**: Compatible with other projects following similar patterns

## Adding a New Adapter

To support a new runtime:

1. Create a `{runtime}.ts` file
2. Implement a `create{Runtime}Request` function
3. Follow the validation, error handling and JSDoc pattern
4. Implement `RequestAbstract` properly
5. Add appropriate tests
6. Update the documentation

---

*This pattern follows the Adapter Pattern best practices and SOLID principles to keep the code robust and maintainable.*
