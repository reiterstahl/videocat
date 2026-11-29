import { changelog, changelogProducts, type ChangelogEntry } from "./changelog";

type Language = "es" | "en";

const text = {
  title: { es: "Novedades de VideoCAT", en: "What's new in VideoCAT" },
  intro: {
    es: "Lo nuevo de cada versión del servidor y la web (el stack de Docker), la app para Android y el Companion de Windows, de la más reciente a la más antigua. Es la misma lista que muestra la web en **Novedades**. Cómo actualizar, las migraciones y los ajustes nuevos están en [OPERATIONS.md](OPERATIONS.md). English: [CHANGELOG.md](CHANGELOG.md).",
    en: "What each release of the server and web (the Docker stack), the Android app and the Windows Companion brings, newest first. It is the same list the web shows under **What's new**. How to upgrade, migrations and new settings are in [OPERATIONS.md](OPERATIONS.md). Español: [CHANGELOG.es.md](CHANGELOG.es.md)."
  },
  prerelease: { es: "versión de prueba", en: "test release" },
  older: {
    es: "Las versiones anteriores a la 0.2.40 del stack están descritas en [OPERATIONS.md](OPERATIONS.md).",
    en: "Stack releases before 0.2.40 are described in [OPERATIONS.md](OPERATIONS.md)."
  }
};

function heading(entry: ChangelogEntry, language: Language): string {
  const product = changelogProducts[entry.product][language];
  const test = entry.prerelease ? ` (${text.prerelease[language]})` : "";
  return `## ${product} ${entry.version}${test} · ${entry.date}`;
}

/** The changelog as Markdown, generated: CHANGELOG.md / CHANGELOG.es.md must equal this. */
export function changelogMarkdown(language: Language, entries: ChangelogEntry[] = changelog): string {
  const sections = entries.map((entry) => [heading(entry, language), "", ...entry.items.map((item) => `- ${item[language]}`)].join("\n"));
  return [`# ${text.title[language]}`, "", text.intro[language], "", ...sections.flatMap((section) => [section, ""]), text.older[language], ""].join("\n");
}
