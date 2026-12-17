// Tailwind v4 keeps its defaults (border style, shadow, outline …) in `@property` rules, and the browser ignores
// `@property` inside a shadow root: borders, accent bars and the card's shadow silently disappear there. This turns
// those rules into ordinary declarations, in the lowest cascade layer so that every utility class still wins.
export function shadowDefaults(css: string): string {
  const defaults: string[] = [];
  for (const [, name, body] of css.matchAll(/@property\s+(--[\w-]+)\s*\{([^}]*)\}/g)) {
    const value = /initial-value\s*:\s*([^;}]+)/.exec(body ?? '')?.[1]?.trim();
    if (name !== undefined && value !== undefined && value !== '') defaults.push(`${name}:${value}`);
  }
  return `@layer properties{*,::before,::after{${defaults.join(';')}}}`;
}
