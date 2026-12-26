# First-party llama SentencePiece tokenizer

`core/owned-sentencepiece-tokenizer.js` implements a Freedom-owned SentencePiece unigram tokenizer for GGUF files whose `tokenizer.ggml.model` is `llama`. It builds a vocabulary trie, segments normalized text using vocabulary scores, handles the standard whitespace marker, supports optional BOS insertion, and decodes byte-fallback tokens.

The GGUF inspector now retains bounded token, score, token-type, and selected special-token metadata arrays needed by this tokenizer. Vocabulary arrays are capped at one million entries and must have consistent lengths and valid token IDs/types.

**Scope:** this is not a universal tokenizer. GPT-2/BPE, Qwen, Gemma, Mistral variants, tokenizer-specific normalization rules, and other GGUF tokenizer families require separate verified implementations. A successful tokenizer test does not establish model inference compatibility. Always validate against upstream tokenizer test vectors for each model family before declaring support.
