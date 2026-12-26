# GGUF Llama architecture metadata

The GGUF inspector now extracts a bounded architecture configuration for the Llama family when the required metadata is present.

## Fields

- `llama.block_count` → layer count
- `llama.context_length` → model context length
- `llama.embedding_length` → hidden size
- `llama.feed_forward_length` → intermediate size
- `llama.attention.head_count` → query attention heads
- `llama.attention.head_count_kv` → key/value heads
- `llama.rope.freq_base` → rotary base, defaulting to 10000 when omitted
- Vocabulary length from `tokenizer.ggml.tokens`

The inspector verifies positive integer dimensions, head divisibility, even rotary head dimension, finite positive rotary base, and presence of the tokenizer vocabulary. Partial Llama architecture metadata is rejected rather than guessed.

The result is exposed as `modelConfig`. Other architectures, or Llama files without the required metadata set, return `modelConfig: null`; this does not imply that those files are invalid, only that this narrow Llama configuration adapter does not claim support.
