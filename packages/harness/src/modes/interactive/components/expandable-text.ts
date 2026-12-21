import { Text } from "@rook1echan/aer-tui";

/** 可在折叠文本与展开文本之间切换的 Text。 */
export class ExpandableText extends Text {
	private readonly getCollapsedText: () => string;
	private readonly getExpandedText: () => string;

	constructor(
		getCollapsedText: () => string,
		getExpandedText: () => string,
		expanded = false,
		paddingX = 0,
		paddingY = 0,
	) {
		super(expanded ? getExpandedText() : getCollapsedText(), paddingX, paddingY);
		this.getCollapsedText = getCollapsedText;
		this.getExpandedText = getExpandedText;
	}

	setExpanded(expanded: boolean): this {
		this.setText(expanded ? this.getExpandedText() : this.getCollapsedText());
		return this;
	}
}
