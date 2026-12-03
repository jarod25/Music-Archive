# Contributing

Keep changes focused. Open an issue for substantial changes; use a feature branch and a pull request targeting main. Explain what changed and why. Run the small test suite and JavaScript syntax check documented in README. Add a regression test when changing import or aggregation behavior; avoid unnecessary test layers.

Never include real listening archives, playlists, personal information, database files or credentials in commits, test fixtures, issues or screenshots. Use synthetic data. Import format changes should fail clearly instead of silently inventing or discarding statistics.

The current server is single-user and local only. Public deployment must not happen before individual data isolation is implemented.
