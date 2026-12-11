# Security policy

Please report suspected vulnerabilities through [GitHub private vulnerability reporting](https://github.com/Bazza1982/hashi-workbench/security/advisories/new) when available. If that form is unavailable, ask the repository owner for a private reporting channel through their [GitHub profile](https://github.com/Bazza1982). Keep vulnerability details out of public issues and pull requests until disclosure is coordinated.

Include the Workbench version or commit, OS, deployment type, the affected feature, a safe reproduction in an environment you control, and the expected impact. Redact credentials, user content, private hostnames, and personal data.

Workbench is currently at `2.0.0-beta.1`. Include the exact build in your report. For a HASHI runtime vulnerability, use the [HASHI repository’s security page](https://github.com/Bazza1982/HASHI/security).

Keep Workbench local by default. When providing network access, restrict operator-only routes, including Self-Update, to authenticated operators. A same-origin check alone does not authenticate clients. See [Self-Update deployment notes](docs/SELF_UPDATE.md#update-state-status-api-and-activity-log).
