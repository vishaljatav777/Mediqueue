# Next Steps

1. **Align on Domain Requirements & Project Layout:** Confirm directory structure (e.g., `server/` + `client/`), user roles, and core queue/token workflows.
2. **Scaffold Backend & Frontend:** Initialize Node.js/Express/Socket.IO backend and React/Vite/Tailwind CSS frontend with environment configuration and linting/test runners.
3. **Design & Migrate MySQL Schema:** Define normalized tables for users/staff, queues/departments, tokens, and audit logs with indexes and constraints.
4. **Implement Auth & RBAC:** Build JWT authentication and role-based middleware for staff endpoints.
5. **Implement Transactional Queue & Token Services:** Build validated REST endpoints and MySQL transactions for token issuance and queue state transitions.
6. **Integrate PII-Safe Socket.IO:** Broadcast live queue updates while stripping patient phone numbers and sensitive PII from public channels.
7. **Build Frontend Views:** Implement patient/display queue views and protected staff management dashboards.
8. **Testing & Security Verification:** Add automated tests covering transactions, RBAC, input validation, and Socket.IO PII sanitization.
