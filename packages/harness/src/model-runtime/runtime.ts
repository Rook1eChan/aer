import { dirname, join } from "node:path";
import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type AuthCheck,
	type AuthInteraction,
	type AuthOperationOptions,
	type AuthResult,
	builtinProviders,
	type Context,
	type Credential,
	type CredentialInfo,
	type CredentialStore,
	createModels,
	FileCredentialStore,
	hasModelsDevProviderConfig,
	InMemoryModelsStore,
	lazyStream,
	type Model,
	type ModelsRefreshOptions,
	type ModelsRefreshResult,
	type ModelsStore,
	type MutableModels,
	type Provider,
	type ProviderHeaders,
	type SimpleStreamOptions,
	type StreamOptions,
} from "@rook1echan/aer-llm";
import { getAgentDir } from "../config.ts";
import { operationSignal, raceWithAbortSignal } from "../utils/abort.ts";
import { resolvePath } from "../utils/paths.ts";
import { RuntimeCredentialStore } from "./credentials.ts";
import { ModelJson } from "./models-json.ts";
import { FileModelsStore } from "./models-store.ts";
import {
	type AuthStatus,
	type CompatibilityRequestConfig,
	composeModelProvider,
	configuredRequestAuthStatus,
	type ProviderConfigInput,
	resolveCompatibilityRequestConfig,
	resolveConfiguredModelHeaders,
	validateExtensionProvider,
} from "./provider-composer.ts";
import { createModelsDevCatalogLoader, withModelsDevCatalog } from "./remote-catalog.ts";

interface ModelRuntimeSnapshot {
	/** 组合后的全部模型，不论是否已配置认证。 */
	allModels: readonly Model<Api>[];
	/** 已配置认证的 provider 下的模型。 */
	availableModels: readonly Model<Api>[];
	/** 最近一次认证检查通过的 provider。 */
	configuredProviders: ReadonlySet<string>;
	/** credential 存储里有记录的 provider。 */
	storedProviders: ReadonlySet<string>;
	/** provider 的认证检查结果，供 UI 展示认证来源。 */
	auth: ReadonlyMap<string, AuthCheck | undefined>;
}

export interface CreateModelRuntimeOptions {
	/** agent 配置目录；默认 `~/.aer/agent`。 */
	agentDir?: string;
	/** credential 存储；默认 `agentDir/auth.json`。 */
	credentials?: CredentialStore;
	/** credential 文件路径；`credentials` 已提供时忽略。 */
	authPath?: string;
	/** `models.json` 路径；`null` 表示不读取文件。 */
	modelsJsonPath?: string | null;
	/** 动态目录存储；默认 `agentDir/models-store.json`。 */
	modelsStore?: ModelsStore;
	/** 动态目录文件路径；`modelsStore` 已提供时忽略。 */
	modelsStorePath?: string;
	/** 创建时是否允许联网刷新目录，默认 false。 */
	allowModelNetwork?: boolean;
	/** 创建期网络刷新的总超时，超时只中止本次创建。 */
	modelRefreshTimeoutMs?: number;
	/** 调用方的取消信号，贯穿创建期的目录与可用性刷新。 */
	signal?: AbortSignal;
	/** 创建后是否刷新目录与可用性，默认 true。 */
	refreshOnCreate?: boolean;
}

/** 单次认证解析的覆盖值；只影响本次调用，不写入 credential。 */
export interface ModelRuntimeAuthOverrides extends AuthOperationOptions {
	apiKey?: string;
	env?: Record<string, string>;
}

export type CredentialSynchronizationOperation = "login" | "logout" | "setRuntimeApiKey" | "removeRuntimeApiKey";

/** credential 已成功提交，但本地 provider 与认证快照没能同步。 */
export class CredentialSynchronizationError extends Error {
	readonly providerId: string;
	readonly operation: CredentialSynchronizationOperation;
	readonly credential: Credential | undefined;

	constructor(
		providerId: string,
		operation: CredentialSynchronizationOperation,
		credential: Credential | undefined,
		options: ErrorOptions,
	) {
		super(`Credential ${operation} committed for ${providerId}, but local synchronization failed`, options);
		this.name = "CredentialSynchronizationError";
		this.providerId = providerId;
		this.operation = operation;
		this.credential = credential;
	}
}

