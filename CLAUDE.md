# Notes for Claude

## Git workflow
- Commit and push all changes directly to `main`. The owner has approved this; do not create feature branches or pull requests unless asked.
- GitHub Pages serves the `docs/` folder from `main`, so a push to `main` updates the live site at https://carlymav.github.io/subscription-minder/.

## Layout
- `docs/` is the lite version that's live on GitHub Pages: one HTML file, with data kept only in the browser's localStorage. Keep it dependency-free.
- `server/` + `public/` is the full app (Node + SQLite, push and email reminders). It isn't deployed yet.
- Run tests with `npm test`.
