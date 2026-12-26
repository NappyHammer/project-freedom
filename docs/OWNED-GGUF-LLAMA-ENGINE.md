# End-to-end first-party GGUF Llama and Mistral generation

The Mistral path uses metadata-defined sliding-window attention and retains only the active window in its KV cache, rather than allowing cache memory to grow with the full context. Llama full-attention cache remains bounded by the configured context-token limit.

The new `createOwnedGGUFLlamaEngine` connects these Project Freedom-owned components:

1. GGUF v3 metadata and tensor-index inspection for Llama and Mistral architectures.
2. SHA-256 comparison against the supplied model manifest.
3. F32, F16, Q4_0, Q4_K, and Q5_K tensor decoding.
4. GGUF-to-model tensor dimension mapping for the supported Llama tensor names.
5. Freedom-owned SentencePiece tokenization.
6. The first-party Llama-family transformer and KV cache, including Mistral's metadata-defined sliding-window attention.
7. The owned autoregressive controller, including sampling, cancellation checks, stop tokens, and text decoding.

## Local platform boundary

The caller injects `readModel` and `hashBytes` adapters. They must read local bytes and calculate SHA-256 locally; the backend itself contains no network, hosted AI, subprocess, or filesystem dependency. The model bytes are supplied to the parser only after the manifest digest matches.

## Deliberate limits

- Only GGUF v3, the Llama and Mistral architectures, the GGUF SentencePiece `llama` tokenizer metadata, and tensor types F32, F16, Q4_0, Q4_K, and Q5_K are supported. Mistral models must declare a valid `mistral.attention.sliding_window`; the runtime rejects incomplete Mistral metadata instead of silently using full-context attention.
- Unsupported tensor encodings, missing required weights, mismatched dimensions, invalid digests, and incomplete metadata fail closed. Mixed model quantization labels such as `Q4_K_M` are not a guarantee of full support: every tensor in the file must use one of the explicitly supported GGML tensor types.
- The correctness-first CPU path defaults to a 512 MiB model-file limit and 32 million decoded Float32 weight elements (about 128 MiB before transformer-owned copies). These limits are intentionally conservative and configurable.
- Tied-embedding GGUF files may omit `output.weight`; the engine then reuses the validated `token_embd.weight` matrix. If a separate output matrix is present, its shape and memory cost are checked independently.
- The tokenizer is a first-party SentencePiece unigram implementation, but it is not yet certified against the full upstream tokenizer conformance corpus.
- The CPU transformer is a reference implementation, not a performant mobile inference engine. Real model compatibility, numerical conformance, throughput, peak memory, and device-specific limits still need testing with legally obtained model files.
- The caller must review and record the model's actual license. The manifest's `licenseId` is an auditable identifier, not an automated license verifier.

The regression suite includes generated tiny Llama and Mistral GGUF fixtures that exercise the real parser, digest gate, decoder, tokenizer, transformer, sliding-window attention, KV cache, and generation controller end to end. It does not claim that arbitrary third-party GGUF models are already runnable.


## Desktop model-runtime adapter

`desktop/owned-gguf-model-adapter.js` connects the tested first-party engine to the provider-neutral model registry. It reads only the explicitly configured local GGUF file, requires a user-supplied license record, verifies SHA-256, serializes generation, and disposes the engine during desktop shutdown. No hosted model endpoint is required.

## Desktop configuration

The desktop host does not discover, download, or silently select a model. To enable the owned local adapter, configure both:

- `FREEDOM_GGUF_MODEL_PATH`: an absolute path to a locally stored `.gguf` file.
- `FREEDOM_GGUF_LICENSE_ID`: a short, reviewed license identifier recorded for that model.

Optional bounded overrides:

