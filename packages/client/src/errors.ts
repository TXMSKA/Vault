export class VaultClientError extends Error {
  code: string;
  /** The prompt to wait for when a key needs approval, or an app needs permission. */
  prompt?: string;
  /** Numbers a failure carries for its message, such as how many entries a file has. */
  fields?: Record<string, string>;
  constructor(code: string, options?: ErrorOptions & { prompt?: string; fields?: Record<string, string> }) { super(code, options); this.code = code; this.prompt = options?.prompt; this.fields = options?.fields; this.name = "VaultClientError"; }
}
