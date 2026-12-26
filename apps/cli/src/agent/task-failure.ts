import type { ClineMessage } from "@njust-ai/types"

interface TaskFailureOptions {
	nonInteractive?: boolean
	exitOnError?: boolean
	/** Nobody sees the questions of the task: neither a terminal UI nor a program that sends messages. */
	isUnattended?: boolean
}

/** Whether the task waits for someone to press "retry" and nobody will. */
export function isUnattendedRetryAsk(message: ClineMessage, options: TaskFailureOptions): boolean {
	return (
		!message.partial &&
		message.type === "ask" &&
		message.ask === "api_req_failed" &&
		Boolean(options.nonInteractive || options.exitOnError)
	)
}

/** The error that ends the run, or undefined while the task can go on. */
export function getTaskFailure(message: ClineMessage, options: TaskFailureOptions): Error | undefined {
	const isAutomaticRetry =
		Boolean(options.exitOnError) && message.type === "say" && message.say === "api_req_retry_delayed"
	if (!message.partial && message.type === "ask" && message.ask === "mistake_limit_reached" && options.isUnattended) {
		return new Error(`Mistake limit reached: ${message.text ?? ""}`)
	}
	const isTerminalError =
		!message.partial &&
		message.type === "say" &&
		message.say === "error" &&
		Boolean(message.text?.startsWith("Task ended unexpectedly:"))
	if (!isAutomaticRetry && !isTerminalError && !isUnattendedRetryAsk(message, options)) return undefined
	return new Error(message.text?.split("\n")[0] || "API request failed")
}