/** 合并 header，名字大小写不敏感；后出现的覆盖先出现的。 */
function mergeHeaders(
	base: ProviderHeaders | undefined,
	override: ProviderHeaders | undefined,
): ProviderHeaders | undefined {
	if (!base && !override) return undefined;
	const merged: ProviderHeaders = { ...base };
	for (const [name, value] of Object.entries(override ?? {})) {
		const lowerName = name.toLowerCase();
		for (const existingName of Object.keys(merged)) {
			if (existingName.toLowerCase() === lowerName) delete merged[existingName];
		}
		merged[name] = value;
	}
	return merged;
}

/**
 * coding-agent 与 SDK 使用的模型运行时。
 *
 * 它负责把三类来源合成一个 provider 集合，并维护一份只读快照：
 * - `builtins`：随版本发布的内置 provider
 * - `config`：`models.json` 的不可变快照
 * - `nativeExtensionProviders` / `extensionProviders`：扩展在运行时注册的 provider
 *
 * 组合结果写入 `models`；认证解析、目录刷新与请求入口也统一在这里。
 * 异步操作结束后整体替换 `snapshot`，同步读取因此不会看到只更新了一半的状态。
 */
export class ModelRuntime {
	/** 底层 provider 注册表，组合结果都写到这里。 */
	private readonly models: MutableModels;
	/** 在文件 credential 之上叠加本次进程的临时 key，例如 `--api-key`。 */
	private readonly credentials: RuntimeCredentialStore;
	/** 构造时收集的内置 provider，用来初始化 `builtins`。 */
	private readonly defaultBuiltins: ReadonlyMap<string, Provider>;
	/** 当前生效的内置 provider；扩展可以用原生 provider 覆盖同名项。 */
	private readonly builtins = new Map<string, Provider>();
	/** 扩展注册的完整 `Provider`，优先级高于内置 provider。 */
	private readonly nativeExtensionProviders = new Map<string, Provider>();
	/** 扩展注册的声明式配置；与内置 provider 组合，而不是替换。 */
	private readonly extensionProviders = new Map<string, ProviderConfigInput>();
	/** 组合失败的 provider 不会丢弃，错误留在这里由 `getError()` 汇总。 */
	private readonly compositionErrors = new Map<string, string>();
	/** `models.json` 路径；`undefined` 表示不读取文件。 */
	private readonly modelsJsonPath: string | undefined;
	/** 是否允许访问远程目录；由 `AER_OFFLINE` 与 `allowModelNetwork` 共同决定。 */
	private readonly modelNetworkEnabled: boolean;
	/** 最近一次加载的 `models.json` 快照。 */
	private modelsJson: ModelJson;
	/** 供同步读取的只读视图。 */
	private snapshot: ModelRuntimeSnapshot = {
		allModels: [], // 全部模型
		availableModels: [], // 全部模型中已认证的部分
		configuredProviders: new Set(), // 多种途径判断可用的provider（auth.json、环境变量、models.json……）
		storedProviders: new Set(), // 在auth.json有记录的provider
		auth: new Map(),
	};
	/** 全量可用性刷新的序号，用来丢弃过期结果。 */
	private availabilityRefreshSeq = 0;
	/** 错误归属序号；只有最新一轮失败才写入 `availabilityError`。 */
	private availabilityErrorSeq = 0;
	/** 单 provider 刷新的序号，避免旧结果覆盖新结果。 */
	private readonly providerAvailabilitySeq = new Map<string, number>();
	private availabilityError: string | undefined;
	/** 同一 provider 的 credential 变更串行执行，避免读改写交错。 */
	private readonly credentialOperations = new Map<string, Promise<unknown>>();

	private constructor(
		credentials: RuntimeCredentialStore,
		modelsJson: ModelJson,
		modelsJsonPath: string | undefined,
		modelsStore: ModelsStore,
		providers: readonly Provider[],
		modelNetworkEnabled: boolean,
	) {
		this.credentials = credentials;
		this.modelsJson = modelsJson;
		this.modelsJsonPath = modelsJsonPath;
		this.modelNetworkEnabled = modelNetworkEnabled;
		this.defaultBuiltins = new Map(providers.map((provider) => [provider.id, provider]));
		for (const [providerId, provider] of this.defaultBuiltins) this.builtins.set(providerId, provider);
		this.models = createModels({ credentials, modelsStore });
		this.rebuildProviders();
	}

