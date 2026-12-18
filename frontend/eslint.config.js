module.exports = {
  root: true,
  ignores: ["!**/*"],
  plugins: {
    "@typescript-eslint/eslint-plugin": {},
    "@typescript-eslint/parser": {},
  },
  rules: {
    "@typescript-eslint/no-explicit-any": "warn",
    "@typescript-eslint/no-unused-vars": ["warn", { "argsIgnorePattern": "^_" }],
  },
};
