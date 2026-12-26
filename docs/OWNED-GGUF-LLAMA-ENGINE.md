# End-to-end first-party GGUF Llama generation

The new `createOwnedGGUFLlamaEngine` connects these Project Freedom-owned components:

1. GGUF v3 metadata and tensor-index inspection.
2. SHA-256 comparison against the supplied model manifest.
3. F32, F16, and Q4_0 tensor decoding.
4. GGUF-to-model tensor dimension mapping for the supported Llama tensor names.
5. Freedom-owned SentencePiece tokenization.
6. The first-party Llama transformer and KV cache.
7. The owned autoregressive controller, including sampling, cancellation checks, stop tokens, and text decoding.

## Local platform boundary

The caller injects `readModel` and `hashBytes` adapters. They must read local bytes and calculate SHA-256 locally; the backend itself contains no network, hosted AI, subprocess, or filesystem dependency. The model bytes are supplied to the parser only after the manifest digest matches.

## Deliberate limits

- Only GGUF v3, the Llama architecture, the GGUF SentencePiece `llama` tokenizer metadata, and tensor types F32, F16, and Q4_0 are supported.
- Unsupported tensor encodings, missing required weights, mismatched dimensions, invalid digests, and incomplete metadata fail closed.
- The correctness-first CPU path defaults to a 512 MiB model-file limit and 32 million decoded Float32 weight elements (about 128 MiB before transformer-owned copies). These limits are intentionally conservative and configurable.
- This initial adapter requires all listed Llama weights, including `output.weight`; tied-embedding variants that omit it are not yet supported.
- The tokenizer is a first-party SentencePiece unigram implementation, but it is not yet certified against the full upstream tokenizer conformance corpus.
- The CPU transformer is a reference implementation, not a performant mobile inference engine. Real model compatibility, numerical conformance, throughput, peak memory, and device-specific limits still need testing with legally obtained model files.
- The caller must review and record the model's actual license. The manifest's `licenseId` is an auditable identifier, not an automated license verifier.

The regression suite includes a generated tiny GGUF fixture that exercises the real parser, digest gate, decoder, tokenizer, transformer, KV cache, and generation controller end to end. It does not claim that arbitrary third-party GGUF models are already runnable.


## Native iOS Swift inference (experimental)

The iOS app has a separate Foundation-first Swift inference path. It accepts GGUF v3 Llama models and a deliberately bounded, Llama-compatible Mistral subset, including Mistral sliding-window attention and each model's validated RMSNorm epsilon. It does not claim compatibility with every architecture, tokenizer, tensor layout, RoPE scaling variant, or Mistral release.

The native tensor path supports F32, F16, BF16, Q4_0/Q4_1, Q5_0/Q5_1, Q8_0, IQ4_NL/IQ4_XS, and Q2_K through Q6_K. Compressed blocks remain packed for direct CPU matrix-vector and embedding-row operations where implemented. Q4_K, Q5_K, and Q6_K also have Metal projection kernels; CPU results are used as the reference/fallback. Tied-embedding models may omit `output.weight` when the supported token-embedding output path is available.

The native tokenizer reads local GGUF SentencePiece metadata and preserves dedicated special-token IDs. Recognized Llama 3, ChatML, Gemma, and Mistral chat-template families are rendered by fixed first-party formatters. Model-supplied Jinja is never evaluated. Unknown templates use a conservative fallback, and generation stops at the model's end-of-turn tokens.

The Local Models path derives model-file, decoded-weight, and KV-cache ceilings from physical device RAM. The model vault is excluded from device backups and uses iOS file protection. Built-in local-only chat has no cloud fallback and does not call a hosted inference provider.

Regression coverage includes tiny GGUF import/load/generation, chat generation, Mistral sliding-window behavior, quantized tensor reference vectors, and CPU/Metal parity. The Metal tests require a Metal-capable Apple validation runner so they cannot silently all skip.

This remains experimental until the latest Apple-platform simulator/Metal build completes and model import, sustained generation, thermal behavior, and memory stability are verified on a physical iPhone with legally obtained models. The tokenizer is not yet certified against the full upstream conformance corpus, and the supported model subset remains intentionally narrow.
