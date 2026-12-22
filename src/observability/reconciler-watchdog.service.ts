import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { pool } from '../db/pool';
import { captureException, captureMessage } from './sentry';

// How long the reconciler can go without moving its cursor before we call it
// stalled. Real payments aren't visible on the dashboard while it's stalled
// (docs/RUNBOOK.md §4), so this is the one failure that makes money look like
// it never arrived.
export const RECONCILER_STALL_MINUTES = 10;

// The reconciler writes its cursor on every processed op, so an idle merchant
// still moves it only on new ops. A stale cursor alone isn't proof of a fault
// when nobody is paying, so this only fires when there is at least one active
// merchant to watch.
@Injectable()
export class ReconcilerWatchdogService {
  private readonly logger = new Logger(ReconcilerWatchdogService.name);

  @Cron('*/2 * * * *')
  async check(): Promise<{
    stalled: boolean;
    ageMinutes: number | null;
    spendGuardHalted: boolean;
    failedFeeSettlements: number;
  }> {
    // Caught here like every other @Cron service: an uncaught rejection would
    // fall through to the cron library's bare console.error, skipping pino
    // and Sentry, on the one check meant to raise the alarm.
    try {
      const { rows } = await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM merchants WHERE status = 'active' AND stellar_base_address IS NOT NULL) AS active_merchants,
           (SELECT EXTRACT(EPOCH FROM (NOW() - MAX(updated_at))) / 60 FROM reconciler_state) AS age_minutes`,
      );
      const activeMerchants: number = rows[0].active_merchants;
      const ageMinutes: number | null = rows[0].age_minutes === null ? null : Number(rows[0].age_minutes);

      const stalled = activeMerchants > 0 && ageMinutes !== null && ageMinutes > RECONCILER_STALL_MINUTES;
      if (stalled) {
        const message = `reconciler looks stalled: cursor last moved ${ageMinutes!.toFixed(1)} min ago with ${activeMerchants} active merchant(s) — payments may not be showing up (see docs/RUNBOOK.md §4)`;
        this.logger.error(message);
        captureMessage(message);
      }

      // Two more operationally-critical signals, surfaced on the same
      // watchdog tick rather than only discoverable by an admin manually
      // checking /admin/facilitator/status or the fee_settlements table.
      const [halt, failures] = await Promise.all([
        pool.query(`SELECT 1 FROM facilitator_state WHERE key = 'halted_at' LIMIT 1`),
        pool.query(`SELECT COUNT(*)::int AS count FROM fee_settlements WHERE status = 'pending' AND submission_error IS NOT NULL`),
      ]);
      const spendGuardHalted = halt.rows.length > 0;
      const failedFeeSettlements: number = failures.rows[0].count;
      if (spendGuardHalted) {
        const message = 'facilitator spend guard is halted; facilitator signing requires manual review (see docs/KEYS.md)';
        this.logger.error(message);
        captureMessage(message);
      }
      if (failedFeeSettlements > 0) {
        const message = `fee settlement submission failures: ${failedFeeSettlements} pending settlement(s) were rejected by Horizon`;
        this.logger.error(message);
        captureMessage(message);
      }
      return { stalled, ageMinutes, spendGuardHalted, failedFeeSettlements };
    } catch (err) {
      this.logger.error(`reconciler watchdog check failed: ${err instanceof Error ? err.message : String(err)}`);
      captureException(err);
      return { stalled: false, ageMinutes: null, spendGuardHalted: false, failedFeeSettlements: 0 };
    }
  }
}
