import { type Component, Text } from "@rook1echan/aer-tui";
import { APP_NAME } from "../../../config.ts";
import { AER_RELEASES_URL, type LatestAerRelease } from "../../../update/version.ts";
import { theme } from "../theme/theme.ts";

/** 交互模式启动时显示的新版本提示。 */
export class UpdateNoticeComponent implements Component {
	private readonly release: LatestAerRelease;

	constructor(release: LatestAerRelease) {
		this.release = release;
	}

	invalidate(): void {
		// 每次渲染都读取当前主题，不缓存状态。
	}

	render(width: number): string[] {
		const border = theme.fg("warning", "─".repeat(Math.max(1, width)));
		const releaseUrl = this.release.releaseUrl ?? AER_RELEASES_URL;
		const content = [
			theme.bold(theme.fg("warning", "Update Available")),
			theme.fg("muted", `New version ${this.release.version} is available. Run `) +
				theme.fg("accent", `${APP_NAME} update`),
			theme.fg("muted", "Release notes: ") + theme.fg("accent", releaseUrl),
		].join("\n");
		return [border, ...new Text(content, 1, 0).render(width), border];
	}
}
