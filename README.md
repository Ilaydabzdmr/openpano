<p align="center">
  <img src="docs/images/logo.svg" width="88" alt="openpano logo">
</p>

<h1 align="center">openpano</h1>

<p align="center"><b>Version control for everything, on a realtime board.</b></p>

<p align="center">
  <a href="https://app.openpano.workers.dev"><img src="https://img.shields.io/badge/live-app.openpano.workers.dev-9BCB1C?style=flat-square" alt="Live app"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20Durable%20Objects-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Workers">
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19">
  <img src="https://img.shields.io/badge/Yjs-CRDT-F7DF1E?style=flat-square" alt="Yjs CRDT">
  <img src="https://img.shields.io/badge/Go-reference%20server-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Go reference server">
</p>

<p align="center">
  <a href="https://app.openpano.workers.dev"><b>Try it</b></a> ·
  <a href="#run-locally">Run locally</a> ·
  <a href="docs/mimari.md">Architecture</a> ·
  <a href="#contributing">Contribute</a>
</p>

<p align="center">
  <a href="https://app.openpano.workers.dev"><img src="docs/images/hero.png" width="900" alt="An openpano board with live cursors, the History panel and a file diff from a proposal"></a>
</p>

openpano puts a Milanote-style canvas and Git-style history in one place. Notes, tasks, tables, images, documents, files and code live on shared boards that several people edit at the same time. Every change can be committed, diffed, branched, reverted and merged. Contributions come in as proposals that the project's maintainers review and merge, the same way whatever the content is.

## History for every card

<img src="docs/images/history-panel.png" align="right" width="300" alt="The History panel: save a version, branches and merge">

Every board keeps a history the way a repository does.

- **Save a version** with a message, like a commit.
- **Branch off** to try something without touching main.
- **Merge back** with a three-way merge. When two branches change the same field, a conflict screen lets you pick a side per field.
- **Restore** any earlier version, or revert a single one.

Text inside notes and documents is diffed line by line, and every other field is compared on its own, so a change to a card's colour never collides with a change to its text.

<br clear="right">

## Proposals and review

Changes to a protected main branch arrive as proposals. Reviewers see what changed on the board card by card and a line-level diff for files, leave comments on single lines, approve or request changes, then merge.

<p align="center">
  <img src="docs/images/proposal-page.png" width="820" alt="A proposal page: review buttons and a line diff of CHANGELOG.md">
</p>

## What it does

- **Realtime boards.** 18 card types: note, heading, to-do, column, table, document, map, link (with SSRF-safe previews), color swatch, image, audio, video, file, sketch, drawing, line, board link and comment. Cursors and presence are shared live.
- **Concurrent editing.** Field-level last-writer-wins with a hybrid logical clock; note and document text is a Yjs CRDT, so two people typing in the same note both keep their text.
- **History.** Content-addressed object store (SHA-256), commits, field-level diffs, Myers text diffs, branches, three-way merge with a per-field conflict screen, revert.
- **Projects.** A project holds boards and files like a repository. Owners invite people with role links (viewer, commenter, editor, maintainer); public projects can be browsed and joined by request.
- **Proposals and review.** Changes to a protected main branch arrive as proposals with comments, reviews and compare-and-swap merges.
- **Accounts and limits.** Supabase Auth (email, Google), per-IP and per-action rate limits.

## Architecture

The product runs entirely on Cloudflare's free tier.

| Part | Technology |
| --- | --- |
| Board engine | One Durable Object per board, SQLite storage, WebSocket hibernation |
| Projects, directory, inbox | Durable Objects |
| Files | R2, deduplicated by content hash |
| Front end | React, React Flow, Yjs, Vite |
| Auth | Supabase Auth, ES256 JWT verified against JWKS |

The repository also contains the first implementation, kept as a reference: a Go server with a write-ahead log, snapshots, a gRPC gateway with read-only replicas and a CLI.

```
cf/         Cloudflare Worker, Durable Objects and the web app (current product)
server/     Go reference server: WAL, versioning, gRPC gateway, replicas
web/        Front end of the Go version
protocol/   Wire protocol and protobuf schema
docs/       Architecture, design system and roadmap
```

## Run locally

Requires Node.js 20+.

```bash
cd cf
npm install
npm run dev        # http://localhost:8787, local sign-in without Supabase
npm test           # unit and integration tests (Vitest)
npm run e2e        # end-to-end tests (Playwright)
```

The Go server needs Go 1.26+: `cd server && make test`.

## Documentation

The design documents in `docs/` are written in Turkish for now; English translations are welcome as contributions.

- [docs/mimari.md](docs/mimari.md): architecture and the reasoning behind each decision
- [docs/DESIGN.md](docs/DESIGN.md): design tokens and UI rules
- [docs/yol-haritasi.md](docs/yol-haritasi.md): roadmap
- [protocol/PROTOCOL.md](protocol/PROTOCOL.md): wire protocol

## Contributing

Issues and pull requests are welcome. Please open an issue before a large change so we can agree on the direction first.

## License

[MIT](LICENSE)
