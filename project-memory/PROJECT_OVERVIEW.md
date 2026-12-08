# Project Overview

## Project Objective
Build and maintain **MediQueue**, a reliable, maintainable, production-oriented healthcare queue and token management application.

## Technology Stack
- **Frontend:** React, Vite, Tailwind CSS
- **Backend:** Node.js, Express, REST API
- **Real-Time:** Socket.IO
- **Database:** MySQL

## Core Modules (Planned)
- Patient queue and token generation (transactional)
- Staff authentication and role-based access control (JWT + RBAC)
- Real-time queue status updates (Socket.IO, PII-safe)
- Audit history for queue and healthcare operations

## Business & Security Requirements
- Never expose patient phone numbers or PII through public Socket.IO events.
- Protect staff routes with JWT authentication and backend RBAC (never trust frontend authorization).
- Validate all backend inputs and use parameterized SQL queries.
- Use database transactions for token generation and queue mutations.
- Preserve audit history and avoid logging patient personal information.
- Never store secrets in source files; use environment variables.

## Main Architectural Principles
- Clean separation of concerns (routes, controllers, services, data access)
- Centralized error handling and structured logging
- Minimal, modular, maintainable components and utilities
- Automated testing for critical paths and security invariants
