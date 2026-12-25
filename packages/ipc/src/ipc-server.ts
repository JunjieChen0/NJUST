import EventEmitter from "node:events"
import { Socket } from "node:net"
import * as crypto from "node:crypto"

import ipc from "node-ipc"

import {
	type IpcServerEvents,
	type NJUST_AIIpcServer,
	IpcOrigin,
	IpcMessageType,
	IPC_PROTOCOL_VERSION,
	type IpcMessage,
	ipcMessageSchema,
} from "@njust-ai/types"

export class IpcServer extends EventEmitter<IpcServerEvents> implements NJUST_AIIpcServer {
	private readonly _socketPath: string
	private readonly _log: (...args: unknown[]) => void
	private readonly _clients: Map<string, Socket>

	private _isListening = false

	private static readonly MAX_CLIENTS = 20
	private static readonly CONNECT_WINDOW_MS = 10_000
	private _recentConnectTimestamps: number[] = []
	private static readonly MAX_CONNECTS_PER_WINDOW = 30

	constructor(socketPath: string, log = console.log) {
		super()

		this._socketPath = socketPath
		this._log = log
		this._clients = new Map()
	}

	public listen() {
		this._isListening = true

		ipc.config.silent = true

		ipc.serve(this.socketPath, () => {
			ipc.server.on("connect", (socket) => this.onConnect(socket))
			ipc.server.on("socket.disconnected", (socket) => this.onDisconnect(socket))
			ipc.server.on("message", (data) => this.onMessage(data))
		})

		ipc.server.start()
	}

	private onConnect(socket: Socket) {
		// Rate-limit: reject if too many concurrent clients or connection burst.
		const now = Date.now()
		this._recentConnectTimestamps = this._recentConnectTimestamps.filter(
			(t) => now - t < IpcServer.CONNECT_WINDOW_MS,
		)
		if (
			this._clients.size >= IpcServer.MAX_CLIENTS ||
			this._recentConnectTimestamps.length >= IpcServer.MAX_CONNECTS_PER_WINDOW
		) {
			this.log(`[server#onConnect] rate-limited — rejecting connection (clients=${this._clients.size})`)
			socket.destroy()
			return
		}
		this._recentConnectTimestamps.push(now)

		const clientId = crypto.randomBytes(6).toString("hex")
		this._clients.set(clientId, socket)
		this.log(`[server#onConnect] clientId = ${clientId}, # clients = ${this._clients.size}`)

		this.send(socket, {
			type: IpcMessageType.Ack,
			origin: IpcOrigin.Server,
			data: { clientId, protocolVersion: IPC_PROTOCOL_VERSION },
		})

		this.emit(IpcMessageType.Connect, clientId)
	}

	private onDisconnect(destroyedSocket: Socket) {
		let disconnectedClientId: string | undefined

		for (const [clientId, socket] of this._clients.entries()) {
			if (socket === destroyedSocket) {
				disconnectedClientId = clientId
				this._clients.delete(clientId)
				break
			}
		}

		this.log(`[server#socket.disconnected] clientId = ${disconnectedClientId}, # clients = ${this._clients.size}`)

		if (disconnectedClientId) {
			this.emit(IpcMessageType.Disconnect, disconnectedClientId)
		}
	}

	private onMessage(data: unknown) {
		if (typeof data !== "object") {
			this.log(`[server#onMessage] invalid data -> ${JSON.stringify(data)}`)
			return
		}

		const result = ipcMessageSchema.safeParse(data)

		if (!result.success) {
			// The payload can hold API keys, so only the problems found in it are logged.
			this.log(`[server#onMessage] invalid payload -> ${JSON.stringify(result.error.issues)}`)
			return
		}

		const payload = result.data

		if (payload.origin === IpcOrigin.Client) {
			switch (payload.type) {
				case IpcMessageType.TaskCommand:
					this.emit(IpcMessageType.TaskCommand, payload.clientId, payload.data)
					break
				default:
					this.log(`[server#onMessage] unhandled payload: ${JSON.stringify(payload)}`)
					break
			}
		}
	}

	private log(...args: unknown[]) {
		this._log(...args)
	}

	public broadcast(message: IpcMessage) {
		// this.log("[server#broadcast] message =", message)
		ipc.server.broadcast("message", message)
	}

	public send(client: string | Socket, message: IpcMessage) {
		// this.log("[server#send] message =", message)

		if (typeof client === "string") {
			const socket = this._clients.get(client)

			if (socket) {
				ipc.server.emit(socket, "message", message)
			}
		} else {
			ipc.server.emit(client, "message", message)
		}
	}

	public get socketPath() {
		return this._socketPath
	}

	public get isListening() {
		return this._isListening
	}
}
