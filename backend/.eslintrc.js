module.exports = {
  root: true,
  env: {
    node: true,
    es2021: true,
  },
  extends: "eslint:recommended",
  parserOptions: {
    ecmaVersion: 2020,
    sourceType: "module",
  },
  rules: {
    "no-console": "warn",
    "no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    "no-undef": "error",
    "semi": ["error", "always"],
    "quotes": ["error", "single"],
  },
  ignorePatterns: ["dist/", "node_modules/", "test/"],
};
