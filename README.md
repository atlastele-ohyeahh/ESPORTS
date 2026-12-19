# Arena – Esports Tournament Platform
`frontend/` → GitHub Pages · `backend/` → Railway · `firestore.rules` + `firestore.indexes.json` → Firebase

## 1. Firebase
1. Create a project; enable **Authentication → Email/Password**, and create **Firestore** (production mode).
2. Project settings → *Your apps → Web* → copy the config into `frontend/js/config.js`.
3. Project settings → *Service accounts → Generate new private key*. Never commit it; it goes only into Railway's `FIREBASE_SERVICE_ACCOUNT` (paste as one-line JSON).
4. Deploy rules + indexes: `npm i -g firebase-tools && firebase login && firebase init firestore && firebase deploy --only firestore`
5. Authentication → Settings → Authorized domains: add `YOURNAME.github.io`.

## 2. Cloudinary
Create a free account; copy cloud name, API key and secret into the backend env vars.

## 3. Backend on Railway
1. Push this repo to GitHub. Railway → New Project → Deploy from repo → set **Root Directory** to `backend`.
2. Variables: `FRONTEND_ORIGIN` (e.g. `https://YOURNAME.github.io`, no trailing slash), `FIREBASE_SERVICE_ACCOUNT`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`.
3. Settings → Networking → Generate domain. Put it in `frontend/js/config.js` as `API_URL`. Check `/health`.

## 4. Frontend on GitHub Pages
Repo → Settings → Pages → deploy from branch, folder `/frontend` (or copy `frontend/` to a `gh-pages` branch).

## 5. Make yourself admin
Register and verify your email, then locally:
`cd backend && npm i && FIREBASE_SERVICE_ACCOUNT='{...}' node set-admin.js you@email.com` → sign out and back in.
Admin is a Firebase custom claim checked from the verified ID token on every request; the browser can't grant it.

## Security model
Firestore rules deny all client writes. Stats, roles and suspension change only in the Express backend, inside transactions. Each result carries a `processed` flag and edits/deletes reverse the old deltas, so scores are never applied twice.

## Env vars
| Name | Where | Purpose |
|---|---|---|
| FRONTEND_ORIGIN | Railway | CORS allow-list |
| FIREBASE_SERVICE_ACCOUNT | Railway | Admin SDK credentials |
| CLOUDINARY_* | Railway | Image uploads |

## Match registration & private rooms
Collection `matches` (+ subcollections `registrations`, `room/state`, `chat`, `proofs`, `secret/creds`). Redeploy rules after updating: `firebase deploy --only firestore`.
Flow: admin creates match (Matches page) → players Register → admin opens **Manage** to approve, assign slots, set Room ID/Password and tick *Publish* → approved players see it live in **Match Room**.
Privacy: real credentials are stored in `secret/creds` (backend only). The readable `room/state` doc holds `WAIT` until published, and rules only allow approved registrants/admins to read it; `/api/matches/:id/room` enforces the same check.
