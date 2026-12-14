"use client";

import { Plus, X } from "lucide-react";
import { useId, useRef, useState } from "react";

export function PlaylistDialog({ onCreate }: { onCreate: (name: string) => Promise<boolean> }) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button
        type="button"
        className="button-secondary"
        onClick={() => {
          dialogRef.current?.showModal();
          dialogRef.current?.querySelector("input")?.focus();
        }}
      >
        <Plus aria-hidden="true" size={24} />
        Tạo playlist
      </button>
      <dialog
        ref={dialogRef}
        className="auth-dialog playlist-dialog"
        aria-labelledby={`${id}-title`}
        onClose={() => {
          setName("");
          setError("");
        }}
      >
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (!name.trim() || pending) return;
            setPending(true);
            setError("");
            try {
              const created = await onCreate(name.trim());
              if (created === false) setError("Chưa tạo được playlist. Vui lòng thử lại.");
              else dialogRef.current?.close();
            } catch {
              setError("Chưa tạo được playlist. Vui lòng thử lại.");
            } finally {
              setPending(false);
            }
          }}
        >
          <div className="section-heading">
            <h2 id={`${id}-title`} className="section-title">
              Tạo playlist
            </h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Đóng tạo playlist"
              onClick={() => dialogRef.current?.close()}
            >
              <X aria-hidden="true" size={20} />
            </button>
          </div>
          <label htmlFor={`${id}-name`}>Tên playlist</label>
          <input
            id={`${id}-name`}
            value={name}
            maxLength={255}
            required
            onChange={(event) => setName(event.target.value)}
            placeholder="Ví dụ: Cuối tuần ở nhà"
          />
          {error && (
            <p role="alert" className="text-sm text-sf-text-secondary">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-3">
            <button
              type="button"
              className="button-secondary"
              onClick={() => dialogRef.current?.close()}
            >
              Hủy
            </button>
            <button type="submit" disabled={pending || !name.trim()} className="button-primary">
              {pending ? "Đang tạo…" : "Tạo"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
