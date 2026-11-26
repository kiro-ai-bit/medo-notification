import { purgeExpiredFeed, type FeedDeps } from "@core/Feed/feed.js";
import {
  purgeExpiredLedger,
  purgeExpiredMarkers,
  type LedgerDeps,
} from "@core/DeliveryLedger/ledger.js";

// feed-retention tick (FR-NTF-024 + LD-NOT-09): feed rows (90d unread /
// 30d read), delivery ledger >30d, processed_event_markers >30d.
// Three independent deletes — failure of one does not roll back others.
export async function runFeedRetention(
  deps: { feed: FeedDeps; ledger: LedgerDeps },
  now: Date,
): Promise<{ feedRows: number; ledgerRows: number; markers: number }> {
  const feedRows = await purgeExpiredFeed(deps.feed, now);
  const { deleted: ledgerRows } = await purgeExpiredLedger(deps.ledger, now);
  const markers = await purgeExpiredMarkers(deps.ledger, now);
  return { feedRows: feedRows.deleted, ledgerRows, markers };
}
