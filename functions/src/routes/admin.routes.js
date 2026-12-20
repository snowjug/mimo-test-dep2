const express = require("express");
const { adminAuthMiddleware, staffAuthMiddleware, financeOrAdminAuthMiddleware } = require("../middleware/auth");
const { db } = require("../config/firebase");
const { createLimiters } = require("../middleware/rateLimit");
const admin = require("../controllers/admin.controller");
const insights = require("../controllers/adminInsights.controller");
const kioskCommands = require("../controllers/kioskCommands.controller");
const adminReports = require("../controllers/adminReports.controller");
const ads = require("../controllers/ads.controller");
const tools = require("../controllers/technicalTools.controller");
const outage = require("../controllers/outage.controller");
const kioskTheme = require("../controllers/kioskTheme.controller");
const machineDirectory = require("../controllers/machineDirectory.controller");

const router = express.Router();
const { loginLimiter } = createLimiters(db);

router.post("/admin/login", loginLimiter, admin.postAdminLogin);
router.get("/admin/coupons", adminAuthMiddleware, admin.getAdminCoupons);
router.post("/admin/coupons", adminAuthMiddleware, admin.postAdminCoupons);
router.post("/admin/coupons/bulk", adminAuthMiddleware, admin.postAdminCouponsBulk);
router.delete("/admin/coupons/:code", adminAuthMiddleware, admin.deleteAdminCoupons);
router.get("/admin/settings", adminAuthMiddleware, admin.getAdminSettings);
router.post("/admin/settings", adminAuthMiddleware, admin.postAdminSettings);
router.get("/admin/screensaver", adminAuthMiddleware, admin.getAdminScreensaver);
router.post("/admin/screensaver", adminAuthMiddleware, admin.postAdminScreensaver);
router.get("/admin/kiosk-themes", adminAuthMiddleware, kioskTheme.getAdminKioskThemes);
router.post("/admin/kiosk-themes", adminAuthMiddleware, kioskTheme.postAdminKioskThemes);
router.post("/admin/kiosk-themes/refresh", adminAuthMiddleware, kioskTheme.postAdminKioskRefresh);
router.post("/admin/kiosk-themes/refresh/:kioskId", adminAuthMiddleware, kioskTheme.postAdminKioskRefreshOne);
router.get("/admin/machines", adminAuthMiddleware, machineDirectory.getAdminMachines);
router.put("/admin/machines/:kioskId", adminAuthMiddleware, machineDirectory.putAdminMachine);
router.post("/admin/machines/:kioskId/power", adminAuthMiddleware, machineDirectory.postAdminMachinePower);
router.post("/admin/upload-url", adminAuthMiddleware, admin.postGetAdminUploadUrl);
router.get("/admin/hardware", adminAuthMiddleware, admin.getAdminHardware);
router.post("/admin/hardware", adminAuthMiddleware, admin.postAdminHardware);
router.get("/admin/metrics", adminAuthMiddleware, admin.getAdminMetrics);
router.post("/admin/reset-metrics", adminAuthMiddleware, admin.postAdminResetMetrics);
router.get("/admin/recent-prints", adminAuthMiddleware, admin.getAdminRecentPrints);
router.get("/admin/users", financeOrAdminAuthMiddleware, admin.getAdminUsers);
router.get("/admin/analytics", financeOrAdminAuthMiddleware, insights.getAdminAnalytics);
router.get("/admin/analytics/monthly-summary", financeOrAdminAuthMiddleware, insights.getAdminMonthlySummary);

// Executive, Financial & Fleet Intelligence Reports (Finance & Admin)
router.get("/admin/analytics/location-profitability", financeOrAdminAuthMiddleware, tools.getLocationProfitability);
router.get("/admin/analytics/machine-profitability", financeOrAdminAuthMiddleware, tools.getMachineProfitability);
router.post("/admin/analytics/fleet-simulate", financeOrAdminAuthMiddleware, tools.postFleetSimulate);
router.get("/admin/analytics/failures", financeOrAdminAuthMiddleware, tools.getFailureAnalytics);
router.get("/admin/analytics/customer-usage", financeOrAdminAuthMiddleware, tools.getCustomerUsageAnalytics);
router.get("/admin/analytics/demand-heatmap", financeOrAdminAuthMiddleware, tools.getPrintDemandHeatmap);
router.get("/admin/analytics/peak-hours", financeOrAdminAuthMiddleware, tools.getPeakHourAnalytics);
router.get("/admin/analytics/revenue-analytics", financeOrAdminAuthMiddleware, tools.getRevenueAnalytics);

