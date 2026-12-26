# Native GGUF Tensor Decoding

Project Freedom's native Swift decoder converts selected GGUF tensors into bounded, row-major `Float32` arrays without a third-party inference runtime. The native inspector also extracts the Llama SentencePiece token strings, unigram scores, token types, and special-token metadata; `GGUFSentencePieceTokenizer` uses those local arrays for scored segmentation and decoding.

## Supported GGML tensor types

| GGML type | Encoding | Block size | Elements per block |
|---:|---|---:|---:|
| 0 | F32 | 4 bytes | 1 |
| 1 | F16 | 2 bytes | 1 |
| 2 | Q4_0 | 18 bytes | 32 |
| 3 | Q4_1 | 20 bytes | 32 |
| 6 | Q5_0 | 22 bytes | 32 |
| 7 | Q5_1 | 24 bytes | 32 |
| 8 | Q8_0 | 34 bytes | 32 |
| 10 | Q2_K | 84 bytes | 256 |
| 11 | Q3_K | 110 bytes | 256 |
| 12 | Q4_K | 144 bytes | 256 |
| 13 | Q5_K | 176 bytes | 256 |
| 14 | Q6_K | 210 bytes | 256 |

All multibyte values are read little-endian. Quantized blocks are expanded in GGUF element order by the general decoder. Q2_K, Q3_K, Q4_K, Q5_K, and Q6_K also have direct CPU matrix-vector and single-row embedding kernels that read their compressed super-blocks in place. They validate block alignment, row bounds, payload bounds, and finite values; the matrix path uses bounded scratch/output storage rather than expanding the full matrix, and the embedding path decodes only the selected row. Q4_0/Q5_0 use signed centered values; Q4_1/Q5_1 apply their per-block minimum; Q5 formats combine packed four-bit values with a high-bit plane; Q8_0 uses signed 8-bit values.

## Safety and limits

- Shape products use checked integer arithmetic.
- The default output cap is 64 million elements per tensor.
- Truncated payloads, unsupported types, invalid quantization block sizes, and non-finite values are rejected.
- The inspector validates known tensor payload lengths and rejects overlapping payload ranges.
- The decoder returns values only; it does not silently reshape or transpose the GGUF dimensions. Architecture-specific adapters must explicitly map GGUF dimensions into the model's matrix convention.

## Native Llama execution

`FreedomLlamaTransformer` implements a first-party single-token Llama decoder with RMSNorm, RoPE, grouped-query attention, SwiGLU, residual connections, logits, and an immutable per-layer KV cache. `FreedomLocalLlamaEngine` connects vault fingerprint verification, GGUF inspection, tensor decoding, SentencePiece tokenization, and greedy autoregressive generation. Q4_K, Q5_K, and Q6_K projection matrices can use first-party Metal kernels when available, with their native CPU kernels as fallback; Q2_K and Q3_K use their native CPU compressed paths. Q2_K, Q3_K, Q4_K, Q5_K, and Q6_K token embeddings are decoded one requested row at a time. Compressed Q4_K, Q5_K, and Q6_K tensor buffers share a per-executor cache budget of 512 MiB and are scoped by the verified model SHA-256 namespace; tensors that do not fit the cache use the CPU path without expanding the weights. The Q5_K and Q6_K Metal pipelines are optional and isolated, so a shader compilation or availability problem does not disable the existing Float32/Q4_K paths; each quantized CPU path remains the fallback whenever its device cache or execution is unavailable. Other supported tensor types still use Float32 decoding. The Local Models screen exposes an experimental prompt/generation panel for supported models. Float32 linear projections use the first-party Metal matrix executor when available and the first-party CPU path otherwise.

The iOS app derives conservative model-file, decoded-weight, KV-cache, and combined Metal tensor-cache limits from `ProcessInfo.physicalMemory`. The default profile caps model files at 512 MiB–2 GiB, decoded Float32 tensors at 2–16 million elements, KV cache at 64–256 MiB, and the combined Q4_K/Q5_K/Q6_K Metal cache at 64–256 MiB. These are guardrails, not a guarantee that the model will fit alongside iOS, other apps, activations, and temporary buffers; memory-pressure and physical-device testing remain required.

The engine checks the decoded-weight element budget before allocating each tensor and validates expected tensor names and reversed GGUF dimensions. The decoded-weight element budget applies to tensors expanded to Float32; compressed Q2_K, Q3_K, Q4_K, Q5_K, and Q6_K projection and embedding tensors are excluded because they remain backed by the model data. Model files and prompts remain on-device; no network or hosted inference fallback is introduced.

## Current limitations

This is not yet a complete GGUF implementation. IQ formats and other quantization types remain unsupported, so many popular quantized GGUF releases will not load yet. The native SentencePiece implementation currently targets the GGUF `llama` tokenizer family and intentionally fails closed for other tokenizer families; full production normalization parity, broader byte fallback coverage, and model-specific special-token behavior still need validation. The transformer currently supports the listed Llama tensor layout and greedy decoding only. Metal currently accelerates Float32 matrix projections and has direct Q4_K, Q5_K, and Q6_K matrix-vector kernels; attention, normalization, activation, and KV-cache operations still use the native CPU reference path. Metal numerical parity has not yet been validated on an Apple GPU in CI, and sustained physical-iPhone performance/thermal tests remain outstanding. End-to-end output parity against a known reference implementation is required before calling this production-ready.


Model loading and inspection use a verified data snapshot. The vault rechecks the SHA-256 digest after reading the exact bytes consumed by the decoder, preventing a file replacement between path verification and data loading. The loader also applies its model-size ceiling before allocating the mapped snapshot.

SentencePiece input applies Foundation compatibility composition before whitespace/metaspace segmentation. This improves compatibility with full-width and other compatibility-form text; model-specific normalizer parity remains an explicit limitation.
