#!/usr/bin/env node

/**
 * Write an SPDX 2.3 JSON SBOM of the npm packages the extension ships: the production
 * dependencies of the extension and the webview, plus the packages declared as dev
 * dependencies that esbuild bundled into the extension or the build copies next to it.
 * Needs an installed workspace and a build (`pnpm bundle`).
 *
 * Usage:
 *   node scripts/generate-sbom.mjs [output file, default sbom.json]
 */

import { execSync } from "child_process"
import { randomUUID } from "crypto"
import { readFileSync, writeFileSync } from "fs"

const METAFILE = "src/dist/metafile.json"
const SHIPPED_WORKSPACES = '--filter "njust-ai..." --filter "@njust-ai/vscode-webview..."'
// Dev dependencies whose files `copyWasms` (packages/build/src/esbuild.ts) copies into dist.
const COPIED_DEV_PACKAGES = ["esbuild-wasm"]
const ROOT_ID = "SPDXRef-Package-extension"

// .pnpm/<name>@<version>[_<peers>]/node_modules/<name>/
const PNPM_PACKAGE_PATH = /\.pnpm\/(?:@[^/+]+\+)?[^/@]+@([^/_]+)[^/]*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//

// What pnpm reports when a package names no license, or none that is a valid SPDX expression.
const NON_SPDX_LICENSE = /^(Unknown|BSD|SEE .*)$/i

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** Installed packages as [`name@version`, package] pairs. */
function listInstalled(filter, flags = "") {
	const output = execSync(`pnpm ${filter} licenses list ${flags} --json`, {
		encoding: "utf-8",
		maxBuffer: 64 * 1024 * 1024,
	})
	return Object.entries(JSON.parse(output)).flatMap(([license, entries]) =>
		entries.flatMap(({ name, versions }) =>
			versions.map((version) => [`${name}@${version}`, { name, version, license }]),
		),
	)
}

function listBundled(installed) {
	const { outputs } = JSON.parse(readFileSync(METAFILE, "utf-8"))
	const files = Object.values(outputs).flatMap(({ inputs }) => Object.keys(inputs))
	return files
		.filter((file) => file.includes("node_modules/"))
		.map((file) => {
			const match = PNPM_PACKAGE_PATH.exec(file)
			if (!match) throw new Error(`Cannot tell which package this bundled file belongs to: ${file}`)
			const [, version, name] = match
			const key = `${name}@${version}`
			return [key, installed.get(key) ?? { name, version, license: "Unknown" }]
		})
}

function listCopied(installed) {
	return COPIED_DEV_PACKAGES.flatMap((name) => {
		const matches = [...installed].filter(([, pkg]) => pkg.name === name)
		if (matches.length === 0) throw new Error(`Copied package is not installed: ${name}`)
		return matches
	})
}

function listShipped() {
	const installed = new Map(listInstalled(""))
	const bundled = listBundled(installed)
	const production = listInstalled(SHIPPED_WORKSPACES, "--prod")
	if (bundled.length === 0 || production.length === 0) {
		throw new Error(`No packages found: ${bundled.length} bundled, ${production.length} production`)
	}
	return [...new Map([...production, ...bundled, ...listCopied(installed)]).values()].sort(
		(a, b) => byText(a.name, b.name) || byText(a.version, b.version),
	)
}

function toSpdxPackage(id, { name, version, license, purl }) {
	return {
		SPDXID: id,
		name,
		versionInfo: version,
		downloadLocation: "NOASSERTION",
		filesAnalyzed: false,
		licenseConcluded: "NOASSERTION",
		licenseDeclared: NON_SPDX_LICENSE.test(license) ? "NOASSERTION" : license,
		copyrightText: "NOASSERTION",
		...(purl && {
			externalRefs: [{ referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: purl }],
		}),
	}
}

function toSpdxDocument(extension, packages) {
	const epoch = process.env.SOURCE_DATE_EPOCH
	const created = (epoch ? new Date(Number(epoch) * 1000) : new Date()).toISOString().replace(/\.\d+Z$/, "Z")
	const name = `${extension.name}-${extension.version}`

	return {
		spdxVersion: "SPDX-2.3",
		dataLicense: "CC0-1.0",
		SPDXID: "SPDXRef-DOCUMENT",
		name,
		documentNamespace: `https://github.com/JunjieChen0/NJUST/sbom/${name}-${randomUUID()}`,
		creationInfo: { created, creators: ["Tool: njust-ai-generate-sbom"] },
		packages: [
			toSpdxPackage(ROOT_ID, { ...extension, license: "Apache-2.0" }),
			...packages.map((pkg, index) =>
				toSpdxPackage(`SPDXRef-Package-${index}`, {
					...pkg,
					purl: `pkg:npm/${pkg.name.replace(/^@/, "%40")}@${pkg.version}`,
				}),
			),
		],
		relationships: [
			{ spdxElementId: "SPDXRef-DOCUMENT", relationshipType: "DESCRIBES", relatedSpdxElement: ROOT_ID },
			...packages.map((_, index) => ({
				spdxElementId: ROOT_ID,
				relationshipType: "DEPENDS_ON",
				relatedSpdxElement: `SPDXRef-Package-${index}`,
			})),
		],
	}
}

const outputPath = process.argv[2] ?? "sbom.json"
const { name, version } = JSON.parse(readFileSync("src/package.json", "utf-8"))
const packages = listShipped()
writeFileSync(outputPath, `${JSON.stringify(toSpdxDocument({ name, version }, packages), null, 2)}\n`)
console.log(`SBOM written to ${outputPath} (${packages.length} packages)`)
