import path from "node:path";
import { createRequire } from "node:module";

const repoRoot = path.resolve(process.env.FREEDOM_REPO_ROOT || process.cwd());
const sourceDir = path.resolve(process.env.FREEDOM_WEBLLM_SOURCE_DIR || path.join(repoRoot, ".build", "web-llm"));
const require = createRequire(path.join(sourceDir, "package.json"));
const { nodeResolve } = require("@rollup/plugin-node-resolve");
const ignoreModule = require("rollup-plugin-ignore");
const commonjsModule = require("@rollup/plugin-commonjs");
const ignore = ignoreModule.default || ignoreModule;
const commonjs = commonjsModule.default || commonjsModule;
const packageEntry = path.join(sourceDir, "lib", "index.js");

const browserPlugins = () => [
  {
    name: "freedom-webllm-package-alias",
    resolveId(source) {
      return source === "@mlc-ai/web-llm" ? packageEntry : null;
    }
  },
  ignore(["fs", "path", "crypto", "node:fs", "node:path", "node:crypto"]),
  nodeResolve({ browser: true }),
  commonjs({ ignoreDynamicRequires: true })
];

export default [
  {
    input: packageEntry,
    output: {
      file: path.join(repoRoot, "webllm.bundle.js"),
      format: "es",
      sourcemap: false,
      inlineDynamicImports: true
    },
    plugins: browserPlugins()
  },
  {
    input: path.join(repoRoot, "model-worker.js"),
    output: {
      file: path.join(repoRoot, "model-worker.bundle.js"),
      format: "es",
      sourcemap: false,
      inlineDynamicImports: true
    },
    plugins: browserPlugins()
  }
];
