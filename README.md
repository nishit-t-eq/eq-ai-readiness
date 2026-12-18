# AI Vibe Check

A fun, quiz-style AI readiness survey for the whole team. People type their name and work
email, play through flashcards, prompt battles, prompt challenges with a
pretend AI, and quick questions, and get an "AI vibe" at the end. Every answer lands in a
Google Sheet, one row per email, and the same email can't submit twice.

## What people go through

Everyone answers 43 questions (plus one optional comment box), which takes about 22 minutes.
There's no timer. The welcome screen shows the time.

| Part | Questions | What it covers |
| --- | --- | --- |
| About you | 2 | Their team and how long they've used AI |
| AI know-how | 8 | Flashcards and quiz questions on prompting, agents, skills, tokens and safe use |
| Prompt lab | 4 | Pick the better prompt, and one prompt challenge |
| Your AI habits | 7 | Tools, how often, what for, at work and at home |
| Language and trust | 6 | Hindi, Gujarati and other languages and why, how accurate they find AI, how they check it, what they share |
| Your field | 8 | A set for their field, with two prompt challenges |
| Your dream AI kit | 8 | Paid subscriptions: should the company provide them, pros, cons, wish list, confidence |

The team they pick decides their field set:

| Field set | Teams on the list |
| --- | --- |
| Front end | Front end, Shopify |
| Back end | Back end, Full stack |
| Mobile | Mobile |
| QA | QA |
| DevOps | DevOps |
| SEO and marketing | SEO |
| Sales and business development | Sales, Business development |
| HR | HR |
| Leadership | Leadership |
| Other teams | Design, Project management, Admin, Other |

Every field set has the same size, so the time is about 22 minutes for every role.

**Prompt challenges.** Each person gets three. They read a short work situation, write the
prompt they'd really use (any language), and press "Send to AI". A pretend AI "thinks" for a
moment and types a canned reply. A vague prompt gets a reply that asks for more detail. Then
they either send one follow-up or tap "I'm happy with this". No real AI is called. Each
challenge shows 0 to 5 stars, a rough guide based on length, context, format and a few English
keywords. A good prompt written in Hindi or Gujarati can get fewer stars than it deserves, so
read the prompts themselves in the Sheet.

```
public/            The website that Netlify serves (no build step)
  config.js        The one value you fill in (the Apps Script address)
  questions.js     All questions, in one place
  scoring.js       How the 0 to 100 score is worked out
  shuffle.js       Per-person shuffling of questions and options
  app.js           The quiz itself
apps-script/       The Google Apps Script that writes to the Sheet
netlify/functions/
  otp.mjs          Sends and checks email codes through Brevo (off until you add the Brevo details)
tests/             Automated tests
QUESTIONS.md       Every question in plain text, for review
netlify.toml       Netlify settings
```

Setup takes about 10 minutes. You'll need to be signed in to Google with your work account.

---

> **Already done for eQuest (Dec 18, 2026):** the Sheet "AI Vibe Check responses" exists, the script is deployed (Execute as Me, access Anyone), and its web app URL is already in `public/config.js`. Skip to step 4. Steps 1 to 3 are here in case you ever need to set it up again.

## 1. Create the Google Sheet and the script

1. Create a new Google Sheet, for example "AI Vibe Check responses". Keep it private to the people who should see results.
2. In the Sheet, open **Extensions > Apps Script**.
3. Delete what's in `Code.gs` and paste in everything from `apps-script/Code.gs`.
4. Optional: click the gear icon (**Project Settings**), tick **Show "appsscript.json" manifest file in editor**, then open `appsscript.json` and replace it with `apps-script/appsscript.json`. This limits the script to the one Sheet it lives in.
5. In `Code.gs`, check `ALLOWED_DOMAINS` at the top. It's set to `equestsolutions.net`. Add other domains if you have more than one.
6. Save. The **Responses** and **Activity** tabs are created by the script the first time someone sends an answer. To create them straight away, choose the `setup` function in the toolbar and click **Run**.

## 2. Deploy the script as a web app

1. Click **Deploy > New deployment**, then the gear icon next to "Select type" and choose **Web app**.
2. Set **Execute as: Me** and **Who has access: Anyone**.
   "Anyone" is needed because the website calls the script from people's browsers without a Google sign-in. The script only accepts emails on your domain.
   If "Anyone" isn't offered, your Google Workspace admin has turned off public Apps Script web apps; ask them to allow it for your account.
3. Click **Deploy**. Google asks you to approve access to the Sheet; approve it with your work account.
4. Copy the **Web app URL** (it ends in `/exec`).

