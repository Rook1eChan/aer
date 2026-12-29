#!/usr/bin/env node
/** 把运行时非 TS 资源复制到 dist。 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

const copies = [
	{ from: "src/modes/interactive/theme", to: "dist/modes/interactive/theme", pattern: /\.json$/ },
	{ from: "src/modes/interactive/theme", to: "dist/bundle", pattern: /\.json$/ },
];

for (const { from, to, pattern } of copies) {
	if (!existsSync(from)) continue;
	mkdirSync(to, { recursive: true });
	if (existsSync(to)) {
		for (const entry of readdirSync(to, { withFileTypes: true })) {
			if (entry.isFile() && pattern.test(entry.name)) rmSync(join(to, entry.name));
		}
	}
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		if (!entry.isFile() || !pattern.test(entry.name)) continue;
		copyFileSync(join(from, entry.name), join(to, entry.name));
	}
}
