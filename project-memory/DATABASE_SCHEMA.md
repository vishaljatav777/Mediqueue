# Database Schema

> **Status:** Not yet designed or migrated.

## Design Constraints
- **Engine:** MySQL
- All queries must be parameterized.
- Token generation and queue mutations must execute inside database transactions to prevent race conditions or duplicate tokens.
- Audit history must be preserved for queue/token lifecycle events.

## Tables
- Pending initial schema design.

## Migration History
- None yet.
