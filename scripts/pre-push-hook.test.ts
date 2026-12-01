/**
 * `.githooks/pre-push` in a git repository of its own, pushing to a bare remote in a temp folder.
 * A fake `deno` first on PATH logs each call; `deno task check` exits with the status the push
 * asks for, `deno install` with 1 once the lockfile is made stale. Every test that expects the
 * check asserts the fake's log, so a real `deno` picked up instead fails the test.
 */
import { assertEquals, assertStringIncludes } from "@std/assert"

const HOOK = new URL("../.githooks/pre-push", import.meta.url)

// Never calls the real deno; the depth variable stops it from running itself.
const FAKE_DENO = `#!/bin/sh
[ -n "$FAKE_DENO_DEPTH" ] && exit 99
export FAKE_DENO_DEPTH=1
printf '%s GIT_DIR=%s\\n' "$*" "$GIT_DIR" >> "$FAKE_DENO_LOG"
[ "$1" = install ] && exit "$FAKE_DENO_INSTALL_STATUS"
exit "$FAKE_DENO_STATUS"
`

const INSTALL = "install --frozen GIT_DIR="
const CHECK = "task check GIT_DIR="

interface Repo {
  /** The work tree's path. */
  work: string
  /** Runs git in `cwd` (the work tree by default); the fake `deno task check` exits `check`. */
  git(
    args: string[],
    check?: number,
    cwd?: string,
  ): Promise<{ code: number; output: string }>
  /** The fake deno's calls since the last call of `calls`, one line each. */
  calls(): Promise<string[]>
  /** Makes the fake `deno install --frozen` fail from now on, as a stale `deno.lock` does. */
  staleLock(): void
  /** The sha the bare remote holds for a branch, or "" when it has none. */
  remoteSha(branch: string): Promise<string>
}

