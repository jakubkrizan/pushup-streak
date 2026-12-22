# One More

A small private site for you and your friends. Everyone posts one push-up video a day. A pose-detection network counts the reps, and each person gets a daily streak that grows: day 1 needs 1 push-up, day 2 needs 2, day 3 needs 3.

- Videos are visible only to you and your friends. Friends are made with one-time invite links.
- Push-ups are counted in the browser by MediaPipe Pose. The video is not uploaded until you press Post.
- Runs in the cloud on Cloudflare's **free plan**, deployed straight from this GitHub repo. Nothing runs on your computer and no payment method is ever needed.

## Put it online (no server, no command line)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jakubkrizan/pushup-streak)

1. Click the button above and sign in to Cloudflare (a free account is enough).
2. Cloudflare copies this repo to your GitHub, creates the database (D1) and the video storage (KV), and asks you for a **setup code**. Make one up and remember it.
3. When it finishes, open the address it shows you (`the address it shows`).
4. Sign up. The first account is the owner and needs the setup code, so nobody else can grab it.
5. Press **+ Invite a friend** and send them the link. It works once and expires after 7 days. When they sign up you are friends.

Every push to your GitHub repo redeploys the app automatically.

## Rewards: keys, chests, gems and rest passes

- **One key per finished day.** Hit the day's target and a key lands in your vault. Keys are kept even if you delete the video later.
- **Chests are a roulette.** **1 key** opens a chest and spins the wheel. Each slice is as big as its real chance: 2 gems 37%, 5 gems 22%, 1 key back 14%, **rest pass 4%**, 15 gems 8%, 3 keys 5%, a title 10%. The server rolls the result, the browser only animates it.
- **Gems** pile up for the shop. The sure way to skip a day is the shop's **day off**; the wheel's rest pass is rare.
- **Titles have powers.** Win titles from chests (13 of them) or achievements (5 more), wear one, and use its power once a day: an easier day (-20% to -50% target), a harder day that pays double or triple quest gems and bonus keys, quests that pay 50-150% more gems, a free key or free gems, or a free dare of 5-30 extra push-ups for a friend.
- **Rest pass = sick day.** Use one on a day you cannot train: the streak survives, but the target does not go up and no key is paid. You can hold 3 passes.
- Rewards are on the Cloudflare version (`worker/`). The tiny self-hosted `server.js` has the streak and friends but not the vault.

## Achievements

35 milestones, each paying a one-time reward. The harder it is, the more it pays (and the hardest also give an exclusive title). A rest pass you cannot hold (you can carry 3) pays gems instead.

- **Streak** (your best streak): 1, 2, 5, 10, 20, 30, 50, 100, 150, 200, 250, 300 and 366 days. Day one pays a key; day 100 pays 8 keys, 80 gems, a pass and the title *Centurion*; a full year pays 30 keys, 500 gems, 3 passes and *Leap Year Legend*.
- **Total push-ups**: 100, 250, 500, 1,000, 2,500, 5,000, 10,000 (the last: 20 keys, 400 gems, 3 passes, *Ten Thousand*).
- **Most in one day**: 25, 50, **100**, 150, 200. A hundred in a day pays 6 keys, 90 gems, a pass and *Hundred in a Day*.
- **Quests finished**: 1, 10, 50, 100, 250.
- **Friends**: 1, 5, 10. **Groups**: join one, be in three.

## Daily quests

Every day there are five quests, the same for everyone, from easy to brutal: push-up styles (wide grip, slow reps, diamond, feet up, archer...) with a rep target. Pick one, film it, post it as a quest video. A friend checks that it was done in that style and the gems are paid when they accept it (10, 25 and 50 gems for the first three; **2 keys** and **5 keys** for the two hardest, each paid once a day). You can do them as many times as you like, up to 12 paid quests a day. A quest needs a friend to check it, so it is switched off until you have one. Quest videos also count towards the day's streak. Quests are picked from the date, so they cost no storage.

## Groups

