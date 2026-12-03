# Development Workflow

## Roles

### Astra / Codex

- Understand the repository and architecture
- Plan features and boundaries
- Implement larger cross-cutting changes when appropriate
- Review changes
- Maintain architectural consistency

### Claude Code

- Local CLI implementation
- Refactoring and focused feature work
- Running local tests and fixing implementation issues

### Cursor

- Primary IDE
- Local inspection, editing and debugging

### Product owner

- Defines priorities
- Supplies business decisions
- Tests the running application
- Approves behavior before release

## Branching

Use focused branches for meaningful changes. Keep `main` stable.

Suggested naming:

```text
feature/products
feature/orders
feature/customer-checkout
fix/order-status
refactor/auth
```

## Commit style

Use concise conventional-style messages:

```text
feat: add product domain
fix: prevent duplicate order submission
refactor: isolate payment adapters
docs: update architecture
chore: configure tooling
```

## Rules

- Never commit secrets.
- Never put provider-specific code into domain entities when an adapter can isolate it.
- Never duplicate order or pricing logic between applications.
- Prefer typed interfaces and explicit state transitions.
- Add tests around business-critical behavior.
- Every migration that creates a table, view or sequence in `public` grants or revokes the Data API roles (`anon`, `authenticated`, `service_role`) explicitly; Supabase no longer grants them by default from 2026-10-30. See docs/DATA_API_GRANTS.md; `pnpm check:grants` checks it.
- Keep pull requests small enough to review.
