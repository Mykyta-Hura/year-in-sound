# Year in sound

Year-round, Wrapped-style music stats for Spotify, YouTube Music and Apple Music: top artists, tracks and genres for the whole year, each month and each week. Installable on phone and desktop as a web app.

- **Connect Spotify** shows your current top lists and starts saving your plays.
- **Load my data** reads Spotify's "Extended streaming history" export (zip or JSON) for your full history. Files are read in the browser only.

Sign-in uses the site owner's Spotify app, so on Spotify's Personal tier the owner must add each user's Spotify email under Users and Access. You can also plug in your own Client ID from the page.

## Background tracker (optional)

`tracker/` is a Cloudflare Worker (free plan) that saves each opted-in user's recently played Spotify tracks every 30 minutes, so history keeps building while the app is closed. It stores, per user: a random id, a hash of their access key, their Spotify refresh token, and for each play the time, track name, artist name and track length. Users switch it on and off (which deletes everything) from the app.

It deploys automatically from `.github/workflows/tracker.yml` once the repository has two secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The workflow creates the database, deploys the worker and writes its address to `tracker.json`, which the app reads.
