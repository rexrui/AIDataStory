# Video Remix 2.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** stable account codes and an edit-only private runtime.
**Architecture:** Fastify owns identity. The isolated Skill owns jobs and media. The gateway maps only the verified owner and slug.
**Tech Stack:** Node 24, PostgreSQL, Python 3.12, FFmpeg, Seedance.
## Global Constraints
No user files, live config, private Skill source or credentials in Git. No paid generation in tests. Preserve existing sessions and CLI contracts.

### Task 18: User codes
- [ ] Cover required registration, invalid, case duplicate, reserved codes, immutable settings and existing member first claim in apps/server/test/user-code.test.mjs using real PGlite. Adjust registration fixtures in tests and browser scripts, preserve old-account tests. Run with Node 24, expect failure without user_code.
- [ ] Add apps/server/migrations/014-user-code.sql with nullable users.user_code, unique index on lower(user_code), check constraints and trigger refusing changes after assignment. New registration requires 3–32 ASCII letters/digits/_/- starting with letter, reserved system names rejected. No nickname fallback. Do NOT bind production owner in migration; controller handles privately.
- [ ] Update apps/server/src/identity/store.ts, views.ts and src/app.ts: atomic registration and settings, old member may claim once, prevent changes and conflicts, preserve capitalization and nickname editing. Show read-only code with working copy control once bound. Keep CLI login working and check CLI implications. No route or deployment work in this task.
- [ ] Run npm --prefix apps/server test with Node 24, verify no failures. Commit only your files, no push.

### Task 19: Private package and integration
- [ ] Test original-track mux with ffprobe -show_data_hash sha256, silent source, offset selection, identity of outside frames; negative cases: no authorized reference, duplicate and uncertain submission.
- [ ] Replace private scripts/server.py and web/studio.js, add edit.py, package only runtime dependencies. POST api/jobs validates spec and files; POST api/jobs/{id}/render requires X-Confirm: generate. Verify with python -m unittest discover and Chrome.
- [ ] Install gateway mapping after verifying asset owner. Test both addresses, health, unknown owner 404 and no-token 401. Update docs/video-remix-pilot.md and private asset through authenticated save, download and compare SHA-256, preserve rollback.
