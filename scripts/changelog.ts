// Writes CHANGELOG.md (English) and CHANGELOG.es.md (Spanish) from apps/web/src/changelog.ts, the
// same list the web shows in «Novedades». Run `npm run changelog` after adding a release there.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changelogMarkdown } from "../apps/web/src/changelog-markdown.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
writeFileSync(`${root}CHANGELOG.md`, changelogMarkdown("en"));
writeFileSync(`${root}CHANGELOG.es.md`, changelogMarkdown("es"));
console.log("CHANGELOG.md and CHANGELOG.es.md written.");
