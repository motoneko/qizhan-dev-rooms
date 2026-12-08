# Change and release workflow

User instruction recorded on 2026-11-23:

- Make changes on a feature/fix branch and open a pull request. Do not push changes directly to `main` or another default branch.
- Review the actual GitHub Actions results, including browser tests, before reporting that checks pass. Local or production smoke tests do not replace CI.
- After opening a PR, wait for all applicable CI workflows (including tests and container checks) on the latest commit to finish successfully. Once they pass, the user authorizes merging and deploying without another approval request. Pending, failed, cancelled, or missing required checks are not success. Continue to use PRs; never push code directly to the default branch.
- Keep fixes reviewable and scoped. Do not bypass failing checks, weaken assertions, or modify production while investigating a CI failure.

These rules apply to both personal-ai-portal and quant-platform in this workspace.

## Production deployment context

- The portal at `/home/ubuntu/personal-ai-portal` on SSH host `vps` now has Obsidian Sync enabled. Use `docker compose -f compose.yml -f compose.obsidian.yml` for portal deployments and rollbacks; using only the base file removes the notes mount.
- Keep `personal-ai-portal_obsidian-config` private and never mount it into the portal. The notes volume `personal-ai-portal_obsidian-vault` is read-only in the portal; only the official sync sidecar may write it, in `mirror-remote` mode.
- `/notes/` replaces the retired `/read/` and `/lab/` UI. Preserve the existing `/v1` and `/quant/` routes and all persistent volumes.

The collaboration module is a separate private-network service. Portal production
also enables Claude and rooms; preserve `compose.claude.yml` and
`compose.rooms.yml` in addition to the base and Obsidian files. Never commit
room databases, Git credentials, control tokens or private repository fixtures.
