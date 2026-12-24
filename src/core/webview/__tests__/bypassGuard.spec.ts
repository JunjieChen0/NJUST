import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("vscode", () => ({
	window: {
		showWarningMessage: vi.fn(),
	},
}))

vi.mock("../../../i18n", () => ({
	t: (key: string) => key,
}))

import * as vscode from "vscode"
import type { GlobalState } from "@njust-ai/types"

import { confirmBypassTransition } from "../bypassGuard"

const ALL_TOGGLES_ON = {
	alwaysAllowExecute: true,
	alwaysAllowWrite: true,
	alwaysAllowWriteOutsideWorkspace: true,
	alwaysAllowWriteProtected: true,
	alwaysAllowReadOnly: true,
	alwaysAllowReadOnlyOutsideWorkspace: true,
	alwaysAllowMcp: true,
	alwaysAllowModeSwitch: true,
	alwaysAllowSubtasks: true,
}

const reader =
	(state: Partial<GlobalState>) =>
	<K extends keyof GlobalState>(key: K) =>
		state[key] as GlobalState[K] | undefined

const answer = (value: string | undefined) =>
	vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(value as never)

describe("confirmBypassTransition", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		answer(undefined)
	})

	it("进入 bypass 时确认，用户同意则原样返回改动", async () => {
		answer("common:bypassMode.confirmAction")
		const changes = { alwaysAllowAll: true }

		await expect(confirmBypassTransition(reader({ autoApprovalEnabled: true }), changes)).resolves.toEqual(changes)
		expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
			"common:bypassMode.confirmTitle",
			expect.objectContaining({ modal: true }),
			"common:bypassMode.confirmAction",
		)
	})

	it("用户取消时只去掉审批相关的 key，保留其他设置", async () => {
		const changes = { alwaysAllowAll: true, alwaysAllowWrite: true, language: "en" as const }

		await expect(confirmBypassTransition(reader({ autoApprovalEnabled: true }), changes)).resolves.toEqual({
			language: "en",
		})
	})

	it("逐项全部打开时也要确认，即使同一条消息带着 alwaysAllowAll: false", async () => {
		const changes = { ...ALL_TOGGLES_ON, alwaysAllowAll: false }

		await expect(confirmBypassTransition(reader({ autoApprovalEnabled: true }), changes)).resolves.toEqual({})
		expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce()
	})

	it("打开总开关使已有选项变成 bypass 时要确认", async () => {
		await expect(
			confirmBypassTransition(reader({ alwaysAllowAll: true }), { autoApprovalEnabled: true }),
		).resolves.toEqual({})
	})

	it.each([
		["已经在 bypass 中保存其他设置", { autoApprovalEnabled: true, alwaysAllowAll: true }, { language: "en" }],
		["退出 bypass", { autoApprovalEnabled: true, alwaysAllowAll: true }, { alwaysAllowAll: false }],
		["只打开部分选项", { autoApprovalEnabled: true }, { alwaysAllowWrite: true }],
		["无人值守", {}, { ...ALL_TOGGLES_ON, autoApprovalEnabled: true, unattendedMode: true }],
	])("不弹框：%s", async (_name, state, changes) => {
		await expect(confirmBypassTransition(reader(state), changes)).resolves.toEqual(changes)
		expect(vscode.window.showWarningMessage).not.toHaveBeenCalled()
	})
})
