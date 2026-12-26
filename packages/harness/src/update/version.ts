import { compare, valid } from "semver";
import { fetchWithRetry } from "../utils/management-http.ts";
import { getAerUserAgent } from "../utils/pi-user-agent.ts";

export const AER_REPOSITORY = "Rook1eChan/aer";
export const AER_PACKAGE_NAME = "@rook1echan/aer-harness";
export const AER_RELEASES_URL = `https://github.com/${AER_REPOSITORY}/releases`;

const LATEST_RELEASE_URL = `${AER_RELEASES_URL}/latest`;
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${AER_REPOSITORY}/releases/latest`;
const LATEST_NPM_VERSION_URL = `https://registry.npmjs.org/${AER_PACKAGE_NAME}/latest`;

export const DEFAULT_VERSION_CHECK_TIMEOUT_MS = 10_000;

export interface LatestAerRelease {
	version: string;
	releaseUrl?: string;
}

export interface VersionCheckOptions {
	timeoutMs?: number;
	retry?: boolean;
	signal?: AbortSignal;
}

export function normalizeAerVersion(version: string): string {
	return version.trim().replace(/^v/i, "");
}

export function compareAerVersions(left: string, right: string): number | undefined {
	const leftVersion = valid(normalizeAerVersion(left));
	const rightVersion = valid(normalizeAerVersion(right));
	if (!leftVersion || !rightVersion) return undefined;
	return compare(leftVersion, rightVersion);
}

export function isNewerAerVersion(candidate: string, current: string): boolean {
	const comparison = compareAerVersions(candidate, current);
	if (comparison !== undefined) return comparison > 0;
	return normalizeAerVersion(candidate) !== normalizeAerVersion(current);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function cancelBody(response: Response): Promise<void> {
	try {
		await response.body?.cancel();
	} catch {
		// 丢弃响应体时取消失败没有可恢复动作。
	}
}

function validRelease(version: string, releaseUrl?: string): LatestAerRelease | undefined {
	const normalized = normalizeAerVersion(version);
	if (!valid(normalized)) return undefined;
	return { version: normalized, ...(releaseUrl ? { releaseUrl } : {}) };
}

/**
 * 查询最新发布版本。
 *
 * 优先使用 GitHub `releases/latest` 的 302 重定向，避免匿名 API 限流；
 * 重定向失败时回退 GitHub API，再回退 npm registry。
 */
export async function getLatestAerRelease(
	currentVersion: string,
	options: VersionCheckOptions = {},
): Promise<LatestAerRelease> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_VERSION_CHECK_TIMEOUT_MS;
	const deadline = Date.now() + timeoutMs;
	const remaining = () => Math.max(1, deadline - Date.now());
	const maxRetries = options.retry ? 2 : 0;
	const headers = {
		"User-Agent": getAerUserAgent(currentVersion),
		accept: "application/json",
	};
	const errors: string[] = [];

	try {
		const response = await fetchWithRetry(
			LATEST_RELEASE_URL,
			{ redirect: "manual", headers, ...(options.signal ? { signal: options.signal } : {}) },
			{ maxRetries, timeoutMs: remaining() },
		);
		const location = response.headers.get("location") ?? response.url ?? "";
		await cancelBody(response);
		const match = location.match(/\/releases\/tag\/([^/?#]+)/);
		if (match?.[1]) {
			const tag = decodeURIComponent(match[1]);
			const release = validRelease(tag, `${AER_RELEASES_URL}/tag/${encodeURIComponent(tag)}`);
			if (release) return release;
		}
		errors.push(`GitHub release redirect did not include a valid tag (${response.status})`);
	} catch (error) {
		if (options.signal?.aborted) throw error;
		errors.push(`GitHub release redirect: ${errorMessage(error)}`);
	}

	try {
		const token = process.env.GITHUB_TOKEN;
		const response = await fetchWithRetry(
			LATEST_RELEASE_API_URL,
			{
				headers: {
					...headers,
					...(token ? { Authorization: `Bearer ${token}` } : {}),
				},
				...(options.signal ? { signal: options.signal } : {}),
			},
			{ maxRetries, timeoutMs: remaining() },
		);
		if (response.ok) {
			const data = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
			const tag = typeof data.tag_name === "string" ? data.tag_name : "";
			const releaseUrl =
				typeof data.html_url === "string" && data.html_url
					? data.html_url
					: `${AER_RELEASES_URL}/tag/${encodeURIComponent(tag)}`;
			const release = validRelease(tag, releaseUrl);
			if (release) return release;
			errors.push("GitHub API returned an invalid release tag");
		} else {
			await cancelBody(response);
			errors.push(`GitHub API HTTP ${response.status}`);
		}
	} catch (error) {
		if (options.signal?.aborted) throw error;
		errors.push(`GitHub API: ${errorMessage(error)}`);
	}

	try {
		const response = await fetchWithRetry(
			LATEST_NPM_VERSION_URL,
			{ headers, ...(options.signal ? { signal: options.signal } : {}) },
			{ maxRetries, timeoutMs: remaining() },
		);
		if (response.ok) {
			const data = (await response.json()) as { version?: unknown };
			const version = typeof data.version === "string" ? data.version : "";
			const release = validRelease(version, `${AER_RELEASES_URL}/tag/v${encodeURIComponent(version)}`);
			if (release) return release;
			errors.push("npm registry returned an invalid version");
		} else {
			await cancelBody(response);
			errors.push(`npm registry HTTP ${response.status}`);
		}
	} catch (error) {
		if (options.signal?.aborted) throw error;
		errors.push(`npm registry: ${errorMessage(error)}`);
	}

	throw new Error(`Could not determine latest aer version: ${errors.join("; ")}`);
}

/** 交互模式启动时的自动版本检查；离线或跳过检查时返回 undefined。 */
export async function checkForNewAerVersion(
	currentVersion: string,
	options: VersionCheckOptions = {},
): Promise<LatestAerRelease | undefined> {
	if (process.env.AER_OFFLINE !== undefined || process.env.AER_SKIP_VERSION_CHECK !== undefined) {
		return undefined;
	}
	try {
		const release = await getLatestAerRelease(currentVersion, options);
		return isNewerAerVersion(release.version, currentVersion) ? release : undefined;
	} catch {
		return undefined;
	}
}