	/**
	 * 创建运行时。
	 * 默认读取 `agentDir/auth.json`（认证信息）、`agentDir/models.json`（用户自定义） 与
	 * `agentDir/models-store.json`（models.dev 本地缓存与扩展动态目录）
	 * 随后刷新一次目录与可用性；`refreshOnCreate: false`
	 * 可以跳过刷新，只保留静态模型。
	 * 联网刷新需要同时满足 `allowModelNetwork` 为 true 且未设置 `AER_OFFLINE`。
	 */
	static async create(options: CreateModelRuntimeOptions = {}): Promise<ModelRuntime> {
		// 1. 解析文件位置
		const agentDir = resolvePath(options.agentDir ?? getAgentDir());
		const authPath = options.authPath ?? join(agentDir, "auth.json");
		const modelsJsonPath =
			options.modelsJsonPath === null ? undefined : (options.modelsJsonPath ?? join(agentDir, "models.json"));

		// 2. 准备三类数据来源：credential（文件 + 运行时覆盖）、models.json 快照、动态目录存储。
		const credentials = new RuntimeCredentialStore(options.credentials ?? new FileCredentialStore(authPath));
		const modelsJson = await ModelJson.load(modelsJsonPath);
		// 没有配置文件时用内存存储，避免在 agentDir 下创建模型用不到的缓存文件。
		const modelsStore =
			options.modelsStore ??
			(modelsJsonPath
				? new FileModelsStore(options.modelsStorePath ?? join(dirname(modelsJsonPath), "models-store.json"))
				: new InMemoryModelsStore());

		// 3. 内置 provider 包一层 models.dev 启动刷新与本地缓存，再由构造函数组合 models.json 与扩展配置。
		const providers = builtinProviders();
		const loadCatalog = createModelsDevCatalogLoader();
		const wrappedProviders = providers.map((provider) =>
			hasModelsDevProviderConfig(provider.id) ? withModelsDevCatalog(provider, loadCatalog) : provider,
		);
		const runtime = new ModelRuntime(
			credentials, // auth.json
			modelsJson, // models.json
			modelsJsonPath,
			modelsStore, // models-store.json
			wrappedProviders,
			// AER_OFFLINE 一旦设置，创建期和后续刷新都不再访问网络目录。
			process.env.AER_OFFLINE === undefined,
		);

		// 4. 创建期刷新。联网要求 allowModelNetwork 显式为 true，且运行时未处于离线状态。
		const refreshFromNetwork = runtime.modelNetworkEnabled && options.allowModelNetwork === true;
		// 超时只覆盖本次创建：用一个内部 controller 与调用方 signal 合并，不污染 runtime 的后续请求。
		const controller =
			refreshFromNetwork && options.modelRefreshTimeoutMs !== undefined ? new AbortController() : undefined;
		const timeout = controller ? setTimeout(() => controller.abort(), options.modelRefreshTimeoutMs) : undefined;
		const signal = controller
			? options.signal
				? AbortSignal.any([options.signal, controller.signal])
				: controller.signal
			: options.signal;
		try {
			// refreshOnCreate 为 false 时只保留内置与配置文件里的静态模型，跳过目录与可用性刷新。
			if (options.refreshOnCreate !== false) {
				await runtime.refresh({ allowNetwork: refreshFromNetwork, signal });
			}
		} finally {
			// 无论刷新成功、失败还是被中止，都要清掉定时器，否则进程会多存活一个超时周期。
			if (timeout) clearTimeout(timeout);
		}
		return runtime;
	}

	/** 所有可能进入组合结果的 provider id：内置、原生扩展、`models.json` 与声明式扩展。 */
	private providerIds(): Set<string> {
		return new Set([
			...this.builtins.keys(),
			...this.nativeExtensionProviders.keys(),
			...this.modelsJson.getProviderIds(),
			...this.extensionProviders.keys(),
		]);
	}

	/**
	 * 重新组合单个 provider。
	 *
	 * 有 `models.json` 或扩展覆盖时走 `composeModelProvider`；没有覆盖时直接复用
	 * 内置对象，保留它原有的认证、登录与流式行为。组合失败时回退到内置 provider，
	 * 错误留给 `getError()` 展示，而不是让整个运行时不可用。
	 */
	private recomposeProvider(providerId: string): void {
		const base = this.nativeExtensionProviders.get(providerId) ?? this.builtins.get(providerId);
		const extension = this.extensionProviders.get(providerId);
		if (!base && !this.modelsJson.getProvider(providerId) && !extension) {
			this.models.deleteProvider(providerId);
			this.compositionErrors.delete(providerId);
			return;
		}
		if (base && !this.modelsJson.getProvider(providerId) && !extension) {
			// 没有任何覆盖时保持内置对象原样，确保认证与流式实现不被包装改变。
			this.models.setProvider(base);
			this.compositionErrors.delete(providerId);
			return;
		}
		try {
			this.models.setProvider(composeModelProvider(providerId, base, this.modelsJson, extension));
			this.compositionErrors.delete(providerId);
		} catch (error) {
			this.compositionErrors.set(providerId, error instanceof Error ? error.message : String(error));
			if (base) this.models.setProvider(base);
			else this.models.deleteProvider(providerId);
		}
	}

