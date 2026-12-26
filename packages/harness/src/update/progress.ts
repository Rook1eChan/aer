import { AER_ASCII_LOGO } from "../utils/ascii-logo.ts";
import type { ManagedUpdateProgress, ManagedUpdateStage } from "./managed.ts";
import type { ReleaseSource } from "./sources.ts";

const ANSI = {
	reset: "\x1b[0m",
	bold: "\x1b[1m",
	dim: "\x1b[2m",
	cyan: "\x1b[36m",
} as const;

export function formatBytes(bytes: number): string {
	const value = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
	if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
	if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
	if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
	return `${Math.round(value)} B`;
}

function formatRate(bytesPerSecond: number | undefined): string {
	return `${formatBytes(bytesPerSecond ?? 0)}/s`;
}

export function printUpdateLogo(out: (message: string) => void, interactive: boolean): void {
	out(interactive ? `${ANSI.bold}${ANSI.cyan}${AER_ASCII_LOGO}${ANSI.reset}` : AER_ASCII_LOGO);
	out(interactive ? `${ANSI.bold}aer${ANSI.reset}${ANSI.dim} update${ANSI.reset}` : "aer update");
	out("");
}

function stageLabel(stage: ManagedUpdateStage): string {
	switch (stage.type) {
		case "reused":
			return `Using existing release v${stage.version}`;
		case "verified-checksum":
			return "Verified SHA256 checksum";
		case "extracted":
			return "Extracted release archive";
		case "verified-release":
			return "Verified release executable";
		case "activated":
			return `Activated v${stage.version}`;
		case "cleaned":
			return "Cleaned old releases";
	}
}

export interface UpdateProgressOptions {
	out: (message: string) => void;
	write: (chunk: string) => void;
	interactive: boolean;
	now?: () => number;
}

/** 更新过程的 logo/stage 进度与下载速率渲染。 */
export class UpdateProgress implements ManagedUpdateProgress {
	private readonly out: (message: string) => void;
	private readonly write: (chunk: string) => void;
	private readonly interactive: boolean;
	private readonly now: () => number;
	private progressLineActive = false;
	private asset = "";
	private totalBytes: number | undefined;
	private downloadedBytes = 0;
	private rate = 0;
	private startedAt = 0;
	private lastSampleAt = 0;
	private lastSampleBytes = 0;

	constructor(options: UpdateProgressOptions) {
		this.out = options.out;
		this.write = options.write;
		this.interactive = options.interactive;
		this.now = options.now ?? (() => Date.now());
	}

	line(message: string): void {
		this.clearProgressLine();
		this.out(message);
	}

	onStage(stage: ManagedUpdateStage): void {
		this.line(`  ✓ ${stageLabel(stage)}`);
	}

	onSourceSelected(source: ReleaseSource): void {
		this.line(`  Download source: ${source.label}`);
	}

	onDownloadStart(asset: string, totalBytes?: number): void {
		this.clearProgressLine();
		const now = this.now();
		this.asset = asset;
		this.totalBytes = totalBytes;
		this.downloadedBytes = 0;
		this.rate = 0;
		this.startedAt = now;
		this.lastSampleAt = now;
		this.lastSampleBytes = 0;
		if (this.interactive) {
			this.renderProgressLine();
		} else {
			this.out(`  Downloading ${asset}...`);
		}
	}

	onDownloadProgress(_asset: string, downloadedBytes: number, totalBytes?: number): void {
		this.downloadedBytes = downloadedBytes;
		if (totalBytes !== undefined) this.totalBytes = totalBytes;
		const now = this.now();
		const elapsed = now - this.lastSampleAt;
		if (elapsed >= 100) {
			const delta = Math.max(0, downloadedBytes - this.lastSampleBytes);
			this.rate = (delta * 1000) / elapsed;
			this.lastSampleAt = now;
			this.lastSampleBytes = downloadedBytes;
		} else if (this.rate === 0 && now > this.startedAt) {
			this.rate = (downloadedBytes * 1000) / (now - this.startedAt);
		}
		if (this.interactive) this.renderProgressLine();
	}

	onDownloadEnd(_asset: string, downloadedBytes: number, totalBytes?: number, averageBytesPerSecond?: number): void {
		this.downloadedBytes = downloadedBytes;
		if (totalBytes !== undefined) this.totalBytes = totalBytes;
		const average = averageBytesPerSecond ?? this.rate;
		if (this.interactive) {
			const total = this.totalBytes !== undefined ? ` / ${formatBytes(this.totalBytes)}` : "";
			this.write(`\r\x1b[K  ${this.asset}  ${formatBytes(this.downloadedBytes)}${total}  ${formatRate(average)}\n`);
			this.progressLineActive = false;
		} else {
			const total = this.totalBytes !== undefined ? ` / ${formatBytes(this.totalBytes)}` : "";
			this.out(`  Downloaded ${this.asset} (${formatBytes(this.downloadedBytes)}${total}, ${formatRate(average)})`);
		}
	}

	clearProgressLine(): void {
		if (this.progressLineActive && this.interactive) {
			this.write("\r\x1b[K");
		}
		this.progressLineActive = false;
	}

	private renderProgressLine(): void {
		const total = this.totalBytes !== undefined ? ` / ${formatBytes(this.totalBytes)}` : "";
		this.write(`\r\x1b[K  ${this.asset}  ${formatBytes(this.downloadedBytes)}${total}  ${formatRate(this.rate)}`);
		this.progressLineActive = true;
	}
}
