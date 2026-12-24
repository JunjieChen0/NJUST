import * as vscode from "vscode"

import type { GlobalState } from "@njust-ai/types"

import { computePermissionMode } from "./ClineProviderState"
import { t } from "../../i18n"
import { logger } from "../../shared/logger"

/** bypass 进入确认所需的全部 auto-approval 相关 key */
const BYPASS_KEYS = [
	"autoApprovalEnabled",
	"alwaysAllowAll",
	"alwaysAllowExecute",
	"alwaysAllowWrite",
	"alwaysAllowWriteOutsideWorkspace",
	"alwaysAllowWriteProtected",
	"alwaysAllowReadOnly",
	"alwaysAllowReadOnlyOutsideWorkspace",
	"alwaysAllowMcp",
	"alwaysAllowModeSwitch",
	"alwaysAllowSubtasks",
] as const satisfies readonly (keyof GlobalState)[]

type GetValue = <K extends keyof GlobalState>(key: K) => GlobalState[K] | undefined

/**
 * 在保存设置之前调用。如果这次改动会让权限从 default 变成 bypass，先弹框确认。
 * 用户取消时返回去掉所有 auto-approval key 的改动，其余设置照常保存。
 */
export async function confirmBypassTransition<T extends object>(getValue: GetValue, changes: T): Promise<T> {
	const current = Object.fromEntries(BYPASS_KEYS.map((key) => [key, getValue(key)]))
	const next: Partial<GlobalState> = { ...current, ...changes }

	const entersBypass = computePermissionMode(current) !== "bypass" && computePermissionMode(next) === "bypass"
	// 无人值守时没有人能回答弹框，权限由 CLI 启动参数明确给出。
	const isUnattended = (next.unattendedMode ?? getValue("unattendedMode")) === true
	if (!entersBypass || isUnattended) {
		return changes
	}

	const confirmed = await vscode.window.showWarningMessage(
		t("common:bypassMode.confirmTitle"),
		{
			modal: true,
			detail: t("common:bypassMode.confirmDetail"),
		},
		t("common:bypassMode.confirmAction"),
	)

	if (confirmed) {
		logger.info("BypassGuard", "User confirmed bypass mode")
		return changes
	}

	logger.info("BypassGuard", "User cancelled bypass mode, keeping previous approval settings")
	const bypassKeys: ReadonlySet<string> = new Set(BYPASS_KEYS)
	return Object.fromEntries(Object.entries(changes).filter(([key]) => !bypassKeys.has(key))) as T
}
