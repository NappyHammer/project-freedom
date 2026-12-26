# First-party GGUF tensor decoding

Project Freedom now has an initial local decoder that turns selected GGUF tensor payloads into its own bounded Float32 tensor representation.

## Supported tensor encodings

- GGML F32 (type 0)
- GGML F16 (type 1), including subnormal values
- GGML Q4_0 (type 2), decoded from 32-value blocks
- GGML Q4_1 (type 3), decoded from 32-value affine blocks
- GGML Q5_0 (type 6), decoded from 32-value signed blocks with a high-bit plane
- GGML Q5_1 (type 7), decoded from 32-value affine blocks with a high-bit plane
- GGML Q8_0 (type 8), decoded from 32-value signed blocks
- GGML Q4_K (type 12), decoded from 256-value super-blocks
- GGML Q5_K (type 13), including the packed fifth-bit plane

All other GGML quantization types are rejected explicitly. No silent reinterpretation or fallback occurs.

## Safety and limits

- Requires a previously validated GGUF index and the exact same byte-buffer length.
- Checks tensor offsets, payload lengths, ordering/overlap, dimensions, and a 64-million-element decode cap.
- Returns a Float32 tensor using the GGUF-native dimension order; architecture-specific weight orientation must be handled by the model implementation.
- This decoder does not fetch files, verify their digest itself, or claim the supplied index is cryptographically authentic. The caller must obtain the index from the first-party GGUF inspector after hashing the exact file.
- It does not yet implement a complete transformer or tokenizer. Models using unsupported tensor types cannot run through this decoder.

The desktop first-party Llama runtime can load F32, F16, Q4_0, Q4_1, Q5_0, Q5_1, Q8_0, Q4_K, and Q5_K weights. This remains a deliberately bounded subset of GGML quantization formats; formats such as Q2_K, Q3_K, Q6_K, IQ4_NL, and IQ4_XS remain unsupported by the desktop decoder.
