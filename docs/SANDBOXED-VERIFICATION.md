# Sandboxed verification

The verification runner supports only fixed Node.js profiles:

- `node-test`: Node's built-in test runner with explicit JavaScript test-file paths.
- `node-check`: Node syntax-checks one explicit JavaScript source file.

There is no shell-command profile and no unsandboxed fallback. The candidate workspace is checked for symlinks, then mounted read-only for verification. The Node runtime and runner are also read-only. Test output and Node temporary files go to a separately monitored results folder capped at 1 MiB.

## Windows

When the Windows Sandbox optional feature is installed, Project Freedom uses a disposable Windows Sandbox VM. The VM configuration disables networking, clipboard, printer, audio, video, and virtual GPU integration; enables Protected Client; and caps VM memory at 2 GiB. The runner bounds execution time and captured output. The host monitors the only writable mapped folder and stops the VM if its storage limit is exceeded.

Windows Sandbox must already be enabled and supported by the host. Project Freedom does not enable Windows features, change virtualization settings, or elevate privileges automatically. If the executable or runtime is missing, or the VM cannot start, verification is unavailable or fails. It never falls back to executing candidate tests directly on the desktop.

The adapter's request/configuration and host-side behavior are covered by automated tests. The actual VM execution still requires validation on a Windows machine with Windows Sandbox enabled.

## Other platforms and limitations

A concrete Linux or macOS sandbox adapter is not connected yet; verification remains unavailable there unless a trusted container/OS-sandbox adapter is explicitly supplied. The runner currently supports JavaScript tests and syntax checks only. It does not install dependencies, access the network, run Swift tests, build iOS apps, or deploy software.

A passing test result is evidence about the candidate, not proof that the candidate is safe. Proposals still require independent review; this verification adapter does not authorize patch application, merging, signing, or deployment.
