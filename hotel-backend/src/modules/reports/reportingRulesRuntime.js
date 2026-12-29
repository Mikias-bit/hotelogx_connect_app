import { prisma } from '../../config/database.js';
import { createReportingRules } from './reportingRules.js';
import { createReportingRulesBucket } from './reportingRulesBucket.js';

export const reportingRulesService = () => createReportingRules({ db: prisma, bucket: createReportingRulesBucket() });
export async function publishPendingReportingRules() {
  if (!process.env.REPORT_RULES_GCS_PREFIX) return;
  await reportingRulesService().flush();
}
