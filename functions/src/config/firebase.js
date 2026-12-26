// Initialize Firebase Admin (must be done before using it)
const admin = require("firebase-admin");
const path = require("path");
const fs = require("fs");
const { isDeployedRuntime } = require("./credentialSource");

if (!admin.apps.length) {
  let credential = null;
  const rawKey = process.env.MIMO_SA_PRIVATE_KEY;
  const clientEmail = process.env.MIMO_SA_CLIENT_EMAIL;
  const projectId = process.env.MIMO_SA_PROJECT_ID || "old-project-removed";

  if (rawKey && clientEmail) {
    credential = admin.credential.cert({
      projectId,
      clientEmail,
      privateKey: rawKey.replace(/\\n/g, "\n"),
    });
  } else if (!isDeployedRuntime()) {
    // Local development only. A deployed function uses its runtime service account (ADC); see credentialSource.js.
    const keyPaths = [
      path.resolve(__dirname, "../../../serviceAccountKey.json"),
      path.resolve(__dirname, "../../serviceAccountKey.json"),
      path.resolve(process.cwd(), "serviceAccountKey.json"),
    ];
    for (const kp of keyPaths) {
      if (fs.existsSync(kp)) {
        try {
          const sa = require(kp);
          credential = admin.credential.cert(sa);
          break;
        } catch (_) {}
      }
    }
  }

  const initConfig = {
    storageBucket: process.env.STORAGE_BUCKET || "old-project-removed.firebasestorage.app",
  };
  if (credential) {
    initConfig.credential = credential;
  }

  admin.initializeApp(initConfig);
}

const db = admin.firestore();
db.settings({ ignoreUndefinedProperties: true });

module.exports = {
  admin,
  db,
};


