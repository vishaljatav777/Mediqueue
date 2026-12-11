# Known Issues

- **Chrome Remote Debugging Disabled (`DevToolsActivePort` missing):** Automated `browser` subagent verification could not connect to Chrome (`ENOENT` on `C:\Users\visha\AppData\Local\Google\Chrome\User Data\DevToolsActivePort`). Enable remote debugging at `chrome://inspect/#remote-debugging` if automated browser checks are desired.
- **Standing Security Guardrails to Enforce During Implementation:**
  - Ensure public Socket.IO events never emit patient phone numbers or PII (`sanitizePublicToken` allowlist).
  - Ensure all token generation and queue state changes run inside MySQL transactions (`withTransaction`).
  - Ensure staff endpoints enforce JWT + RBAC (`authenticate`, `authorize`) on the backend.
