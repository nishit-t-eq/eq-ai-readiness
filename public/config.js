// ============================================================================
//  AI Vibe Check: settings. Fill in APPS_SCRIPT_URL (see README.md).
// ============================================================================
window.SURVEY_CONFIG = {
  // 1. People type their name and work email. Only emails on this domain are accepted.
  //    It must match ALLOWED_DOMAINS in apps-script/Code.gs.
  ALLOWED_DOMAIN: "equestsolutions.net",

  // 2. The web app URL from Apps Script > Deploy > Manage deployments.
  //    Looks like: https://script.google.com/macros/s/AKfycb.../exec
  //    Until this is filled in, the site runs in demo mode and saves nothing.
  APPS_SCRIPT_URL: "https://script.google.com/macros/s/AKfycbxmO1Vi70arGfVeYprbBlwHXu_R3YBrWcUF2g9czSJZ65Pwje7haszI6nGtKYzhI9zm5Q/exec",

  // Show "Nice one" or "Not quite" right after each quiz question. The first pick is locked in.
  REVEAL_ANSWERS: true,

  // Title shown in the browser tab and on the welcome screen.
  TITLE: "AI Vibe Check",
};
