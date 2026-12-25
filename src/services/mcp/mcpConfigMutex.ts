import { Mutex } from "async-mutex"

/** Hold this while reading, changing and writing an MCP config file, so quick successive edits are not lost. */
export const mcpConfigMutex = new Mutex()
