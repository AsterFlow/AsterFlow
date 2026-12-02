/** Text after which a `/` starts a regular expression instead of a division. */
const BEFORE_REGEX = /(?:^|[=(,:[!&|?{};+\-*%~^]|=>|\b(?:return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await|default))\s*$/
/** The same after `)`, as in `if (a) /b/.test(c)`. */
const BEFORE_REGEX_OR_PAREN = new RegExp(`\\)\\s*$|${BEFORE_REGEX.source}`)

/** Index after the quoted text that starts at `start`. `'`, `"` and `/` end at the line break when they are not closed. */
function endOfQuoted(source: string, start: number): number {
  const quote = source[start]
  let inClass = false
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\\') index += 1
    else if (char === '\n') return index
    else if (char === quote && !inClass) return index + 1
    else if (quote === '/') inClass = char === '[' || (inClass && char !== ']')
  }
  return source.length
}

/**
 * Copy of `source` without the text that is not code: comments become a space, and strings,
 * template texts and regular expressions become `""`. Expressions inside `${}` are kept.
 *
 * After `)` a `/` can be a division or a regular expression. It is read as a division first; when
 * that leaves a template open at the end of the file, the backtick was inside a regular expression.
 */
export function stripNonCode(source: string): string {
  const { code, closed } = strip(source, BEFORE_REGEX)
  return closed ? code : strip(source, BEFORE_REGEX_OR_PAREN).code
}

function strip(source: string, beforeRegex: RegExp): { code: string, closed: boolean } {
  let closed = true
  let code = ''
  let index = 0
  /** Braces open inside each `${` of the template literals being read. */
  const templates: number[] = []

  /** Skips template text up to the closing backtick or past the next `${`. */
  const skipTemplateText = (): void => {
    for (; index < source.length; index += 1) {
      const char = source[index]
      if (char === '\\') index += 1
      else if (char === '`') {
        index += 1
        return
      } else if (char === '$' && source[index + 1] === '{') {
        index += 2
        templates.push(0)
        return
      }
    }
    closed = false
  }

  while (index < source.length) {
    const char = source[index] as string
    const next = source[index + 1]
    if (char === '/' && (next === '/' || next === '*')) {
      const end = source.indexOf(next === '/' ? '\n' : '*/', index + 2)
      index = end === -1 ? source.length : end + (next === '/' ? 0 : 2)
      code += ' '
    } else if (char === '\'' || char === '"' || (char === '/' && beforeRegex.test(code.slice(-20)))) {
      index = endOfQuoted(source, index)
      code += '""'
    } else if (char === '`' || (char === '}' && templates.at(-1) === 0)) {
      if (char === '}') templates.pop()
      index += 1
      skipTemplateText()
      code += '""'
    } else {
      if (templates.length > 0 && (char === '{' || char === '}')) templates[templates.length - 1]! += char === '{' ? 1 : -1
      code += char
      index += 1
    }
  }
  return { code, closed }
}
