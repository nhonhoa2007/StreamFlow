import { ReviewDetailRoute } from "../../../../components/moderation-routes";

export const metadata = { title: "Review upload · StreamFlow" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ReviewDetailRoute id={id} />;
}
