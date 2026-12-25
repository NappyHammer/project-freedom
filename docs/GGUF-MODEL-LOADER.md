# First-party GGUF model container inspection

`core/gguf-model-loader.js` parses the GGUF v3 header, bounded metadata values, tensor names/shapes/types/offsets, and aligned tensor-data start. It checks the caller-supplied SHA-256 against the expected model fingerprint before parsing and enforces file, string, metadata, tensor, dimension, and alignment limits.

The loader intentionally does **not** decode tensor payloads, implement a tokenizer, allocate model weights, or perform matrix operations. The caller must compute the digest over the exact local bytes using a trusted first-party hashing/file adapter. Only selected metadata is retained; other metadata is validated and skipped under bounds.

This is a model-container inspection layer, not a complete inference backend. The next implementation steps remain: Freedom-owned tokenizer, tensor storage and GGML type decoders, CPU reference kernels, platform-accelerated kernels, and offline/device benchmarks. Do not mark a model runnable merely because its GGUF index parses.
