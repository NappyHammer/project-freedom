# Sandboxed verification adapter

The verification runner supports only fixed Node.js profiles:
- `node-test`: Node's built-in test runner with explicit test-file paths.
- `node-check`: Node syntax-checks one explicit JavaScript source file.

Execution requires an injected adapter declaring `container` or `os-sandbox` isolation. Without one, verification is unavailable; there is no unsandboxed process fallback.

The adapter contract receives:
- A fixed executable and generated argument array (no shell command string).
- The isolated workspace as the only writable filesystem scope.
- Network access disabled and an empty environment.
- A bounded timeout and output limit.

This module does not itself create a container or OS sandbox. A concrete backend must prove the requested isolation properties before it may be connected to the runtime. A test result is not proof of safety; it is only verification evidence.
