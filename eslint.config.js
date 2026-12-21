import js from "@eslint/js";
import hooks from "eslint-plugin-react-hooks";
import ts from "typescript-eslint";
export default ts.config(
  {
    ignores: [
      "dist/**",
      "src-tauri/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  js.configs.recommended,
  ts.configs.recommended,
  { files: ["**/*.tsx"], ...hooks.configs.flat.recommended },
  {
    files: ["src/**/*.ts*"],
    ignores: ["src/native/**", "**/*.test.tsx"],
    rules: {
      "no-restricted-imports": ["error", { patterns: ["@tauri-apps/*"] }],
    },
  },
);
