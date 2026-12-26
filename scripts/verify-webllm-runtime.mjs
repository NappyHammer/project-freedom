import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { verifyRuntimeBytes } from "../core/verified-module.js";

const bytes = await readFile(new URL("../vendor/webllm-runtime.js", import.meta.url));
const manifest = JSON.parse(await readFile(new URL("../vendor/webllm-runtime.json", import.meta.url), "utf8"));
const digest = await verifyRuntimeBytes(bytes, manifest, webcrypto);
if (manifest.bytes !== bytes.length) throw new Error("WebLLM runtime manifest byte length does not match the bundle.");
process.stdout.write("Verified WebLLM " + manifest.version + " (" + digest + ").\n");
