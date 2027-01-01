// What Configuración and Actividad look like in common: colours, header, tabs, buttons and footer.
export function pageStyle(logoUrl: string): string {
  return `    :root {
      color-scheme: light dark;
      --win: light-dark(#ffffff, #1b1c20); --line: light-dark(#e3e4e7, #2e3036); --edge: light-dark(#a9acb2, #50535b);
      --field: light-dark(#eff0f2, #2b2d32); --hover: light-dark(#e4e6e9, #36383f);
      --ink: light-dark(#17181b, #f1f2f4); --soft: light-dark(#5c6067, #a3a7af);
      --on: light-dark(#24262b, #e4e6eb); --on-ink: light-dark(#ffffff, #17181b);
      --cat: #fc6121; --go: #c2410c; --ok: light-dark(#15803d, #5ad08a); --warn: light-dark(#8f5300, #f2b84b); --bad: light-dark(#b91c1c, #ff8c8c);
    }
    * { box-sizing: border-box; min-width: 0; }
    /* Buttons and rows set their own display; hidden must still hide them. */
    [hidden] { display: none !important; }
    html, body { height: 100%; }
    body { margin: 0; display: flex; flex-direction: column; overflow: hidden; background: var(--win); color: var(--ink); font: 14px/1.4 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; cursor: default; user-select: none; }
    button, input, select { font: inherit; color: inherit; }
    button { cursor: pointer; }
    :focus-visible { outline: 2px solid var(--cat); outline-offset: 2px; }
    svg { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }

    /* The window has no title bar of its own: the header moves it, and Windows draws its buttons at the right. */
    header { display: flex; align-items: center; gap: 10px; height: 50px; flex: none; padding: 0 18px; padding-right: calc(100vw - env(titlebar-area-width, 100vw) + 18px); -webkit-app-region: drag; }
    header button { -webkit-app-region: no-drag; }
    .cat { width: 32px; height: 32px; flex: none; margin: 0 -2px 0 -4px; background: var(--cat); -webkit-mask: url("${logoUrl}") center / contain no-repeat; mask: url("${logoUrl}") center / contain no-repeat; }
    h1 { margin: 0; font-size: 15px; font-weight: 600; }
    header .version { color: var(--soft); }
    .state { display: flex; align-items: center; gap: 7px; margin-left: auto; color: var(--soft); font-size: 13px; }
    .state span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--warn); }
    .dot.ok { background: var(--ok); }
    #updateButton { margin-left: auto; }

    nav { display: flex; gap: 3px; flex: none; margin: 2px 18px 0; padding: 3px; border-radius: 10px; background: var(--field); }
    nav button { flex: 1; height: 32px; display: flex; align-items: center; justify-content: center; gap: 7px; border: 0; border-radius: 8px; background: none; color: var(--soft); font-weight: 600; }
    nav button:not([aria-selected="true"]):hover { color: var(--ink); }
    nav button[aria-selected="true"] { background: var(--on); color: var(--on-ink); }
    nav small { font-size: 12px; opacity: 0.7; }
    nav i { width: 7px; height: 7px; border-radius: 50%; background: var(--cat); }

    .button { height: 34px; flex: none; border: 0; border-radius: 8px; background: var(--field); padding: 0 13px; font-weight: 600; white-space: nowrap; }
    .button:hover:not(:disabled) { background: var(--hover); }
    .button.go { background: var(--go); color: #ffffff; }
    .button.go:hover:not(:disabled) { background: #a63709; }
    .button.quiet { background: none; color: var(--soft); padding: 0 8px; }
    .button.quiet:hover:not(:disabled) { background: var(--field); color: var(--ink); }
    .button.icon { width: 34px; padding: 0; display: grid; place-items: center; background: none; }
    button:disabled { opacity: 0.5; cursor: default; }

    footer { display: flex; align-items: center; gap: 8px; flex: none; min-height: 50px; border-top: 1px solid var(--line); padding: 8px 18px; }
    footer span { flex: 1; color: var(--ok); }
    footer.is-info span { color: var(--ink); }
    footer.is-error span { color: var(--bad); }`;
}
