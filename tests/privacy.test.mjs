import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("local commits and reflog identities use GitHub noreply addresses", (context) => {
  const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], {
    cwd: new URL("..", import.meta.url),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    git("rev-parse", "--git-dir");
  } catch {
    context.skip("Git history is unavailable in this checkout.");
    return;
  }

  const isNoreply = (email) => /^(?:[^@\s]+@users\.noreply\.github\.com|noreply@github\.com)$/i.test(email);
  const commits = git("cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objecttype)")
    .split(/\r?\n/).filter((row) => row.endsWith(" commit")).map((row) => row.split(" ")[0]);
  for (const id of commits) {
    const header = git("cat-file", "commit", id).split("\n\n")[0];
    const identities = [...header.matchAll(/^(?:author|committer) .+ <([^>]*)> /gm)];
    assert.equal(identities.length, 2, "A commit lacks its expected identity fields.");
    assert.ok(identities.every(([, email]) => isNoreply(email)), "A local commit contains a non-noreply address.");
  }
  const reflogEmails = git("reflog", "show", "--all", "--format=%ge").trim().split(/\r?\n/).filter(Boolean);
  assert.ok(reflogEmails.every(isNoreply), "A local reflog contains a non-noreply address.");
});