	/** 清空并全量重组所有 provider，然后重算模型快照。 */
	private rebuildProviders(): void {
		this.models.clearProviders();
		this.compositionErrors.clear();
		for (const providerId of this.providerIds()) this.recomposeProvider(providerId);
		this.updateModelSnapshot();
	}

	/** 重算全部模型，并按最近的已配置 provider 过滤出可用模型。 */
	private updateModelSnapshot(): void {
		const all = [...this.models.getModels()];
		this.snapshot = {
			...this.snapshot,
			allModels: all,
			availableModels: all.filter((model) => this.snapshot.configuredProviders.has(model.provider)),
		};
	}

	/**
	 * 全量刷新可用性：一次取所有可用模型、每个 provider 的认证检查结果与 credential 列表。
	 * 完成时如果序号已经变化，说明有更新的一轮开始，本次结果直接丢弃。
	 */
	private async runAvailabilityRefresh(seq: number, errorSeq: number, signal: AbortSignal): Promise<void> {
		const providers = this.models.getProviders();
		const [available, checks, credentials] = await Promise.all([
			this.models.getAvailable(undefined, { signal }),
			Promise.all(
				providers.map(
					async (provider): Promise<[string, AuthCheck | undefined]> => [
						provider.id,
						await this.models.checkAuth(provider.id, { signal }),
					],
				),
			),
			this.credentials.list({ signal }),
		]);
		if (seq !== this.availabilityRefreshSeq) return;
		const auth = new Map(checks);
		const configuredProviders = new Set(
			checks
				.filter((entry): entry is [string, AuthCheck] => entry[1] !== undefined)
				.map(([providerId]) => providerId),
		);
		this.snapshot = {
			allModels: [...this.models.getModels()],
			availableModels: [...available],
			configuredProviders,
			storedProviders: new Set(credentials.map((entry) => entry.providerId)),
			auth,
		};
		if (errorSeq === this.availabilityErrorSeq) this.availabilityError = undefined;
	}

	/** 发起全量刷新，同时让此前所有单 provider 刷新失效。 */
	private queueAvailabilityRefresh(signal?: AbortSignal): Promise<void> {
		const seq = ++this.availabilityRefreshSeq;
		for (const [providerId, providerSeq] of this.providerAvailabilitySeq) {
			this.providerAvailabilitySeq.set(providerId, providerSeq + 1);
		}
		const errorSeq = ++this.availabilityErrorSeq;
		const effectiveSignal = operationSignal(signal);
		return this.runAvailabilityRefresh(seq, errorSeq, effectiveSignal).catch((error) => {
			if (errorSeq === this.availabilityErrorSeq && !effectiveSignal.aborted) {
				this.availabilityError = error instanceof Error ? error.message : String(error);
			}
			throw error;
		});
	}

