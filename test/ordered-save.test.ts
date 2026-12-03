import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveSession } from "../src/app/session.ts";

test("concurrent saves cannot let an older rename overwrite a later paid-job snapshot", { timeout: 3000 }, async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "ordered-save-"));
  const rename = fs.rename;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const firstRename = new Promise<void>((r) => { entered = r; });
  let renames = 0;
  mock.method(fs, "rename", async (...args: Parameters<typeof rename>) => {
    if (++renames === 1) { entered(); await gate; }
    return rename(...args);
  });
  syncBuiltinESMExports();
  try {
    const file = join(dir, "session.json");
    const value = { name: "test", image: "start.png", createdAt: "now", takes: [], starred: null, plan: null };
    const previous = process.env.MISCHIEF_RUNS_DIR;
    process.env.MISCHIEF_RUNS_DIR = dir;
    await fs.mkdir(join(dir, "test"));
    t.after(() => { if (previous === undefined) delete process.env.MISCHIEF_RUNS_DIR; else process.env.MISCHIEF_RUNS_DIR = previous; });
    const save = () => saveSession(value);
    const change = () => Object.assign(value, { image: "second.png" });
    const first = save(); await firstRename;
    change(); const second = save();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(renames, 1, "later save must wait for the earlier rename");
    release(); await Promise.all([first, second]);
    assert.equal(JSON.parse(await fs.readFile(join(dir, "test/session.json"), "utf8")).image, "second.png");
  } finally {
    release(); mock.restoreAll(); syncBuiltinESMExports();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
