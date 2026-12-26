#!/usr/bin/env node

/** 从 models.dev 拉取 OpenAI/DeepSeek 模型数据，写入静态 JSON，再生成 src/models.generated.ts。 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	fetchModelsDevCatalog,
	MODELS_DEV_PROVIDER_IDS,
	modelsFromModelsDevProvider,
} from "../src/models-dev.ts";
import type { Model } from "../src/types.ts";
import {
	dataDirectory,
	loadModelData,
	renderGeneratedSource,
	validateModelData,
	writeGeneratedSource,
} from "./model-data.ts";

function providerData(models: readonly Model<"openai-completions">[]): Record<string, Record<string, unknown>> {
	const groups: Record<string, Record<string, unknown>> = {};
	for (const model of models) {
		const group = (groups[model.api] ??= {});
		group[model.id] = model;
	}
	return groups;
}

async function refreshStaticModelData(): Promise<void> {
	let catalog: Awaited<ReturnType<typeof fetchModelsDevCatalog>>;
	try {
		catalog = await fetchModelsDevCatalog({ signal: AbortSignal.timeout(120_000) });
	} catch (error) {
		console.error(
			`Failed to refresh models from models.dev; using existing static data: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
		return;
	}

	const refreshed = MODELS_DEV_PROVIDER_IDS.map(
		(providerId) => [providerId, modelsFromModelsDevProvider(catalog, providerId)] as const,
	);
	const missing = refreshed.filter(([, models]) => models.length === 0).map(([providerId]) => providerId);
	if (missing.length > 0) {
		console.error(
			`models.dev returned no usable models for ${missing.join(", ")}; using existing static data`,
		);
		return;
	}

	mkdirSync(dataDirectory, { recursive: true });
	for (const [providerId, models] of refreshed) {
		writeFileSync(join(dataDirectory, `${providerId}.json`), `${JSON.stringify(providerData(models), null, "\t")}\n`);
		console.log(`Refreshed ${providerId} catalog from models.dev: ${models.length} models`);
	}
}

await refreshStaticModelData();

const providers = loadModelData();
const errors = validateModelData(providers);
if (errors.length > 0) {
	console.error("Invalid model data:");
	for (const error of errors) console.error(`  ${error}`);
	process.exit(1);
}

writeGeneratedSource(renderGeneratedSource(providers));

const count = [...providers.values()].reduce((total, models) => total + models.length, 0);
console.log(`Generated ${providers.size} provider catalogs (${count} models) in src/models.generated.ts`);
