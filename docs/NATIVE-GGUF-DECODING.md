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
| 3 | Q4_1 | 20 bytes | 32 |
| 6 | Q5_0 | 22 bytes | 32 |
| 7 | Q5_1 | 24 bytes | 32 |
| 8 | Q8_0 | 34 bytes | 32 |

All multibyte values are read little-endian. Quantized blocks are expanded in GGUF element order. Q4_0/Q5_0 use signed centered values; Q4_1/Q5_1 apply their per-block minimum; Q5 formats combine packed four-bit values with a high-bit plane; Q8_0 uses signed 8-bit values.

## Safety and limits

- Shape products use checked integer arithmetic.
- The default output cap is 64 million elements per tensor.
- Truncated payloads, unsupported types, invalid quantization block sizes, and non-finite values are rejected.
- The inspector validates known tensor payload lengths and rejects overlapping payload ranges.
- The decoder returns values only; it does not silently reshape or transpose the GGUF dimensions. Architecture-specific adapters must explicitly map GGUF dimensions into the model's matrix convention.

## Current limitations

This is not yet a complete GGUF implementation. K-quant formats (including Q2_K through Q6_K), IQ formats, and other quantization types remain unsupported. The native SentencePiece implementation currently targets the GGUF `llama` tokenizer family and intentionally fails closed for other tokenizer families; full production normalization parity, broader byte fallback coverage, and model-specific special-token behavior still need validation. The native model vault, decoder, and tokenizer are not yet wired to the iOS chat generation path. Importing a model does not currently enable local chat.
