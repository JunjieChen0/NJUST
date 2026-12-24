import React from "react"
import { ListChecks, LayoutList, Settings, CheckCheck, X, Shield } from "lucide-react"
import { ALWAYS_ALLOW_ALL_MODES } from "@njust-ai/types"

import { vscode } from "@/utils/vscode"

import { cn } from "@/lib/utils"

import { useExtensionState } from "@/context/ExtensionStateContext"

import { useAppTranslation } from "@/i18n/TranslationContext"

import { useAutoApprovalToggles } from "@/hooks/useAutoApprovalToggles"
import { useAutoApprovalState } from "@/hooks/useAutoApprovalState"

import { useRooPortal } from "@/components/ui/hooks/useRooPortal"

import { Popover, PopoverContent, PopoverTrigger, StandardTooltip, ToggleSwitch, Button } from "@/components/ui"

import { autoApproveSettingsConfig } from "../settings/AutoApproveToggle"

interface AutoApproveDropdownProps {
	disabled?: boolean
	triggerClassName?: string
}

export const AutoApproveDropdown = ({ disabled = false, triggerClassName = "" }: AutoApproveDropdownProps) => {
	const [open, setOpen] = React.useState(false)
	const portalContainer = useRooPortal("njust-ai-portal")
	const { t } = useAppTranslation()

	const {
		autoApprovalEnabled,
		alwaysAllowAll,
		mode,
		setAutoApprovalEnabled,
		setAlwaysAllowAll,
		setAlwaysAllowReadOnly,
		setAlwaysAllowReadOnlyOutsideWorkspace,
		setAlwaysAllowWrite,
		setAlwaysAllowWriteOutsideWorkspace,
		setAlwaysAllowWriteProtected,
		setAlwaysAllowExecute,
		setAlwaysAllowMcp,
		setAlwaysAllowModeSwitch,
		setAlwaysAllowSubtasks,
		setAlwaysAllowFollowupQuestions,
		setSaveAllBeforeExecuteCommand,
		setAllowedCommands,
	} = useExtensionState()

	const toggles = useAutoApprovalToggles()

	const isModeAllowed = (ALWAYS_ALLOW_ALL_MODES as readonly string[]).includes(mode ?? "")
	const isBypassEnabled = !!alwaysAllowAll

	// Toggle Force Bypass on/off
	const handleBypassToggle = React.useCallback(() => {
		const newValue = !alwaysAllowAll
		const enablesAutoApproval = newValue && !autoApprovalEnabled
		setAlwaysAllowAll(newValue)
		// One message, so the extension can confirm or reject both changes together.
		vscode.postMessage({
			type: "updateSettings",
			updatedSettings: {
				alwaysAllowAll: newValue,
				...(enablesAutoApproval ? { autoApprovalEnabled: true } : {}),
			},
		})

		if (enablesAutoApproval) {
			setAutoApprovalEnabled(true)
		}
	}, [alwaysAllowAll, autoApprovalEnabled, setAlwaysAllowAll, setAutoApprovalEnabled])

	const onAutoApproveToggle = React.useCallback(
		(key: string, value: boolean) => {
			vscode.postMessage({ type: "updateSettings", updatedSettings: { [key]: value } })

			switch (key) {
				case "alwaysAllowReadOnly":
					setAlwaysAllowReadOnly(value)
					break
				case "alwaysAllowWrite":
					setAlwaysAllowWrite(value)
					break
				case "alwaysAllowExecute":
					setAlwaysAllowExecute(value)
					break
				case "alwaysAllowMcp":
					setAlwaysAllowMcp(value)
					break
				case "alwaysAllowModeSwitch":
					setAlwaysAllowModeSwitch(value)
					break
				case "alwaysAllowSubtasks":
					setAlwaysAllowSubtasks(value)
					break
				case "alwaysAllowFollowupQuestions":
					setAlwaysAllowFollowupQuestions(value)
					break
			}

			// If enabling any option, ensure autoApprovalEnabled is true.
			if (value && !autoApprovalEnabled) {
				setAutoApprovalEnabled(true)
				vscode.postMessage({ type: "autoApprovalEnabled", bool: true })
			}
		},
		[
			autoApprovalEnabled,
			setAlwaysAllowReadOnly,
			setAlwaysAllowWrite,
			setAlwaysAllowExecute,
			setAlwaysAllowMcp,
			setAlwaysAllowModeSwitch,
			setAlwaysAllowSubtasks,
			setAlwaysAllowFollowupQuestions,
			setAutoApprovalEnabled,
		],
	)

	const handleSelectAll = React.useCallback(() => {
		const updatedSettings = {
			...Object.fromEntries(Object.keys(autoApproveSettingsConfig).map((key) => [key, true])),
			alwaysAllowReadOnlyOutsideWorkspace: true,
			alwaysAllowWriteOutsideWorkspace: true,
			alwaysAllowWriteProtected: true,
			allowedCommands: ["*"],
			autoApprovalEnabled: true,
		}

		vscode.postMessage({ type: "updateSettings", updatedSettings })

		setAlwaysAllowReadOnly(true)
		setAlwaysAllowReadOnlyOutsideWorkspace(true)
		setAlwaysAllowWrite(true)
		setAlwaysAllowWriteOutsideWorkspace(true)
		setAlwaysAllowWriteProtected(true)
		setAlwaysAllowExecute(true)
		setAlwaysAllowMcp(true)
		setAlwaysAllowModeSwitch(true)
		setAlwaysAllowSubtasks(true)
		setSaveAllBeforeExecuteCommand(true)
		setAlwaysAllowFollowupQuestions(true)
		setAllowedCommands(["*"])
		setAutoApprovalEnabled(true)
	}, [
		setAllowedCommands,
		setAlwaysAllowExecute,
		setAlwaysAllowFollowupQuestions,
		setAlwaysAllowMcp,
		setAlwaysAllowModeSwitch,
		setAlwaysAllowReadOnly,
		setAlwaysAllowReadOnlyOutsideWorkspace,
		setAlwaysAllowSubtasks,
		setAlwaysAllowWrite,
		setAlwaysAllowWriteOutsideWorkspace,
		setAlwaysAllowWriteProtected,
		setAutoApprovalEnabled,
		setSaveAllBeforeExecuteCommand,
	])

	const handleSelectNone = React.useCallback(() => {
		const updatedSettings = {
			...Object.fromEntries(Object.keys(autoApproveSettingsConfig).map((key) => [key, false])),
			alwaysAllowAll: false,
			alwaysAllowReadOnlyOutsideWorkspace: false,
			alwaysAllowWriteOutsideWorkspace: false,
			alwaysAllowWriteProtected: false,
		}

		vscode.postMessage({ type: "updateSettings", updatedSettings })

		setAlwaysAllowAll(false)
		setAlwaysAllowReadOnly(false)
		setAlwaysAllowReadOnlyOutsideWorkspace(false)
		setAlwaysAllowWrite(false)
		setAlwaysAllowWriteOutsideWorkspace(false)
		setAlwaysAllowWriteProtected(false)
		setAlwaysAllowExecute(false)
		setAlwaysAllowMcp(false)
		setAlwaysAllowModeSwitch(false)
		setAlwaysAllowSubtasks(false)
		setSaveAllBeforeExecuteCommand(false)
		setAlwaysAllowFollowupQuestions(false)
	}, [
		setAlwaysAllowAll,
		setAlwaysAllowExecute,
		setAlwaysAllowFollowupQuestions,
		setAlwaysAllowMcp,
		setAlwaysAllowModeSwitch,
		setAlwaysAllowReadOnly,
		setAlwaysAllowReadOnlyOutsideWorkspace,
		setAlwaysAllowSubtasks,
		setAlwaysAllowWrite,
		setAlwaysAllowWriteOutsideWorkspace,
		setAlwaysAllowWriteProtected,
		setSaveAllBeforeExecuteCommand,
	])

	const handleOpenSettings = React.useCallback(
		() =>
			window.postMessage({ type: "action", action: "settingsButtonClicked", values: { section: "autoApprove" } }),
		[],
	)

	// Handle the main auto-approval toggle
	const handleAutoApprovalToggle = React.useCallback(() => {
		const newValue = !(autoApprovalEnabled ?? false)
		setAutoApprovalEnabled(newValue)
		vscode.postMessage({ type: "autoApprovalEnabled", bool: newValue })
	}, [autoApprovalEnabled, setAutoApprovalEnabled])

	// 8 fine-grained toggles, matching autoApproveSettingsConfig exactly.
	const settingsArray = Object.values(autoApproveSettingsConfig)

	const enabledCount = React.useMemo(() => {
		return Object.values(toggles).filter((value) => !!value).length
	}, [toggles])

	const totalCount = React.useMemo(() => {
		return Object.keys(toggles).length
	}, [toggles])

	const { effectiveAutoApprovalEnabled } = useAutoApprovalState(toggles, autoApprovalEnabled)

	const tooltipText =
		!effectiveAutoApprovalEnabled || enabledCount === 0
			? t("chat:autoApprove.tooltipManage")
			: t("chat:autoApprove.tooltipStatus", {
					toggles: settingsArray
						.filter((setting) => toggles[setting.key])
						.map((setting) => t(setting.labelKey))
						.join(", "),
				})

	return (
		<Popover open={open} onOpenChange={setOpen} data-testid="auto-approve-dropdown-root">
			<StandardTooltip content={tooltipText}>
				<PopoverTrigger
					disabled={disabled}
					data-testid="auto-approve-dropdown-trigger"
					className={cn(
						"inline-flex items-center gap-1.5 relative whitespace-nowrap px-1.5 py-1 text-xs",
						"bg-transparent border border-[rgba(255,255,255,0.08)] rounded-md text-vscode-foreground",
						"transition-all duration-150 focus:outline-none focus-visible:ring-1 focus-visible:ring-vscode-focusBorder focus-visible:ring-inset",
						"max-[300px]:shrink-0",
						disabled
							? "opacity-50 cursor-not-allowed"
							: "opacity-90 hover:opacity-100 hover:bg-[rgba(255,255,255,0.03)] hover:border-[rgba(255,255,255,0.15)] cursor-pointer",
						triggerClassName,
					)}>
					{!effectiveAutoApprovalEnabled ? (
						<X className="size-3 flex-shrink-0" />
					) : (
						<CheckCheck className="size-3 flex-shrink-0" />
					)}

					<span className="hidden min-[300px]:inline truncate min-w-0">
						{!effectiveAutoApprovalEnabled
							? t("chat:autoApprove.triggerLabelOff")
							: isBypassEnabled
								? t("settings:autoApprove.all.label")
								: enabledCount === totalCount
									? t("chat:autoApprove.triggerLabelAll")
									: t("chat:autoApprove.triggerLabel", { count: enabledCount })}
					</span>
					<span className="inline min-[300px]:hidden min-w-0">
						{!effectiveAutoApprovalEnabled
							? t("chat:autoApprove.triggerLabelOffShort")
							: isBypassEnabled
								? t("settings:autoApprove.all.label")
								: enabledCount === totalCount
									? t("chat:autoApprove.triggerLabelAll")
									: enabledCount}
					</span>
				</PopoverTrigger>
			</StandardTooltip>
			<PopoverContent
				align="start"
				sideOffset={4}
				container={portalContainer}
				className="p-0 overflow-hidden w-[min(440px,calc(100vw-2rem))]"
				onOpenAutoFocus={(e) => e.preventDefault()}>
				<div className="flex flex-col w-full">
					{/* Header with description */}
					<div className="p-3 border-b border-vscode-dropdown-border">
						<div className="flex items-center justify-between gap-1 pr-1 pb-2">
							<h4 className="m-0 font-bold text-base text-vscode-foreground">
								{t("chat:autoApprove.title")}
							</h4>
							<Settings
								className="inline mb-0.5 mr-1 size-4 cursor-pointer"
								onClick={handleOpenSettings}
							/>
						</div>
						<p className="m-0 text-xs text-vscode-descriptionForeground">
							{t("chat:autoApprove.description")}
						</p>
					</div>

					{/* Force Bypass — only visible in allowed modes */}
					{isModeAllowed && (
						<div
							className="flex items-center justify-between px-3 py-2 border-b border-vscode-dropdown-border"
							data-testid="force-bypass-section">
							<div className="flex items-center gap-2">
								<Shield className="size-4 flex-shrink-0 text-vscode-descriptionForeground" />
								<div>
									<span className="text-sm font-medium">{t("settings:autoApprove.all.label")}</span>
									<p className="m-0 text-xs text-vscode-descriptionForeground">
										{t("settings:autoApprove.all.description")}
									</p>
								</div>
							</div>
							<ToggleSwitch
								checked={isBypassEnabled}
								aria-label={t("settings:autoApprove.all.label")}
								onChange={handleBypassToggle}
								data-testid="force-bypass-toggle"
							/>
						</div>
					)}

					{/* Fine-grained toggles grid — disabled when bypass is active */}
					<div className="grid grid-cols-1 min-[340px]:grid-cols-2 gap-x-2 gap-y-2 p-3">
						{settingsArray.map(({ key, labelKey, descriptionKey, icon }) => {
							const isEnabled = toggles[key]
							return (
								<StandardTooltip key={key} content={t(descriptionKey)}>
									<Button
										variant={isEnabled ? "primary" : "secondary"}
										onClick={() => onAutoApproveToggle(key, !isEnabled)}
										className={cn(
											"flex items-center gap-2 px-2 py-2 text-sm text-left justify-start h-auto",
											"transition-all duration-150",
											!effectiveAutoApprovalEnabled &&
												"opacity-50 cursor-not-allowed hover:opacity-50",
											!isEnabled && "bg-vscode-button-background/15",
											isBypassEnabled && "opacity-40 cursor-not-allowed pointer-events-none",
										)}
										disabled={!effectiveAutoApprovalEnabled || isBypassEnabled}
										data-testid={`auto-approve-${key}`}>
										<span className={`codicon codicon-${icon} text-sm flex-shrink-0`} />
										<span className="flex-1 truncate">{t(labelKey)}</span>
									</Button>
								</StandardTooltip>
							)
						})}
					</div>

					{/* Bottom bar with Select All/None buttons */}
					<div className="flex flex-row items-center justify-between px-2 py-2 border-t border-vscode-dropdown-border">
						<div className="flex flex-row gap-1">
							<Button
								variant="ghost"
								size="sm"
								aria-label={t("chat:autoApprove.selectAll")}
								onClick={handleSelectAll}
								disabled={!effectiveAutoApprovalEnabled}
								className={cn(
									"gap-1 px-2 py-1 text-base font-bold h-auto",
									!effectiveAutoApprovalEnabled && "opacity-50 hover:opacity-50 cursor-not-allowed",
								)}>
								<ListChecks className="w-3.5 h-3.5" />
								<span>{t("chat:autoApprove.all")}</span>
							</Button>
							<Button
								variant="ghost"
								size="sm"
								aria-label={t("chat:autoApprove.selectNone")}
								onClick={handleSelectNone}
								disabled={!effectiveAutoApprovalEnabled}
								className={cn(
									"gap-1 px-2 py-1 text-base font-bold h-auto",
									!effectiveAutoApprovalEnabled && "opacity-50 hover:opacity-50 cursor-not-allowed",
								)}>
								<LayoutList className="w-3.5 h-3.5" />
								<span>{t("chat:autoApprove.none")}</span>
							</Button>
						</div>

						<label
							className="flex items-center gap-2 pr-2 cursor-pointer"
							onClick={(e) => {
								// Prevent label click when clicking on the toggle switch itself
								if ((e.target as HTMLElement).closest('[role="switch"]')) {
									e.preventDefault()
									return
								}
								handleAutoApprovalToggle()
							}}>
							<ToggleSwitch
								checked={effectiveAutoApprovalEnabled}
								aria-label={t("chat:autoApprove.toggleAriaLabel")}
								onChange={handleAutoApprovalToggle}
							/>
							<span className={cn("text-sm font-bold select-none")}>Enabled</span>
						</label>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	)
}