Make as many groups as you like (up to 8 each, 20 people per group): gym mates, work, family. Invite from inside a group and the new person is friends with everyone in it. The list of friends and the feed can be filtered per group. Leaving a group keeps the friendships. The friend list is still what decides who sees what.

## The app counts, friends can report

- Nobody has to approve your video. The app counts it and it counts at once.
- For 24 hours a friend can watch the video and report it. They have to say why: a reason is always required (knees on the floor, not low enough, body not straight, fewer reps than counted, cut or sped up, did not do the dare or quest, or something else, in their own words).
- The app then checks the reason. It must be a real, specific sentence, and it must agree with what the counter measured (for example "I counted 7" against a count of 12 holds up, "I counted 15" does not). The more sure the counter was, the more specific the friend has to be. If the reason holds up, the video is rejected and no longer counts. If not, it stays, and the friend is told why.
- If the app counted too many (it said 12, you did 10), a friend who watched the video can tap "Fix the count" and set the right number. Only lower, and not below half of what the app counted (below that, report the video). One say per friend; the card shows who changed it and from what.
- A friend whose reports are turned down three times in a day has to wait until tomorrow. Each friend can report a video once.
- Gems for quests and video dares are paid when the 24 hours are over, so a rejected video never pays. A key already earned for the day is kept.
- The check is rule-based, not a language model: it cannot see the video itself. It is a free, built-in judge you can swap for a stronger one later.
- Alone, nobody can report, so the video counts and is not stored in the cloud.

## Leaderboard and profiles

The Friends page has a leaderboard: most push-ups in total or today, for everyone you are friends with or for the group you picked, with your own rank ("You are #2 of 4"). Tap any name to open that person's profile: streak, best streak, push-ups, achievements and their latest videos, which you can watch and report.

## Group owners

Whoever creates a group owns it. The owner can add one of their own friends to the group (that friend becomes friends with everyone in it) and can hand the group to another member. If the owner leaves, the next member takes over.

## iPhone and Android

Videos from an iPhone (.mov, often HEVC) are converted in the browser to a normal H.264 MP4 before they are posted, so friends on Android and PCs can watch them. If the browser cannot convert (an old iOS), the original is posted with a warning.

## Navigation and weak connections

A side menu (a bottom bar on phones) splits the app into Home, Quests, Friends, Shop, Achievements and Feed. The shop follows the group you pick, so dares only go to people in that group. If requests come back slowly, an upload crawls or the phone goes offline, a banner says the lag is the person's own Wi-Fi or signal, not the app.

## Changing your name

Tap your name at the top to change it. You can do it once every 24 hours, and names stay unique.

## Gem shop: dare a friend

- **More push-ups:** +5 (10 gems), +10 (25), +25 (70), +50 (150), +100 (350). It raises that friend's target for today only, up to 100 extra a day.
- **Video dares** (5 to 30 gems): say who dared you, wide grip, slow reps, pause at the bottom, diamond push-ups, feet up. The reviewer sees the dare and can send the video back if it was not done.
- **A day off** (for yourself): skip today's push-ups and keep the streak. It costs 100 gems, and each day off in the last 7 days adds 50 gems to the next one.
- Dares only work on a friend who has not finished today and is not resting. A rest pass is the way out.
- Whoever finishes a dare earns half its price in gems.
- More chest prizes: **3 keys** (5%) and collectible **titles** (7%) shown next to your name. A title you already own pays gems.

## Look

Black, gray and white with one cyan accent. Dark mode is the default, with a light switch in the header (remembered per device). One font (IBM Plex Sans), Google Material Symbols for icons, no emoji, flat surfaces with no gradients or glow.

## Free forever, and storage that never runs out

Everything uses Cloudflare's free plan (Workers, D1 database, KV storage). No card is asked for.

