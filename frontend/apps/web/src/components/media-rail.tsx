import type { MediaItem } from "@streamflow/contracts";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { FeedbackState } from "./feedback-state";

export function MediaRail({
  title,
  eyebrow,
  items,
  renderItem,
  viewAllHref,
  emptyMessage = "Chưa có nội dung.",
}: {
  title: string;
  eyebrow?: string;
  items: MediaItem[];
  renderItem: (item: MediaItem) => ReactNode;
  viewAllHref?: string;
  emptyMessage?: string;
}) {
  const headingId = `${title.toLowerCase().replace(/\s+/g, "-")}-heading`;
  return (
    <section className="space-y-6" aria-labelledby={headingId}>
      <div className="section-heading">
        <div>
          {eyebrow && <p className="mb-1 text-sm text-sf-text-muted">{eyebrow}</p>}
          <h2 id={headingId}>{title}</h2>
        </div>
        {viewAllHref && (
          <Link href={viewAllHref}>
            Xem tất cả <ChevronRight aria-hidden="true" size={24} />
          </Link>
        )}
      </div>
      {items.length > 0 ? (
        <div className="media-rail scrollbar-hide">
          {items.map((item) => (
            <div key={item.id} className="shrink-0 snap-start">
              {renderItem(item)}
            </div>
          ))}
        </div>
      ) : (
        <FeedbackState
          kind="empty"
          title={emptyMessage}
          message="Nội dung mới sẽ xuất hiện khi được thêm vào."
        />
      )}
    </section>
  );
}
