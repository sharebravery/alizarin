import { editorViewCtx } from '@milkdown/kit/core'
import { DOMSerializer } from '@milkdown/kit/prose/model'
import { createEditor } from '@/editor/create-editor'
import { createRasterImage, unavailableImageLabel, type ReadLocalImage } from '@/editor/image-preview'

/** Render a read-only output snapshot through the production Markdown schema. */
export async function renderMarkdownFragment(
  markdown: string,
  readLocalImage?: ReadLocalImage,
): Promise<DocumentFragment> {
  const { editor } = createEditor(document.createElement('div'), {
    defaultValue: markdown,
    editable: false,
    autoFocus: false,
  })

  await editor.create()
  let fragment: DocumentFragment
  try {
    fragment = editor.action((ctx) => {
      const { doc, schema } = ctx.get(editorViewCtx).state
      const serializer = new DOMSerializer({
        ...DOMSerializer.nodesFromSchema(schema),
        image: ({ attrs }) => ['img', { alt: attrs.alt, title: attrs.title, 'data-source': attrs.src }],
      }, DOMSerializer.marksFromSchema(schema))
      const output = document.createDocumentFragment()
      serializer.serializeFragment(doc.content, {}, output)
      return output
    })
  } finally {
    await editor.destroy()
  }

  for (const placeholder of fragment.querySelectorAll<HTMLImageElement>('img[data-source]')) {
    const image = await createRasterImage(
      placeholder.dataset.source ?? '',
      placeholder.alt,
      placeholder.title,
      readLocalImage,
    )
    placeholder.replaceWith(image ?? unavailableImageLabel(placeholder.alt))
  }
  return fragment
}
