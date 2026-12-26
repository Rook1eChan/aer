import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const dataDirectory = join(packageRoot, "src/providers/data");
export const generatedFile = join(packageRoot, "src/models.generated.ts");

export type ModelRecord = Record<string, unknown>;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const API_TYPES = new Set(["anthropic-messages", "openai-completions"]);
const INPUT_TYPES = new Set(["text", "image"]);
const COST_FIELDS = ["input", "output", "cacheRead", "cacheWrite"];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isPositiveInteger(value: unknown): value is number {
	return isFiniteNumber(value) && Number.isInteger(value) && value > 0;
}

function validateCost(value: unknown, label: string, errors: string[]): void {
	if (!isRecord(value)) {
		errors.push(`${label}: cost must be an object`);
		return;
	}
	for (const field of COST_FIELDS) {
		const rate = value[field];
		if (!isFiniteNumber(rate) || rate < 0) errors.push(`${label}: cost.${field} must be a non-negative number`);
	}
	if (value.tiers === undefined) return;
	if (!Array.isArray(value.tiers)) {
		errors.push(`${label}: cost.tiers must be an array`);
		return;
	}
	value.tiers.forEach((tier, index) => {
		const tierLabel = `${label}: cost.tiers[${index}]`;
		if (!isRecord(tier)) {
			errors.push(`${tierLabel} must be an object`);
			return;
		}
		if (!isFiniteNumber(tier.inputTokensAbove) || tier.inputTokensAbove < 0) {
			errors.push(`${tierLabel}.inputTokensAbove must be a non-negative number`);
		}
		for (const field of COST_FIELDS) {
			const rate = tier[field];
			if (!isFiniteNumber(rate) || rate < 0) errors.push(`${tierLabel}.${field} must be a non-negative number`);
		}
	});
}

function validateModel(model: ModelRecord, provider: string, api: string, label: string, errors: string[]): void {
	if (typeof model.id !== "string" || model.id.trim() === "") errors.push(`${label}: id must be a non-empty string`);
	if (typeof model.name !== "string" || model.name.trim() === "") {
		errors.push(`${label}: name must be a non-empty string`);
	}
	if (model.api !== api) errors.push(`${label}: api must equal the containing group (${api})`);
	if (model.provider !== provider) errors.push(`${label}: provider must equal the file name (${provider})`);
	if (typeof model.baseUrl !== "string" || !/^https?:\/\//.test(model.baseUrl)) {
		errors.push(`${label}: baseUrl must be an http(s) URL`);
	}
	if (typeof model.reasoning !== "boolean") errors.push(`${label}: reasoning must be a boolean`);
	if (!Array.isArray(model.input) || model.input.length === 0) {
		errors.push(`${label}: input must be a non-empty array`);
	} else {
		for (const input of model.input) {
			if (typeof input !== "string" || !INPUT_TYPES.has(input)) {
				errors.push(`${label}: input must only contain "text" or "image"`);
			}
		}
	}
	validateCost(model.cost, label, errors);
	if (!isPositiveInteger(model.contextWindow)) errors.push(`${label}: contextWindow must be a positive integer`);
	if (!isPositiveInteger(model.maxTokens)) errors.push(`${label}: maxTokens must be a positive integer`);
	if (model.thinkingLevelMap !== undefined) {
		if (!isRecord(model.thinkingLevelMap)) {
			errors.push(`${label}: thinkingLevelMap must be an object`);
		} else {
			for (const [level, value] of Object.entries(model.thinkingLevelMap)) {
				if (value !== null && typeof value !== "string") {
					errors.push(`${label}: thinkingLevelMap.${level} must be a string or null`);
				}
			}
		}
	}
	if (model.compat !== undefined && !isRecord(model.compat)) errors.push(`${label}: compat must be an object`);
}

