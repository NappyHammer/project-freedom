# First-party GGUF model inspection

`core/gguf-model-loader.js` is a bounded, first-party parser for GGUF v3 model containers. It verifies the caller-supplied SHA-256 fingerprint before parsing, checks the GGUF magic and version, and enforces limits on file size, metadata entries, strings, tensor count, dimensions, alignment, and tensor offsets.

For supported Llama metadata, the parser also extracts the SentencePiece vocabulary, token scores and types, unknown/BOS/EOS token IDs, BOS/EOS insertion flags, and the model's transformer configuration. Tokenizer arrays and special-token IDs are validated against the vocabulary. The Llama configuration is emitted only when the required architecture metadata is complete and internally consistent.

The caller must compute the digest over the exact local file bytes with a trusted first-party file/hash adapter and provide both the actual and expected fingerprints. This module does not fetch model files, decode tensor payloads, allocate model weights, or execute inference. It is the container-inspection layer used by the separate first-party desktop GGUF Llama pipeline; the native iOS inference implementation has its own Swift GGUF inspector, tokenizer, tensor decoders, transformer, and Metal/CPU execution paths.

Unknown metadata is validated and skipped rather than evaluated or executed. A successful parse does not by itself mean every GGUF architecture, quantization family, or device can run the model. Model support is determined by the downstream tokenizer, tensor decoder, transformer, resource budget, and execution backend.
