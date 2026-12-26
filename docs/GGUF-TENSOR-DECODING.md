# First-party GGUF tensor decoding

Project Freedom now has an initial local decoder that turns selected GGUF tensor payloads into its own bounded Float32 tensor representation.

## Supported tensor encodings

- GGML F32 (type 0)
- GGML F16 (type 1), including subnormal values
- GGML Q4_0 (type 2), decoded from 32-value blocks

All other GGML quantization types are rejected explicitly. No silent reinterpretation or fallback occurs.

## Safety and limits

- Requires a previously validated GGUF index and the exact same byte-buffer length.
- Checks tensor offsets, payload lengths, ordering/overlap, dimensions, and a 64-million-element decode cap.
- Returns a Float32 tensor using the GGUF-native dimension order; architecture-specific weight orientation must be handled by the model implementation.
- This decoder does not fetch files, verify their digest itself, or claim the supplied index is cryptographically authentic. The caller must obtain the index from the first-party GGUF inspector after hashing the exact file.
- It does not yet implement a complete transformer or tokenizer. Models using unsupported tensor types cannot run through this decoder.

This is a first usable weight-decoding layer, not yet a complete model runtime.
