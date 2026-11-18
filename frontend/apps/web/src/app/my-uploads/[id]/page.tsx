import { MyUploadDetailRoute } from "../../../components/moderation-routes";

export const metadata = { title: "Upload details · StreamFlow" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MyUploadDetailRoute id={id} />;
}