Whenever you change `Code.gs` later, use **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**. The URL stays the same.

## 3. Fill in the website setting

Open `public/config.js` and paste the web app URL into `APPS_SCRIPT_URL`. `ALLOWED_DOMAIN` is already set to `equestsolutions.net` and must match `ALLOWED_DOMAINS` in the script.

Until `APPS_SCRIPT_URL` is filled in, the site runs in demo mode and saves nothing.

## 4. Deploy on Netlify

1. Push this folder to a Git repository (GitHub, GitLab or Bitbucket). A private repository is a good idea.
2. In Netlify, choose **Add new site > Import an existing project**, pick the repository, and deploy. `netlify.toml` already tells Netlify to publish the `public` folder with no build command, and where the email code function lives.
   Email codes need this kind of deploy (from Git, or with the Netlify command line). Dragging the `public` folder into Netlify leaves the function out, and the quiz then runs without codes.
3. Under **Site configuration > Change site name**, pick a friendly name.

## 5. Do a test run

1. Open the site, type your name and work email, and finish the quiz.
2. Check that a row appears in the **Responses** tab.
3. Open the site again with the same email: it should say you've already done it.
4. Delete your test row from **Responses** (and your rows in **Activity**) so you can take the quiz for real.

That's also how you let someone retake it: delete their row in **Responses**.

You can click through the quiz without any setup by adding `?demo=1` to the address, or by opening it before `config.js` is filled in. Demo mode sends nothing to the Sheet.

## Who is taking part: name and email, with an optional email code

People type their name and work email on the first screen. The site and the script both check that the email ends in `@equestsolutions.net`, and treat it in lowercase with spaces trimmed, so `Asha@EquestSolutions.net` and `asha@equestsolutions.net` count as one person. Each email can submit once. The browser remembers who is taking part, so a reload carries on where they were, and "Not you?" at the top goes back to the form.

Without email codes, nothing proves that people typed their own email. Someone could type a colleague's email, or make up an address on your domain, and the script would accept it. The one-per-email rule is then only as strong as people's honesty. A typo also makes a new "person". Glance over the Email column for names you don't recognise. Turning on email codes, below, closes most of this gap.

## Email codes through Brevo (optional)

When this is on, people type their name and email, get a 6-digit code by email, and type it in before the quiz starts. A code works for 10 minutes. Once someone has confirmed their email, that browser stays confirmed for 24 hours, so a reload doesn't send another code. When the Brevo details below are empty, there is no code step and the quiz works as before.

### Turn it on

1. **In Brevo, add a sender.** Go to **Senders, domains & dedicated IPs > Senders** and add the address the codes should come from, for example `no-reply@equestsolutions.net`. Verify it. Authenticating the whole domain in the same area helps keep the codes out of spam.
2. **In Brevo, make an API key.** Open the account menu, then **SMTP & API > API keys > Generate a new API key**. It starts with `xkeysib-`. The SMTP login and password on the same page won't work here: the function uses the API key.
3. **In Netlify, add the variables.** Open the site, then **Site configuration > Environment variables > Add a variable > Add a single variable**. Add each one below. Under **Scopes**, keep **All scopes** or at least **Functions**, and use the same value for every deploy context.

| Variable | Needed? | What to put in it |
| --- | --- | --- |
| `BREVO_API_KEY` | Yes | The Brevo API key from step 2 |
| `OTP_FROM_EMAIL` | Yes | The sender address you verified in Brevo in step 1 |
| `OTP_FROM_NAME` | No | The sender name people see. "AI Vibe Check" if empty |
| `OTP_SECRET` | Recommended | A long random text, 40 characters or more, that you keep private. Needed for the Apps Script check below |
| `ALLOWED_DOMAIN` | No | The email domain that may take part. `equestsolutions.net` if empty |

4. **Redeploy.** Go to **Deploys > Trigger deploy > Deploy site**. The function only sees new or changed variables after a deploy.
5. **Check it.** Open the site. The line under "Let's go" should now end with "We'll email you a code to confirm it's you."

Codes are on only when both `BREVO_API_KEY` and `OTP_FROM_EMAIL` have a value. To turn them off, delete either one and redeploy (and see the warning below).

### Stop people skipping the code (recommended)

On its own, the code step lives on the website. The Apps Script web app is open to anyone, so a person who knows its address could still send answers straight to it without a code. To close that gap, the script can check that each person confirmed their email:

