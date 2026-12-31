# Proving it with a real Claude

Nothing here has been proven with a real Claude yet. Every test so far uses a scripted fake Claude. This page is the plan for the first real proof. Run it on a computer where Claude Code is signed in, in a new folder of its own, away from other work.

Until pull request #6 is merged, `build` exists only on its branch, so the commands below name it: `github:ichillous/lightsout-harness#claude/lightsout-harness-v1-b6m5gb`. After the merge, drop everything from `#` on.

## 1. Small run first (checks the loop, uses little of the plan)

```
mkdir proof-small && cd proof-small
npx -y github:ichillous/lightsout-harness#claude/lightsout-harness-v1-b6m5gb build "A to-do list web app. People add, tick off and delete tasks. Tasks stay after a restart." --sessions 15 --session-usd 3
```

Pass when: it ends with "Your app is running", the page opens, and `.lightsout/build/REPORT.md` shows every feature passed or says why one is blocked.

## 2. The big before-and-after

Use the same paragraph for both runs:

> A booking app for a barbershop. Customers pick a barber, a service and a free time, then get a confirmation page. Barbers sign in, set their hours and days off, and see their day. The owner adds barbers and services with prices, sees all bookings, cancels one with a reason, and sees weekly totals. No double bookings. Works on a phone, with a menu.

- **Before:** in a new git folder, check out `1e2a87c` of this repo and run `node <repo>/cli/lightsout-harness.js run "<paragraph>"`.
- **After:** in a new folder, run `npx -y github:ichillous/lightsout-harness#claude/lightsout-harness-v1-b6m5gb build "<paragraph>"`.

## 3. How to score both (the same for each)

Open each app the way a person would, and tick what works:

1. Customer sees barbers and services.
2. Customer sees only free times.
3. Customer books and gets a confirmation page.
4. Two people can't book the same barber at the same time.
5. Barber signs in.
6. Barber sets hours.
7. Barber sets a day off, and that day shows no times.
8. Barber sees their bookings for the day.
9. Owner signs in.
10. Owner adds a barber.
11. Owner adds a service with a price.
12. Owner sees all bookings.
13. Owner cancels a booking with a reason, and the time frees up.
14. Owner sees weekly totals that add up.
15. Bookings are still there after a restart.
16. A customer can't open the owner pages.
17. Phone width: a menu opens and every page works.
18. It started with one command, with no fixing by hand.

Write down for each run: the score out of 18, minutes, sessions, and the cost or plan usage the run printed.
