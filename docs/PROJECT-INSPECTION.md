# Bounded project inspection

The desktop development inspector accepts only an explicitly selected project directory. It performs a read-only, bounded inventory of paths, file sizes, source/test counts, and package scripts.

Safety properties:
- Does not read source-file contents.
- Does not follow symbolic links.
- Skips common generated/dependency directories and secret-like paths.
- Enforces entry, depth, and manifest-size limits.
- Treats package scripts as descriptive data; it never executes them.
- Requires the caller to provide the selected directory; it does not scan the home directory or filesystem.

This is the first concrete inspection adapter, not an autonomous coding agent. The next layers must separately add an isolated patch workspace, a constrained test runner, and a Freedom-owned reasoning backend. Each layer must remain independently permissioned and testable.