/** 读取每个 provider 一份的 JSON 数据，按文件中 API 分组的顺序展开。 */
export function loadModelData(): Map<string, ModelRecord[]> {
	const providers = new Map<string, ModelRecord[]>();
	const files = readdirSync(dataDirectory)
		.filter((entry) => entry.endsWith(".json"))
		.sort();

	for (const file of files) {
		const provider = file.slice(0, -".json".length);
		const raw = JSON.parse(readFileSync(join(dataDirectory, file), "utf8")) as unknown;
		if (!isRecord(raw)) throw new Error(`${provider}.json must contain an object of API groups`);
		const models: ModelRecord[] = [];
		for (const [api, group] of Object.entries(raw)) {
			if (!isRecord(group)) throw new Error(`${provider}.json: ${api} must be an object keyed by model id`);
			for (const [id, model] of Object.entries(group)) {
				if (!isRecord(model)) throw new Error(`${provider}.json: ${api}.${id} must be an object`);
				models.push({ ...model, id: model.id ?? id });
			}
		}
		providers.set(provider, models);
	}

	return providers;
}

/** 校验数据文件的字段完整性与一致性，返回全部错误。 */
export function validateModelData(providers: Map<string, ModelRecord[]>): string[] {
	const errors: string[] = [];
	if (providers.size === 0) errors.push("no provider data files found");

	for (const [provider, models] of providers) {
		if (models.length === 0) errors.push(`${provider}.json contains no models`);
		const seen = new Set<string>();
		for (const [index, model] of models.entries()) {
			const api = typeof model.api === "string" ? model.api : "(unknown)";
			const id = typeof model.id === "string" ? model.id : `#${index}`;
			const label = `${provider}.json: ${api}.${id}`;
			validateModel(model, provider, api, label, errors);
			if (typeof model.api === "string" && !API_TYPES.has(model.api)) {
				errors.push(`${label}: unknown api "${model.api}"`);
			}
			if (typeof model.id === "string") {
				if (seen.has(model.id)) errors.push(`${label}: duplicate model id`);
				seen.add(model.id);
			}
		}
	}

	return errors;
}

function formatPrimitive(value: unknown): string {
	if (value === null) return "null";
	if (typeof value === "string") return JSON.stringify(value);
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	throw new Error(`Unsupported literal: ${String(value)}`);
}

function formatValue(value: unknown, indent: number): string {
	const pad = "\t".repeat(indent);
	const childPad = "\t".repeat(indent + 1);

	if (Array.isArray(value)) {
		if (value.length === 0) return "[]";
		const inline = `[${value.every((entry) => entry === null || typeof entry !== "object") ? value.map(formatPrimitive).join(", ") : ""}]`;
		if (value.every((entry) => entry === null || typeof entry !== "object") && inline.length + indent < 120) {
			return inline;
		}
		return `[\n${value.map((entry) => `${childPad}${formatValue(entry, indent + 1)},`).join("\n")}\n${pad}]`;
	}

	if (isRecord(value)) {
		const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
		if (entries.length === 0) return "{}";
		const body = entries
			.map(([key, entry]) => {
				const renderedKey = IDENTIFIER.test(key) ? key : JSON.stringify(key);
				return `${childPad}${renderedKey}: ${formatValue(entry, indent + 1)}`;
			})
			.join(",\n");
		return `{\n${body},\n${pad}}`;
	}

	return formatPrimitive(value);
}

function constantName(provider: string): string {
	return `${provider.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()}_MODELS`;
}

function typeParameter(models: ModelRecord[]): string {
	const apis = new Set(models.map((model) => model.api));
	const api = apis.size === 1 ? [...apis][0] : "openai-completions";
	return JSON.stringify(api);
}

/** 从数据文件渲染出唯一的生成文件内容。 */
export function renderGeneratedSource(providers: Map<string, ModelRecord[]>): string {
	const blocks = [...providers].map(([provider, models]) => {
		const type = typeParameter(models);
		const body = models.map((model) => `\t${formatValue(model, 1)},`).join("\n");
		return `export const ${constantName(provider)}: readonly Model<${type}>[] = [\n${body}\n];`;
	});

	return [
		"// This file is auto-generated by scripts/generate-models.ts",
		"// Do not edit manually - run 'npm run generate:models' to update",
		"",
		'import type { Model } from "./types.ts";',
		"",
		blocks.join("\n\n"),
		"",
	].join("\n");
}

export function readGeneratedSource(): string | undefined {
	try {
		return readFileSync(generatedFile, "utf8");
	} catch {
		return undefined;
	}
}

export function writeGeneratedSource(source: string): void {
	writeFileSync(generatedFile, source);
}
