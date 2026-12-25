# App controls on websites: ledger

App controls (Android, `feat/cross-app-controls-android`) compared with the extension. The extension
covers websites only, so anything about installed apps is not applicable (N/A). Friends is not in this pass.

| Android feature | Extension | Where |
|---|---|---|
| Master switch | Had it. Now also counts with no rule set, as on Android | `js/study_ui.js` |
| Block or limit short videos per service | Had the switches; they only worked on the video site. **Now work on every listed site** | `js/app_controls_web_background.js` |
| Daily limit of N videos | Had it per open page: a reload reset it and the day was UTC. **Now one count per local day, kept across reloads and restarts** | `js/shared/web_short_counter.js` |
| Count in every supported service, no rule needed | **Added** | same |
| "Not counted" instead of 0 (more than an hour off) | **Added**, same one-hour rule | same |
| Today total and 7-day chart | **Added** | `shortVideosTodayCard` |
| Start focus (15 min to until tomorrow, +15 min, End early) | **Added** (only showed a lock started on a phone) | `focusNowCard` |
| Blocked websites | Saved but only enforced on the video site. **Now enforced everywhere** | `html/blocked.html` |
| Groups: block, minutes, schedule | Same gap. **Now enforced; minutes tick while the site is in front**. A group synced from a phone covers those apps' websites | background |
| Schedules and Quick lock synced from a phone | Honoured on the video site, now everywhere | background |
| Quick lock and Strict mode refuse a parent's extra time | Read the wrong field, so they never did. **Fixed** | `js/background.js` |
| "Why are you opening this?" | Had it; now on the blocked page too | `js/blocked_page.js` |
| Ask parent for extra time | Had it; now on the blocked page too | same |
| Parent sees a child's use | Had minutes and blocks. **Now the short-video count, or that it was not counted** | `js/shared/ask_parent.js`, `js/tab-view.js` |
| Focus streak | Had it | |
| Backups and sync | Rules travel; counts stay on the device, as on Android | |
| Breathing pause, tab covers, counter pill, nudges over an app | N/A (Android draws over other apps) | |
| App list, per-app rules, uninstall protection, battery and autostart help | N/A | |
| Friends | Not in this pass | |
| Skip AI-labelled videos | **Added**, per profile. The platform's label is only in the watch page's data, so labelled videos are remembered (device only, newest 2,000) and hidden everywhere after that | `js/filter_logic.js`, `js/shared/ai_labelled_videos.js` |
| Strict timer set on a phone | Was not recognised. **Now counts**, and "End early" is hidden while it runs | `isStrictActive` |
| Older rules from another device | Could drop or shorten a running lock. **Now the longer lock wins** (Android FocusLockMerge) | `js/shared/study_model.js` |

## How it works

The `tabs` permission, already granted, shows the background each tab's address. **No new permission.** A
blocked site is replaced by the extension's own page; on the video site the existing card is used.

- On disk: numbers per day only. Addresses and IDs of counted videos stay in session memory. Sites that no
  rule names are never recorded.
- A one-minute alarm runs only while a site with a rule is in front.

## Limits

- TikTok's For You page keeps one address while videos change, so its videos can't be counted. Opening one
  video, or blocking TikTok, works. The card says so.
- Counts are for this browser only. They are not added to the phone's.
- Private windows are covered only if the person allows FilterTube there.
- Firefox older than 115 has no session memory: a blocked page may lose track of the site and show the
  general message.
- "Skip AI-labelled videos" travels in backups but not in settings sync: released phones refuse a sync
  that carries a switch they don't list.
