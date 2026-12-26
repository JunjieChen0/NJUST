/**
 * Browser-safe exports for the core package. These can safely be used
 * in browser environments like `webview-ui`.
 */

export { getPromptedCommand } from "./auto-approval/highRiskPrompt.js"
export * from "./errors/index.js"
export * from "./feature-flags/index.js"
export * from "./message-utils/index.js"
export * from "./stream/index.js"

export * as Shared from "./shared/index.js"
