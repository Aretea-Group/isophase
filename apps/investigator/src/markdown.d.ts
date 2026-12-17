/** `import text from "./x.md" with { type: "text" }` — Bun inlines the file as a string (PRD-13 F1). */
declare module "*.md" {
  const text: string;
  export default text;
}
