// The package declares types only next to its UMD build; both builds expose the same API.
declare module "jsonc-parser" {
  export * from "jsonc-parser/lib/umd/main.js";
}
