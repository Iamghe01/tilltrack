// Hands text to the Paste screen (e.g. the text a failed scan did read, so you can fix it).
let pending: string | null = null;
export function setPasteText(t: string) {
  pending = t;
}
export function takePasteText() {
  const t = pending;
  pending = null;
  return t;
}
