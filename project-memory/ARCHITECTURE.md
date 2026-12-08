# Architecture

> **Status:** Greenfield workspace. Architecture below reflects the baseline stack and security constraints; concrete module paths will be documented as code is implemented.

## Frontend Architecture (Planned)
- **Framework:** React + Vite
- **Styling:** Tailwind CSS
- **Communication:** REST API client for commands/queries + Socket.IO client for live queue updates

## Backend Architecture (Planned)
- **Runtime & Framework:** Node.js + Express
- **Structure:** Layered separation between routes, input validation middleware, auth/RBAC middleware, controllers, services, and MySQL data access
- **Error Handling:** Centralized Express error middleware

## Database Architecture (Planned)
- **Engine:** MySQL
- **Access:** Parameterized SQL queries
- **Integrity:** Explicit database transactions for token generation and queue state mutations; audit trail preservation

## Authentication Flow (Planned)
- Staff authentication via JWT
- Role-based authorization enforced on all protected backend routes

## Socket.IO Architecture (Planned)
- Real-time queue state broadcasts to public displays/clients
- Strict payload sanitization: patient phone numbers and sensitive PII must never be emitted on public Socket.IO events

## Data Flow Between Modules (Planned)
`Client -> Express Route (Validation + JWT/RBAC) -> Controller -> Service (Transaction) -> MySQL -> Socket.IO Broadcast (Sanitized)`
