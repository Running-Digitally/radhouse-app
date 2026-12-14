# Terminal on your phone

Open the **Terminal** tab to check whether your Radhouse workspace already
has a shell for this session. Choose **Open terminal** to start one.
Commands run on the agent’s virtual machine with the permissions granted by
your server. The server must advertise the terminal feature and authorize
your account. The app preview only displays sample data.

## Working with Chat

1. Tap **Keyboard** or the terminal itself to type. Use Esc, Tab, the
   arrows and one-shot Ctrl above the keyboard. Pasting opens a review
   first. Line breaks and control characters can run commands immediately.
2. Select text or leave the selection empty for recent output. Choose
   **Share with chat**. The connected Radhouse server checks the excerpt for
   sensitive values. Inspect the result yourself since automatic masking
   can miss private details.
3. Choose **Add to draft**. The excerpt is visible in Chat. Remove it or
   write a question and tap **Send message**. An explicit retry keeps the
   same request ID, message, model choice and excerpt.
4. Return to Terminal to resume the same server session if it is still
   available. Choose **Close** and confirm to end the shell. Session
   lifetime and retained output depend on your server.

If an input acknowledgement is lost, the app pauses typing. Check the
output before you reconnect. Unconfirmed input will never be replayed by
the app. A server, account or app restart can require a fresh shell.

## Choosing the renderer

| Project | Fit for Radhouse |
| --- | --- |
| [xterm.js](https://github.com/xtermjs/xterm.js) | One renderer for both platforms. The web workspace already [pins xterm.js 6.0.0 and addon-fit 0.11.0](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/src/radhouse/chat/static/vendor/xterm/versions.json). Reuse the keyboard, resizing and Unicode test cases. |
| [SwiftTerm](https://github.com/migueldeicaza/SwiftTerm) | A UIKit terminal is worth testing if WebKit struggles with text selection, input methods or accessibility. Android would need a separate implementation. |
| [Termux terminal view](https://github.com/termux/termux-app/tree/master/terminal-view) | Android-native option with its own emulator and view integration. It would leave us maintaining two input and rendering paths. |
| [libghostty](https://github.com/ghostty-org/ghostty#readme) | A portable terminal core. We would still own the mobile renderer, selection, accessibility, keyboard integration and bindings. |

## How the connection works

- [TerminalScreen](../src/terminal/TerminalScreen.tsx) displays a bundled
  [local renderer](../src/terminal/renderer.ts) in a WebView. Its document
  has no network access. It receives terminal bytes as data, never as
  executable markup. The keyboard button focuses xterm inside a user
  gesture so that iOS can show its software keyboard.
- [TerminalSession](../src/terminal/session.ts) uses the authenticated
  [native client](../src/auth/client.ts) for the existing
  [Radhouse API](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/src/radhouse/chat/owner_terminal.py).
  It checks the terminal ID, generation and attachment epoch and requires
  an exact sequence acknowledgement before the next write. Leaving the
  screen stops polling and discards the local renderer. Returning checks
  status and reads retained output for the same native workspace tab.
- The [protocol](../src/terminal/protocol.ts) limits excerpts to 20 lines
  and 8,192 UTF-8 bytes. The app asks the server to scrub the excerpt and
  shows the response before attaching it. Text entered into the terminal
  is never automatically sent to the agent.
- The [vendor script](../scripts/vendor-terminal.mjs) accepts the local
  path of a trusted Radhouse checkout. It verifies the assets against
  that checkout’s manifest before updating the bundled files and licenses.
  Review any changes to the committed checksums before publishing.

## Testing

Run `npm run quality` for automated coverage of session changes, malformed
responses, acknowledgement loss, keyboard events, paste review and
the chat handoff. The iOS simulator journey used the release configuration,
a local HTTPS fixture and simulated shell responses. It verified typing,
Return, the Up arrow, resizing, reviewed excerpts, Chat delivery,
reattachment and close. The Android debug build was compiled for arm64.

For device testing use a disposable workspace. Check input composition,
hardware keyboards, screen readers, large text, rotation, backgrounding,
dropped network connections and server changes. Only test with synthetic
data that can safely appear in a conversation.
