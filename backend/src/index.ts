import "dotenv/config";
import { createApp } from "./app";
import { startPartnerCallbackWorker } from "./services/partnerCallbacks";
import { startStatusPoller } from "./services/statusPoller";
import { backfillLegacyAadhaar } from "./services/kyc/kyc";
import { startExclusiveJob } from "./services/jobLock";
import { cleanupExpired } from "./services/cleanup";

const app = createApp();
const port = process.env.PORT || 4000;
app.listen(port, () => {
  console.log(`Server running on http://localhost:${port}`);
  startStatusPoller();
  backfillLegacyAadhaar().catch((err) => console.error("KYC backfill failed", err));
  startPartnerCallbackWorker();
  startExclusiveJob("cleanup", 10 * 60_000, cleanupExpired);
});