	/**
	 * 只刷新一个 provider 的可用性，并把结果合并进现有快照，而不是重算全部。
	 * 旧的单 provider 刷新通过序号丢弃，避免慢请求覆盖新状态。
	 */
	private async refreshProviderAvailability(providerId: string, signal: AbortSignal): Promise<void> {
		// 让此前开始的全量刷新失效，避免它用旧结果覆盖这次变更。
		++this.availabilityRefreshSeq;
		const providerSeq = (this.providerAvailabilitySeq.get(providerId) ?? 0) + 1;
		this.providerAvailabilitySeq.set(providerId, providerSeq);
		const errorSeq = ++this.availabilityErrorSeq;
		try {
			const [available, auth, credential] = await Promise.all([
				this.models.getAvailable(providerId, { signal }),
				this.models.checkAuth(providerId, { signal }),
				this.credentials.read(providerId, { signal }),
			]);
			signal.throwIfAborted();
			if (this.providerAvailabilitySeq.get(providerId) !== providerSeq) return;
			const configuredProviders = new Set(this.snapshot.configuredProviders);
			const storedProviders = new Set(this.snapshot.storedProviders);
			const authByProvider = new Map(this.snapshot.auth);
			if (auth) {
				configuredProviders.add(providerId);
				authByProvider.set(providerId, auth);
			} else {
				configuredProviders.delete(providerId);
				authByProvider.delete(providerId);
			}
			if (credential) storedProviders.add(providerId);
			else storedProviders.delete(providerId);
			const all = [...this.models.getModels()];
			const availableById = new Map(
				[...this.snapshot.availableModels.filter((model) => model.provider !== providerId), ...available].map(
					(model) => [`${model.provider}\0${model.id}`, model],
				),
			);
			this.snapshot = {
				allModels: all,
				availableModels: all.flatMap((model) => availableById.get(`${model.provider}\0${model.id}`) ?? []),
				configuredProviders,
				storedProviders,
				auth: authByProvider,
			};
			if (errorSeq === this.availabilityErrorSeq) this.availabilityError = undefined;
		} catch (error) {
			if (
				this.providerAvailabilitySeq.get(providerId) === providerSeq &&
				errorSeq === this.availabilityErrorSeq &&
				!signal.aborted
			) {
				this.availabilityError = error instanceof Error ? error.message : String(error);
			}
			throw error;
		}
	}

	/** 同步读取当前组合后的 provider 列表，不触发认证检查或网络请求。 */
	getProviders(): readonly Provider[] {
		return this.models.getProviders();
	}

	getProvider(providerId: string): Provider | undefined {
		return this.models.getProvider(providerId);
	}

	getModels(providerId?: string): readonly Model<Api>[] {
		return this.models.getModels(providerId);
	}

	getModel(providerId: string, modelId: string): Model<Api> | undefined {
		return this.models.getModel(providerId, modelId);
	}

	/** 检查指定 provider 的认证是否可用；可能读取 credential、环境变量或执行配置命令。 */
	async checkAuth(providerId: string, options?: AuthOperationOptions): Promise<AuthCheck | undefined> {
		return this.models.checkAuth(providerId, options);
	}

	/**
	 * 返回可用模型。
	 *
	 * 传 `providerId` 只检查该 provider，不更新全局快照；不传则刷新整份快照后返回缓存结果。
	 */
	async getAvailable(providerId?: string, options?: AuthOperationOptions): Promise<readonly Model<Api>[]> {
		if (providerId) {
			const errorSeq = ++this.availabilityErrorSeq;
			try {
				const available = await this.models.getAvailable(providerId, options);
				if (errorSeq === this.availabilityErrorSeq) this.availabilityError = undefined;
				return available;
			} catch (error) {
				if (errorSeq === this.availabilityErrorSeq && !options?.signal?.aborted) {
					this.availabilityError = error instanceof Error ? error.message : String(error);
				}
				throw error;
			}
		}
		await this.queueAvailabilityRefresh(options?.signal);
		return this.snapshot.availableModels;
	}

	/** 同步返回上次可用性刷新的结果，供渲染与模型选择使用。 */
	getAvailableSnapshot(): readonly Model<Api>[] {
		return this.snapshot.availableModels;
	}

	/** 汇总配置、组合与可用性错误，供启动诊断展示。 */
	getError(): string | undefined {
		const errors: string[] = [];
		const configError = this.modelsJson.getError();
		if (configError) errors.push(configError);
		for (const [providerId, error] of this.compositionErrors) {
			errors.push(`Provider "${providerId}": ${error}`);
		}
		if (this.availabilityError) errors.push(`Availability refresh: ${this.availabilityError}`);
		return errors.length > 0 ? errors.join("\n\n") : undefined;
	}

	/** 扩展注册信息，供重载、调试与兼容门面读取。 */
	getRegisteredProviderConfig(providerId: string): ProviderConfigInput | undefined {
		return this.extensionProviders.get(providerId);
	}

	getRegisteredProviderIds(): readonly string[] {
		return [...new Set([...this.extensionProviders.keys(), ...this.nativeExtensionProviders.keys()])];
	}

	getRegisteredNativeProvider(providerId: string): Provider | undefined {
		return this.nativeExtensionProviders.get(providerId);
	}

