# IPC (Inter-Process Communication)

This package provides IPC functionality for NJUST_AI, allowing external applications to communicate with the extension through a socket-based interface.

## Available Commands

The IPC interface supports the following task commands:

### StartNewTask

Starts a new task with optional configuration and initial message.

**Parameters:**

- `configuration`: NJUST_AI settings object
- `text`: Initial task message (string)
- `images`: Array of image data URIs (optional)
- `newTab`: Whether to open in a new tab (boolean, optional)

### CancelTask

Cancels the current task. Takes no parameters.

### CloseTask

Closes the current task and performs cleanup. Takes no parameters.

### ResumeTask

Resumes a task from history.

**Parameters:**

- `data`: Task ID to resume (string)

**Error Handling:**

- If the task ID is not found in history, the command will fail gracefully without crashing the IPC server
- Errors are logged for debugging purposes but do not propagate to the client

### SendMessage

Sends a message to the current task.

**Parameters:**

- `text`: Message text (string, optional)
- `images`: Array of image data URIs (optional)

### DeleteQueuedMessage

Removes a queued message.

**Parameters:**

- `data`: Message ID to delete (string)

### GetCommands, GetModes, GetModels

Request the available slash commands, modes or models. They take no parameters; results arrive as `commandsResponse`, `modesResponse` and `modelsResponse` events.

## Usage Example

```typescript
import { IpcClient } from "@njust-ai/ipc"

const client = new IpcClient("/path/to/socket")

// Resume a task
client.sendCommand({
	commandName: "ResumeTask",
	data: "task-123",
})

// Start a new task
client.sendCommand({
	commandName: "StartNewTask",
	data: {
		configuration: {
			/* NJUST_AI settings */
		},
		text: "Hello, world!",
		images: [],
		newTab: false,
	},
})
```

## Events

The IPC interface also emits task events that clients can listen to:

- `taskStarted`: When a task begins
- `taskCompleted`: When a task finishes
- `taskAborted`: When a task is cancelled
- `message`: When a task sends a message

These are the wire values of `NJUST_AIEventName`; see `packages/types/src/events.ts` for the full list and payloads.

## Socket Path

The caller chooses the socket path; there is no fixed name. Set `NJUST_AI_IPC_SOCKET_PATH` in the extension host's environment and pass the same path to `IpcClient`. The extension only accepts a path inside the system's temporary directory (`os.tmpdir()`) and does not start the IPC server when the variable is unset or rejected.
