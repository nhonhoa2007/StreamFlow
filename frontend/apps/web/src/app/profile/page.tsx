"use client";

import { useEffect, useState } from "react";
import { ProfileSettings } from "../../components/profile-settings";
import { useAuth } from "../../lib/auth-context";
import { fetchCurrentUser } from "../../lib/media-api";

export default function ProfilePage() {
  const { user, accessToken, isLoading, openAuthModal, logout } = useAuth();
  const [membership, setMembership] = useState<{ ownerId: string; createdAt?: string }>();
  const ownerId = user?.id;
  useEffect(() => {
    if (!accessToken || !ownerId) return;
    let active = true;
    void fetchCurrentUser(accessToken).then((result) => {
      if (active) setMembership({ ownerId, createdAt: result.data?.createdAt });
    });
    return () => {
      active = false;
    };
  }, [accessToken, ownerId]);

  if (isLoading) return <div className="page-content">Đang tải hồ sơ…</div>;
  if (!user) {
    return (
      <div className="page-content">
        <h1 className="page-title">Hồ sơ của bạn</h1>
        <p className="mt-4 text-sm text-sf-text-muted">Đăng nhập để quản lý tài khoản.</p>
        <button type="button" onClick={openAuthModal} className="button-primary mt-6">
          Đăng nhập
        </button>
      </div>
    );
  }

  return (
    <div className="page-content">
      <p className="eyebrow mb-3">Tài khoản</p>
      <h1 className="page-title">Hồ sơ của bạn</h1>
      <div className="mt-8">
        <ProfileSettings
          user={user}
          createdAt={membership?.ownerId === user.id ? membership.createdAt : undefined}
          onLogout={() => void logout()}
        />
        {membership?.ownerId === user.id && !membership.createdAt && (
          <p role="alert" className="mt-4 text-sm text-sf-text-secondary">
            Chưa tải được ngày tham gia.
          </p>
        )}
      </div>
    </div>
  );
}
