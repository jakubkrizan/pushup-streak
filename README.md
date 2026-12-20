# Push-up Streak

A small private site for you and your friends. Everyone posts one push-up video a day. A pose-detection network counts the reps, and each person gets a daily streak.

- Videos are visible only to you and your friends.
- Friends are made with one-time invite links.
- Push-ups are counted in the browser by MediaPipe Pose. The video is not uploaded until you press Post.
- No dependencies. Node 22+ is the only requirement.

## Run it

```
npm start
```

1. Open http://localhost:3000 and sign up. The first account becomes the owner, and no invite is needed.
2. Press **+ Invite a friend** and send them the link. It works once and expires after 7 days.
3. Your friend opens the link and signs up (or logs in if they already have an account). You are now friends and see each other's videos and streaks.

Friends on your Wi-Fi can use the "same Wi-Fi" address the server prints. For friends elsewhere, host it on a small server or tunnel it, for example `cloudflared tunnel --url http://localhost:3000`. GitHub only stores the code. It cannot run this server.

Data lives in `data/` (SQLite plus the video files). Back it up if you care about the streaks.

Options (environment variables): `PORT` (default 3000), `OPEN_SIGNUP=1` to allow sign-up without an invite.

## How it counts

1. In the browser, MediaPipe Pose finds 33 body points per frame in 3D.
2. `public/counter.js` computes the 3D elbow angle (shoulder-elbow-wrist), which doesn't change with camera angle.
3. A rep is a drop below the bottom threshold and a return to the top. Thresholds adapt to each video.
4. If the elbows are hidden, it falls back to how far the shoulders drop. The result shows a confidence (high, medium or low) and a graph of the detected reps.

The counting runs on the user's device, so a determined friend could fake a count. This is built for trust-based friend groups.

## Streak rule

The target grows by one each day: day 1 needs 1 push-up, day 2 needs 2, day 3 needs 3, and so on. All videos you post on the same day add up. Your streak stays alive until the end of today. Miss a day, or fall short of that day's target, and you start again at day 1. Doing more than the target is fine, but tomorrow's target is still just one more than the day count, not one more than what you did.

## Tests

```
npm test                                       # counter on a simulated person, 9 camera angles
PORT=3055 node server.js &  node test/api.test.mjs   # accounts, invites, friends, streaks (fresh data dir)
```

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
