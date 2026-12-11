import mammoth from 'mammoth'

// Convert the document bytes the preview actually shows. Reuses the mammoth
// DOCX→HTML capability already used by DocxImporter; it never touches the
// editable document or the server-side copy.
const htmlToMarkdown = (html: string): string => {
  const container = document.createElement('div')
  container.innerHTML = html

  const escapeCell = (value: string) => value.replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim()

  const inline = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/g, ' ')
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const element = node as HTMLElement
    const children = Array.from(element.childNodes).map(inline).join('')
    switch (element.tagName.toLowerCase()) {
      case 'strong':
      case 'b':
        return children.trim() ? `**${children.trim()}**` : ''
      case 'em':
      case 'i':
        return children.trim() ? `*${children.trim()}*` : ''
      case 'code':
        return children.trim() ? `\`${children.trim()}\`` : ''
      case 'a': {
        const href = element.getAttribute('href') ?? ''
        return href ? `[${children.trim()}](${href})` : children
      }
      case 'br':
        return '\n'
      default:
        return children
    }
  }

  const blocks: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const element = node as HTMLElement
    const tag = element.tagName.toLowerCase()
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag.slice(1))
      const text = inline(element).trim()
      if (text) blocks.push(`${'#'.repeat(level)} ${text}`)
      return
    }
    if (tag === 'p') {
      const text = inline(element).trim()
      if (text) blocks.push(text)
      return
    }
    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(element.children)
        .filter(child => child.tagName.toLowerCase() === 'li')
        .map((child, index) => {
          const text = inline(child).trim()
          if (!text) return ''
          return tag === 'ol' ? `${index + 1}. ${text}` : `- ${text}`
        })
        .filter(Boolean)
      if (items.length) blocks.push(items.join('\n'))
      return
    }
    if (tag === 'table') {
      const rows = Array.from(element.querySelectorAll('tr')).map(row =>
        Array.from(row.querySelectorAll('th,td')).map(cell => escapeCell(inline(cell)))
      )
      const [header, ...body] = rows
      if (header?.length) {
        const lines = [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`]
        for (const row of body) lines.push(`| ${row.join(' | ')} |`)
        blocks.push(lines.join('\n'))
      }
      return
    }
    for (const child of Array.from(element.childNodes)) walk(child)
  }

  for (const child of Array.from(container.childNodes)) walk(child)
  return blocks.join('\n\n').trim() + '\n'
}

export async function docxToMarkdown(file: File): Promise<string> {
  const arrayBuffer = await file.arrayBuffer()
  const result = await mammoth.convertToHtml({ arrayBuffer })
  return htmlToMarkdown(result.value)
}

export function downloadMarkdown(markdown: string, filename: string): void {
  const blob = new Blob([markdown], { type: 'text/markdown' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}
