# Push-up Streak

A small private site for you and your friends. Everyone posts one push-up video a day. A pose-detection network counts the reps, and each person gets a daily streak that grows: day 1 needs 1 push-up, day 2 needs 2, day 3 needs 3.

- Videos are visible only to you and your friends. Friends are made with one-time invite links.
- Push-ups are counted in the browser by MediaPipe Pose. The video is not uploaded until you press Post.
- Runs in the cloud on Cloudflare (free tier), deployed straight from this GitHub repo. Nothing runs on your computer.

## Put it online (no server, no command line)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jakubkrizan/pushup-streak)

1. Click the button above and sign in to Cloudflare (a free account is enough).
2. Cloudflare copies this repo to your GitHub, creates the database (D1) and the video storage (R2), and asks you for a **setup code**. Make one up and remember it.
3. When it finishes, open the address it shows you (`https://pushup-streak.<you>.workers.dev`).
4. Sign up. The first account is the owner and needs the setup code, so nobody else can grab it.
5. Press **+ Invite a friend** and send them the link. It works once and expires after 7 days. When they sign up you are friends.

Every push to your GitHub repo redeploys the app automatically.

Things to know about the free tier:
- Cloudflare asks for a payment method to switch on R2 storage, even though the free allowance (10 GB) is plenty for friends' short clips.
- Videos are limited to 100 MB each (a Cloudflare free-plan limit).
- If sign-in ever fails with a CPU-limit error, set the variable `PBKDF2_ITERATIONS` to something lower such as `20000`, or use the $5 Workers Paid plan.

## Run it yourself instead (optional)

The same app also runs as a plain Node server (Node 22+, no dependencies), for example on a spare computer or VPS:

```
npm start
```

The first account becomes the owner. Data lives in `data/` (SQLite plus the video files). Options: `PORT`, `OPEN_SIGNUP=1`.

To try the Cloudflare version locally: copy `.dev.vars.example` to `.dev.vars`, then `npm install` and `npm run dev:cloudflare`.

## How it counts

1. In the browser, MediaPipe Pose finds 33 body points per frame in 3D.
2. `public/counter.js` computes the 3D elbow angle (shoulder-elbow-wrist), which doesn't change with camera angle. Frames where the body is upright, or the torso can't be seen, are ignored.
3. A rep is a drop below the bottom threshold and a return to the top. Thresholds adapt to each video.
4. If the elbows are hidden, it falls back to how far the shoulders drop. The result shows a confidence (high, medium or low) and a graph of the detected reps.

The counting runs on the user's device, so a determined friend could fake a count. This is built for trust-based friend groups.

## Streak rule

The target grows by one each day: day 1 needs 1 push-up, day 2 needs 2, day 3 needs 3, and so on. All videos you post on the same day add up. Your streak stays alive until the end of today. Miss a day, or fall short of that day's target, and you start again at day 1.

## Tests

```
npm test                                              # streak rule + counter on a simulated person (9 camera angles)
BASE=http://localhost:8787 node test/api.test.mjs     # accounts, invites, friends, streaks, against a running server
```

A ready-made GitHub Actions workflow is in `ci-pending/` (GitHub needs extra permission to add it: copy it to `.github/workflows/test.yml`). The API test works against either backend (Node `npm start` on port 3000, or `npm run dev:cloudflare` on port 8787).

### Results on real videos (3 free clips, so treat as a sanity check, not a benchmark)

| Clip | True reps | Counted | Confidence |
|---|---|---|---|
| Kettlebell crush-grip push-up, single side-view take (Wikimedia Commons, CC BY-SA 4.0) | 5 | **5** | high |
| Navy SEAL push-up tutorial, 6 camera angles with cuts and a talking head (Commons, public domain) | about 8 to 9 (my count by eye) | 7 | high (misleading) |
| Army hand-release push-up test, wide shot with 3 people and close-ups (Commons, public domain) | about 6 (by eye) | 12 | low |

What this shows: a single, clean, whole-body take counts correctly. Edited videos with cuts, close-ups that crop the body, several people in frame, or unusual variations (hand-release) do not. The app marks those as low confidence, and the pose model can also invent a skeleton in logos or graphics (one phantom rep in the Navy clip). Film your set in one take with your whole body in view.

The simulation is not a real accuracy number. Open `/bench.html` to measure real videos: drop several, type the true count of each, and it reports exact and within-1 accuracy.

## Credits

Pose estimation by [MediaPipe](https://ai.google.dev/edge/mediapipe) (Apache-2.0), loaded from a CDN at runtime.

## License

MIT
