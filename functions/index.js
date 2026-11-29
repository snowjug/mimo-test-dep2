const { onRequest } = require("firebase-functions/v2/https");
const app = require("./src/server");

// GMAIL_APP_PASSWORD is a Secret Manager secret on the live function; it must be bound here (not written to .env).
// Capacity: 10 instances x 256 MiB was the ceiling at lunch rush. 50 instances x 512 MiB gives headroom for peaks; the
// cost only grows when traffic actually needs the instances. Concurrency (80 per instance) is unchanged.
// GUARDIAN_MASTER_KEY (MIMO Edge Guardian, Phase 2A/2B design) is declared here the same way — bound from Secret
// Manager at runtime, never written to .env or source.
//
// JWT_SECRET / ADMIN_EMAIL / ADMIN_PASSWORD moved here from functions/.env (now functions/.env.local, which
// Firebase never bundles into a deploy — see functions/dev.js). They used to be plain values in functions/.env,
// which Firebase DOES bundle into every deploy; that accidentally shipped local-dev-only placeholder values
// (including JWT_SECRET) to production. Real values now live only in Secret Manager, injected at runtime exactly
// like GMAIL_APP_PASSWORD/GUARDIAN_MASTER_KEY -- src/config/env.js and admin.controller.js are unchanged, since
// both already read these from process.env directly.
//
// Mission 37: FLOW_PRIVATE_KEY_PEM and FLOW_APP_SECRET (functions/src/config/env.js, read by
// whatsappFlow.controller.js) are Secret Manager secrets too, but v2 Cloud Functions only injects a secret
// into process.env for functions that explicitly list it here. FLOW_APP_SECRET_PREVIOUS is intentionally NOT
// listed yet: Secret Manager deploy fails if a listed secret doesn't exist, and no rotation secret has been
// created — add it here only once it actually exists.
exports.api = onRequest(
  {
    cors: true,
    // 3 instances x 80 concurrent requests is still far above MIMO's traffic (normally 1 instance runs). It caps what
    // a runaway client loop can bill, and it caps the in-memory admin caches: every extra instance starts cold and
    // re-reads whole collections, which is what produced the 188k-read hour on 2026-11-04.
    maxInstances: 3,
    memory: "512MiB",
    // /finalize-upload converts every Office file of a batch through the LibreOffice converter (up to ~75 s each
    // on a cold start). The 60 s default could cut a multi-file upload off half-way, so allow a few minutes.
    timeoutSeconds: 180,
    secrets: [
      "GMAIL_APP_PASSWORD",
      "GUARDIAN_MASTER_KEY",
      "JWT_SECRET",
      "ADMIN_EMAIL",
      "ADMIN_PASSWORD",
      "FINANCE_EMAIL",
      "FINANCE_PASSWORD",
      "FLOW_PRIVATE_KEY_PEM",
      "FLOW_APP_SECRET",
      "WA_ACCESS_TOKEN",
      "WA_APP_SECRET",
      "TELEGRAM_BOT_TOKEN",
    ],
  },
  app
);

// Firestore / scheduler triggers (function names are part of the deployed contract)
Object.assign(
  exports,
  require("./src/triggers/printJob.triggers"),
  require("./src/triggers/retention.trigger"),
  require("./src/triggers/orphanStorage.trigger")
);
// printTimeout.trigger also exports a plain runPrintTimeoutSweep() for direct unit testing —
// only the wrapped Cloud Function itself should be deployed.
exports.scheduledPrintTimeoutSweep = require("./src/triggers/printTimeout.trigger").scheduledPrintTimeoutSweep;

// Mission 37: periodic worker tick for WhatsApp Flow document-processing jobs (see triggers/whatsappFlowWorker.trigger.js).
exports.scheduledWhatsappFlowWorkerSweep = require("./src/triggers/whatsappFlowWorker.trigger").scheduledWhatsappFlowWorkerSweep;
