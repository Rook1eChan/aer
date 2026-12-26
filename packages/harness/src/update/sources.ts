import { VERSION } from "../config.ts";
import { fetchWithRetry } from "../utils/management-http.ts";
import { getAerUserAgent } from "../utils/pi-user-agent.ts";
import { AER_REPOSITORY } from "./version.ts";

export interface ReleaseSource {
	label: string;
	baseUrl: string;
}

const DEFAULT_MIRROR_PREFIX = "https://gh-proxy.com";
const PROBE_BYTES = 512 * 1024;
const PROBE_TIMEOUT_MS = 5_000;

export function getReleaseSources(version: string, env: NodeJS.ProcessEnv = process.env): ReleaseSource[] {
	const originBase = `https://github.com/${AER_REPOSITORY}/releases/download/v${version}`;
	const sources: ReleaseSource[] = [{ label: "GitHub origin", baseUrl: originBase }];
	const mirrors = (env.AER_RELEASE_MIRRORS?.trim() || DEFAULT_MIRROR_PREFIX).split(/\s+/).filter(Boolean);
	for (const mirror of mirrors) {
		const normalized = mirror.replace(/\/+$/, "");
		if (!normalized) continue;
		const label = normalized.replace(/^https?:\/\//i, "");
		sources.push({ label, baseUrl: `${normalized}/${originBase}` });
	}
	return sources;
}

async function readPrefix(response: Response, limit: number): Promise<Buffer> {
	if (!response.body) return Buffer.from(await response.arrayBuffer()).subarray(0, limit);
	const reader = response.body.getReader();
	const chunks: Buffer[] = [];
	let total = 0;
	try {
		while (total < limit) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value || value.byteLength === 0) continue;
			const chunk = Buffer.from(value);
			const take = Math.min(chunk.length, limit - total);
			chunks.push(chunk.subarray(0, take));
			total += take;
			if (take < chunk.length) break;
		}
	} finally {
		try {
			await reader.cancel();
		} catch {
			// 已结束的流取消失败无影响。
		}
		reader.releaseLock();
	}
	return Buffer.concat(chunks, total);
}

async function probeSource(source: ReleaseSource, archiveName: string): Promise<number> {
	const startedAt = Date.now();
	try {
		const response = await fetchWithRetry(
			`${source.baseUrl}/${archiveName}`,
			{
				headers: {
					"User-Agent": getAerUserAgent(VERSION),
					Range: `bytes=0-${PROBE_BYTES - 1}`,
				},
			},
			{ maxRetries: 0, timeoutMs: PROBE_TIMEOUT_MS },
		);
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			return 0;
		}
		const bytes = await readPrefix(response, PROBE_BYTES);
		const elapsedMs = Math.max(1, Date.now() - startedAt);
		if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
			return (bytes.length * 1000) / elapsedMs;
		}
		return 0;
	} catch {
		return 0;
	}
}

/** 测速并按速度从高到低返回候选源；不可用或失败时保留原顺序。 */
export async function orderReleaseSources(version: string, archiveName: string): Promise<ReleaseSource[]> {
	const sources = getReleaseSources(version);
	const scored = await Promise.all(
		sources.map(async (source, index) => ({ source, index, speed: await probeSource(source, archiveName) })),
	);
	return scored
		.sort((left, right) => right.speed - left.speed || left.index - right.index)
		.map((entry) => entry.source);
}
