import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { verifyRuntimeBytes } from "../core/verified-module.js";

const bytes = await readFile(new URL("../vendor/webllm-runtime.js", import.meta.url));
const manifest = JSON.parse(await readFile(new URL("../vendor/webllm-runtime.json", import.meta.url), "utf8"));
const license = await readFile(new URL("../vendor/WEBLLM-LICENSE.txt", import.meta.url), "utf8");
const digest = await verifyRuntimeBytes(bytes, manifest, webcrypto);
if (manifest.bytes !== bytes.length) throw new Error("WebLLM runtime manifest byte length does not match the bundle.");
if (manifest.license !== "Apache-2.0" || manifest.licenseFile !== "WEBLLM-LICENSE.txt" || !license.includes("Apache License")) {
  throw new Error("WebLLM license metadata or license file is missing.");
}
process.stdout.write("Verified WebLLM " + manifest.version + " (" + digest + ").\n");
