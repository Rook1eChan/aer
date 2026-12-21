/** 处理 `@file` 参数：文本展开成带标签的内容，图片转成附件。 */

import { access, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { ImageContent } from "@rook1echan/aer-llm";
import chalk from "chalk";
import { resolveReadPath } from "../tools/support/path-utils.ts";
import { detectSupportedImageMimeTypeFromFile } from "../utils/images/mime.ts";
import { processImage } from "../utils/images/process.ts";
import { stripBom } from "../utils/text.ts";

export interface ProcessedFiles {
	text: string;
	images: ImageContent[];
}

export interface ProcessFileOptions {
	/** 是否把图片缩到 2000x2000 以内，默认 true。 */
	autoResizeImages?: boolean;
	/** 是否禁用图片附件；true 时把图片当作不可用内容跳过。 */
	blockImages?: boolean;
}

/** 逐个读取 `@file` 参数；空文件跳过，缺失或不可读时抛错。 */
export async function processFileArguments(fileArgs: string[], options?: ProcessFileOptions): Promise<ProcessedFiles> {
	const autoResizeImages = options?.autoResizeImages ?? true;
	const blockImages = options?.blockImages ?? false;
	let text = "";
	const images: ImageContent[] = [];

	for (const fileArg of fileArgs) {
		const absolutePath = resolve(await resolveReadPath(fileArg, process.cwd()));

		try {
			await access(absolutePath);
		} catch {
			throw new Error(`File not found: ${absolutePath}`);
		}

		const stats = await stat(absolutePath);
		if (stats.size === 0) continue;

		const mimeType = await detectSupportedImageMimeTypeFromFile(absolutePath);
		if (mimeType) {
			if (blockImages) {
				text += `<file name="${absolutePath}">Image attachment blocked by settings</file>\n`;
				continue;
			}
			const content = await readFile(absolutePath);
			const processed = await processImage(content, mimeType, { autoResizeImages });
			if (!processed.ok) {
				text += `<file name="${absolutePath}">${processed.message}</file>\n`;
				continue;
			}
			images.push({
				type: "image",
				mimeType: processed.mimeType,
				data: processed.data,
			});
			text +=
				processed.hints.length > 0
					? `<file name="${absolutePath}">${processed.hints.join("\n")}</file>\n`
					: `<file name="${absolutePath}"></file>\n`;
			continue;
		}

		try {
			const content = stripBom(await readFile(absolutePath, "utf-8"));
			text += `<file name="${absolutePath}">\n${content}\n</file>\n`;
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Could not read file ${absolutePath}: ${message}`);
		}
	}

	return { text, images };
}

/** 命令未处理错误时给 CLI 的统一输出。 */
export function reportFileProcessError(error: unknown): void {
	const message = error instanceof Error ? error.message : String(error);
	console.error(chalk.red(`Error: ${message}`));
}