	/** 返回该模型最终生效的 headers 与 `authHeader` 策略。 */
	getCompatibilityRequestConfig(model: Model<Api>): CompatibilityRequestConfig {
		return resolveCompatibilityRequestConfig(
			model,
			this.modelsJson.getProvider(model.provider),
			this.extensionProviders.get(model.provider),
		);
	}

	/** 保留原项目接口；当前运行时只实现 API key，因此恒为 false。 */
	isUsingOAuth(): boolean {
		return false;
	}

	/** 保留原项目接口；当前运行时只实现 API key，因此恒为 false。 */
	isUsingSubscription(): boolean {
		return false;
	}

	/** 基于最近一次快照判断，不会触发新的认证检查。 */
	hasConfiguredAuth(providerId: string): boolean {
		return this.snapshot.configuredProviders.has(providerId);
	}

	/**
	 * 解析请求认证。
	 *
	 * 传 provider id 只返回 provider 级结果；传模型时额外合并 `models.json` 与扩展
	 * 为该模型配置的 headers，最终由请求入口使用。
	 */
	getAuth(providerId: string, overrides?: ModelRuntimeAuthOverrides): Promise<AuthResult | undefined>;
	getAuth(model: Model<Api>, overrides?: ModelRuntimeAuthOverrides): Promise<AuthResult | undefined>;
	async getAuth(
		providerOrModel: string | Model<Api>,
		overrides: ModelRuntimeAuthOverrides = {},
	): Promise<AuthResult | undefined> {
		if (typeof providerOrModel === "string") return this.models.getAuth(providerOrModel, overrides);
		const resolution = await this.models.getAuth(providerOrModel, overrides);
		if (!resolution) return undefined;
		const configuredHeaders = resolveConfiguredModelHeaders(
			providerOrModel,
			this.modelsJson.getProvider(providerOrModel.provider),
			this.extensionProviders.get(providerOrModel.provider),
			{ ...(resolution.env ?? {}), ...(overrides.env ?? {}) },
		);
		return {
			...resolution,
			auth: {
				...resolution.auth,
				headers: mergeHeaders(resolution.auth.headers, configuredHeaders),
			},
		};
	}

	/**
	 * 把同一 provider 的 credential 变更串行化。
	 *
	 * 中止只影响还在排队的调用；已经开始的操作会继续完成，避免 credential
	 * 与本地快照停留在中间状态。
	 */
	private enqueueCredentialOperation<T>(providerId: string, signal: AbortSignal, task: () => Promise<T>): Promise<T> {
		const previous = this.credentialOperations.get(providerId) ?? Promise.resolve();
		let markStarted: (() => void) | undefined;
		const started = new Promise<void>((resolve) => {
			markStarted = resolve;
		});
		const operation = (async () => {
			await previous.catch(() => {});
			signal.throwIfAborted();
			markStarted?.();
			return task();
		})();
		const tail = operation.catch(() => {});
		this.credentialOperations.set(providerId, tail);
		void tail.then(() => {
			if (this.credentialOperations.get(providerId) === tail) this.credentialOperations.delete(providerId);
		});
		return raceWithAbortSignal(started, signal).then(() => operation);
	}

	/**
	 * credential 变更提交后同步本地状态：重组 provider、刷新目录与可用性。
	 * 任一步失败都包装成 `CredentialSynchronizationError`，因为 credential 可能已经写入。
	 */
	private async synchronizeCredentialState(
		providerId: string,
		operation: CredentialSynchronizationOperation,
		credential: Credential | undefined,
		signal: AbortSignal,
	): Promise<void> {
		try {
			signal.throwIfAborted();
			this.recomposeProvider(providerId);
			const compositionError = this.compositionErrors.get(providerId);
			if (compositionError) throw new Error(compositionError);
			const result = await this.models.refresh({ allowNetwork: false, providers: [providerId], signal });
			if (result.aborted) signal.throwIfAborted();
			const refreshError = result.errors.get(providerId);
			if (refreshError) throw refreshError;
			this.updateModelSnapshot();
			await this.refreshProviderAvailability(providerId, signal);
		} catch (cause) {
			throw new CredentialSynchronizationError(providerId, operation, credential, { cause });
		}
	}

	/** 设置进程内临时 API key，不写入 `auth.json`。 */
	setRuntimeApiKey(providerId: string, apiKey: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.enqueueCredentialOperation(providerId, signal, async () => {
			this.credentials.setRuntimeApiKey(providerId, apiKey);
			await this.synchronizeCredentialState(
				providerId,
				"setRuntimeApiKey",
				{ type: "api_key", key: apiKey },
				signal,
			);
		});
	}

