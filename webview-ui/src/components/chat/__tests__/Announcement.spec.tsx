import React from "react"

import { render, screen } from "@/utils/test-utils"

import Announcement from "../Announcement"

vi.mock("@src/utils/vscode", () => ({
	vscode: {
		postMessage: vi.fn(),
	},
}))

vi.mock("@shared/package", () => ({
	Package: {
		version: "2026.4.30",
	},
}))

vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeLink: ({ children, href, onClick, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
		<a href={href} onClick={onClick} {...props}>
			{children}
		</a>
	),
}))

vi.mock("react-i18next", () => ({
	Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
}))

vi.mock("@src/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({
		t: (key: string, options?: { version?: string }) => {
			const translations: Record<string, string> = {
				"chat:announcement.release.heading": "What's New:",
				"chat:announcement.release.approvals": "Deletes and commits always ask first.",
				"chat:announcement.release.projectSettings": "Projects cannot change security settings.",
				"chat:announcement.release.mcpToken": "MCP Tools Server requires a token.",
			}

			if (key === "chat:announcement.title") {
				return `NJUST_AI ${options?.version ?? ""} Released`
			}

			return translations[key] ?? key
		},
	}),
}))

describe("Announcement", () => {
	it("renders current announcement title and highlights", () => {
		render(<Announcement hideAnnouncement={vi.fn()} />)

		expect(screen.getByText("NJUST_AI 2026.4.30 Released")).toBeInTheDocument()
		expect(screen.getByText("Deletes and commits always ask first.")).toBeInTheDocument()
		expect(screen.getByText("Projects cannot change security settings.")).toBeInTheDocument()
		expect(screen.getByText("MCP Tools Server requires a token.")).toBeInTheDocument()
	})

	it("renders exactly three release highlight bullets", () => {
		render(<Announcement hideAnnouncement={vi.fn()} />)

		expect(screen.getAllByRole("listitem")).toHaveLength(3)
	})
})
