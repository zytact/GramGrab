# Security policy

Report security vulnerabilities privately through [GitHub Private Vulnerability Reporting](https://github.com/zytact/GramGrab/security/advisories/new). Do not open a public GitHub issue for security reports.

GramGrab runs with access to logged-in Instagram and WhatsApp Web sessions, talks to a local CLI over a host IPC socket, and delivers signed browser extension updates. Public disclosure before a fix can expose active sessions or local socket clients, or compromise update integrity.

Include reproduction steps, the affected browser or CLI version, and the impact you observed. Do not attach live session cookies or account tokens.
