# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[private vulnerability reporting](https://github.com/CosmicSpectrum/TaskFlow-Monday/security/advisories/new)
(the **Security** tab of this repository, then **Report a vulnerability**).
Do not open a public issue for security problems.

## Security posture

- **Secrets:** never committed. Configuration lives in a gitignored `.env`; only `.env.example`
  (no real values) is in the repo. API keys are read only by the `api` and `worker` services.
  CI runs a gitleaks secret scan and uses no secrets.
- **Dependencies:** committed `pnpm-lock.yaml` with frozen installs in CI, Dependabot updates
  (npm, Docker, GitHub Actions), `pnpm audit` failing on high severity, a 1-day minimum release
  age for new package versions, and dependency build scripts allowed only from an explicit list.
  GitHub Actions are pinned to commit SHAs with read-only default permissions.
- **LLM risks:** user and changelog text is treated as delimited data, never as instructions.
  Models return structured output only (validated with zod) and have no side-effect tools.
  Nothing an LLM drafts goes live without human approval in the review queue.
- **XSS:** all rendered Markdown is sanitized (`rehype-sanitize`).
