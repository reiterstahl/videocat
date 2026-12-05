# Google Play listing

What `.github/workflows/play.yml` (command `listing`, `.github/scripts/play.sh`) uploads to the
store listing of `app.videocat.android`, per language (`es-419`, `en-US`):

- `listings/<language>/title.txt` (30 characters at most), `short-description.txt` (80) and
  `full-description.txt` (4000; Play accepts `<b>`, `<i>` and line breaks).
- `details.json`: default language, public contact email and website.
- `images/icon.png` (512 × 512): the launcher icon as the home screen shows it.
- `images/<language>/feature.png` (1024 × 500) and `phone-N.png` (1080 × 1920, at most 8; Play refuses
  screens taller than 2:1).

The screenshots come from the demo catalog, inside the app, in the dark theme:
`E2E_SEED=1 npx playwright test -c e2e/playwright.store.config.ts` (against a disposable Postgres, as the
other e2e tests) writes `images/<language>/phone-N.png`. Write texts that keep to the limits in
WEBSITE_BRIEF.md («Límites y afirmaciones que deben evitarse»).

## Release notes

`release-notes/<language>.txt` (500 characters at most): what a new version brings, shown in Play.
`release-android.yml` with *play* uploads the AAB to the internal testing track with these notes
(`play.sh internal`), so update them with every version.