router.get("/admin/transactions", financeOrAdminAuthMiddleware, insights.getAdminTransactions);
router.get("/admin/jobs", adminAuthMiddleware, insights.getAdminJobs);
router.get("/admin/kiosks", adminAuthMiddleware, insights.getAdminKiosks);
router.post("/admin/kiosks/:kioskId/restart", adminAuthMiddleware, kioskCommands.postAdminKioskRestart);
router.post("/admin/kiosks/:kioskId/clean-color-head", adminAuthMiddleware, kioskCommands.postAdminKioskCleanColorHead);
router.post("/admin/kiosks/:kioskId/reset-toner", adminAuthMiddleware, kioskCommands.postAdminKioskResetToner);
router.post("/admin/kiosks/:kioskId/reset-drum", adminAuthMiddleware, kioskCommands.postAdminKioskResetDrum);
router.post("/admin/kiosks/:kioskId/refill-paper", adminAuthMiddleware, kioskCommands.postAdminRefillPaper);
router.post("/admin/kiosks/:kioskId/verify", adminAuthMiddleware, kioskCommands.postAdminKioskVerify);
router.get("/admin/incidents", adminAuthMiddleware, insights.getAdminIncidents);
router.get("/admin/finance-sheet", financeOrAdminAuthMiddleware, insights.getAdminFinanceSheetData);
router.get("/admin/issues", adminAuthMiddleware, insights.getAdminIssues);
router.post("/admin/refund", financeOrAdminAuthMiddleware, admin.postAdminRefund);
router.post("/admin/refund/bulk", financeOrAdminAuthMiddleware, admin.postAdminBulkRefund);
router.get("/admin/refund-requests", financeOrAdminAuthMiddleware, admin.getAdminRefundRequests);
router.get("/admin/financial-audit-logs", financeOrAdminAuthMiddleware, admin.getAdminFinancialAuditLogs);
router.get("/admin/coupons/analytics", financeOrAdminAuthMiddleware, admin.getAdminCouponsAnalytics);
router.get("/admin/expenses", financeOrAdminAuthMiddleware, admin.getAdminExpenses);
router.post("/admin/expenses", financeOrAdminAuthMiddleware, admin.postAdminExpense);
router.patch("/admin/expenses/:id", financeOrAdminAuthMiddleware, admin.patchAdminExpense);
router.delete("/admin/expenses/:id", financeOrAdminAuthMiddleware, admin.deleteAdminExpense);
router.get("/admin/settlements/reconciliation", financeOrAdminAuthMiddleware, insights.getAdminSettlementsReconciliation);
router.post("/admin/settlements/sync", financeOrAdminAuthMiddleware, insights.postAdminSyncSettlements);
router.get("/admin/settlements", financeOrAdminAuthMiddleware, insights.getAdminSettlements);

router.get("/admin/user-growth-report", financeOrAdminAuthMiddleware, adminReports.getAdminUserGrowthReport);

// ── AD / ANNOUNCEMENT MANAGEMENT ─────────────────────────────────────────
router.get("/admin/ads", adminAuthMiddleware, ads.getAdminAds);
router.post("/admin/ads", adminAuthMiddleware, ads.postAdminAd);
router.post("/admin/ads/upload-image", adminAuthMiddleware, ads.postAdminAdImage);
router.post("/admin/ads/reorder", adminAuthMiddleware, ads.postAdminAdsReorder);
router.patch("/admin/ads/:adId", adminAuthMiddleware, ads.patchAdminAd);
router.delete("/admin/ads/:adId", adminAuthMiddleware, ads.deleteAdminAd);

// Shared role-level profile/chat for Admin and Finance (both use a single shared login per role, not
// individual accounts -- see admin.controller.js's env-var-based postAdminLogin).
router.get("/staff/profile", staffAuthMiddleware, admin.getStaffProfile);
router.patch("/staff/profile", staffAuthMiddleware, admin.patchStaffProfile);
router.post("/staff/profile/document/:docType", staffAuthMiddleware, admin.postStaffProfileDocument);
router.get("/staff/chat", staffAuthMiddleware, admin.getStaffChatMessages);
router.post("/staff/chat", staffAuthMiddleware, admin.postStaffChatMessage);

// ── CUSTOMER WEBSITE OUTAGE & MAINTENANCE POPUPS ─────────────────────────────
router.get("/admin/kiosk-outages", adminAuthMiddleware, outage.getAdminOutages);
router.post("/admin/kiosk-outages", adminAuthMiddleware, outage.postAdminOutages);

module.exports = router;
