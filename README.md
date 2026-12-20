# openpano

Version control for everything, on a realtime board.

openpano puts a Milanote-style canvas and Git-style history in one place. Notes, tasks, tables, images, documents, files and code live on shared boards that several people edit at the same time. Every change can be committed, diffed, branched, reverted and merged. Contributions come in as proposals that the project's maintainers review and merge, the same way whatever the content is.

Live: [app.openpano.workers.dev](https://app.openpano.workers.dev)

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