	/** 移除临时 API key，回退到 `auth.json` 中的记录（如果有）。 */
	removeRuntimeApiKey(providerId: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.enqueueCredentialOperation(providerId, signal, async () => {
			this.credentials.removeRuntimeApiKey(providerId);
			await this.synchronizeCredentialState(providerId, "removeRuntimeApiKey", undefined, signal);
		});
	}

	/** 列出已保存 credential 的元数据，不返回密钥内容。 */
	listCredentials(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		return this.credentials.list(options);
	}

	/**
	 * 判断 provider 的认证来源，优先级为：
	 * 临时 key → credential 存储 → `models.json`/扩展配置 → 环境变量。
	 */
	getProviderAuthStatus(providerId: string): AuthStatus {
		if (this.credentials.hasRuntimeApiKey(providerId)) return { configured: true, source: "runtime" };
		if (this.snapshot.storedProviders.has(providerId)) return { configured: true, source: "stored" };
		const configured = configuredRequestAuthStatus(
			this.modelsJson.getProvider(providerId),
			this.extensionProviders.get(providerId),
		);
		if (configured) return configured;
		const check = this.snapshot.auth.get(providerId);
		return check ? { configured: true, source: "environment", label: check.source } : { configured: false };
	}

	/**
	 * 请求前准备：解析认证，合并 headers、env 与 baseUrl，补齐到调用方的请求选项。
	 * 解析失败会直接抛错，由上层转换成“provider 未配置”的提示。
	 */
	private async prepareRequest<TOptions extends StreamOptions>(
		model: Model<Api>,
		options: TOptions | undefined,
	): Promise<{
		provider: Provider;
		model: Model<Api>;
		options: TOptions & { apiKey?: string; headers?: ProviderHeaders; env?: Record<string, string> };
	}> {
		const provider = this.models.getProvider(model.provider);
		if (!provider) throw new Error(`Unknown provider: ${model.provider}`);
		const resolution = await this.getAuth(model, {
			apiKey: options?.apiKey,
			env: options?.env,
			signal: options?.signal,
		});
		if (!resolution) throw new Error(`Provider is not configured: ${model.provider}`);

		const headers = mergeHeaders(resolution.auth.headers, options?.headers);
		const env = resolution.env || options?.env ? { ...(resolution.env ?? {}), ...(options?.env ?? {}) } : undefined;
		return {
			provider,
			model: resolution.auth.baseUrl ? { ...model, baseUrl: resolution.auth.baseUrl } : model,
			options: {
				...options,
				apiKey: options?.apiKey ?? resolution.auth.apiKey,
				headers,
				env,
			} as TOptions & { apiKey?: string; headers?: ProviderHeaders; env?: Record<string, string> },
		};
	}

