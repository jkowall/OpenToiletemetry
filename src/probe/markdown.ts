/** Minimal markdown helpers for the report. */

export function code(text: string): string {
  return `\`${text}\``
}

/**
 * Labels produced by the name guard are either plain identifiers or parenthesised
 * placeholders such as "(missing)". Identifiers are shown as code.
 */
export function show(label: string): string {
  return label.startsWith('(') ? label : code(label)
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
}

export function table(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
  if (rows.length === 0) return ['_No rows._']
  return [
    `| ${headers.map(cell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ]
}

export function yesNo(flag: boolean): string {
  return flag ? 'yes' : 'no'
}
