import ExcelJS from "exceljs"

const ROW_LIMIT = 50000

function formatValue(value: ExcelJS.CellValue): string {
	if (value === null || value === undefined) {
		return ""
	}

	// Handle dates - ExcelJS can parse them as Date objects
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? "" : value.toISOString().split("T")[0]!
	}

	if (typeof value !== "object") {
		return value.toString()
	}

	// Handle error values (#DIV/0!, #N/A, etc.)
	if ("error" in value) {
		return `[Error: ${value.error}]`
	}

	// Handle rich text
	if ("richText" in value) {
		return value.richText.map((rt) => rt.text).join("")
	}

	// Handle hyperlinks (the text can be rich text, although the types only declare a string)
	if ("text" in value && "hyperlink" in value) {
		return `${formatValue(value.text as ExcelJS.CellValue)} (${value.hyperlink})`
	}

	// Handle formulas - get the calculated result
	if ("formula" in value || "sharedFormula" in value) {
		if (value.result !== undefined && value.result !== null) {
			return formatValue(value.result)
		}
		return `[Formula: ${"formula" in value ? value.formula : value.sharedFormula}]`
	}

	return JSON.stringify(value)
}

export async function extractTextFromXLSX(filePathOrWorkbook: string | ExcelJS.Workbook): Promise<string> {
	let workbook: ExcelJS.Workbook
	let excelText = ""

	if (typeof filePathOrWorkbook === "string") {
		workbook = new ExcelJS.Workbook()
		await workbook.xlsx.readFile(filePathOrWorkbook)
	} else {
		workbook = filePathOrWorkbook
	}

	workbook.eachSheet((worksheet, _sheetId) => {
		if (worksheet.state === "hidden" || worksheet.state === "veryHidden") {
			return
		}

		excelText += `--- Sheet: ${worksheet.name} ---\n`
		let isTruncated = false

		worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
			// eachRow cannot be stopped, so report the limit once and skip the other rows.
			if (rowNumber > ROW_LIMIT) {
				if (!isTruncated) excelText += `[... truncated at row ${rowNumber} ...]\n`
				isTruncated = true
				return
			}

			const rowTexts: string[] = []
			let hasContent = false

			row.eachCell({ includeEmpty: true }, (cell, _colNumber) => {
				const cellText = formatValue(cell.value)
				if (cellText.trim()) {
					hasContent = true
				}
				rowTexts.push(cellText)
			})

			if (hasContent) {
				excelText += rowTexts.join("\t") + "\n"
			}
		})

		excelText += "\n"
	})

	return excelText.trim()
}
