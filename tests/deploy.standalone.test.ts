import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("release dry run is read-only and rollback checks applied migrations", t => {
  const cwd = mkdtempSync(join(tmpdir(), "myhot-deploy-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  const save = () => {
    git("add", "database", "deploy", ".gitignore");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  mkdirSync(join(cwd, "database/migrations"), { recursive: true });
  for (const name of ["release", "rollback", "deployment"]) cpSync(`deploy/${name}.sh`, join(cwd, `deploy/${name}.sh`));
  writeFileSync(join(cwd, ".gitignore"), ".env\ndocker\ndf\n");
  writeFileSync(join(cwd, ".env"), "SECRET=hidden\n");
  writeFileSync(join(cwd, "df"), "#!/bin/sh\necho 'disk 0 0 3000000'\n", { mode: 0o755 });
  writeFileSync(join(cwd, "docker"), `#!/bin/sh
case "$*" in
  *" df "*) df ;;
  *" ps "*) echo caddy ;;
  *" psql "*) printf '0100_index.sql\\n0101_drop.sql\\n' ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
  const run = (script: string, ...args: string[]) => spawnSync("bash", [`deploy/${script}.sh`, "--dry-run", ...args],
    { cwd, env: { ...process.env, PATH: `${cwd}:${process.env.PATH}` }, encoding: "utf8" });
  const first = save();
  writeFileSync(join(cwd, "database/migrations/0100_index.sql"), "CREATE INDEX CONCURRENTLY idx ON t (id);");
  const second = save();
  assert.equal(run("rollback", "--to", first).status, 1);
  const allowed = run("rollback", "--to", first, "--allow-schema-ahead"); assert.equal(allowed.status, 0, allowed.stderr);
  writeFileSync(join(cwd, "database/migrations/0101_drop.sql"), "ALTER TABLE t DROP\n COLUMN value;");
  const third = save();
  const blocked = run("rollback", "--to", second, "--allow-schema-ahead");
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /0101_drop.sql/);
  git("checkout", "-q", "--detach", first);
  const plan = run("release", "--ref", third);
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /需同步恢复数据库/);
  assert.match(plan.stdout, /https: true/);
  assert.doesNotMatch(plan.stdout, /hidden/);
  assert.equal(git("rev-parse", "HEAD"), first);
  assert.equal(existsSync(join(cwd, ".data")), false);
});
