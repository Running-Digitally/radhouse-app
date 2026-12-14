# A terminal that works alongside Chat

**Proposal.** Give Terminal its own mobile screen using
[xterm.js](https://github.com/xtermjs/xterm.js) with its fit addon.
Keep the shell, permissions and lifetime under Radhouse's control.
Opening the app should never start a shell.

Consider someone comparing cabin prices with their agent. They check a file
in Terminal, select the two rows that matter, inspect the excerpt and ask
about the difference in Chat. When they return to Terminal, they should
see the same session or a clear explanation of why it ended.

## Where the app is today

[Connected](../src/screens/Connected.tsx) checks the terminal feature and
mounts [LiveViewer](../src/components/LiveViewer.tsx) for the web route.
The web workspace already has a real terminal. Navigating away can unmount
its viewer. The web tab and native workspace have separate identifiers,
and the [native chat client](../src/auth/client.ts) does not include
`terminal_context` in a send. The [preview](../src/screens/Terminal.tsx)
only shows sample data.

## Choosing the renderer

| Project | Fit for Radhouse |
| --- | --- |
| [xterm.js](https://github.com/xtermjs/xterm.js) | One renderer for both platforms. The web workspace already [pins xterm.js 6.0.0 and addon-fit 0.11.0](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/src/radhouse/chat/static/vendor/xterm/versions.json). Reuse the keyboard, resizing and Unicode test cases. |
| [SwiftTerm](https://github.com/migueldeicaza/SwiftTerm) | A UIKit terminal is worth testing if WebKit struggles with text selection, input methods or accessibility. Android would need a separate implementation. |
| [Termux terminal view](https://github.com/termux/termux-app/tree/master/terminal-view) | Android-native option with its own emulator and view integration. It would leave us maintaining two input and rendering paths. |
| [libghostty](https://github.com/ghostty-org/ghostty#readme) | A portable terminal core. We would still own the mobile renderer, selection, accessibility, keyboard integration and bindings. |

Start with the existing renderer. Revisit native alternatives if tests on
real phones reveal problems with input composition or screen readers.

## First implementation

1. **Give the keyboard room.** Show the workspace host, connection state
   and a distinct **Close terminal** action. Put Esc, Tab, one-shot Ctrl
   and arrows above the keyboard. Refit the grid after rotation, font
   changes or keyboard movement. Preview multiline paste before sending.
2. **Keep one session while switching screens.** Host a bundled, local
   renderer with no network access, navigation, server cookies, clipboard
   integration or native command execution. Follow the
   [xterm.js security guidance](https://xtermjs.org/docs/guides/security/).
   Limit bridge messages to validated input, output, dimensions and
   explicit selection requests. Run authenticated requests through the
   native session client using its existing workspace tab and CSRF handling.
3. **Make interruption safe.** Use the existing
   [owner terminal API](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/src/radhouse/chat/owner_terminal.py).
   Keep the terminal ID, generation, attachment epoch, output cursor and
   input sequence together. Serialize writes. Wait for the matching
   `written` acknowledgement. If delivery is uncertain, stop input, warn
   the user and never replay those keystrokes. Suspend polling and hide
   content in the background. Check status and identity before resuming.
   Dispose of the renderer, pending work and scrollback on a server or
   account change. Distinguish leaving the screen from ending the shell.
4. **Share only what the owner reviews.** Follow the
   [web client's excerpt rules](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/src/radhouse/chat/static/owner-terminal.js).
   Offer a selection or recent output, at most 20 lines and 8,192 UTF-8
   bytes. Preserve wrapped lines, flag truncation, request server scrubbing
   and preview the result. Allow removal from the native draft. Bind that
   exact excerpt to one outgoing message and discard it on a session change.

## Evidence and release checks

The [web browser test](https://github.com/Running-Digitally/radhouse/blob/fe6ce48/tests/owner-terminal-browser.mjs)
passed using the real renderer and simulated requests, including Unicode,
hide and reload, excerpt limits, missing input acknowledgements and close.
An offline browser prototype also exercised arrow keys, resizing, excerpt
review and removal. At 390 × 740 CSS pixels the grid was 44 × 32 cells.
Reducing the viewport to 390 × 412 left 44 × 14. At 740 × 310 it fit 86 × 8.

These checks cover browser behavior. Before release, exercise iOS and Android
software and hardware keyboards, composing input, VoiceOver and TalkBack,
large text, rotation, interrupted writes, expired sessions, server changes
and cancellation of a draft. Test against a disposable, authorized workspace
with the terminal feature both enabled and disabled.
