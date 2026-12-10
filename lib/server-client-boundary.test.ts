import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A server page that calls a helper exported from a "use client" file compiles
 * and typechecks, then crashes when the page is opened ("Attempted to call x()
 * from the server but x is on the client"). Billing overview, Payments, the
 * automation editor and the plan edit page all broke this way. Helpers that
 * server code calls have to live in a plain module.
 */
const root = path.resolve(__dirname, "..");
const SKIP = new Set(["node_modules", ".next", ".git"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

const isClient = (src: string) => /^\s*(\/\/.*\n|\/\*[\s\S]*?\*\/\s*)*['"]use client['"]/.test(src);

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(root, spec.slice(2)) : spec.startsWith(".") ? path.join(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const suffix of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const p = base + suffix;
    if (existsSync(p) && statSync(p).isFile()) return path.normalize(p);
  }
  return null;
}

describe("server/client boundary", () => {
  it("no server file calls a function that lives in a \"use client\" file", () => {
    const files = ["app", "components", "lib", "services"].flatMap((d) => walk(path.join(root, d)));
    const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
    const client = new Set(files.filter((f) => isClient(sources.get(f)!)));
    const problems: string[] = [];

    for (const file of files) {
      if (client.has(file)) continue;
      const src = sources.get(file)!;
      for (const m of src.matchAll(/import\s+(?!type\b)(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
        const target = resolve(file, m[2]);
        if (!target || !client.has(target)) continue;
        const rest = src.replace(m[0], "");
        for (const raw of m[1].split(",")) {
          const name = raw.trim();
          if (!name || name.startsWith("type ")) continue;
          const local = name.split(/\s+as\s+/).pop()!;
          // Components (Capitalised) and hooks are fine to import; plain functions are not callable here.
          if (!/^[a-z]/.test(local) || /^use[A-Z]/.test(local)) continue;
          const called = new RegExp(`\\b${local}\\s*\\(|\\(\\s*${local}\\s*[,)]`).test(rest);
          if (called) problems.push(`${path.relative(root, file)} calls ${local}() from ${path.relative(root, target)}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
