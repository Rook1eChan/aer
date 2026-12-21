#!/usr/bin/env node
/** aer CLI 入口：设置进程标记并调用 runCli。 */

import { APP_NAME } from "./config.ts";
import { runCli } from "./main.ts";

process.title = APP_NAME;
process.env.AER_CODING_AGENT = "true";
process.env.AI_AGENT = APP_NAME;

runCli(process.argv.slice(2))
	.then((code) => {
		process.exitCode = code;
	})
	.catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	});
