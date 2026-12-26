import { HTMLAttributes } from "react"
import { Trans } from "react-i18next"
import { Package } from "@shared/package"

import { useAppTranslation } from "@/i18n/TranslationContext"
import { vscode } from "@/utils/vscode"
import { VSCodeCheckbox, VSCodeTextField } from "@vscode/webview-ui-toolkit/react"

import { FormattedTextField, type InputFormatter } from "../common/FormattedTextField"

import { SetCachedStateField } from "./types"
import { SectionHeader } from "./SectionHeader"
import { Section } from "./Section"
import { SearchableSetting } from "./SearchableSetting"

type InlineCompletionSettingsProps = HTMLAttributes<HTMLDivElement> & {
	inlineCompletionEnabled?: boolean
	inlineCompletionTriggerDelayMs?: number
	inlineCompletionMaxLines?: number
	inlineCompletionEnableCangjieEnhanced?: boolean
	inlineCompletionTriggerCommand?: string
	setCachedStateField: SetCachedStateField<
		| "inlineCompletionEnabled"
		| "inlineCompletionTriggerDelayMs"
		| "inlineCompletionMaxLines"
		| "inlineCompletionEnableCangjieEnhanced"
		| "inlineCompletionTriggerCommand"
	>
}

/** Keeps what the user is typing in the field and limits only the stored value. */
const createRangeFormatter = (min: number, max: number): InputFormatter<number> => ({
	parse: (input) => (input ? Math.min(max, Math.max(min, parseInt(input, 10))) : undefined),
	format: (value) => String(value ?? ""),
	filter: (input) => input.replace(/[^0-9]/g, ""),
})

const delayFormatter = createRangeFormatter(100, 2000)
const maxLinesFormatter = createRangeFormatter(1, 50)

export const InlineCompletionSettings = ({
	inlineCompletionEnabled = true,
	inlineCompletionTriggerDelayMs = 300,
	inlineCompletionMaxLines = 10,
	inlineCompletionEnableCangjieEnhanced = true,
	inlineCompletionTriggerCommand = "alt+\\",
	setCachedStateField,
	...props
}: InlineCompletionSettingsProps) => {
	const { t } = useAppTranslation()

	return (
		<div {...props}>
			<SectionHeader>{t("settings:sections.inlineCompletion")}</SectionHeader>

			<Section>
				<SearchableSetting
					settingId="inline-completion-enabled"
					section="inlineCompletion"
					label={t("settings:inlineCompletion.enabled.label")}>
					<VSCodeCheckbox
						checked={inlineCompletionEnabled}
						onChange={(e: any) => setCachedStateField("inlineCompletionEnabled", e.target.checked)}>
						<span className="font-medium">{t("settings:inlineCompletion.enabled.label")}</span>
					</VSCodeCheckbox>
					<div className="text-vscode-descriptionForeground text-sm mt-1">
						{t("settings:inlineCompletion.enabled.description")}
					</div>
				</SearchableSetting>

				{inlineCompletionEnabled && (
					<>
						<SearchableSetting
							settingId="inline-completion-delay"
							section="inlineCompletion"
							label={t("settings:inlineCompletion.triggerDelayMs.label")}
							className="mt-4">
							<label className="block font-medium mb-1">
								{t("settings:inlineCompletion.triggerDelayMs.label")}
							</label>
							<FormattedTextField
								value={inlineCompletionTriggerDelayMs}
								onValueChange={(value) => {
									if (value !== undefined)
										setCachedStateField("inlineCompletionTriggerDelayMs", value)
								}}
								formatter={delayFormatter}
								className="max-w-xs"
								data-testid="inline-completion-delay-input"
							/>
							<div className="text-vscode-descriptionForeground text-sm mt-1">
								{t("settings:inlineCompletion.triggerDelayMs.description")}
							</div>
						</SearchableSetting>

						<SearchableSetting
							settingId="inline-completion-max-lines"
							section="inlineCompletion"
							label={t("settings:inlineCompletion.maxLines.label")}
							className="mt-4">
							<label className="block font-medium mb-1">
								{t("settings:inlineCompletion.maxLines.label")}
							</label>
							<FormattedTextField
								value={inlineCompletionMaxLines}
								onValueChange={(value) => {
									if (value !== undefined) setCachedStateField("inlineCompletionMaxLines", value)
								}}
								formatter={maxLinesFormatter}
								className="max-w-xs"
								data-testid="inline-completion-max-lines-input"
							/>
							<div className="text-vscode-descriptionForeground text-sm mt-1">
								{t("settings:inlineCompletion.maxLines.description")}
							</div>
						</SearchableSetting>

						<SearchableSetting
							settingId="inline-completion-cangjie"
							section="inlineCompletion"
							label={t("settings:inlineCompletion.enableCangjieEnhanced.label")}
							className="mt-4">
							<VSCodeCheckbox
								checked={inlineCompletionEnableCangjieEnhanced}
								onChange={(e: any) =>
									setCachedStateField("inlineCompletionEnableCangjieEnhanced", e.target.checked)
								}>
								<span className="font-medium">
									{t("settings:inlineCompletion.enableCangjieEnhanced.label")}
								</span>
							</VSCodeCheckbox>
							<div className="text-vscode-descriptionForeground text-sm mt-1">
								{t("settings:inlineCompletion.enableCangjieEnhanced.description")}
							</div>
						</SearchableSetting>

						<SearchableSetting
							settingId="inline-completion-trigger-command"
							section="inlineCompletion"
							label={t("settings:inlineCompletion.triggerCommand.label")}
							className="mt-4">
							<label className="block font-medium mb-1">
								{t("settings:inlineCompletion.triggerCommand.label")}
							</label>
							<VSCodeTextField
								value={inlineCompletionTriggerCommand}
								onInput={(e: any) =>
									setCachedStateField("inlineCompletionTriggerCommand", e.target.value)
								}
								className="w-full max-w-md"
							/>
							<div className="text-vscode-descriptionForeground text-sm mt-1">
								{t("settings:inlineCompletion.triggerCommand.description")}
							</div>
							<p className="text-vscode-descriptionForeground text-sm mt-2">
								<Trans
									i18nKey="settings:inlineCompletion.triggerCommand.shortcutHint"
									components={{
										ShortcutLink: (
											<a
												href="#"
												className="text-vscode-textLink-foreground hover:underline cursor-pointer"
												onClick={(e) => {
													e.preventDefault()
													vscode.postMessage({
														type: "openKeyboardShortcuts",
														text: `${Package.name}.triggerInlineCompletion`,
													})
												}}
											/>
										),
									}}
								/>
							</p>
						</SearchableSetting>
					</>
				)}
			</Section>
		</div>
	)
}
