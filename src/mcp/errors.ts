/**
 * Errors a dataset loader may throw whose message is returned to the MCP client as it is.
 * No dependencies, so the CLI can import it without loading the MCP SDK.
 *
 * The message MUST be value-free: no local path, no user name, no file excerpt, no session
 * id. Use it for refusals the client should explain to the user, such as "the derived data
 * was not built from the current exclusions; run derive again" (release-S2).
 */
export class PublicDatasetError extends Error {
  override name = 'PublicDatasetError'
}
