# NJUST_AI API

The NJUST_AI extension exposes an API that can be used by other extensions.
To use this API in your extension:

1. Install `@njust-ai/types` with npm, pnpm, or yarn.
2. Import the `NJUST_AIAPI` type.
3. Load the extension API.

```typescript
import { NJUST_AIAPI } from "@njust-ai/types"

const extension = vscode.extensions.getExtension<NJUST_AIAPI>("JunjieChen-YuyaoJiang.njust-ai")

if (!extension?.isActive) {
	throw new Error("Extension is not activated")
}

const api = extension.exports

if (!api) {
	throw new Error("API is not available")
}

// Start a new task with an initial message.
await api.startNewTask({ text: "Hello, NJUST_AI API! Let's make a new project..." })

// Start a new task with an initial message and images.
await api.startNewTask({ text: "Use this design language", images: ["data:image/webp;base64,..."] })

// Send a message to the current task.
await api.sendMessage("Can you fix the @problems?")

// Simulate pressing the primary button in the chat interface (e.g. 'Save' or 'Proceed While Running').
await api.pressPrimaryButton()

// Simulate pressing the secondary button in the chat interface (e.g. 'Reject').
await api.pressSecondaryButton()
```

**NOTE:** To ensure that the `JunjieChen-YuyaoJiang.njust-ai` extension is activated before your extension, add it to the `extensionDependencies` in your `package.json`:

```json
"extensionDependencies": ["JunjieChen-YuyaoJiang.njust-ai"]
```

For detailed information on the available methods and their usage, refer to the `NJUST_AIAPI` interface in the package's type declarations.
