"use client";

import { CreatorAnalytics } from "./creator-analytics";
import { CreatorNotifications } from "./creator-notifications";
import { CreatorUploadForm } from "./creator-upload-form";
import { ModerationPage } from "./moderation-ui";
import { SubmissionDetailView } from "./submission-detail";
import { ReviewQueueList, SubmissionList } from "./submission-list";

export function MyUploadsRoute() {
  return (
    <ModerationPage title="My uploads">
      {(token, userId) => (
        <div key={userId}>
          <CreatorNotifications token={token} />
          <CreatorAnalytics token={token} />
          <CreatorUploadForm token={token} />
          <SubmissionList token={token} />
        </div>
      )}
    </ModerationPage>
  );
}

export function MyUploadDetailRoute({ id }: { id: string }) {
  return (
    <ModerationPage title="Upload details" back={{ href: "/my-uploads", label: "My uploads" }}>
      {(token, userId) => <SubmissionDetailView key={`${userId}:${id}`} token={token} id={id} />}
    </ModerationPage>
  );
}

export function ReviewQueueRoute() {
  return (
    <ModerationPage title="Review queue" admin back={{ href: "/admin", label: "Studio" }}>
      {(token, userId) => <ReviewQueueList key={userId} token={token} />}
    </ModerationPage>
  );
}

export function ReviewDetailRoute({ id }: { id: string }) {
  return (
    <ModerationPage
      title="Review upload"
      admin
      back={{ href: "/admin/reviews", label: "Review queue" }}
    >
      {(token, userId) => (
        <SubmissionDetailView key={`${userId}:${id}`} token={token} id={id} review />
      )}
    </ModerationPage>
  );
}