1. Set `OTP_SECRET` in Netlify as above, and redeploy.
2. In the Apps Script editor, click the gear icon (**Project Settings**), scroll to **Script properties**, click **Add script property**, and add `OTP_SECRET` with exactly the same value.
3. Paste the new `apps-script/Code.gs` into the editor, save, and publish it with **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**.

> **Important:** once the script has `OTP_SECRET`, it refuses anyone who hasn't confirmed their email with a code. If you later turn codes off in Netlify, delete the script property too, or nobody will be able to take part.

### What the code check can and can't do

- It proves the person could read that inbox. It doesn't stop someone who has access to a colleague's inbox.
- The limits on wrong codes (5 tries per code) and on sending (3 codes per email every 10 minutes) are held in the memory of the running function. They slow people down but aren't guaranteed, because Netlify can run several copies of the function at once.
- Each code is one email from your Brevo account, so check your plan's daily sending limit before you share the link with everyone.
- Nothing is stored for the codes: no database, no extra Sheet tab.

---

## Reading the results

**Responses** tab, one row per person:

| Column | What it means |
| --- | --- |
| Submitted at, Email, Name | As they typed them. The email is lowercased; it is not verified |
| Team, Track | The team they picked, and the group of role questions they saw |
| Score (0-100), Vibe | Overall readiness: AI Curious (0-24), AI Explorer (25-49), AI Power User (50-74), AI Wizard (75-100) |
| AI know-how %, Prompting %, Hands-on use %, Confidence % | The four parts of the score. Weights: 25, 25, 30, 20 |
| Quiz correct | Right answers on the quiz questions |
| Minutes taken | From pressing "Let's go" to sending |
| Tab leaves, Restarts (browser) | Counted on their device |
| Leaves, Restarts logged (server) | Logged to the Activity tab as they happened, so clearing browser data can't hide them |
| Paste attempts, Copy attempts | Blocked attempts to paste into answers or copy questions |
| Raw answers (JSON) | Every answer in machine-readable form |
| One column per question | Readable answers. Quiz answers start with ✔ or ✘ |
| Three columns per prompt challenge | The prompt exactly as written, the follow-up (or "Happy with the first answer"), and the stars |

People in different fields see different questions, so each person fills only the columns for the questions they saw. New columns are added the first time someone answers a question.

**Activity** tab: a log of every time someone left the quiz or was sent back to the start.

The score is worked out in the person's browser. The raw answers are stored too, so it can be recalculated if you ever need to.

## How the anti-cheating works, and its limits

- Leaving the tab or window (switching tabs, apps or windows, minimising, or locking the phone) for more than a second counts as one leave. Reloading or closing the page mid-quiz counts too.
- People get 3 warnings. The 4th leave sends them back to the start with their answers cleared and a fresh question order.
- The count is kept across reloads and logged to the Sheet as it happens.
- Copying question text and pasting into answers are blocked and counted.
- Quiz answers lock after the first pick, so going back to change them doesn't help.
- Question order is shuffled within each part for every person, and so are quiz options.

What it can't catch: a second device such as a phone, another person sitting nearby, a browser extension that injects text, or a split screen where the other window is never clicked. Treat the numbers as signals to read alongside the answers, not as proof.

## Changing things

- **Questions**: edit `public/questions.js`. Keep the `id` the same if you only change wording, since the Sheet columns are keyed by it. Run `node scripts/questions-to-markdown.mjs` to refresh `QUESTIONS.md`.
- **Allowed email domain**: `ALLOWED_DOMAIN` in `public/config.js` and `ALLOWED_DOMAINS` in `Code.gs`. Keep them the same.
- **Warnings before restart, grace period, paste blocking, showing right answers**: optional settings `MAX_WARNINGS` (3), `LEAVE_GRACE_MS` (1000), `BLOCK_PASTE` (true) and `REVEAL_ANSWERS` (true). Add them to `public/config.js` to change them.
- **Animations**: the pretend AI's thinking and typing can be sped up tenfold with `FAST_ANIMATIONS: true` in `public/config.js` (the tests use this).
- **Which team gets which field set**: `ROLE_TRACKS` near the top of `public/questions.js`.
- **Colours and fonts**: `public/styles.css`.

## Running the tests

```
npm test                 # question bank, scoring, shuffling, the Apps Script logic and the email codes
npm i -D playwright && npx playwright install chromium   # once, for the browser test
npm run test:e2e         # full browser run on desktop and phone sizes
```

The browser test types names and emails like a person would and runs the real `Code.gs` against an in-memory Sheet.

Screenshots from the test run are in `docs/screenshots`.
