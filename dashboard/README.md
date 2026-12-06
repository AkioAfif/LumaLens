# LumaLens dashboard

A web page to work through your bug reports:

- **Landing page:** what LumaLens does, in plain words, on cards, with Lumi (the original pixel-art firefly mascot, drawn in code in `src/pixel.tsx`).
- **Create account / Log in:** email and password, with the team's invite code to sign up.

- **Projects:** list them, create one (the project key is shown once, with copy, next to the steps to add LumaLens to the game: the Unity git URL, the API URL and where the key goes), edit, rotate the key, delete.
- **Bugs of a project:**
  - Filters for status, build version and run context (on the server), plus severity and text search (in the page).
  - Sorting, and a summary line: counts by severity, open bugs, editor vs build.
- **One bug:**
  - The **screenshot** and the **Player.log tail**, with a line filter.
  - The environment snapshot, the description or stack trace, and position and scene.
  - Change its status or severity, or delete it.
- **Compare:** an editor report and a build report side by side.
  - The environment differences are highlighted and listed first, with the two screenshots below.
  - "Compare with the editor report" finds the matching report by itself: the same title in the other run context, preferring the same build version.

It's a static React app (Vite + TypeScript) that calls the LumaLens API straight from the browser with a **session token** from logging in. It never holds the admin key or a project key.

## Run it

```powershell
npm --prefix dashboard ci
npm run dashboard          # http://localhost:5173
```

Set the API once in `dashboard/.env.local` (git-ignored; restart the dev server after creating it):

```
VITE_LUMALENS_API_URL=https://<url-id>.lambda-url.us-east-1.on.aws
```

Without it, the log-in page asks for the Function URL instead. Then **Create account** (name, email, password, and the invite code set as `LUMALENS_INVITE_CODE` on the Lambda), or **Log in**.
- **The session token stays in this tab only** (`sessionStorage`), is cleared when the tab closes or you log out, and expires on the server after 12 hours. Only the URL is remembered for next time.
- On any `401` (expired session, or the admin key was rotated) the dashboard logs you out and goes back to the log-in page.

`npm run dashboard:build` writes a static site to `dashboard/dist/`. Any static host can serve it: it uses hash routes (`#/bugs/<id>`), so it needs no server rewrites. The page itself holds no secret. If you host it, only people with an account can see anything, and only people with the invite code can make one.

## What it needs from the API

- **CORS on the Function URL** with `authorization` allowed (lab guide, Step 3). `npm run test:cors` checks it.
- **`POST /auth/register`, `POST /auth/login`** and the `LumaLensUsers` table (README, Dashboard accounts).
- **`POST /downloads`** (admin only): a presigned S3 GET URL for a bug's screenshot or log, valid for 5 minutes. The key always comes from the bug, never from the request.
- **The bucket's CORS rule allows `GET`** (`infra/s3-bucket.yaml`). Showing an image doesn't need it, but reading the log text with `fetch()` does.

If an image or log stops loading after a few minutes, its link expired. Use **Try again**, which requests a fresh one.

## Security notes

- Bug text and logs come from games, so they're rendered as **text**, never as HTML.
- Screenshot and log links are short-lived presigned URLs, requested only when a bug is opened.
- Deleting a bug or project, and rotating a key, take two clicks: the first arms the button for 4 seconds. There are no browser `confirm()` dialogs.
- `index.html` sets the referrer policy to `no-referrer`, so the page's URL isn't sent along when it loads screenshots and logs from S3.

## Tests

```powershell
npm --prefix dashboard test        # vitest, no browser needed
npm --prefix dashboard run typecheck
```

The tests cover:
- **The API client:** headers, query strings, escaping, and every error status mapped to a readable message, including a network or CORS failure.
- **Filtering, sorting and summaries.**
- **Finding the matching editor or build report.**
- **The environment diff.**
- **Routes**, and the session storage, including expired sessions, blocked storage and a pasted URL being cleaned up.
- **Sign-in:** log-in sends no auth header, a `401` with a session logs out, and every sign-up error has a readable message.

**Checked against the sandbox API** on 1 Dec 2026, in headless Edge:
- Connecting through the form.
- The project list, bug list, bug detail (screenshot and log loaded from S3) and compare view.
- Changing a bug's status, which was read back through the API.
- Creating a project, with the key shown once.
- Deleting a project with the two-click button.
