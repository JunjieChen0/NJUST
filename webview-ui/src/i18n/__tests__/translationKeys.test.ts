import { readdirSync, readFileSync } from "node:fs"
import * as path from "node:path"

import { EXPERIMENT_IDS } from "@shared/experiments"

const SRC_DIR = path.resolve(__dirname, "../..")
const LOCALES_DIR = path.resolve(__dirname, "../locales")

/** Literal keys in t("chat:a.b"), t("a.b") and i18nKey="chat:a.b"; keys built at run time cannot be found. */
const STATIC_KEY = /(?:\bt\(|\bi18nKey=\{?)\s*["'`](?:([a-z][\w-]*):)?(\w[\w-]*(?:\.[\w-]+)+|(?<=:)[\w-]+)["'`]/g
const FILE_NAMESPACE = /\b(?:use|with)Translation\(["'](\w+)["']\)/

type Messages = { [key: string]: string | Messages }

const usedKeys = new Map<string, string>()
for (const file of readdirSync(SRC_DIR, { recursive: true, encoding: "utf8" })) {
	if (!/\.tsx?$/.test(file) || /__tests__|__mocks__|\.(test|spec)\./.test(file)) continue
	const source = readFileSync(path.join(SRC_DIR, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
	const fileNamespace = source.match(FILE_NAMESPACE)?.[1] ?? "translation"
	for (const [, namespace = fileNamespace, key] of source.matchAll(STATIC_KEY)) {
		usedKeys.set(`${namespace}:${key}`, file)
	}
}
for (const key of Object.keys(EXPERIMENT_IDS)) {
	usedKeys.set(`settings:experimental.${key}.name`, "ExperimentalSettings.tsx")
	usedKeys.set(`settings:experimental.${key}.description`, "ExperimentalFeature.tsx")
}

function readNamespaces(locale: string): Map<string, Messages> {
	const directory = path.join(LOCALES_DIR, locale)
	return new Map(
		readdirSync(directory)
			.filter((file) => file.endsWith(".json"))
			.map((file) => [
				path.basename(file, ".json"),
				JSON.parse(readFileSync(path.join(directory, file), "utf8")) as Messages,
			]),
	)
}

function resolve(messages: Messages | undefined, key: string): string | Messages | undefined {
	return key
		.split(".")
		.reduce<string | Messages | undefined>(
			(node, part) => (typeof node === "object" ? node[part] : undefined),
			messages,
		)
}

describe("webview translations", () => {
	it("finds the keys used in the source", () => {
		expect(usedKeys.size).toBeGreaterThan(800)
	})

	it.each(readdirSync(LOCALES_DIR))("defines every key used in the source for %s", (locale) => {
		const namespaces = readNamespaces(locale)
		const missing = [...usedKeys].filter(([fullKey]) => {
			const [namespace, key] = fullKey.split(":") as [string, string]
			return ![key, `${key}_other`].some((name) => typeof resolve(namespaces.get(namespace), name) === "string")
		})
		expect(missing).toEqual([])
	})
})
