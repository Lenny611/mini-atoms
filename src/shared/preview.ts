// allow-forms enables React submit events. CSP blocks form navigation.
export const PREVIEW_SANDBOX = "allow-scripts allow-forms";

export function previewPolicy(assets: string) {
  return `sandbox ${PREVIEW_SANDBOX}; default-src 'none'; script-src ${assets}; style-src ${assets} 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'`;
}