	/** 流式请求入口；认证与 header 合并延迟到流被消费时才执行。 */
	stream<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: StreamOptions,
	): AssistantMessageEventStream {
		return lazyStream(model, async () => {
			const prepared = await this.prepareRequest(model, options);
			return prepared.provider.stream(prepared.model as Model<TApi>, context, prepared.options);
		});
	}

	/** 非流式请求：消费流并等待最终消息。 */
	complete<TApi extends Api>(
		model: Model<TApi>,
		context: Context,
		options?: StreamOptions,
	): Promise<AssistantMessage> {
		return this.stream(model, context, options).result();
	}

	/** 简化流式入口；具体适配器由 provider 决定。 */
	streamSimple(model: Model<Api>, context: Context, options?: SimpleStreamOptions): AssistantMessageEventStream {
		return lazyStream(model, async () => {
			const prepared = await this.prepareRequest(model, options);
			return prepared.provider.streamSimple(prepared.model, context, prepared.options);
		});
	}

	/** 简化非流式请求：消费流并等待最终消息。 */
	completeSimple(model: Model<Api>, context: Context, options?: SimpleStreamOptions): Promise<AssistantMessage> {
		return this.streamSimple(model, context, options).result();
	}

	/** 登录并把新 credential 写入存储，然后同步 provider 与可用性。 */
	login(providerId: string, interaction: AuthInteraction): Promise<Credential> {
		const signal = operationSignal(interaction.signal);
		return this.enqueueCredentialOperation(providerId, signal, async () => {
			const credential = await this.models.login(providerId, { ...interaction, signal });
			await this.synchronizeCredentialState(providerId, "login", credential, signal);
			return credential;
		});
	}

	/** 删除已保存的 credential，并同步 provider 与可用性。 */
	logout(providerId: string, options: AuthOperationOptions = {}): Promise<void> {
		const signal = operationSignal(options.signal);
		return this.enqueueCredentialOperation(providerId, signal, async () => {
			await this.models.logout(providerId, { signal });
			await this.synchronizeCredentialState(providerId, "logout", undefined, signal);
		});
	}

	/**
	 * 重新读取 `models.json`，重组 provider，然后刷新目录与可用性。
	 * 传 `providers` 只处理这些 provider，省略时全量重组。
	 */
	async refresh(options: ModelsRefreshOptions = {}): Promise<ModelsRefreshResult> {
		this.modelsJson = await ModelJson.load(this.modelsJsonPath);
		if (options.providers) {
			for (const providerId of new Set(options.providers)) this.recomposeProvider(providerId);
			this.updateModelSnapshot();
		} else {
			this.rebuildProviders();
		}
		const refreshOptions = {
			...options,
			allowNetwork: this.modelNetworkEnabled && (options.allowNetwork ?? true),
		};
		const result = await this.models.refresh(refreshOptions);
		const errors = new Map(result.errors);
		this.updateModelSnapshot();
		if (options.providers) {
			await Promise.all(
				[...new Set(options.providers)].map(async (providerId) => {
					try {
						await this.refreshProviderAvailability(providerId, operationSignal(options.signal));
					} catch (error) {
						if (!options.signal?.aborted) {
							errors.set(providerId, error instanceof Error ? error : new Error(String(error)));
						}
					}
				}),
			);
		} else {
			try {
				await this.queueAvailabilityRefresh(options.signal);
			} catch {
				// 可用性错误由最新一轮刷新记录，模型目录仍可用。
			}
		}
		return { aborted: result.aborted || (options.signal?.aborted ?? false), errors };
	}

	/** 注册完整 `Provider`，并替换同名的声明式扩展配置。 */
	registerNativeProvider(provider: Provider): void {
		if (!provider.id.trim()) throw new Error("Provider id must not be empty.");
		this.extensionProviders.delete(provider.id);
		this.nativeExtensionProviders.set(provider.id, provider);
		this.recomposeProvider(provider.id);
		this.updateModelSnapshot();
		void this.refresh({ allowNetwork: false });
	}

	/**
	 * 注册声明式 provider 配置。
	 * 未定义的字段沿用上一次注册值，避免一次部分更新把已有配置清空。
	 */
	registerProvider(providerId: string, config: ProviderConfigInput): void {
		validateExtensionProvider(
			providerId,
			this.builtins.get(providerId),
			this.modelsJson.getProvider(providerId),
			config,
		);
		this.nativeExtensionProviders.delete(providerId);
		const previous = this.extensionProviders.get(providerId);
		const effective: ProviderConfigInput = { ...previous };
		for (const [key, value] of Object.entries(config)) {
			if (value !== undefined) (effective as Record<string, unknown>)[key] = value;
		}
		this.extensionProviders.set(providerId, effective);
		this.recomposeProvider(providerId);
		this.updateModelSnapshot();
		// 配置本身带 key 时先标记为已配置，避免异步刷新完成前 UI 显示未配置。
		const configured =
			this.snapshot.storedProviders.has(providerId) ||
			configuredRequestAuthStatus(this.modelsJson.getProvider(providerId), effective)?.configured;
		if (configured) {
			const configuredProviders = new Set(this.snapshot.configuredProviders).add(providerId);
			const auth = new Map(this.snapshot.auth);
			if (!auth.get(providerId)) {
				auth.set(providerId, {
					type: "api_key",
					source: "configured provider",
				});
			}
			this.snapshot = {
				...this.snapshot,
				auth,
				configuredProviders,
				availableModels: this.snapshot.allModels.filter((model) => configuredProviders.has(model.provider)),
			};
		}
		void this.refresh({ allowNetwork: false });
	}

	/** 移除扩展注册；如果仍有内置或 `models.json` 配置，会回退到它们。 */
	unregisterProvider(providerId: string): void {
		this.extensionProviders.delete(providerId);
		this.nativeExtensionProviders.delete(providerId);
		this.recomposeProvider(providerId);
		this.updateModelSnapshot();
		void this.refresh({ allowNetwork: false });
	}
}