- **Space:** the free KV storage is 1 GB. The app uses 800 MB of it (`STORAGE_LIMIT_MB`).
- **Automatic cleanup:** when storage passes 85% full, the oldest videos are scheduled for deletion. Each one shows a warning on the site ("will be deleted on ..."), and its owner gets a **Download it first** link. Two days later the video file is deleted. The push-up count and the streak are kept, so nobody loses progress. The newest video is never deleted. Cleanup also runs every night.
- **If it is truly full:** an upload is refused with a clear message until old videos expire.
- **Big videos:** KV holds 25 MB per file, so the browser shrinks bigger videos (540p, no sound) before upload. Shrinking runs in real time (a 30 second clip takes about 30 seconds) and needs the tab open. Very long videos, over about 1 minute, may still not fit.
- **Why not GitHub for old videos?** The repo is public and GitHub caps files at 100 MB, so private videos would leak. Download links let owners keep their own copies.
- **Sign-in speed:** the free plan allows about 10 ms of CPU per request, so PIN hashing is light by default (10000 rounds). Raise `PBKDF2_ITERATIONS` (max 100000) on a paid plan.
- Free plan limits: 100,000 requests a day, 1,000 video writes a day.

## Run it yourself instead (optional)

The same app also runs as a plain Node server (Node 22+, no dependencies), for example on a spare computer or VPS:

```
npm start
```

The first account becomes the owner. Data lives in `data/` (SQLite plus the video files). Options: `PORT`, `OPEN_SIGNUP=1`, `STORAGE_LIMIT_MB` (default 8000), `RETENTION_GRACE_SECONDS` (default 172800, which is 2 days).

To try the Cloudflare version locally: copy `.dev.vars.example` to `.dev.vars`, then `npm install` and `npm run dev:cloudflare`.

## Weekly winner

Weeks run Monday to Sunday. The member of a group (2 or more people) with the most approved push-ups in the week that just ended wins 1 key and 30 gems and wears the crown for the new week: once, they can dare anyone in that group for free (5, 10 or 25 extra push-ups, or any video dare). `/api/crown`, tested in `test/crown.api.test.mjs`.

## Uploading

Videos over 8 MB (and iPhone .mov files) are re-encoded in the browser before sending: WebCodecs hardware encoding through Mediabunny (loaded from a CDN), 540 px short side, about 1.2 Mbit/s, no audio. A 42 s clip of 12.5 MB becomes 6 MB in 5 s. Browsers without WebCodecs fall back to the old real-time method.

## iPhone and slow phones

The phone is kept awake (Wake Lock) while it checks and uploads, since iOS stops the work when the screen locks. The shrinking starts as soon as the count is shown, so it is mostly done when Post is pressed; every wait has a time limit and a fallback, so a stuck step cannot hang the upload. Pose detection uses the CPU path on iOS. Feet-up clips are checked twice (the network is not perfectly repeatable) and the higher count is kept when the two agree within 2.

## How it counts

1. In the browser, MediaPipe Pose finds 33 body points per frame in 3D.
2. `public/counter.js` computes the 3D elbow angle (shoulder-elbow-wrist), which doesn't change with camera angle. Frames where the body is upright, or the torso can't be seen, are ignored.
3. A rep is a drop below the bottom threshold and a return to the top. Thresholds adapt to each video.
4. Speed: the video is read at 10 frames a second, each frame is handed to the network at up to 1280 px while the next one is already being fetched (about 3 times faster than real time on a laptop). Below about 960 px accuracy dropped in tests, and 7 frames a second lost small reps, so 10 is the floor.
5. Feet-up and body-hidden clips: the plank check looks at a half-second window instead of single frames, and a second detector follows the shoulder height with a local threshold. It is used only when its reps are regular and it finds clearly more than the elbow detector. If the elbows are hidden, it falls back to how far the shoulders drop. The result shows a confidence (high, medium or low) and a graph of the detected reps.

The counting runs on the user's device, so a determined friend could fake a count. This is built for trust-based friend groups.

## Streak rule

The target grows by one each day: day 1 needs 1 push-up, day 2 needs 2, day 3 needs 3, and so on. All videos you post on the same day add up. Your streak stays alive until the end of today. Miss a day, or fall short of that day's target, and you start again at day 1.

## Tests

