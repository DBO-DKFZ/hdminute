# Heidelberg Prevention Minute – Web App

Delivers one prevention video per school day over two months. Each video is followed by a quiz question that earns class points. The app also handles questionnaires and a class competition, and includes a protected operator area for content management and research exports.

It implements *Web_App_Functional_Requirements1_EN.docx*.

- **Student app** (`/`): German UI, optimised for iPads.
- **Operator area** (`/admin`): English UI, role-based access.
- **Stack:** Node.js ≥ 18, Express, SQLite (`better-sqlite3`). There is no build step, and the front end is plain JavaScript.

## Quick start

```bash
npm install
npm run seed-demo        # optional: demo schools, classes, months, holidays, sample questionnaire
npm start                # http://localhost:3000  (operator area: /admin)
```

On first start, an operator account `admin` is created. Its password is printed to the console, or set it in advance with `ADMIN_PASSWORD=...`. Change it after the first login. Further accounts can be created in the operator area under *Staff accounts*, or with `npm run create-staff -- <user> <admin|content|research|classview> <password>`.

To get a working pilot after `seed-demo`:

1. *Videos & quizzes*: upload videos, enter the quiz question and answer key, then **publish** and **activate** each one.
2. *Monthly pools*: tick the videos for "Monat 1" and "Monat 2".
3. *Class ranking*: choose the method, preview it, and **publish**.
4. Use *Dashboard → Preview participant view* to step through the student flow. Preview data never appears in exports or rankings.

