import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preferExisting } from "../src/index.ts";

const base = () => mkdtempSync(join(tmpdir(), "circe-legacy-"));

describe("installs made before the rename", () => {
  test("a fresh install uses the new name", () => {
    const b = base();
    expect(preferExisting(b, "Circe", "Reploy")).toBe(join(b, "Circe"));
  });

  test("existing data stays where it is", () => {
    const b = base();
    mkdirSync(join(b, "Reploy"));
    expect(preferExisting(b, "Circe", "Reploy")).toBe(join(b, "Reploy"));
    writeFileSync(join(b, "reploy.db"), "");
    expect(preferExisting(b, "circe.db", "reploy.db")).toBe(join(b, "reploy.db"));
  });

  test("the new name wins once it exists", () => {
    const b = base();
    mkdirSync(join(b, "Reploy"));
    mkdirSync(join(b, "Circe"));
    expect(preferExisting(b, "Circe", "Reploy")).toBe(join(b, "Circe"));
  });
});
