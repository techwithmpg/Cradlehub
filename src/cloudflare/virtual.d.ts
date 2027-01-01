declare module "virtual:cradlehub-public-files" {
  const files: string[];
  export default files;
}
declare module "*.wasm?module" {
  const wasm: WebAssembly.Module;
  export default wasm;
}
// Declared by hand: the full Workers types conflict with the DOM types used elsewhere.
declare module "cloudflare:workers" {
  export const env: Record<string, unknown>;
}
