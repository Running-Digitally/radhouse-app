# Connect to the same conversation

The [Radhouse tour](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/site/public/index.html)
gives us a useful acceptance scenario. Ember compares two cabin quotes. The
owner takes private control to sign in, explicitly allows Ember to see the
member price, then picks up the revised comparison on a phone. When a promise
to check with Maya comes up, the owner decides whether to track it.

The first mobile success is **recognizing the agent and finding the revised
price in the same thread**. A successful login alone cannot demonstrate this.
The phone needs the Radhouse address. Model connections, provider credentials
and local model endpoints belong to the existing workspace.

The [product principles](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/PRINCIPLES.md),
[connected chat audit](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/docs/research/2026-11-02-connected-chat-audit.md),
[agent identity design](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/docs/design/agent-identity.md)
and [boundary experience](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/docs/boundary-experience.md)
inform these choices. Show the host before asking for credentials. Show the
agent's name when available. Explain which unsent work will be lost before
switching servers. Offer a way back if the saved server is unreachable.

## Connection contract

1. Accept one HTTPS origin, with an optional explicit port. ASCII DNS names
   and standard IPv4 work. Paths, embedded credentials, query strings,
   fragments and IPv6 literals are outside this version. Keep device TLS
   verification enabled. API requests never follow redirects.
2. For direct hosting, check anonymously. For Access, use the existing
   encrypted system-browser transfer first. Bind its application token to
   the specified team issuer, audience and expiry. The gateway verifies the
   token signature. Only a credential-free transfer poll can leave the
   selected origin through the native HTTP bridge.
3. Require JSON from both `GET /healthz` (200, `ready`, scope `web`) and
   `GET /auth/session` without a local cookie (401, `authentication_required`).
   A setup response sends the owner back to the web setup flow. These checks
   establish compatibility. The owner still needs to recognize the address.
4. Use the existing local login, exact Origin, session cookie and CSRF
   contract. Secure storage binds a session to the full origin, Access
   configuration and username. Check the account again on restore. Discard
   unbound legacy credentials. Never replay uncertain sends on reconnect.
5. Each activation gets a fresh tab ID used by native requests and the
   browser canvas. Clear app viewer data before activating another server.
   Host cookies can span ports, so test switches between ports on one host.
   A failed remote logout may leave a session active server-side. Removal
   leaves the separate system browser's sign-in alone.

## Test a server change

Use two isolated HTTPS workspaces with distinguishable agent names and
conversation histories. Give them accounts with the same username. Include
a run with both workspaces on one host and different ports.

1. Connect to the first workspace, verify the agent name and send a sample
   message. Restart the app. Check that the conversation is still there.
2. Start a draft, open Settings and cancel **Change server**. Ensure the
   draft and current connection remain available.
3. Confirm the change. Try an invalid certificate, a redirect, an unrelated
   site and an installation that still needs setup. Check that the app
   explains the next action without requesting a password.
4. Verify the second workspace. Check that it sees none of the first
   workspace's session cookies, Access credentials, pending messages,
   viewer state, notification preferences or drafts.
5. Sign out, sign in again and remove the saved server. Restart. Expect the
   address screen. Verify separately that the conversation is still on
   the server.

Repeat using an Access-protected test workspace and cancel the browser step
once. Run the automated cases in [the connection flow tests](../__tests__/connection-flow.test.tsx)
and [the server tests](../__tests__/servers.test.ts) with `npm run quality`.
