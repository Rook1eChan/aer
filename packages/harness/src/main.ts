import type { Model, ModelThinkingLevel } from "@rook1echan/aer-llm";
import { createAgentSession } from "./agent-session/factory.ts";
import { type CreateAgentSessionRuntimeOptions, createAgentSessionRuntime } from "./agent-session/runtime.ts";
import type { Args } from "./cli/args.ts";
import { processFileArguments } from "./cli/file-processor.ts";
import { formatHelp, formatModels, formatVersion } from "./cli/help.ts";
import { resolveCliModel, resolveModelScope } from "./model-runtime/resolver.ts";
import { ModelRuntime } from "./model-runtime/runtime.ts";
import { InteractiveMode } from "./modes/interactive/index.ts";
import { runPrintMode } from "./modes/print-mode.ts";
import { runRpcMode } from "./modes/rpc/rpc-mode.ts";
import { restoreStdout, takeOverStdout } from "./output-guard.ts";
import { SessionManager } from "./session/manager.ts";
import { resolveStartup } from "./startup.ts";
import { runUpdateCommand } from "./update/cli.ts";
import { resolvePath } from "./utils/paths.ts";

export type AppMode = "interactive" | "print" | "json" | "rpc";

/** 显式 `--mode` 优先；否则 `--print` 或非 TTY 走 print，其余走交互。 */
export function resolveAppMode(args: Args, stdinIsTTY: boolean, stdoutIsTTY: boolean): AppMode {
	if (args.mode === "rpc") return "rpc";
	if (args.mode === "json") return "json";
	if (args.print || !stdinIsTTY || !stdoutIsTTY) return "print";
	return "interactive";
}

function isPlainRuntimeMetadataCommand(args: Args): boolean {
	return !args.print && args.mode === undefined && (args.help === true || args.listModels !== undefined);
}

/** 从启动结果与参数创建会话容器，然后按模式运行。 */
export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
	if (argv[0] === "update") {
		return runUpdateCommand(argv.slice(1));
	}

	const startup = await resolveStartup({ args: argv });
	const { args, projectDir, agentDir, settingsManager } = startup;

	for (const diagnostic of startup.diagnostics) {
		console.error(`${diagnostic.type === "error" ? "Error: " : "Warning: "}${diagnostic.message}`);
	}

	if (args.version) {
		console.log(formatVersion());
		return 0;
	}

	if (args.help) {
		console.log(formatHelp());
		return 0;
	}

	const modelRuntime = await ModelRuntime.create({ agentDir });

	if (args.listModels !== undefined) {
		console.log(
			formatModels(modelRuntime.getModels(), typeof args.listModels === "string" ? args.listModels : undefined),
		);
		return 0;
	}
	let model: Model | undefined;
	let thinkingLevel: ModelThinkingLevel | undefined;

	if (args.provider || args.model) {
		const resolved = resolveCliModel({
			cliProvider: args.provider,
			cliModel: args.model,
			cliThinking: args.thinking,
			modelRuntime,
		});
		if (resolved.error) {
			console.error(resolved.error);
			return 1;
		}
		if (resolved.warning) console.error(`Warning: ${resolved.warning}`);
		model = resolved.model;
		thinkingLevel = resolved.thinkingLevel;
	}

	if (args.apiKey) {
		const provider = args.provider ?? model?.provider;
		if (!provider) {
			console.error("Error: --api-key requires --provider or --model");
			return 1;
		}
		await modelRuntime.setRuntimeApiKey(provider, args.apiKey);
	}

	const scopedModels = args.models?.length ? await resolveModelScope(args.models, modelRuntime) : [];

	const sessionManager = args.noSession
		? SessionManager.inMemory(projectDir)
		: args.session
			? SessionManager.open(projectDir, resolvePath(args.session), {
					...(startup.sessionDir ? { sessionDir: resolvePath(startup.sessionDir) } : {}),
				})
			: new SessionManager(projectDir, {
					...(startup.sessionDir ? { sessionDir: resolvePath(startup.sessionDir) } : {}),
				});

	const createRuntime = (options: CreateAgentSessionRuntimeOptions) =>
		createAgentSession({
			...options,
			settingsManager,
			resourceLoaderOptions: {
				noExtensions: args.noExtensions,
				noSkills: args.noSkills,
				noPromptTemplates: args.noPromptTemplates,
				noContextFiles: args.noContextFiles,
				additionalExtensionPaths: args.extensions,
				additionalSkillPaths: args.skills,
				additionalPromptTemplatePaths: args.promptTemplates,
				systemPrompt: args.systemPrompt,
				appendSystemPrompt: args.appendSystemPrompt,
			},
			modelRuntime,
			model,
			thinkingLevel: thinkingLevel ?? args.thinking,
			scopedModels,
			tools: args.tools,
			excludeTools: args.excludeTools,
			noTools: args.noTools ? "all" : args.noBuiltinTools ? "builtin" : undefined,
		});

	const runtimeHost = await createAgentSessionRuntime(createRuntime, {
		projectDir,
		agentDir,
		sessionManager,
	});

	const appMode = resolveAppMode(args, process.stdin.isTTY ?? false, process.stdout.isTTY ?? false);

	if (appMode === "rpc" && args.fileArgs.length > 0) {
		console.error("Error: @file arguments are not supported in RPC mode");
		await runtimeHost.dispose();
		return 1;
	}

	let fileText: string | undefined;
	let initialImages: Awaited<ReturnType<typeof processFileArguments>>["images"] | undefined;
	if (appMode !== "rpc" && args.fileArgs.length > 0) {
		try {
			const files = await processFileArguments(args.fileArgs);
			fileText = files.text;
			initialImages = files.images.length > 0 ? files.images : undefined;
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			await runtimeHost.dispose();
			return 1;
		}
	}

	if (appMode === "interactive") {
		const initialMessage = [args.messages[0], fileText].filter(Boolean).join("\n\n") || undefined;
		const mode = new InteractiveMode(runtimeHost, {
			initialMessage,
			initialImages,
			initialMessages: args.messages.slice(1),
			tuiMode: args.tuiMode,
			verbosity: args.verbosity,
		});
		try {
			await mode.run();
			return 0;
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			return 1;
		} finally {
			mode.stop();
			await runtimeHost.dispose();
		}
	}

	const shouldTakeOverStdout = !isPlainRuntimeMetadataCommand(args);
	if (shouldTakeOverStdout) takeOverStdout();

	try {
		if (appMode === "rpc") return await runRpcMode(runtimeHost);

		const initialMessage = [args.messages[0], fileText].filter(Boolean).join("\n\n") || undefined;
		const exitCode = await runPrintMode(runtimeHost, {
			mode: appMode === "json" ? "json" : "text",
			messages: args.messages.slice(1),
			initialMessage,
			initialImages,
		});
		return exitCode;
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		await runtimeHost.dispose();
		return 1;
	} finally {
		if (shouldTakeOverStdout) restoreStdout();
	}
}
