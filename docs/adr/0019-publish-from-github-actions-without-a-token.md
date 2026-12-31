# ADR-EMU-0019: Publish from GitHub Actions, without a token

- **Status:** Proposed
- **Date:** 2026-12-31

## Context

Since [ADR-EMU-0018](0018-one-extension-per-family-of-computers.md) a version means five uploads to the Marketplace in the right order. By hand
that is slow, and one is easily forgotten. Microsoft retires the global access tokens for `vsce` on January 27, 2027.

## Considered options

1. **Upload by hand** – needs no setup, but five files for each version.
2. **`vsce` with an access token as a secret** – a secret that someone can steal, and only for a few more weeks.
3. **Trusted Publishing** – the Marketplace trusts one workflow of this repository and gives it access for 15 minutes.

## Decision

Option 3, in `.github/workflows/release.yml`. It only starts by hand and only on `main`, and gets the version as a check against `package.json`.

- It runs all tests, publishes exactly the packages that they have used, the packs first, and then creates the release on GitHub with the text from the changelog.
- Only the job that publishes can sign in. It runs in the environment `marketplace` and runs no code of the repository.

## Consequences

- The owner of the publisher sets up the policy on the Marketplace once: this repository, `release.yml`, environment `marketplace`.
- After a failure the workflow can run again; what is published already is skipped.
- Whoever can write to `main` and start workflows can publish.
- The documentation does not say if new extensions can be created this way. If not, the first version of each pack is uploaded by hand.
