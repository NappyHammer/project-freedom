# Docker-backed verification sandbox

Project Freedom's desktop development workspace can run its fixed JavaScript and Swift verification profiles inside a Docker container. The adapter does not execute generated code directly on the host and has no unsandboxed fallback.

## Explicit opt-in

The operator must select a project directory and configure a locally available, immutable Docker image ID or registry digest. The adapter never pulls images.

1. Install and start Docker Desktop or a Docker Engine.
2. Obtain a Node.js 22+ image through a trusted process. For example, after you have deliberately acquired the image, inspect its immutable local image ID:

   ```sh
   docker image inspect node:22-alpine --format '{{.Id}}'
   ```

3. Set both environment variables before starting the desktop host:

   **macOS / Linux**
   ```sh
   export FREEDOM_PROJECT_DIRECTORY="$HOME/src/project-freedom"
   export FREEDOM_SANDBOX_IMAGE_ID="sha256:<the-64-character-image-id>"
   npm run desktop:start
   ```

   **Windows PowerShell**
   ```powershell
   $env:FREEDOM_PROJECT_DIRECTORY = "C:\src\project-freedom"
   $env:FREEDOM_SANDBOX_IMAGE_ID = (docker image inspect node:22-alpine --format '{{.Id}}')
   npm run desktop:start
   ```

The Node image ID may also be supplied as `repository@sha256:<digest>`. Mutable tags such as `node:22-alpine` are rejected. On Windows, the existing Windows Sandbox adapter remains the default when no Docker image is configured. On macOS and Linux, verification stays unavailable until a pinned local Docker image is configured; there is no host-execution fallback. Capability availability checks run `docker image inspect` against the exact local ID/digest. Swift verification uses the separate optional `FREEDOM_SWIFT_SANDBOX_IMAGE_ID`; if it is not configured, the `swift-test` profile reports unavailable instead of falling back to the Node image. If an image is not already present, Docker is invoked with `--pull=never` and verification fails rather than accessing the network.

Selecting a project directory enables the bounded inspect and disposable patch-workspace capabilities. Supplying the immutable sandbox image additionally enables the fixed verification capability, subject to the existing explicit `development.verify` permission. No development permission is granted automatically.

## Container boundary

Each verification uses a fresh disposable container with:

- no network (`--network=none`) and no implicit image pull;
- read-only container root filesystem;
- only the disposable patch workspace mounted read-only at `/workspace`;
- all Linux capabilities dropped and no-new-privileges enabled;
- fixed 1 GiB memory, one CPU, 128-process, and file-descriptor limits;
- a small no-exec temporary filesystem;
- bounded execution time and captured output, with an explicit forced container-removal attempt after timeout or cancellation;
- fixed `node --test` and `node --check` commands with safe relative JavaScript paths, or the fixed `swift test --package-path ios` profile using a separate pinned Swift image.

The host project is not mounted into the container; the runner sees only the disposable copy. Tests cannot mutate the proposed patch during verification. SwiftPM build artifacts are written to a bounded executable tmpfs at `/build`; all other temporary files use the bounded no-exec `/tmp` tmpfs. The Docker socket, host home directory, credentials, and other host paths are not mounted.

## Trust and limitations

A container is an OS-level isolation boundary, not a virtual machine. It shares the host kernel; a kernel or Docker escape remains a theoretical risk. Use a trusted, reviewed image and do not configure this as a substitute for a hardened VM when evaluating hostile code. The verification runner supports fixed Node.js test/check profiles and a fixed `swift test --package-path ios` profile. The Node image must contain Node.js 22+; the optional Swift image must contain Swift 5.9+. Swift verification first confirms that `ios/Package.swift` exists in the disposable workspace. It does not install dependencies, run arbitrary package scripts, or fetch packages; network access remains disabled. Tests requiring external dependencies must be provisioned in a reviewed immutable image or remain unavailable to this profile.
