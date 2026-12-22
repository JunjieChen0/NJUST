import { EnvHttpProxyAgent, install, setGlobalDispatcher } from "undici"

/**
 * Node's built-in fetch ignores HTTP_PROXY / HTTPS_PROXY / NO_PROXY. When a proxy is
 * configured, switch the global fetch to undici's, which honours all three.
 */
export function enableProxyFromEnv(): void {
	const { http_proxy, https_proxy, HTTP_PROXY, HTTPS_PROXY } = process.env
	if (!(http_proxy || https_proxy || HTTP_PROXY || HTTPS_PROXY)) {
		return
	}

	// Replace fetch together with the dispatcher: the two must come from the same undici version.
	install()
	setGlobalDispatcher(new EnvHttpProxyAgent())
}
