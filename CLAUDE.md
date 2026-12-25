# Working notes

## Security comes first

Weigh security before features, in code, notes and plans.

- No secrets in git: service keys, passwords, tokens, player data or database exports. Only publishable (anon) keys may ship to the browser.
- Never trust the client. The server or database decides who the caller is and what they may change, including admin flags, money, items and prices.
- Every new table gets row level security. Every server function checks the signed-in caller and that they own what they touch.
- Servers and tools stay private on Tailscale: no open ports, no public endpoints beyond the hosted game sites.
- Changes to a live database or a live site need the owner's yes first.
- Before calling a change done, say what it exposes. Report any hole found, even outside the task.
