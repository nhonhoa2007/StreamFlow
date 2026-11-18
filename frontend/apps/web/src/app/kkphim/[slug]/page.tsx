import Link from "next/link";
import { FeedbackState } from "../../../components/feedback-state";
import { KkphimDetails } from "../../../components/kkphim-details";
import { KkphimRetry } from "../../../components/kkphim-retry";
import { fetchKkphimMovie } from "../../../lib/kkphim-api";

export const dynamic = "force-dynamic";

export default async function KkphimDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { data, error } = await fetchKkphimMovie(slug);
  if (data) return <KkphimDetails key={data.slug} movie={data} />;
  return (
    <div className="page-content" lang="vi">
      <Link
        href="/kkphim"
        className="mb-7 inline-flex min-h-11 items-center text-sm text-sf-text-secondary"
      >
        ← Khám phá KKPhim
      </Link>
      <FeedbackState
        kind="error"
        title="Chưa thể tải thông tin phim"
        message={error ?? "Vui lòng thử lại sau."}
        action={<KkphimRetry />}
      />
    </div>
  );
}
