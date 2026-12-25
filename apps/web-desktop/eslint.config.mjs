// Extends the repo config; this package is plain Node/Electron JavaScript.
import root from "../../eslint.config.mjs";

export default [
  ...root,
  {
    files: ["**/*.js", "**/*.cjs", "**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", URL: "readonly", fetch: "readonly", AbortSignal: "readonly", console: "readonly", require: "readonly", setTimeout: "readonly",
        clearTimeout: "readonly", setInterval: "readonly", clearInterval: "readonly", Buffer: "readonly", Response: "readonly", Headers: "readonly" },
    },
  },
  { files: ["**/*.cjs"], rules: { "@typescript-eslint/no-require-imports": "off" } },
  { ignores: ["connect.html"] },
];
