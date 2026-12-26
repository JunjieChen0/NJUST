import { useState } from "react"
import { fireEvent, render, screen } from "@testing-library/react"

import { InlineCompletionSettings } from "../InlineCompletionSettings"

vi.mock("@/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock("@vscode/webview-ui-toolkit/react", async () => {
	const { forwardRef } = await import("react")
	return {
		VSCodeCheckbox: ({ children }: { children: React.ReactNode }) => <label>{children}</label>,
		VSCodeTextField: forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>((props, ref) => (
			<input {...props} ref={ref} />
		)),
	}
})

const Harness = ({ onStore }: { onStore: (field: string, value: unknown) => void }) => {
	const [values, setValues] = useState({ inlineCompletionTriggerDelayMs: 300, inlineCompletionMaxLines: 10 })
	return (
		<InlineCompletionSettings
			{...values}
			setCachedStateField={(field, value) => {
				onStore(field, value)
				setValues((previous) => ({ ...previous, [field]: value }))
			}}
		/>
	)
}

describe("InlineCompletionSettings", () => {
	it("lets a delay be typed digit by digit and limits only the stored value", () => {
		const onStore = vi.fn()
		render(<Harness onStore={onStore} />)
		const input = screen.getByTestId<HTMLInputElement>("inline-completion-delay-input")

		fireEvent.input(input, { target: { value: "5" } })
		expect(input.value).toBe("5")
		expect(onStore).toHaveBeenLastCalledWith("inlineCompletionTriggerDelayMs", 100)

		fireEvent.input(input, { target: { value: "500" } })
		expect(input.value).toBe("500")
		expect(onStore).toHaveBeenLastCalledWith("inlineCompletionTriggerDelayMs", 500)
	})

	it("shows the stored limit after leaving the field and ignores an empty value", () => {
		const onStore = vi.fn()
		render(<Harness onStore={onStore} />)
		const input = screen.getByTestId<HTMLInputElement>("inline-completion-max-lines-input")

		fireEvent.input(input, { target: { value: "" } })
		expect(onStore).not.toHaveBeenCalled()

		fireEvent.input(input, { target: { value: "999" } })
		fireEvent.blur(input)
		expect(input.value).toBe("50")
	})
})
