# Local model setup

Project Freedom's desktop host can use a model server running on the same workstation. The default configuration is local-only: hosted providers are not selected as a fallback, and the desktop adapter refuses non-loopback inference endpoints.

## Supported interface

The desktop adapter expects an OpenAI-compatible API with:

- `GET /models` for readiness checks.
- `POST /chat/completions` for text generation.

Examples include Ollama's OpenAI-compatible endpoint and llama.cpp's server mode. Use a model server and model build that you have permission to run.

## Configure before starting Project Freedom

Set the model identifier to one returned by the server's `/models` endpoint. The default endpoint is Ollama at `http://127.0.0.1:11434/v1`.

PowerShell example:

```powershell
$env:FREEDOM_MODEL = "your-model-id"
$env:FREEDOM_MODEL_ENDPOINT = "http://127.0.0.1:11434/v1"
& "$env:LOCALAPPDATA\Programs\Project Freedom\FreedomLauncher.exe"
```

For a llama.cpp server listening on port 8080, set:

```powershell
$env:FREEDOM_MODEL_ENDPOINT = "http://127.0.0.1:8080/v1"
```

Keep `FREEDOM_MODEL` set to the model identifier actually advertised by that server. The variables are inherited by the launcher and its local Node.js host. If Project Freedom is already running in the system tray, stop it first and launch it again from the configured shell so it receives the new environment.

For a manual development launch, set the same variables and run `npm run desktop:start`.

## Security and behavior

- The inference endpoint must resolve to a loopback address (localhost/127.0.0.1/::1). A LAN address or remote host is rejected intentionally; this endpoint is not an outbound proxy.
- The desktop host authenticates its own model API and exposes no unauthenticated chat endpoint.
- Hosted inference is disabled by default. If the local server is unavailable, chat reports that no local/user-hosted adapter is ready; it does not silently send prompts to a cloud provider.
- Project Freedom does not install, download, or manage model weights. Install and update the model server and model separately.
- Model performance, memory use, context length, and hardware compatibility depend on the selected model and workstation.
- This integration currently provides text generation. It does not imply that image, audio, or video inference is available through this adapter.
- The desktop dashboard is currently a pairing and device-management interface; it is not yet a complete model-management UI.

## Verify

1. Start the local model server and confirm its `/models` endpoint returns the selected model.
2. Start Project Freedom with the environment variables above.
3. Open the dashboard and verify it starts over HTTPS.
4. Use an authenticated client of the desktop `/v1/models` and `/v1/chat` endpoints to verify model discovery and a harmless prompt.
5. Stop the model server and retry. The host should report that the local model is unavailable without switching to a hosted provider.

Do not publish the desktop owner token, paired-device credentials, or local model server control credentials in logs or screenshots.


## First-party desktop GGUF inference

The desktop host can register Freedom's own local Llama engine by setting:

- `FREEDOM_GGUF_MODEL_PATH`: absolute path to a user-supplied GGUF file.
- `FREEDOM_GGUF_LICENSE_ID`: a license identifier recorded by the user. This is metadata, not a license verifier.

Optional resource limits are `FREEDOM_GGUF_MAX_MODEL_BYTES` (default 512 MiB) and `FREEDOM_GGUF_MAX_DECODED_ELEMENTS` (default 32 million). The model is fingerprinted at registration and fingerprint-checked again when weights are loaded. It is loaded lazily on first generation, runs as a Project Freedom-owned local adapter, and is eligible in strict independence mode. The user-hosted loopback adapter remains optional and is never a silent fallback in independence mode.


Generation limits default to a 4096-token context, a 1024-token generation ceiling, and a 512-token default output. They can be bounded further or raised within the engine's hard limits with `FREEDOM_GGUF_MAX_CONTEXT_TOKENS`, `FREEDOM_GGUF_MAX_GENERATION_TOKENS`, and `FREEDOM_GGUF_DEFAULT_OUTPUT_TOKENS`. Larger settings increase memory use and generation time; they do not guarantee a model can fit the requested prompt.
