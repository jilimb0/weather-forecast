# Security Policy

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub/GitLab issues.**

Instead, please report them privately via:
- **GitHub Security Advisories:** Use the repository's *Security -> Advisories -> Report a vulnerability* tab.
- **Direct Contact:** Open a confidential issue (GitLab) or contact the repository maintainer directly.

### Response SLA
- **Acknowledgment:** Within **72 hours**.
- **Triage & Remediation Plan:** Provided once reproduced; critical/high issues are patched before public disclosure.

## Security Baselines
- No secrets, API keys, or unredacted PII in commits or application logs.
- All external inputs validated at perimeter boundaries; parameterized queries only.
- Dependencies monitored via automated security advisories (`renovate.json` / `dependabot.yml`).
