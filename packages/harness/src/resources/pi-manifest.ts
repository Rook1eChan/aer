import { readFileSync } from "node:fs";
import { stripBom } from "../utils/text.ts";

/** package.json 里的 aer 资源清单。 */
export interface PiManifest {
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
}

const RESOURCE_FIELDS = ["extensions", "skills", "prompts"] as const;

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 读取 `package.json` 的 `aer` 字段；没有或格式不对时返回 null。 */
export function readPiManifest(packageJsonPath: string): PiManifest | null {
	try {
		const pkg: unknown = JSON.parse(stripBom(readFileSync(packageJsonPath, "utf-8")));
		if (!isObject(pkg) || !isObject(pkg.aer)) return null;

		const manifest: PiManifest = {};
		for (const field of RESOURCE_FIELDS) {
			const entries = pkg.aer[field];
			if (Array.isArray(entries) && entries.every((entry) => typeof entry === "string")) {
				manifest[field] = entries;
			}
		}
		return manifest;
	} catch {
		return null;
	}
}
