/**
 * The ids of the Vault extension, one per place it comes from: `vault browser-host` answers only these, and the browser manifest names them.
 * The first is the unpacked extension, whose id the public `key` of packages/extension/manifest.json fixes; store ids are added when they exist.
 */
export const BROWSER_IDS: readonly string[] = ["cbpnkklboeliehbibhfmnlflenmphpgk"];
export const originOf = (id: string) => `chrome-extension://${id}/`;
