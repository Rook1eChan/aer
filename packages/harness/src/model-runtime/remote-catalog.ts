import {
	fetchModelsDevCatalog,
	hasModelsDevProviderConfig,
	type Model,
	type ModelsDevV2Catalog,
	modelsFromModelsDevProvider,
	type Provider,
} from "@rook1echan/aer-llm";

/** 本地 models.dev 缓存的有效期：4 小时。 */
export const MODELS_DEV_REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000;

const MODELS_DEV_CACHE_MARKER = "models.dev:v2";

export type ModelsDevCatalogLoader = (signal?: AbortSignal) => Promise<ModelsDevV2Catalog>;

/** 同一个 runtime 的 OpenAI/DeepSeek 共享一次 models.dev 请求。 */
export function createModelsDevCatalogLoader(fetchImpl?: typeof globalThis.fetch): ModelsDevCatalogLoader {
	let inFlight: Promise<ModelsDevV2Catalog> | undefined;
	return (signal) => {
		if (!inFlight) {
			inFlight = fetchModelsDevCatalog({ ...(fetchImpl ? { fetch: fetchImpl } : {}), signal }).finally(() => {
				inFlight = undefined;
			});
		}
		return inFlight;
	};
}

/** 给内置 provider 增加 models.dev 启动刷新与 4 小时本地缓存。 */
export function withModelsDevCatalog(provider: Provider, loadCatalog: ModelsDevCatalogLoader): Provider {
	let dynamicModels: readonly Model[] | undefined;

	return {
		...provider,
		getModels: () => dynamicModels ?? provider.getModels(),
		refreshModels: async (context) => {
			const markerMatches = context.stored?.etag === MODELS_DEV_CACHE_MARKER;
			const stored = markerMatches ? context.stored : undefined;
			const restored = stored?.models.filter((model) => model.provider === provider.id) ?? [];
			if (restored.length > 0) {
				if (
					!(await context.publish({
						update: () => {
							dynamicModels = restored;
						},
					}))
				) {
					return;
				}
			}
			if (!context.allowNetwork || context.signal.aborted) return;
			if (
				!context.force &&
				stored?.checkedAt !== undefined &&
				Date.now() - stored.checkedAt < MODELS_DEV_REFRESH_INTERVAL_MS
			) {
				return;
			}
			if (!hasModelsDevProviderConfig(provider.id)) return;

			try {
				const catalog = await loadCatalog(context.signal);
				if (context.signal.aborted) return;
				const models = modelsFromModelsDevProvider(catalog, provider.id);
				if (models.length === 0) {
					throw new Error(`models.dev returned no usable models for ${provider.id}`);
				}
				await context.publish({
					persist: { models, checkedAt: Date.now(), etag: MODELS_DEV_CACHE_MARKER },
					update: () => {
						dynamicModels = models;
					},
				});
			} catch (error) {
				if (context.signal.aborted) return;
				await context
					.publish({
						persist: {
							...(stored ?? { models: [] }),
							checkedAt: Date.now(),
							etag: MODELS_DEV_CACHE_MARKER,
						},
					})
					.catch(() => false);
				throw error;
			}
		},
	};
}
