// The plugin uses window timers (Obsidian's rule for pop-out windows); under Node there is no window.
(globalThis as { window?: unknown }).window ??= globalThis;
