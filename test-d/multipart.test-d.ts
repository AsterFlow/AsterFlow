import { Method, RouteInspector } from '@asterflow/router'
import { AsterResponse, type ErrorDetails } from '@asterflow/response'
import {
  DEFAULT_CONFIG,
  ErrorCodes,
  MultipartError,
  MultipartParser,
  parseMultipart,
  resolveConfig,
  type ResolvedMultipartConfig,
  type InferMultipartRequestFragment,
  type ErrorCode,
  type KnownMimeType,
  type MimeType,
  type MultipartConfig,
  type MultipartFieldCriteria,
  type MultipartFileInfo,
  type MultipartLimits,
  type MultipartValidation,
  type ParserEvents,
  type MultipartFields,
  type MultipartFile,
  type MultipartRequestLike,
  type MultipartResult
} from '@asterflow/multipart'
import { describe, expect, test } from 'tstyche'

declare const request: MultipartRequestLike
declare const config: MultipartConfig

describe('multipart types', () => {
  test('config and parser return the resolved types', () => {
    expect(DEFAULT_CONFIG).type.toBeAssignableTo<MultipartConfig>()
    expect(new MultipartParser(config).parse(request)).type.toBe<Promise<MultipartResult>>()
    expect(parseMultipart(request, config)).type.toBe<Promise<MultipartResult>>()
    expect(resolveConfig(config, '/tmp')).type.toBe<ResolvedMultipartConfig>()
  })

  test('errors carry code and details', () => {
    const error = new MultipartError('bad', ErrorCodes.INVALID_MIME_TYPE, { field: 'avatar' })

    expect(error.code).type.toBeAssignableTo<ErrorCode>()
    expect(error.details).type.toBe<ErrorDetails | undefined>()
  })

  test('multipart chain narrows the request extension', () => {
    new Method()
      .type(Method.POST)
      .multipart({
        avatar: { mimeTypes: ['image/png'], required: true },
        docs: { multiple: true }
      })
      .handler(({ request, response }) => {
        const file = request.getFile('avatar')
        const docs = request.getFiles('docs')

        expect(file.mimeType).type.toBe<'image/png'>()
        expect(docs).type.toBe<MultipartFile[]>()
        expect(response).type.toBeAssignableTo<AsterResponse>()
        return response.success({ ok: true })
      })
  })

  test('InferMultipartRequestFragment exposes typed field access', () => {
    type Fragment = InferMultipartRequestFragment<{ avatar: { required: true } }>
    const fields: MultipartFields = {}

    expect<Fragment['getFile']>().type.toBeCallableWith('avatar')
    expect(fields).type.toBe<MultipartFields>()
  })
})

describe('ambient request extension', () => {
  test('files and body are optional', () => {
    new Method().type(Method.POST)
      .multipart({ avatar: { required: true } })
      .handler(({ request, response }) => {
        expect(request.files).type.toBe<MultipartFile[] | undefined>()
        expect(request.body).type.toBe<Record<string, string | string[]> | undefined>()
        return response.success({ ok: true })
      })
  })
})


describe('mime types', () => {
  test('KnownMimeType takes a registered top-level type', () => {
    expect<'image/png'>().type.toBeAssignableTo<KnownMimeType>()
    expect<'application/vnd.custom+json'>().type.toBeAssignableTo<KnownMimeType>()
    expect<'not/a-mime'>().type.not.toBeAssignableTo<KnownMimeType>()
    expect<'custom/vendor-type'>().type.toBeAssignableTo<MimeType>()
  })
})


describe('multipart config and events', () => {
  test('field criteria, limits, validation and events are typed', () => {
    const criteria: MultipartFieldCriteria = { mimeTypes: ['image/png'], required: true }
    const limits: MultipartLimits = { fileSize: 1024 }
    const validation: MultipartValidation = {
      allowedMimeTypes: ['image/png'],
      validator: (file) => file.filename.length > 0
    }
    const events: ParserEvents = {
      onFileStart: (file) => {
        expect(file).type.toBe<MultipartFileInfo>()
      }
    }

    expect(criteria.required).type.toBe<boolean | undefined>()
    expect(limits.fileSize).type.toBe<number | undefined>()
    expect(validation.validator).type.toBeAssignableTo<((file: MultipartFileInfo) => boolean | Promise<boolean>) | undefined>()
    expect(events.onFileStart).type.toBeAssignableTo<((file: MultipartFileInfo) => void) | undefined>()
  })
})

describe('route extensions', () => {
  test('multipart augments RouteExtensions with its schema type', () => {
    const route = new Method().type(Method.POST).multipart({ avatar: { required: true } })

    expect(RouteInspector.inspect(route).extensions.multipart).type.toBe<MultipartFields | undefined>()
    expect(route).type.not.toHaveProperty('extensions')
    expect(route).type.not.toHaveProperty('path')
    expect(route).type.not.toHaveProperty('getSchema')
    expect(route).type.toHaveProperty('handler')
    expect(route).type.toHaveProperty('multipart')
  })
})

