# How we work on this

Claude (in chat) writes code; you run it. There is no shared machine, so changes travel as **git patches**.

1. **First delivery** is a zip of the whole repo with one commit in it. Unzip, `bun install`, `bun test`.
2. **Every later change** arrives as a zip of `.patch` files made with `git format-patch`.
   Apply with `scripts/apply-patches.sh <zip>` (it runs `git am --3way`). Each patch is a normal commit.
3. **Don't edit files by hand between patches** without telling me which ones. Patches are made against the
   commit you last told me about. If you did, say so and I will rebase.
4. **If a patch fails:** `git am --abort` puts everything back. Send me `git log --oneline -8` and `git status --short`.
5. **Bad patch that did apply:** `git revert <commit>`.
6. **If I have lost the repo** (a new chat), send a zip of the repo folder without `node_modules`, `dist` and `.reploy-dev`.
7. Windows-only behaviour is verified by running `reploy.exe` on the PC and pasting output back.
   Everything else can be checked on Fedora with `bun test` and `bun run dev --fake`.
