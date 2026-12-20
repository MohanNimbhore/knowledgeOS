import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { getMigrationsDir, listMigrationFiles } from "./run-migrations.js";
import { dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const expectedMigrationsDir = __dirname;

describe("run-migrations", () => {
  describe("getMigrationsDir", () => {
    it("resolves to the migrations directory via import.meta.url", () => {
      assert.strictEqual(getMigrationsDir(), expectedMigrationsDir);
    });

    it("returns an absolute path", () => {
      const dir = getMigrationsDir();
      assert.match(dir, /^(?:\/[A-Za-z]:|[A-Za-z]:[\\\/]|\/)/);
    });

    it("contains run-migrations.js itself", () => {
      assert.match(getMigrationsDir(), /migrations$/);
    });
  });

  describe("listMigrationFiles", () => {
    it("returns only .sql files", () => {
      const files = listMigrationFiles();
      for (const file of files) {
        assert.match(file, /\.sql$/, `${file} should end with .sql`);
      }
    });

    it("excludes non-SQL files such as run-migrations.js", () => {
      const files = listMigrationFiles();
      assert.ok(
        !files.includes("run-migrations.js"),
        "run-migrations.js should not be included"
      );
    });

    it("returns files sorted lexicographically", () => {
      const files = listMigrationFiles();
      const sorted = [...files].sort();
      assert.deepStrictEqual(files, sorted, "files should be sorted");
    });

    it("includes all expected migration files in order", () => {
      const files = listMigrationFiles();
      const expected = [
        "001_initial_schema.sql",
        "002_users.sql",
        "003_organizations.sql",
        "004_organization_members.sql",
        "005_refresh_tokens.sql",
        "006_documents.sql",
        "007_document_chunks.sql",
        "008_conversations_messages.sql",
        "009_reconcile_schema.sql",
        "010_add_selected_organization_id_to_refresh_tokens.sql",
        "011_email_verification_tokens.sql",
        "012_add_message_sources.sql",
      ];
      assert.deepStrictEqual(files, expected);
    });
  });
});
