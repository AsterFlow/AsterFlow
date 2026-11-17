import { describe, expect, test } from 'bun:test'
import { Analyze } from '@asterflow/url-parser'
import { RoutePath } from '../plugins/openapi/src/controllers/RoutePath'

const str = { type: 'string' }

describe('RoutePath', () => {
  test('root and static paths', () => {
    expect(new RoutePath('/').variants).toEqual([{ key: '/', parameters: [] }])
    expect(new RoutePath('/users').variants).toEqual([{ key: '/users', parameters: [] }])
    expect(new RoutePath('/users').query).toEqual([])
  })

  test('typed dynamic segments', () => {
    const path = new RoutePath('/a/:id/:n.number/:b.boolean/:t.array/:r.enum[a,b]/:e.enum/[slug]')
    expect(path.variants).toEqual([{
      key: '/a/{id}/{n}/{b}/{t}/{r}/{e}/{slug}',
      parameters: [
        { name: 'id', in: 'path', required: true, schema: str },
        { name: 'n', in: 'path', required: true, schema: { type: 'number' } },
        { name: 'b', in: 'path', required: true, schema: { type: 'boolean' } },
        { name: 't', in: 'path', required: true, schema: { type: 'array', items: str } },
        { name: 'r', in: 'path', required: true, schema: { type: 'string', enum: ['a', 'b'] } },
        { name: 'e', in: 'path', required: true, schema: str },
        { name: 'slug', in: 'path', required: true, schema: str }
      ]
    }])
  })

  test('optional segments expand into variants', () => {
    const path = new RoutePath('/u/:id.number/:~x')
    expect(path.variants.map((variant) => variant.key)).toEqual(['/u/{id}', '/u/{id}/{x}'])
    expect(path.variants[1]?.parameters.map((parameter) => parameter.name)).toEqual(['id', 'x'])
  })

  test('catch-all and optional catch-all', () => {
    const optional = new RoutePath('/blog/[[...slug]]')
    expect(optional.variants.map((variant) => variant.key)).toEqual(['/blog', '/blog/{slug}'])
    expect(optional.variants[1]?.parameters[0]).toEqual({
      name: 'slug',
      in: 'path',
      required: true,
      schema: str,
      description: 'Catch-all: captures the remaining path segments (may contain `/`).',
      'x-asterflow-catch-all': true
    })
    expect(new RoutePath('/docs/[...path]').variants[0]?.key).toBe('/docs/{path}')
  })

  test('wildcards get unique names', () => {
    const path = new RoutePath('/w/*/x/*')
    expect(path.variants[0]?.key).toBe('/w/{wildcard}/x/{wildcard2}')
    expect(path.variants[0]?.parameters[0]).toEqual({ name: 'wildcard', in: 'path', required: true, schema: str, 'x-asterflow-wildcard': true })
  })

  test('query template and fragment', () => {
    const path = new RoutePath('/s?page.number=1&q&~opt.boolean&tags.array&role.enum[a,b]&on.boolean=true&ids.array=a,b&name=x#frag')
    expect(path.variants).toEqual([{ key: '/s', parameters: [] }])
    expect(path.query).toEqual([
      { name: 'page', in: 'query', required: false, schema: { type: 'number', default: 1 } },
      { name: 'q', in: 'query', required: true, schema: str },
      { name: 'opt', in: 'query', required: false, schema: { type: 'boolean' } },
      { name: 'tags', in: 'query', required: true, schema: { type: 'array', items: str }, style: 'form', explode: false },
      { name: 'role', in: 'query', required: true, schema: { type: 'string', enum: ['a', 'b'] } },
      { name: 'on', in: 'query', required: false, schema: { type: 'boolean', default: true } },
      { name: 'ids', in: 'query', required: false, schema: { type: 'array', items: str, default: ['a', 'b'] }, style: 'form', explode: false },
      { name: 'name', in: 'query', required: false, schema: { type: 'string', default: 'x' } }
    ])
  })

  test('malformed template does not throw', () => {
    const path = new RoutePath('/m/[~opt.number]')
    expect(path.variants.map((variant) => variant.key)).toEqual(['/m', '/m/{opt}'])
    expect(path.variants[1]?.parameters[0]?.schema).toEqual({ type: 'number' })
  })

  test('parameter names match url-parser', () => {
    for (const template of ['/users/:id.number', '/p/[slug]', '/u/:~opt', '/b/[[...slug]]', '/d/[...path]', '/a/:b.boolean/:t.array']) {
      const names = [...new Set(new RoutePath(template).variants.flatMap((variant) => variant.parameters.map((parameter) => parameter.name)))]
      expect(names).toEqual(new Analyze(template).getParams() as string[])
    }
  })

  test('repeated parameter names are made unique', () => {
    const path = new RoutePath('/a/:id/b/:id2/c/:id/d/[[...id]]')
    expect(path.variants.map((variant) => variant.key)).toEqual(['/a/{id}/b/{id2}/c/{id3}/d', '/a/{id}/b/{id2}/c/{id3}/d/{id4}'])
    expect(path.variants[1]?.parameters.map((parameter) => parameter.name)).toEqual(['id', 'id2', 'id3', 'id4'])
    expect(path.warnings).toEqual(['Repeated path parameter "id" renamed to "id3"', 'Repeated path parameter "id" renamed to "id4"'])
    expect(new RoutePath('/a/:id').warnings).toEqual([])
  })

  test('invalid number defaults are omitted', () => {
    const path = new RoutePath('/s?page.number=abc&size.number=10')
    expect(path.query).toEqual([
      { name: 'page', in: 'query', required: false, schema: { type: 'number' } },
      { name: 'size', in: 'query', required: false, schema: { type: 'number', default: 10 } }
    ])
    expect(path.warnings).toEqual(['Query default of "page" is not a number; omitted'])
  })

  test('skeleton', () => {
    expect(RoutePath.skeleton('/u/{id}/x/{name}')).toBe('/u/{}/x/{}')
  })
})
