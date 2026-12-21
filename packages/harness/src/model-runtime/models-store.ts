import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ModelsStore, ModelsStoreEntry, ModelsStoreOperationOptions } from "@rook1echan/aer-llm";
import lockfile from "proper-lockfile";
import { getAgentDir } from "../config.ts";
import { stripBom } from "../utils/text.ts";

type StoredModels = Record<string, ModelsStoreEntry>;

/** 动态模型目录的 JSON 持久化。 */
export class FileModelsStore implements ModelsStore {
	private readonly path: string;

	constructor(path: string = join(getAgentDir(), "models-store.json")) {
		this.path = path;
	}

	private readAll(): StoredModels {
		if (!existsSync(this.path)) return {};
		try {
			return JSON.parse(stripBom(readFileSync(this.path, "utf-8"))) as StoredModels;
		} catch {
			return {};
		}
	}

	private withLock<T>(fn: (current: StoredModels) => { result: T; next?: StoredModels }): T {
		const dir = dirname(this.path);
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
		const release = lockfile.lockSync(this.path, { realpath: false });
		try {
			const current = this.readAll();
			const { result, next } = fn(current);
			if (next) this.writeAtomic(next);
			return result;
		} finally {
			release();
		}
	}

	private writeAtomic(data: StoredModels): void {
		const dir = dirname(this.path);
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
		const temp = `${this.path}.${process.pid}.${Date.now()}.tmp`;
		const fd = openSync(temp, "w", 0o600);
		try {
			writeFileSync(fd, JSON.stringify(data, null, 2));
		} finally {
			closeSync(fd);
		}
		renameSync(temp, this.path);
	}

	async read(providerId: string, options?: ModelsStoreOperationOptions): Promise<ModelsStoreEntry | undefined> {
		options?.signal?.throwIfAborted();
		const entry = this.readAll()[providerId];
		return entry ? structuredClone(entry) : undefined;
	}

	async write(providerId: string, entry: ModelsStoreEntry, options?: ModelsStoreOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		this.withLock((current) => {
			const next = { ...current, [providerId]: structuredClone(entry) };
			return { result: undefined, next };
		});
	}

	async delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		this.withLock((current) => {
			const next = { ...current };
			delete next[providerId];
			return { result: undefined, next };
		});
	}
}
