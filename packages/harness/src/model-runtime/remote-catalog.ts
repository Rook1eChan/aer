import type { Model, Provider } from "@rook1echan/aer-llm";

/** 远程模型目录缓存的有效期：4 小时。 */
export const MODEL_CATALOG_REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** aer-models 仓库的精简模型目录。 */
const CATALOG_URL = "https://raw.githubusercontent.com/Rook1eChan/aer-models/main/model-catalog.json";
const CATALOG_MIRROR_URL = `https://gh-proxy.com/${CATALOG_URL}`;

const CATALOG_PROVIDERS = new Set(["openai", "deepseek"]);

type ModelCatalog = Record<string, Model[]>;

export type ModelCatalogLoader = (
	etag: string | undefined,
	signal?: AbortSignal,
) => Promise<{ kind: "not-modified" } | { kind: "updated"; data: ModelCatalog; etag?: string }>;

/** 同一个 runtime 的 OpenAI/DeepSeek 共享一次目录请求。 */
export function createModelCatalogLoader(fetchImpl: typeof globalThis.fetch = globalThis.fetch): ModelCatalogLoader {
	let inFlight: ReturnType<ModelCatalogLoader> | undefined;
	return (etag, signal) => {
		if (!inFlight) {
			inFlight = fetchCatalog(fetchImpl, etag, signal).finally(() => {
				inFlight = undefined;
			});
		}
		return inFlight;
	};
}

async function fetchCatalog(
	fetchImpl: typeof globalThis.fetch,
	etag: string | undefined,
	signal: AbortSignal | undefined,
): ReturnType<ModelCatalogLoader> {
	try {
		return await fetchCatalogUrl(fetchImpl, CATALOG_URL, etag, signal);
	} catch (error) {
		if (signal?.aborted) throw error;
		// 主站失败（网络错误等），回退镜像站。
	}
	return fetchCatalogUrl(fetchImpl, CATALOG_MIRROR_URL, undefined, signal);
}

async function fetchCatalogUrl(
	fetchImpl: typeof globalThis.fetch,
	url: string,
	etag: string | undefined,
	signal: AbortSignal | undefined,
): Promise<{ kind: "not-modified" } | { kind: "updated"; data: ModelCatalog; etag?: string }> {
	const headers: Record<string, string> = { accept: "application/json" };
	if (etag) headers["if-none-match"] = etag;
	const response = await fetchImpl(url, { headers, signal });
	if (response.status === 304) return { kind: "not-modified" };
	if (!response.ok) throw new Error(`catalog returned ${response.status}`);
	const data = (await response.json()) as ModelCatalog;
	return { kind: "updated", data, etag: response.headers.get("etag") ?? undefined };
}

/** 该 provider 是否有远程模型目录。 */
export function hasModelCatalog(providerId: string): boolean {
	return CATALOG_PROVIDERS.has(providerId);
}

/** 给内置 provider 增加远程目录启动刷新与 4 小时本地缓存。 */
export function withModelCatalog(provider: Provider, loadCatalog: ModelCatalogLoader): Provider {
	let dynamicModels: readonly Model[] | undefined;

	return {
		...provider,
		getModels: () => dynamicModels ?? provider.getModels(),
		refreshModels: async (context) => {
			const stored = context.stored;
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
				Date.now() - stored.checkedAt < MODEL_CATALOG_REFRESH_INTERVAL_MS
			) {
				return;
			}

			try {
				const result = await loadCatalog(stored?.etag, context.signal);
				if (context.signal.aborted) return;
				if (result.kind === "not-modified") {
					// 远端未更新：只刷新检查时间，继续用本地缓存。
					await context
						.publish({ persist: { ...(stored ?? { models: [] }), checkedAt: Date.now() } })
						.catch(() => false);
					return;
				}
				const models = result.data[provider.id] ?? [];
				if (models.length === 0) {
					throw new Error(`catalog returned no models for ${provider.id}`);
				}
				await context.publish({
					persist: { models, checkedAt: Date.now(), etag: result.etag },
					update: () => {
						dynamicModels = models;
					},
				});
			} catch (error) {
				if (context.signal.aborted) return;
				await context
					.publish({ persist: { ...(stored ?? { models: [] }), checkedAt: Date.now() } })
					.catch(() => false);
				throw error;
			}
		},
	};
}
