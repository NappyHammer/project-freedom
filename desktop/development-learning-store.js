import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

const FILE_NAME = "development-learning.jsonl";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_RECORDS = 10_000;
const CATEGORIES = new Set(["coding", "testing", "performance", "reliability", "documentation"]);
const OUTCOMES = new Set(["accepted_for_review", "rejected", "rolled_back", "abandoned"]);
const REASONS = new Set(["success", "test_failure", "regression", "policy_block", "manual_review", "cancelled"]);
const GENESIS = "0".repeat(64);

function hashRecord(record) {
  return createHash("sha256").update(JSON.stringify(record)).digest("hex");
}
function validateRecord(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("A structured development learning record is required.");
  }
  const allowed = ["taskCategory", "patchSha256", "changedFiles", "testsPassed", "testsFailed",
    "baselineScore", "candidateScore", "outcome", "reasonCode"];
  if (Object.keys(input).some(key => !allowed.includes(key))) {
    throw new TypeError("Learning records accept only approved, non-prompt metadata fields.");
  }
  if (!CATEGORIES.has(input.taskCategory)) throw new TypeError("Unknown development task category.");
  if (input.patchSha256 !== null &&
      (typeof input.patchSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(input.patchSha256))) {
    throw new TypeError("A patch fingerprint must be null or a SHA-256 value.");
  }
  for (const key of ["changedFiles", "testsPassed", "testsFailed"]) {
    if (input[key] !== null &&
        (!Number.isInteger(input[key]) || input[key] < 0 || input[key] > 1000)) {
      throw new TypeError("Learning counts must be null or bounded non-negative integers.");
    }
  }
  for (const key of ["baselineScore", "candidateScore"]) {
    if (input[key] !== null && (!Number.isFinite(input[key]) || input[key] < 0 || input[key] > 1)) {
      throw new TypeError("Benchmark scores must be null or between 0 and 1.");
    }
  }
  if (!OUTCOMES.has(input.outcome) || !REASONS.has(input.reasonCode)) {
    throw new TypeError("Learning outcome or reason code is not recognized.");
  }
  return {
    taskCategory: input.taskCategory,
    patchSha256: input.patchSha256 === null ? null : input.patchSha256.toLowerCase(),
    changedFiles: input.changedFiles,
    testsPassed: input.testsPassed,
    testsFailed: input.testsFailed,
    baselineScore: input.baselineScore,
    candidateScore: input.candidateScore,
    outcome: input.outcome,
    reasonCode: input.reasonCode
  };
}

export function createDevelopmentLearningStore(directory) {
  if (typeof directory !== "string" || !directory.trim()) {
    throw new TypeError("A private learning-store directory is required.");
  }
  const file = path.join(directory, FILE_NAME);
  let queue = Promise.resolve();

  async function loadAndVerify() {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const directoryStat = await fs.lstat(directory);
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      throw new Error("Learning-store directory must be a real directory.");
    }
    let content = "";
    try {
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("Learning-store file must be a regular file.");
      if (stat.size > MAX_FILE_BYTES) throw new Error("Learning-store size limit reached.");
      content = await fs.readFile(file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const lines = content ? content.trimEnd().split("\n") : [];
    if (lines.length > MAX_RECORDS) throw new Error("Learning-store record limit reached.");
    let previousHash = GENESIS;
    const records = [];
    for (const line of lines) {
      let envelope;
      try { envelope = JSON.parse(line); } catch {
        throw new Error("Learning-store integrity check failed.");
      }
      if (!envelope || envelope.schemaVersion !== 1 || envelope.previousHash !== previousHash ||
          typeof envelope.hash !== "string" || !/^[a-f0-9]{64}$/.test(envelope.hash)) {
        throw new Error("Learning-store integrity check failed.");
      }
      const { hash, ...unsigned } = envelope;
      if (hashRecord(unsigned) !== hash) throw new Error("Learning-store integrity check failed.");
      previousHash = hash;
      records.push(envelope);
    }
    return { records, previousHash };
  }

  async function append(input) {
    const operation = queue.then(async () => {
      const record = validateRecord(input);
      const state = await loadAndVerify();
      if (state.records.length >= MAX_RECORDS) throw new Error("Learning-store record limit reached.");
      const unsigned = {
        schemaVersion: 1,
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        previousHash: state.previousHash,
        ...record
      };
      const envelope = { ...unsigned, hash: hashRecord(unsigned) };
      const line = JSON.stringify(envelope) + "\n";
      const currentSize = state.records.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)) + 1, 0);
      if (currentSize + Buffer.byteLength(line) > MAX_FILE_BYTES) throw new Error("Learning-store size limit reached.");
      const handle = await fs.open(file, "a", 0o600);
      try {
        await handle.writeFile(line, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      return envelope;
    });
    queue = operation.catch(() => {});
    return operation;
  }

  async function list() {
    await queue;
    return (await loadAndVerify()).records;
  }

  return { append, list, file };
}
