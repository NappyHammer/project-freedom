# Isolated patch workspace

The desktop patch workspace creates a disposable copy of an explicitly selected project under a temporary workspace directory. Patch edits are confined to that copy; the original project is never modified.

Safety boundaries:
- Copies only regular text files with bounded file count, depth, per-file size, and total size.
- Skips dependency/build directories, secret-like paths, and symbolic links.
- Rejects traversal paths, protected policy/security/workflow/credential files, and package manifests/lockfiles.
- Limits a proposal to 12 changed files and 2,000 changed lines.
- Exposes read, write, change-list, and close operations through the desktop runtime only when the explicit `development.patch` permission is granted; close deletes the workspace.
- Limits the runtime to three active workspaces with a 30-minute inactivity expiry.
- Does not run shell commands, execute tests, commit, merge, or deploy.

The workspace is an isolated editing primitive. A later, separately permissioned test runner must execute only allowlisted commands in a constrained environment.
