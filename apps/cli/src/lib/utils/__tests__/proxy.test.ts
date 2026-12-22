import http from "http"
import net, { type AddressInfo } from "net"

import { getGlobalDispatcher, setGlobalDispatcher } from "undici"

import { enableProxyFromEnv } from "../proxy.js"

const PROXY_VARIABLES = ["http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]

const listen = async (server: http.Server): Promise<number> => {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
	return (server.address() as AddressInfo).port
}

describe("enableProxyFromEnv", () => {
	const originalFetch = globalThis.fetch
	const originalDispatcher = getGlobalDispatcher()
	const tunnelled: string[] = []
	let origin: http.Server
	let proxy: http.Server
	let originPort: number
	let proxyUrl: string

	beforeEach(async () => {
		PROXY_VARIABLES.forEach((name) => vi.stubEnv(name, undefined))
		tunnelled.length = 0

		origin = http.createServer((_req, res) => res.end("from origin"))
		originPort = await listen(origin)

		proxy = http.createServer()
		proxy.on("connect", (req, client) => {
			tunnelled.push(req.url ?? "")
			const upstream = net.connect(originPort, "127.0.0.1", () => {
				client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
				upstream.pipe(client).pipe(upstream)
			})
			upstream.on("error", () => client.destroy())
			client.on("error", () => upstream.destroy())
		})
		proxyUrl = `http://127.0.0.1:${await listen(proxy)}`
	})

	afterEach(async () => {
		if (getGlobalDispatcher() !== originalDispatcher) {
			await getGlobalDispatcher().destroy()
			setGlobalDispatcher(originalDispatcher)
		}
		vi.stubGlobal("fetch", originalFetch)
		vi.unstubAllEnvs()
		origin.close()
		proxy.close()
	})

	it("sends requests through the proxy named in the environment", async () => {
		vi.stubEnv("HTTP_PROXY", proxyUrl)

		enableProxyFromEnv()
		const response = await fetch("http://releases.test/file")

		expect(await response.text()).toBe("from origin")
		expect(tunnelled).toEqual(["releases.test:80"])
	})

	it("connects directly to hosts listed in NO_PROXY", async () => {
		vi.stubEnv("HTTP_PROXY", proxyUrl)
		vi.stubEnv("NO_PROXY", "127.0.0.1")

		enableProxyFromEnv()
		const response = await fetch(`http://127.0.0.1:${originPort}/file`)

		expect(await response.text()).toBe("from origin")
		expect(tunnelled).toEqual([])
	})

	it("keeps the built-in fetch when no proxy is configured", () => {
		enableProxyFromEnv()

		expect(globalThis.fetch).toBe(originalFetch)
	})
})
