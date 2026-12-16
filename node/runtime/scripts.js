// Safari rejects blob: workers and imports in the opaque sandbox. Escape
// apostrophes too, since a generated URL can appear in a quoted import.
export function script(source, inline) {
  return inline
    ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source).replaceAll("'", '%27')
    : new Blob([source], { type: 'text/javascript' })
}

export function scriptURL(value) {
  return typeof value === 'string' ? value : URL.createObjectURL(value)
}
