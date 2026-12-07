# VideoCAT Agent Notes

## GitHub Publishing

- The active GitHub CLI identity for this workspace is `reiterstahl`.
- Before treating GitHub publishing as blocked, run `gh auth status` from the current user session.
- Do not store, print, or commit GitHub tokens.
- When the repository owner explicitly asks to push `main`, commit the confirmed VideoCAT scope directly to `main` and push it over HTTPS.

## UI Conventions

- **No coloured accent lines on one edge of a rounded element.** Never mark a panel, card, dialog block, button or badge with a coloured `border-top`, `border-left` (or any single edge), nor with a tinted outline whose colour is the accent: on rounded corners the line curves and looks broken.
- **To mark a kind or a state, use a straight vertical line on the left**, the house style already used by catalog rows:
  - square elements (table rows, flat blocks): `box-shadow: inset 4px 0 0 <color>` or a plain `border-left`;
  - rounded elements: add the class `vc-accent-bar` and set `--vc-accent-bar-color` (a 4 px straight line inset from the corners, defined in `apps/web/src/views.css`).
- Colour can still live in icons, text, small tags and progress bars; outlines stay neutral (`var(--vc-border)`).

## Releases

- Every release of the stack, the Android app or the Companion adds its entry at the top of `apps/web/src/changelog.ts`, in Spanish and English, written for the people who use VideoCAT (what they get, not how it was built), then runs `npm run changelog` to write `CHANGELOG.md` and `CHANGELOG.es.md`. Operator notes (migrations, settings, how to upgrade) go to `OPERATIONS.md`.
- The website's **With your AI** button (`AI_GUIDE_URL` in videocat-web `src/i18n/content.ts`) points at `DEPLOY_WITH_AI.md` at a fixed commit, and the guide downloads the compose file and scripts from that same commit. After every stack release, and after any change to the guide, the compose file or the backup scripts, point it at the new commit on `main` and check that `DEPLOY_WITH_AI.md`, `docker-compose.hub.yml`, `.env.example` and `scripts/{backup,verify-backup,restore}.sh` exist at that commit.
