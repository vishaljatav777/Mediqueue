# Known Issues

- No bugs or technical debt recorded yet (greenfield workspace).
- **Standing Security Guardrails to Enforce During Implementation:**
  - Ensure public Socket.IO events never emit patient phone numbers or PII.
  - Ensure all token generation and queue state changes run inside MySQL transactions.
  - Ensure staff endpoints enforce JWT + RBAC on the backend.