/** A work tree whose `main` is pushed to a bare remote, with the hook installed afterwards. */
async function withRepo(test: (repo: Repo) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "pre-push-" })
  try {
    for (const sub of ["bin", "hooks", "work"]) {
      await Deno.mkdir(`${dir}/${sub}`)
    }
    await Deno.writeTextFile(`${dir}/bin/deno`, FAKE_DENO, { mode: 0o755 })
    await Deno.copyFile(HOOK, `${dir}/hooks/pre-push`)
    await Deno.chmod(`${dir}/hooks/pre-push`, 0o755)
    const log = `${dir}/deno.log`
    await Deno.writeTextFile(log, "")
    let installStatus = 0
    let seen = 0

    const run = async (cwd: string, args: string[], check = 0) => {
      const { code, stdout, stderr } = await new Deno.Command("git", {
        args,
        cwd,
        clearEnv: true,
        env: {
          PATH: `${dir}/bin:${Deno.env.get("PATH")}`,
          HOME: dir,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
          FAKE_DENO_LOG: log,
          FAKE_DENO_STATUS: String(check),
          FAKE_DENO_INSTALL_STATUS: String(installStatus),
        },
      }).output()
      const decoder = new TextDecoder()
      return { code, output: decoder.decode(stdout) + decoder.decode(stderr) }
    }
    const must = async (cwd: string, args: string[]) => {
      const result = await run(cwd, args)
      if (result.code !== 0) {
        throw new Error(`git ${args.join(" ")}: ${result.output}`)
      }
      return result.output
    }

    const work = `${dir}/work`
    await must(dir, ["init", "-q", "--bare", "remote.git"])
    await must(work, ["init", "-q", "-b", "main"])
    await Deno.writeTextFile(`${work}/a.txt`, "one\n")
    await must(work, ["add", "a.txt"])
    await must(work, ["commit", "-qm", "one"])
    await must(work, ["remote", "add", "origin", `${dir}/remote.git`])
    await must(work, ["push", "-q", "origin", "main"])
    await must(work, ["config", "core.hooksPath", `${dir}/hooks`])

    await test({
      work,
      git: (args, check, cwd = work) => run(cwd, args, check),
      calls: async () => {
        const lines = (await Deno.readTextFile(log)).split("\n").filter(Boolean)
        const fresh = lines.slice(seen)
        seen = lines.length
        return fresh
      },
      staleLock: () => {
        installStatus = 1
      },
      remoteSha: async (branch) =>
        (await must(`${dir}/remote.git`, [
          "for-each-ref",
          "--format=%(objectname)",
          `refs/heads/${branch}`,
        ])).trim(),
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** Commits a change to a.txt on a new branch `feature`. */
async function change(repo: Repo) {
  await repo.git(["switch", "-qc", "feature"])
  await Deno.writeTextFile(`${repo.work}/a.txt`, "two\n")
  await repo.git(["commit", "-qam", "two"])
}

Deno.test("a red check refuses the push and the branch never reaches the remote", () =>
  withRepo(async (repo) => {
    await change(repo)
    const push = await repo.git(["push", "origin", "feature"], 1)
    assertEquals(push.code === 0, false)
    assertStringIncludes(
      push.output,
      "Push refused: check is red. Run `deno task check`",
    )
    assertEquals(await repo.calls(), [INSTALL, CHECK])
    assertEquals(await repo.remoteSha("feature"), "")
  }))

Deno.test("a green check lets the push through", () =>
  withRepo(async (repo) => {
    await change(repo)
    const push = await repo.git(["push", "origin", "feature"], 0)
    assertEquals(push.code, 0, push.output)
    assertEquals(await repo.calls(), [INSTALL, CHECK])
    const head = (await repo.git(["rev-parse", "HEAD"])).output.trim()
    assertEquals(await repo.remoteSha("feature"), head)
  }))

Deno.test("a stale deno.lock refuses the push before the check runs", () =>
  withRepo(async (repo) => {
    await change(repo)
    repo.staleLock()
    const push = await repo.git(["push", "origin", "feature"], 0)
    assertEquals(push.code === 0, false)
    assertStringIncludes(
      push.output,
      "Push refused: deno install --frozen failed",
    )
    assertEquals(await repo.calls(), [INSTALL])
    assertEquals(await repo.remoteSha("feature"), "")
  }))

Deno.test("a tree that passed the check runs nothing when pushed again on another branch", () =>
  withRepo(async (repo) => {
    await change(repo)
    assertEquals((await repo.git(["push", "origin", "feature"], 0)).code, 0)
    assertEquals(await repo.calls(), [INSTALL, CHECK])
    await repo.git(["switch", "-qc", "again"])
    await repo.git(["commit", "-q", "--allow-empty", "-m", "same tree"])
    // A red check would refuse this push, so passing proves the check never ran.
    const push = await repo.git(["push", "origin", "again"], 1)
    assertEquals(push.code, 0, push.output)
    assertEquals(await repo.calls(), [])
  }))

Deno.test("a red check records nothing, so the next push of that tree checks again", () =>
  withRepo(async (repo) => {
    await change(repo)
    assertEquals(
      (await repo.git(["push", "origin", "feature"], 1)).code === 0,
      false,
    )
    await repo.calls()
    assertEquals(
      (await repo.git(["push", "origin", "feature"], 1)).code === 0,
      false,
    )
    assertEquals(await repo.calls(), [INSTALL, CHECK])
  }))

Deno.test("a tree with uncommitted changes records nothing", () =>
  withRepo(async (repo) => {
    await change(repo)
    await Deno.writeTextFile(`${repo.work}/untracked.txt`, "x\n")
    assertEquals((await repo.git(["push", "origin", "feature"], 0)).code, 0)
    await repo.calls()
    await repo.git(["switch", "-qc", "again"])
    await repo.git(["commit", "-q", "--allow-empty", "-m", "same tree"])
    assertEquals(
      (await repo.git(["push", "origin", "again"], 1)).code === 0,
      false,
    )
    assertEquals(await repo.calls(), [INSTALL, CHECK])
  }))

Deno.test("deleting a branch skips the check", () =>
  withRepo(async (repo) => {
    await change(repo)
    assertEquals((await repo.git(["push", "origin", "feature"], 0)).code, 0)
    await repo.calls()
    const push = await repo.git(["push", "origin", "--delete", "feature"], 1)
    assertEquals(push.code, 0, push.output)
    assertEquals(await repo.calls(), [])
    assertEquals(await repo.remoteSha("feature"), "")
  }))

Deno.test("a push from a linked worktree runs the check without git's GIT_DIR", () =>
  withRepo(async (repo) => {
    const linked = `${repo.work}-linked`
    await repo.git(["worktree", "add", "-q", "-b", "linked", linked])
    try {
      await Deno.writeTextFile(`${linked}/a.txt`, "linked\n")
      await repo.git(["commit", "-qam", "linked"], 0, linked)
      const push = await repo.git(["push", "origin", "linked"], 0, linked)
      assertEquals(push.code, 0, push.output)
      assertEquals(await repo.calls(), [INSTALL, CHECK])
    } finally {
      await Deno.remove(linked, { recursive: true })
    }
  }))
