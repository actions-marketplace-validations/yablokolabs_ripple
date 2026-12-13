# Ripple

Before an agent edits a file, Ripple tells it what usually changes with that file: the other source files, the tests, the owners, and how often past changes to it were followed by a bug fix. The answer comes from a graph of git history stored in one Relate file.

## Use case

Coding agents read the file they are asked to change and miss the file that has to change with it. The relationship is not in the code. It is in the history: two files that were committed together 17 times, a change that needed a fix two weeks later, a test that always follows.

Relationships that matter here:

- `Commit -[:TOUCHED]-> File`: which files moved together.
- `Commit -[:REPAIRS]-> Commit`: a bug-fix commit that repaired an earlier change to the same file within 30 days.
- `Commit -[:REFERENCES]-> Ref`: issue and PR numbers, so two commits that cite the same issue are linked.
- `Author -[:AUTHORED]-> Commit`: who to ask.

The demo graph is the full history of [fastify/fastify](https://github.com/fastify/fastify) (MIT): 4,510 commits, 516 files, 11,194 touch edges, 609 repair edges.

## How it uses Relate

- Mode: single file (`data/fastify.rl`, 6.5 MB)
- Why this mode: the graph is a build artifact of one repo, so it should travel with that repo. One file can be committed, copied, and opened read-only by any number of readers. Reads never write, so running the demo leaves `git status` clean.
- What the graph models: commits, files, authors and issue refs, with `TOUCHED`, `AUTHORED`, `REFERENCES` and `REPAIRS` edges. Co-change is not stored. Each briefing computes it with a Cypher traversal, `File <- Commit -> File`, with an `exp()` recency decay, so any "as of" date gives a valid answer. That is what makes the held-out evaluation below honest: the same query runs against the past.

Relate runs inside the Node process through `@relate/relate`. There is no server and no API key. Writes use one transaction with `MERGE`, so re-running `ingest` changes nothing.

![Ripple architecture: git history is ingested into a single-file Relate graph; Cypher traversals produce a JSON briefing for a coding agent and a held-out evaluation](docs/architecture.png)

## Setup and run

Node 18 or later. No build step is needed; `dist/ripple.mjs` is committed.

```bash
npm install
npm run demo        # briefing for lib/route.js from the committed store
npm run stats       # node and edge counts
npm test
```

A briefing looks like this (trimmed):

```json
{
  "seeds": ["lib/route.js"],
  "also_change": [
    { "path": "build/build-validation.js", "score": 0.858, "commits": 17,
      "evidence": [{ "sha": "2ada4bea", "subject": "fix: reject a handlerTimeout above the Node.js timer limit (#7217)" }] }
  ],
  "tests_to_run": ["test/handler-timeout.test.js", "test/router-compile.test.js"],
  "caution": ["lib/route.js: 40% of its 150 changes were followed by a bug-fix within 30 days"]
}
```

Open the neighbourhood of a file as a page (one self-contained HTML file):

```bash
npm run explore && open ripple.html
```

Build a graph for your own repo:

```bash
node dist/ripple.mjs ingest ~/code/my-repo --db my-repo.rl --name me/my-repo
node dist/ripple.mjs brief src/server.ts --db my-repo.rl
```

To rebuild `dist/` from `src/`: `bun run build`.

### Use it in GitHub Actions

```yaml
name: Change impact
on: [pull_request]

permissions:
  contents: read
  pull-requests: write

jobs:
  ripple:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: yablokolabs/ripple@v0.2.0
```

The action ingests the repository's history, briefs every file the pull request changes, writes `ripple-report.md` and `ripple-report.json`, and posts the report as a PR comment. Set `comment: "false"` to skip the comment, or `base` to choose the ref it diffs against. `fetch-depth: 0` is required so the graph sees the full history.

### Use it from a coding agent

`.claude/skills/ripple/SKILL.md` tells an agent to run `ripple brief <file>` before it edits. Any agent that can run a shell command can use the same command, because the output is JSON and errors are JSON with exit codes (3 means the file is not in the graph).

## Does it work? Held-out evaluation

`npm run eval` replays history. For each of the newest 20% of commits (359 commits touching 2 to 12 files), the seed is the busiest file the commit touched and the truth is its other files that already existed. Ripple sees only commits older than that commit. The same Cypher runs with a different `$asof`.

| method | hit@5 | recall@5 | recall@10 | MRR |
|---|---|---|---|---|
| global churn (most-changed files) | 14.8% | 11.6% | 15.0% | 0.13 |
| same directory | 26.2% | 17.8% | 26.2% | 0.21 |
| name match + directory (what you would grep) | 31.5% | 20.8% | 29.3% | 0.19 |
| **Ripple, commit coupling** | **38.4%** | **28.4%** | **37.8%** | **0.28** |
| Ripple + issue-reference hop | 39.0% | 28.3% | 37.7% | 0.29 |

Read this honestly:

- Ripple finds the right file in the top 5 for about 38 in 100 edits, against 31 for the best baseline. It is a better hint, not an oracle.
- The decay (365 days) and the issue weight were chosen on an earlier slice of history (60 to 80%), then frozen. `npm run eval -- --tune` reruns that search.
- The issue hop (two commits that cite the same issue) did not help on fastify, so it is off by default (`--issue-weight 0.5` turns it on). Fastify squashes work into one commit per PR, which leaves few multi-commit issues. It may help on repos with a different workflow; I have not measured that.
- Files created in the commit cannot be predicted from history and are excluded from the truth set.

## Where the data lives

`data/fastify.rl` is a single Relate store, committed to this repo. Open it with any Relate client, for example:

```js
import relate from "@relate/relate";
const db = relate.Database.open("data/fastify.rl", { readOnly: true });
console.log(db.connect().query("MATCH (f:File) RETURN f.path AS p ORDER BY f.churn DESC LIMIT 3").rows);
```

The data is derived from public commit metadata of fastify/fastify (MIT): hashes, subjects, author names, file paths and timestamps. It contains no file contents.

## Layout

```
src/ingest.ts    git log -> graph (transactional, idempotent)
src/queries.ts   Cypher traversals and scoring
src/eval.ts      held-out replay and baselines
src/explore.ts   self-contained HTML neighbourhood
src/cli.ts       ripple ingest | brief | stats | eval | explore
```

## Limits

- One writer per store (Relate's rule). `brief`, `stats`, `eval` and `explore` open it read-only.
- Renames are followed in git history; files deleted before HEAD are kept but not suggested.
- Commits touching more than 40 files are ignored as coupling evidence.

## Demo video

The 90-second walkthrough is built with Remotion from `video/` (`cd video && bun install && bunx remotion render Video out/ripple.mp4`). `video/scripts/arch-still.mjs` regenerates `docs/architecture.png`.

Music: "Poupi's Theme" by Komiku, CC0 1.0 (https://commons.wikimedia.org/wiki/File:Komiku_-_02_-_Poupis_Theme.ogg).
