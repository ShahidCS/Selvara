# Sign-in, request-to-join and invitation redesign, 23 to 24 December 2026

The design exploration behind the sign-in page redesign recorded in [`CHANGELOG.md`](../../../CHANGELOG.md) and in CONTROLS AUTH-30 and AUTH-31 ([`docs/security/CONTROLS.md`](../../security/CONTROLS.md)): the directions the owner was shown, the comments made and the decision taken. The work shipped in pull requests #317 and #319.

## Provenance

- **Source:** a private design canvas titled "Selvara sign-in, join and invitation redesign", created on 23 December 2026 and last changed on 24 December 2026. It was never shared.
- **Archived:** 24 December 2026, so that the canvas could be deleted. This folder is the record from that point.
- **Data:** every board is a coded mock-up. All names, companies, addresses and figures are synthetic; bracketed text such as `[RELEASE TITLE]` and `[INVITATION EXPIRY]` is a placeholder.

## Contents

Nine boards in three rows, as the canvas laid them out.

| Board | Standalone page | Screenshot | Canvas source | Default screen |
|---|---|---|---|---|
| A. Assurance split: sign in | [`prototypes/Main.html`](prototypes/Main.html) | [`screenshots/Main.png`](screenshots/Main.png) | [`canvas/Main.dc.html`](canvas/Main.dc.html) | `email` |
| B. Product preview split: sign in | [`prototypes/B-Preview.html`](prototypes/B-Preview.html) | [`screenshots/B-Preview.png`](screenshots/B-Preview.png) | [`canvas/B-Preview.dc.html`](canvas/B-Preview.dc.html) | `email` |
| C. Minimal, no card: sign in | [`prototypes/C-Minimal.html`](prototypes/C-Minimal.html) | [`screenshots/C-Minimal.png`](screenshots/C-Minimal.png) | [`canvas/C-Minimal.dc.html`](canvas/C-Minimal.dc.html) | `email` |
| A. Assurance split: invitation | [`prototypes/A-Invite.html`](prototypes/A-Invite.html) | [`screenshots/A-Invite.png`](screenshots/A-Invite.png) | [`canvas/A-Invite.dc.html`](canvas/A-Invite.dc.html) | `invite` |
| B. Product preview split: invitation | [`prototypes/B-Invite.html`](prototypes/B-Invite.html) | [`screenshots/B-Invite.png`](screenshots/B-Invite.png) | [`canvas/B-Invite.dc.html`](canvas/B-Invite.dc.html) | `invite` |
| C. Minimal, no card: invitation | [`prototypes/C-Invite.html`](prototypes/C-Invite.html) | [`screenshots/C-Invite.png`](screenshots/C-Invite.png) | [`canvas/C-Invite.dc.html`](canvas/C-Invite.dc.html) | `invite` |
| C2. Minimal with side preview | [`prototypes/C2-SidePreview.html`](prototypes/C2-SidePreview.html) | [`screenshots/C2-SidePreview.png`](screenshots/C2-SidePreview.png) | [`canvas/C2-SidePreview.dc.html`](canvas/C2-SidePreview.dc.html) | `email` |
| C3. Minimal with highlights band | [`prototypes/C3-Band.html`](prototypes/C3-Band.html) | [`screenshots/C3-Band.png`](screenshots/C3-Band.png) | [`canvas/C3-Band.dc.html`](canvas/C3-Band.dc.html) | `email` |
| C4. Minimal with product tour | [`prototypes/C4-Tour.html`](prototypes/C4-Tour.html) | [`screenshots/C4-Tour.png`](screenshots/C4-Tour.png) | [`canvas/C4-Tour.dc.html`](canvas/C4-Tour.dc.html) | `email` |

- `prototypes/`: each board as a standalone page showing its default screen in the light theme. Markup and styles are unchanged; the canvas runtime wrapper, the click handlers and the screens not shown are removed, so buttons do nothing. They load the Geist typeface from Google Fonts and fall back to the system font offline.
- `screenshots/`: a rendering of each standalone page at the board's size.
- `canvas/`: the nine board files and `canvas.json` byte for byte as stored on the canvas. Each board holds all 20 screens of its flow (sign in, password, single sign-on, second step, request to join, invitation, reset and the edge states) and a light, dark or automatic theme. They need the design canvas runtime to run; to restore them, create a new design canvas and add these files under `project/`.
- `SHA256SUMS`: a SHA-256 digest of every file here. Each canvas file was checked against the digest the canvas recorded for it before it was written. Verify from this folder with `sha256sum -c SHA256SUMS`.

## The directions

1. **Sign in: three directions.** A, an assurance split (the form beside a dark panel of control facts). B, a product preview split (the form in a card beside illustrative posture figures). C, minimal with no card (the form on the page).
2. **Invitation: context-led.** The same three directions on the invitation screen, each showing who invited the person, to which company and as what, and what happens next.
3. **Option C, three further variations.** C2 with a product preview beside the form, C3 with a band of four product highlights under it, C4 with a four-tab product tour.

## The owner's comments

| On | Comment | What was done |
|---|---|---|
| C, sign in (bottom right corner) | The colours there made the links too hard to read. | The brand motif was moved clear of the footer, and the footer given a solid background. |
| C4, the footer's security line | Remove it from the login page, and use the same for all three kinds: login, invitation and sign-up. | The line "Two-step verification on every account…" with the ISO/IEC 27001 and SOC 2 placeholder was removed from C4 on every flow, then from every C board. |
| C4, the footer's legal links | Move them next to the What's new line in the bottom right corner, remove Security contact, and do the same on C2. | Done on C4 and C2. |
| All boards | Where the background is a solid colour, add some visuals. | A dot grid and rings from the brand mark on the panels and pages. |
| The C boards | Add illustrations. | Three illustrations drawn from the tokens: sign in, invitation, request to join. |

## The decision

The owner chose **C2 and C4**, shown at random per visit and kept for the tab until sign-in completes, with email-first sign-in, sign-in links by email (off by default, never for Company Admins or platform staff) and the invitation's details shown before authentication. The shipped page differs from these boards where the owner decided so afterwards or where the product's rules required it:

- no footer links and no "What's new" until their content is supplied (`front-end/src/features/auth/authContent.ts`): a placeholder is never shipped;
- the invited email address is never shown or pre-filled, so typing it stays part of accepting an invitation (the boards show it locked);
- the header's Trust Center and Help links are not shipped;
- the sign-in pages always follow the device's light or dark setting.

## What is not here

- The canvas's comment threads themselves (three threads, each with the owner's comment and one reply): their content is summarised in the table above.
- The canvas's version history. Only the last version is kept.
- Options A, B, C and C3 were not built.