`npm test` runs an end-to-end API test (26 scenarios) against a throw-away database.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATA_DIR` | `./data` | SQLite database and uploaded media |
| `ADMIN_PASSWORD` | random | Password of the first `admin` account |
| `TRUST_PROXY` | – | Set (e.g. `1`) when running behind a reverse proxy, so secure cookies work |
| `VIDEO_CONVERSION` | on | `off` turns off *Convert for iPad* |
| `FFMPEG_PATH` | bundled | ffmpeg binary for video conversion (default: the one installed by `ffmpeg-static`, else `ffmpeg` on the PATH) |

## Production notes

- **Serve it over HTTPS** (reverse proxy such as nginx or Caddy, with `TRUST_PROXY=1`). iPads keep the device association in an HttpOnly cookie (400 days) plus `localStorage`. Students should add the page to the home screen.
- **Video format:** MP4 (H.264/AAC) for iPad Safari. Uploads (up to 1 GB each) are stored as uploaded. Accepted file types: videos .mp4, .m4v, .mov, .webm, .mkv, .avi, .ogv, .mpg, .mpeg, .3gp; thumbnails .jpg, .jpeg, .png, .webp, .gif (other files are refused, because uploads are served from the app's own address). For a video that does not play on iPads, *Convert for iPad* on the video's page converts its current file on the server, changing as little as possible: a file that already looks compatible (H.264 8-bit 4:2:0, at most 2560 px on the long side, at most 60 fps, AAC or no audio) is only repackaged as MP4 with the index at the front for streaming, video unchanged bit for bit; if only the audio is incompatible, only the audio is converted; anything else (e.g. larger than 2560 px, HEVC, 10-bit) is re-encoded at near-lossless quality (H.264 CRF 17, no bitrate cap), scaled down to 2560 px if needed. If a repackaged file still does not play, *Re-encode anyway* forces a re-encode. Conversions run in the background at low CPU priority with progress on the page; the current file stays in use until done, publishing waits for it, failures are shown and keep the file, and every conversion is in the change log. Publish afterwards to deliver the converted file. The ffmpeg binary comes with `npm install` (`ffmpeg-static`, downloaded on install). Media is served with HTTP range support.
- **Server logs:** the nginx config logs this site to `/var/log/nginx/hdminute/` with shortened IP addresses, and `deploy/logrotate-hdminute` deletes those logs after 7 days. The privacy page (`/datenschutz`) states both, so keep them in step if you change either.
- **Backups:** back up `DATA_DIR` (the `app.db*` files and `uploads/`). For a hot backup use `sqlite3 data/app.db ".backup backup.db"`.
- **Media URLs:** uploaded files (including drafts) are reachable by their random file name. The app does not expose these names to students before publication.

## Roles

| Role | Access |
|---|---|
| Technical administrator | Everything, including staff accounts |
| Content manager | Schools, classes, groups, participants & codes, videos, pools, calendar, questionnaires, ranking configuration, change log |
| Researcher | Research exports (including individual questionnaire responses), ranking view, change log |
| Class view | Aggregated class ranking only |

## How the requirements are implemented

| Requirement area | Implementation |
|---|---|
| School → class → code entry | Classes are filtered by school. Codes are exactly 6 characters (A–Z, 0–9), stored upper-case with leading zeros kept. A participant is identified by class + code, so the same code in another class is a separate record. Each record has a stable internal ID (`P…`). |
| Remembered participant | A device token is kept in an HttpOnly cookie and in `localStorage`, so closing the app, restarting the iPad or inactivity needs no re-entry. *Abmelden* revokes the token only; no data is deleted. Re-entering school, class and code resumes the existing record. |
| Conflicts & recovery | First-time and returning entry are separate paths. A first-time entry with a code already in use shows a conflict screen (correct the code, continue as returning, or notify the study team). Help screens create anonymous support reports. Operators correct school, class or code (reason required, logged, optional moving of class points), exclude duplicates (data kept), and reset devices. Records are never merged. A written recovery procedure is in *Participants & codes → Recovery procedure*. |
| Sign-in text | The label above the code field on the student sign-in screen can be edited under *Schools & classes → Sign-in screen text* (changes are logged). |
| Class size limits | Each class can have a maximum number of participants (*Schools & classes → Edit class*; empty = no limit). A full class refuses new registrations (also operator moves and reactivations into it); returning participants can always sign in. Lowering a limit below the current count removes nobody. |
| Monthly pools & playlists | Pools are operator-configured per month, and topic labels never restrict them. A random per-participant order is generated on first access to a month. Pool changes keep completed items; removed or deactivated videos are not served; new videos are inserted at a random gap in the *remaining* list without reshuffling it. New pool videos (and re-activated pool videos) are inserted into every existing playlist immediately. Without unplayed items left, the new video becomes the next one. In *Participants & codes → Manage*, operators see each participant's playlist per month in playback order with played/next/unplayed status, can reorder unplayed videos, remove them, or add any published video (at a random position, as next, or at the end). Manual additions are served even if the video is not in the month's pool. |
| Daily delivery | Enforced on the server, so it does not depend on device or reload. There is at most one activity per participant per active school day (also a unique DB index). Configurable: pilot dates, time zone, school weekdays per school, holidays and pauses (global or per school), missed-day policy (*catch up* / *skip*), and resuming during pauses. Resuming an interrupted activity uses that day's allowance. |
| Video & quiz | Loading indicator; big play button if autoplay is blocked; manual loop. *Weiter* stays hidden until one complete playback, measured as continuous playback time (seeking doesn't count) and checked on the server for plausibility (elapsed time ≥ 90 % of the duration). Reaching the end never opens the quiz. The quiz has one question and three options; the answer key never reaches the client. Scoring is server-side and idempotent, with feedback afterwards and one rating (👍/😐/👎). Tapping *Video starten* opens the video full screen (browser full-screen mode where supported, otherwise a full-viewport player) and starts playback; leaving the video exits full screen. |
| Class ranking | One point per correct answer, credited once to the class. Method is *total* or *per eligible participant*, with recorded fixed denominators. The draft → preview → publish flow is logged. The display shows raw points, denominator, score, rank, ties, reporting period and a school filter. Only intervention classes compete. Students see only class totals. |
| Questionnaires | Any number of questionnaires. Question types: exactly-5-option scales, and single choice with n options. Each option has a label, a response code and a score value, configured independently. Overall score: sum, mean or prorated sum over the selected items, with a missing-answer rule (ignore, zero, require all, minimum N). Drafts autosave; preview with live score check; immutable published versions. Responses keep the version they were answered with. Partial saving is configurable, and interrupted sets are identifiable. |
| Administrations | Each administration of a questionnaire has its own ID, label, window, order, required/optional flag and target (all, or selected groups, schools or classes). Required ones block the daily video. Deactivation stops new submissions and keeps all data. |
| Study groups | Intervention and control groups are assigned per school, and a class assignment overrides it. Control participants get questionnaires only: video, quiz and ranking endpoints return 403 even for direct calls. Each group's view can be previewed. |
| Video conversion | On request (*Convert for iPad*), a video's file is prepared on the server for iPad playback, re-encoding only when needed (see *Production notes*), with progress, errors and the change log (`video_converted`, `video_conversion_failed`). |
| Operator area | Login, roles, drafts and previews before publication, and version history for videos (including answer keys) and questionnaires. Used questionnaires, schools and classes can only be archived, not deleted; videos can be archived or deleted (see interpretation 10). Confirmation dialogs guard destructive actions. Every change goes to the change log (timestamp, user, role). |
| Connection errors | The student app shows an offline banner and retries automatically. Quiz results are shown only after the server confirms them, and the last valid state is reloaded after reconnection. |
| Exports | CSV (UTF-8) per file or as a ZIP, with filters for school, class, group, administration and date range. Files: participants, participant_history, activities, playback_events, playlists, questionnaire_responses (long format with missing flags), questionnaire_scores, questionnaire_config, videos, ranking, and a data dictionary. `video_statistics.csv` has one row per video: times shown, average repeat plays per session, rating counts and % correct quiz answers (also linked from *Videos & quizzes* for export roles). |

## Interpretations & assumptions

These are decisions the requirements leave open. Please review them.

1. **Unassigned study group** is treated as intervention.
2. **Activity completion** means the quiz answer is submitted. The rating is optional: it is offered after the feedback and again on the home screen if skipped.
3. **"Skip" missed-day policy:** each active school day since the participant first opened that month consumes one playlist slot, and slots of missed days are marked *skipped*. **"Catch up"** (the default) continues with the next video, one per day.
4. **Video removed mid-activity:** the unfinished activity is marked *cancelled* (kept in the export) and does not use the daily allowance.
5. **Questionnaire version pinning:** a response set stays on the version it started with once it has answers. Without answers it moves to the newest published version.
6. **Class corrections:** by default, a corrected participant's class points move to the corrected class. The operator can untick this.
7. **Full-playback detection** documents delivery, not attention, as the requirements note. Files without duration metadata skip the server plausibility check.
8. **Video statistics:** a *viewing session* is an activity in which playback started; *repeat plays* are complete playbacks beyond the first (loops and replays from the quiz), averaged over all sessions including those with none.
9. **Deleting participants** removes the record and all its data permanently (activities, points, answers, playlists, responses, devices, history); a reason and the typed code are required, and the deletion is kept in the change log. *Exclude* remains the option that keeps data.
10. **Deleting videos**: a video never shown to participants is removed completely. A video that has been shown needs a reason and the typed video number; its files, quiz and pool memberships are removed and it disappears from the operator area and from all unplayed playlist entries (an unfinished activity with it is cancelled, so the participant can start the next video). Participants' activities, answers, points and ratings are **kept**, as are its published versions, so exports and rankings stay complete (`videos.csv` → `deleted_utc`, `video_statistics.csv` → `deleted`). The deletion is logged.

## Project structure

```
server/
  index.js            Express app, security headers, static files, first-run admin
  db.js               SQLite schema & settings
  auth.js             staff sessions, roles/permissions, participant device tokens, audit log
  calendar.js         school-day logic (time zone, weekdays, pauses, months)
  delivery.js         groups, pools, playlists, daily activity rules
  questionnaires.js   config validation, scoring, availability/targeting
  ranking.js          class ranking
  export.js           CSV/ZIP export & data dictionary
  media.js            background video conversion (ffmpeg)
  routes/student.js   student API (/api/s)
  routes/admin.js     operator API (/api/a)
public/               student app (index.html, student.js, student.css)
public/admin/         operator area
scripts/              seed-demo, create-staff, smoke-test
```
