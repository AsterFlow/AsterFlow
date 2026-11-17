import { Method } from '@asterflow/router'

export default Method.type(Method.POST)
  .multipart({
    avatar: { mimeTypes: ['image/png', 'image/jpeg'], maxSize: 5 * 1024 * 1024, required: true }
  })
  .handler(({ request, response }) => {
    const avatar = request.getFile('avatar')

    return response.success({
      message: 'Upload concluído com sucesso',
      data: {
        filename: avatar.filename,
        mimeType: avatar.mimeType,
        size: avatar.size
      }
    })
  })
