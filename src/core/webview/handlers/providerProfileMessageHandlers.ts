import * as vscode from "vscode"
import type { ProviderSettings, WebviewMessage } from "@njust-ai/types"

import { t } from "../../../i18n"

import type { MessageHandlerContext } from "./MessageRouter"

/**
 * Loads the persisted settings of the currently active provider profile.
 * Identity fields are stripped so saveConfig generates a fresh id for the new
 * profile instead of aliasing the source profile.
 */
async function getSavedActiveProviderSettings(provider: MessageHandlerContext["provider"]): Promise<ProviderSettings> {
	const currentName = await provider.getProviderProfile()
	const { id: _id, name: _name, ...saved } = await provider.providerSettingsManager.getProfile({ name: currentName })
	return saved
}

async function renamePersistedProfile(
	provider: MessageHandlerContext["provider"],
	oldName: string,
	newName: string,
): Promise<void> {
	const { id, name: _name, ...saved } = await provider.providerSettingsManager.getProfile({ name: oldName })
	await provider.providerSettingsManager.saveConfig(newName, { ...saved, id })
	await provider.providerSettingsManager.deleteConfig(oldName)
	await provider.activateProviderProfile({ name: newName })
}

export async function handleUpsertApiConfiguration(
	context: MessageHandlerContext,
	message: WebviewMessage,
): Promise<void> {
	const { provider } = context
	if (!message.text) return

	let settings = message.apiConfiguration
	if (!settings) {
		// New profile: base it on the persisted active profile, never on the
		// webview's unsaved edit buffer.
		try {
			settings = await getSavedActiveProviderSettings(provider)
		} catch (error) {
			provider.log(
				`Error create new api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
			)
			vscode.window.showErrorMessage(t("common:errors.create_api_config"))
			return
		}
	}

	await provider.upsertProviderProfile(message.text, settings)
}

export async function handleRenameApiConfiguration(
	context: MessageHandlerContext,
	message: WebviewMessage,
): Promise<void> {
	if (!message.values) return
	const { provider } = context

	try {
		const oldName = typeof message.values.oldName === "string" ? message.values.oldName : undefined
		const newName = typeof message.values.newName === "string" ? message.values.newName : undefined
		if (!oldName || !newName) return
		if (oldName === newName) return
		// Rename the persisted profile; unsaved webview edits must not be
		// written to disk as part of a rename.
		await renamePersistedProfile(provider, oldName, newName)
	} catch (error) {
		provider.log(`Error rename api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`)
		vscode.window.showErrorMessage(t("common:errors.rename_api_config"))
	}
}
