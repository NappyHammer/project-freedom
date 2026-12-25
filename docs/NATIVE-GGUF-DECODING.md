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
| 12 | Q4_K | 144 bytes | 256 |
| 13 | Q5_K | 176 bytes | 256 |

All multibyte values are read little-endian. Quantized blocks are expanded in GGUF element order by the general decoder. Q2_K, Q4_K, and Q5_K also have direct CPU matrix-vector and single-row embedding kernels that read their compressed super-blocks in place. They validate block alignment, row bounds, payload bounds, and finite values; the matrix path allocates only the output vector and the embedding path only the selected row. Q4_0/Q5_0 use signed centered values; Q4_1/Q5_1 apply their per-block minimum; Q5 formats combine packed four-bit values with a high-bit plane; Q8_0 uses signed 8-bit values.

## Safety and limits

- Shape products use checked integer arithmetic.
- The default output cap is 64 million elements per tensor.
- Truncated payloads, unsupported types, invalid quantization block sizes, and non-finite values are rejected.
- The inspector validates known tensor payload lengths and rejects overlapping payload ranges.
- The decoder returns values only; it does not silently reshape or transpose the GGUF dimensions. Architecture-specific adapters must explicitly map GGUF dimensions into the model's matrix convention.

## Native Llama execution

`FreedomLlamaTransformer` implements a first-party single-token Llama decoder with RMSNorm, RoPE, grouped-query attention, SwiGLU, residual connections, logits, and an immutable per-layer KV cache. `FreedomLocalLlamaEngine` connects vault fingerprint verification, GGUF inspection, tensor decoding, SentencePiece tokenization, and greedy autoregressive generation. Q4_K and Q5_K projection matrices remain compressed and are evaluated directly by first-party Metal kernels when available, with their native CPU kernels as the fallback. Q2_K currently uses its native CPU compressed path. The Q5_K Metal pipeline is isolated and optional, so its shader compilation or availability does not disable the existing Float32/Q4_K Metal paths. Q4_K and Q5_K token embeddings are decoded one requested row at a time. Compressed Q4_K and Q5_K tensor buffers are cached per executor under the verified model SHA-256 namespace, with a combined 512 MiB ceiling; tensors that do not fit the cache use the CPU path without expanding the weights. These quantized tensors remain compressed in the model data and do not consume the Float32 decoded-weight budget. Other supported tensor types still use Float32 decoding. The Local Models screen exposes an experimental prompt/generation panel for supported models. Float32 linear projections use the first-party Metal matrix executor when available and the first-party CPU path otherwise.

The engine checks the decoded-weight element budget before allocating each tensor and validates expected tensor names and reversed GGUF dimensions. The decoded-weight element budget applies to tensors expanded to Float32; compressed Q4_K and Q5_K projection and embedding tensors are excluded because they remain backed by the mapped model data. Model files and prompts remain on-device; no network or hosted inference fallback is introduced.

## Current limitations

This is not yet a complete GGUF implementation. Most K-quant formats (including Q2_K, Q3_K, and Q6_K), IQ formats, and other quantization types remain unsupported; many popular quantized GGUF releases therefore will not load yet. The native SentencePiece implementation currently targets the GGUF `llama` tokenizer family and intentionally fails closed for other tokenizer families; full production normalization parity, broader byte fallback coverage, and model-specific special-token behavior still need validation. The transformer currently supports the listed Llama tensor layout and greedy decoding only. Metal currently accelerates Float32 matrix projections and has a direct Q4_K matrix-vector kernel; attention, normalization, activation, and KV-cache operations still use the native CPU reference path. The Q4_K Metal path is newly implemented and still requires device-level numerical comparison against the CPU reference and sustained physical-iPhone performance/thermal tests. End-to-end output parity against a known reference implementation remains required before calling this production-ready.