```
npm test                                              # streak rule, storage rule, counter on a simulated person (9 camera angles)
BASE=http://localhost:8787 node test/api.test.mjs     # accounts, invites, friends, streaks, against a running server
```

A ready-made GitHub Actions workflow is in `ci-pending/` (GitHub needs extra permission to add it: copy it to `.github/workflows/test.yml`). The API test works against either backend (Node `npm start` on port 3000, or `npm run dev:cloudflare` on port 8787).

### Results on real videos (a few free clips, so treat as a sanity check, not a benchmark)

| Clip | True reps | Counted | Confidence |
|---|---|---|---|
| Kettlebell crush-grip push-up, single side-view take (Wikimedia Commons, CC BY-SA 4.0) | 5 | **5** | high |
| Navy SEAL push-up tutorial, 6 camera angles with cuts and a talking head (Commons, public domain) | about 8 to 9 (my count by eye) | 7 | high (misleading) |
| Own phone clip, feet raised on a bench, side-ish view | 20 | **20** | high |
| Own phone clip, front view | 10 | **10** | medium |
| Army hand-release push-up test, wide shot with 3 people and close-ups (Commons, public domain) | about 6 (by eye) | 12 | low |

What this shows: a single, clean, whole-body take counts correctly. Edited videos with cuts, close-ups that crop the body, several people in frame, or unusual variations (hand-release) do not. The app marks those as low confidence, and the pose model can also invent a skeleton in logos or graphics (one phantom rep in the Navy clip). Film your set in one take with your whole body in view.

The simulation is not a real accuracy number. Open `/bench.html` to measure real videos: drop several, type the true count of each, and it reports exact and within-1 accuracy.

## Credits

Pose estimation by [MediaPipe](https://ai.google.dev/edge/mediapipe) (Apache-2.0), loaded from a CDN at runtime.

## License

MIT

## Own address (no account name in it)

The public site is a Cloudflare Pages project, so its address is `<project>.pages.dev` instead of `<worker>.<account>.workers.dev`. Build and publish with:

```
sh build-pages.sh
cd pages && npx wrangler pages deploy --branch main
```

`pages/wrangler.jsonc` points at the same D1 database and KV namespace. Set the secret once with `npx wrangler pages secret put SETUP_CODE --project-name onemore`. The Worker in `wrangler.jsonc` stays only for the nightly cleanup cron and has no public address.

## Private videos, public sign-up

- **Videos are private.** A video is kept in the cloud only until a friend has looked at it (accepted or sent back). Then the file is deleted. Counts, streaks and rewards stay. The person keeps the original on their own device (browser storage, with a "Save to this device" link). A video that counts at once (no friends yet) is never stored in the cloud. A video nobody reviews for 7 days is dropped and does not count. At most 5 videos can wait for review per person. Set `DELETE_AFTER_REVIEW=0` to keep videos until the storage guard removes them.
- **Public sign-up** (`OPEN_SIGNUP=1`, set in `pages/wrangler.jsonc`): anyone can create an account, but strangers see nothing of anyone else until they connect through an invite link. Bot protection without any third party: the browser solves a small signed puzzle (about a second), a hidden trap field, each puzzle works once, 3 sign-ups per network per day (`SIGNUPS_PER_IP_DAY`) and at most 500 accounts (`MAX_USERS`). Invite links skip the check.

## Notifications (video to review)

When someone posts a video, every friend (so everyone in their groups) gets a push notification: "Video to review". It uses standard Web Push, free, no account at any other service. Keys: `VAPID_PUBLIC` is a normal variable (in `pages/wrangler.jsonc`), `VAPID_PRIVATE` is a secret (`wrangler pages secret put VAPID_PRIVATE`). Make a pair with `node -e` and `crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })`. The code is in `worker/push.js` (no library), the service worker in `public/sw.js`. Each person turns it on with the bell in the top bar. On an iPhone, Apple only allows this for apps added to the Home Screen (iOS 16.4 or newer). Tests: `node test/push.test.mjs` (checks the encryption against the example in RFC 8291).
