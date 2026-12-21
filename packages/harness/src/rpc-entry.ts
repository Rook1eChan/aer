#!/usr/bin/env node
/** aer RPC 入口：固定以 RPC 模式启动。 */

import { APP_NAME } from "./config.ts";
import { runCli } from "./main.ts";

process.title = `${APP_NAME}-rpc`;
process.env.AER_CODING_AGENT = "true";
process.env.AI_AGENT = APP_NAME;

runCli(["--mode", "rpc", ...process.argv.slice(2)])
	.then((code) => {
		process.exitCode = code;
	})
	.catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	});