| Variable | Default | Accepted range |
| --- | ---: | ---: |
| `FREEDOM_GGUF_MAX_MODEL_BYTES` | 512 MiB | 1 KiB–2 GiB |
| `FREEDOM_GGUF_MAX_DECODED_ELEMENTS` | 32 Mi | 1–128 Mi elements |
| `FREEDOM_GGUF_MAX_CONTEXT_TOKENS` | 4096 | 16–32768 |
| `FREEDOM_GGUF_MAX_GENERATION_TOKENS` | 1024 | 1–4096 |
| `FREEDOM_GGUF_DEFAULT_OUTPUT_TOKENS` | 512 | 1–4096, no greater than the generation cap |

Invalid, partial, relative-path, or out-of-range configuration stops startup rather than silently falling back to a hosted provider. The license identifier is an audit record supplied by the operator; it does not establish that a model's license permits a particular use.

### Windows PowerShell example

From the repository root, set the model path and its reviewed license record before launching the desktop host:

```powershell
$env:FREEDOM_GGUF_MODEL_PATH = "C:\\Models\\your-model.gguf"
$env:FREEDOM_GGUF_LICENSE_ID = "<verified model license identifier>"
$env:FREEDOM_INDEPENDENCE_MODE = "1"
$env:FREEDOM_GRANTED_PERMISSIONS = "agent.tasks.run,memory.notes.read,memory.notes.write"
npm run desktop:start
```

The host loads only that selected local file. It does not download model weights, discover a remote endpoint, or silently switch to hosted inference. The license value is an operator-supplied audit record, not legal verification.

To enable the optional project-development workflow, explicitly select a project directory and grant its separate permissions:

```powershell
$env:FREEDOM_PROJECT_DIRECTORY = "C:\\src\\your-project"
$env:FREEDOM_GRANTED_PERMISSIONS += ",development.inspect,development.patch,development.verify,development.cycle"
npm run desktop:start
```

This enables the registered inspect/patch/verify/improvement workflow only when the local model and OS sandbox adapter are available. It still does not authorize production deployment, access to credentials, billing, or bypassing repository approval controls. Review each generated patch and verification result before applying it to a real project.

## Native iOS Swift inference (experimental)

The iOS app has a separate Foundation-first Swift inference path. It accepts GGUF v3 Llama models and a deliberately bounded, Llama-compatible Mistral subset, including Mistral sliding-window attention and each model's validated RMSNorm epsilon. It does not claim compatibility with every architecture, tokenizer, tensor layout, RoPE scaling variant, or Mistral release.

The native tensor path supports F32, F16, BF16, Q4_0/Q4_1, Q5_0/Q5_1, Q8_0, IQ4_NL/IQ4_XS, and Q2_K through Q6_K. Compressed blocks remain packed for direct CPU matrix-vector and embedding-row operations where implemented. Q4_K, Q5_K, and Q6_K also have Metal projection kernels; CPU results are used as the reference/fallback. Tied-embedding models may omit `output.weight` when the supported token-embedding output path is available.

The native tokenizer reads local GGUF SentencePiece metadata and preserves dedicated special-token IDs. Recognized Llama 3, ChatML, Gemma, and Mistral chat-template families are rendered by fixed first-party formatters. Model-supplied Jinja is never evaluated. Unknown templates use a conservative fallback, and generation stops at the model's end-of-turn tokens.

The Local Models path derives model-file, decoded-weight, and KV-cache ceilings from physical device RAM. The model vault is excluded from device backups and uses iOS file protection. Built-in local-only chat has no cloud fallback and does not call a hosted inference provider.

Regression coverage includes tiny GGUF import/load/generation, chat generation, Mistral sliding-window behavior, quantized tensor reference vectors, and CPU/Metal parity. The Metal tests require a Metal-capable Apple validation runner so they cannot silently all skip.

This remains experimental until the latest Apple-platform simulator/Metal build completes and model import, sustained generation, thermal behavior, and memory stability are verified on a physical iPhone with legally obtained models. The tokenizer is not yet certified against the full upstream conformance corpus, and the supported model subset remains intentionally narrow.
