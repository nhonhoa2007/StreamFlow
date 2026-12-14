"use client";
import type { AdminMediaRecord, TranscodeJobStatusResponse } from "@streamflow/contracts";
import { ArrowLeft, ShieldCheck, UploadCloud } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  deleteAdminMedia,
  fetchAdminMedia,
  fetchAdminTranscodeJobs,
  updateAdminMedia,
} from "../lib/admin-api";
import { useAuth } from "../lib/auth-context";
import { retryMyProcessing } from "../lib/submissions-api";
import { getAdminAccess } from "./admin-access";
import { AdminMediaEditor } from "./admin-media-editor";
import { AdminMediaTable } from "./admin-media-table";
import { FeedbackState } from "./feedback-state";

export function AdminWorkspace() {
  const { user, accessToken, isLoading, openAuthModal } = useAuth();
  const access = getAdminAccess(user, isLoading);
  const [items, setItems] = useState<AdminMediaRecord[]>([]);
  const [jobs, setJobs] = useState<Record<string, TranscodeJobStatusResponse | undefined>>({});
  const [selected, setSelected] = useState<AdminMediaRecord>();
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState("");
  const [loadingInventory, setLoadingInventory] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retryingId, setRetryingId] = useState<string>();
  const refresh = useCallback(async () => {
    if (!accessToken || user?.role !== "ADMIN") return;
    setLoadingInventory(true);
    const result = await fetchAdminMedia(accessToken);
    setLoadingInventory(false);
    if (!result.data) {
      setError(result.error ?? "Unable to load media inventory.");
      return;
    }
    setItems(result.data);
    setError("");
    await Promise.all(
      result.data.map(async (item) => {
        const response = await fetchAdminTranscodeJobs(accessToken, item.id);
        if (response.data?.[0])
          setJobs((current) => ({ ...current, [item.id]: response.data?.[0] }));
      }),
    );
  }, [accessToken, user?.role]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!accessToken) return;
    const active = Object.entries(jobs).filter(
      ([, job]) => job?.status === "QUEUED" || job?.status === "PROCESSING",
    );
    if (active.length === 0) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void Promise.all(
        active.map(async ([mediaId]) => {
          const response = await fetchAdminTranscodeJobs(accessToken, mediaId);
          if (!controller.signal.aborted && response.data?.[0])
            setJobs((current) => ({ ...current, [mediaId]: response.data?.[0] }));
        }),
      );
    }, 2500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [accessToken, jobs]);
  async function save(payload: Parameters<typeof updateAdminMedia>[2]) {
    if (!accessToken || !selected) return;
    setSaving(true);
    const result = await updateAdminMedia(accessToken, selected.id, payload);
    setSaving(false);
    if (result.data) {
      setItems((current) =>
        current.map((item) =>
          item.id === result.data?.id ? (result.data as AdminMediaRecord) : item,
        ),
      );
      setSelected(undefined);
    } else {
      if (result.status === 409) {
        setSelected(undefined);
        await refresh();
      }
      setError(result.error ?? "Unable to save changes.");
    }
  }
  async function remove(item: AdminMediaRecord) {
    if (
      !accessToken ||
      !window.confirm(`Delete “${item.title}”? It will disappear from the public catalog.`)
    )
      return;
    const result = await deleteAdminMedia(accessToken, item.id, item.version);
    if (result.data) setItems((current) => current.filter((entry) => entry.id !== item.id));
    else {
      if (result.status === 409) await refresh();
      setError(result.error ?? "Unable to delete media.");
    }
  }
  async function transcode(item: AdminMediaRecord) {
    if (!accessToken || retryingId) return;
    setRetryingId(item.id);
    const result = await retryMyProcessing({ token: accessToken }, item.id, item.version);
    if (result.data) {
      const updated = result.data;
      setItems((current) =>
        current.map((entry) =>
          entry.id === item.id ? { ...entry, processingStatus: updated.processingStatus } : entry,
        ),
      );
      const status = await fetchAdminTranscodeJobs(accessToken, item.id);
      setJobs((current) => ({ ...current, [item.id]: status.data?.[0] }));
    } else {
      if (result.status === 409) await refresh();
      setError(result.error);
    }
    setRetryingId(undefined);
  }
  return (
    <div lang="en" className="page-content">
      <Link
        href="/"
        className="mb-6 inline-flex items-center gap-2 py-2 text-xs text-sf-text-secondary"
      >
        <ArrowLeft size={15} /> Back to discover
      </Link>
      <h1 className="page-title mb-6">StreamFlow Studio</h1>
      {access === "loading" ? (
        <FeedbackState kind="loading" title="Opening your workspace" />
      ) : access !== "allowed" ? (
        <FeedbackState
          kind="empty"
          title={
            access === "sign-in" ? "Sign in to open Studio" : "This space is for administrators"
          }
          message="An administrator account is required to review uploads and manage the catalog."
          action={
            access === "sign-in" ? (
              <button type="button" onClick={openAuthModal} className="button-primary">
                Sign in
              </button>
            ) : (
              <Link href="/" className="button-secondary">
                Back to Home
              </Link>
            )
          }
        />
      ) : (
        <>
          <div className="mb-8 flex flex-wrap gap-3">
            <Link href="/admin/reviews" className="button-primary">
              <ShieldCheck aria-hidden="true" size={17} /> Review queue
            </Link>
            <Link href="/my-uploads" className="button-secondary">
              <UploadCloud aria-hidden="true" size={17} /> My uploads
            </Link>
          </div>
          {error && (
            <p
              role="alert"
              className="mb-5 rounded border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-200"
            >
              {error}
            </p>
          )}
          {selected && (
            <div className="mb-6">
              <AdminMediaEditor
                media={selected}
                saving={saving}
                onSave={save}
                onCancel={() => setSelected(undefined)}
              />
            </div>
          )}
          {loadingInventory && !items.length ? (
            <FeedbackState kind="loading" title="Loading inventory" />
          ) : error && !items.length ? (
            <button type="button" className="button-secondary" onClick={() => void refresh()}>
              Retry loading inventory
            </button>
          ) : (
            <AdminMediaTable
              items={items}
              jobs={jobs}
              filter={filter}
              onFilter={setFilter}
              onEdit={setSelected}
              onDelete={remove}
              onTranscode={transcode}
              retryingId={retryingId}
            />
          )}
        </>
      )}
    </div>
  );
}
